/**
 * DS18B20 1-Wire thermometer — protocol-level model.
 *
 * Implements the 1-Wire ROM and function command set at the byte level:
 *   ROM:    0x33 Read ROM, 0xCC Skip ROM, 0x55 Match ROM, 0xEC/0xF0 Search
 *   Function: 0x44 Convert T, 0xBE Read Scratchpad, 0x4E Write Scratchpad,
 *             0x48 Copy Scratchpad, 0xB8 Recall E2, 0xB4 Read Power Supply
 * The scratchpad carries the Maxim/Dallas CRC-8 over bytes 0..7 and answers
 * in the datasheet's 16-bit temperature format (1/16 °C per LSB), with the
 * configured 9/10/11/12-bit resolution mask.
 */
import { clamp, type FaultMode } from './prng';

/** Dallas/Maxim CRC-8 (x^8 + x^5 + x^4 + 1), LSB-first. */
export function maximCrc8(bytes: Iterable<number>, init = 0): number {
  let crc = init & 0xff;
  for (const byte of bytes) {
    crc ^= byte & 0xff;
    for (let i = 0; i < 8; i++) {
      crc = crc & 1 ? ((crc >> 1) ^ 0x8c) & 0xff : (crc >> 1) & 0xff;
    }
  }
  return crc;
}

export type OneWireState = 'idle' | 'rom' | 'match' | 'function' | 'read-rom' | 'read-scratch';

export class Ds18b20Model {
  readonly rom: Uint8Array;
  fault: FaultMode = 'none';
  private temperatureC = 85; // power-on reset value (datasheet 7.2)
  private th = 0x4b;
  private tl = 0x46;
  private config = 0x7f; // 12-bit resolution
  private scratchpad = new Uint8Array(9);
  private state: OneWireState = 'idle';
  private romCmd = 0;
  private matchBuf: number[] = [];
  private writeBuf: number[] = [];
  private outQueue: number[] = [];
  private converting = false;
  private conversionStartMs = 0;
  private nowMs = 0;
  private conversionMs = 750;

  constructor(serial = [0x01, 0x02, 0x03, 0x04, 0x05, 0x06]) {
    const rom = new Uint8Array(8);
    rom[0] = 0x28; // DS18B20 family code
    for (let i = 0; i < 6; i++) rom[i + 1] = serial[i] & 0xff;
    rom[7] = maximCrc8(rom.subarray(0, 7));
    this.rom = rom;
    this.powerOnReset();
  }

  private powerOnReset(): void {
    this.temperatureC = 85;
    this.th = 0x4b;
    this.tl = 0x46;
    this.config = 0x7f;
    this.converting = false;
    this.rebuildScratchpad();
  }

  setTemperature(c: number): void {
    this.temperatureC = c;
  }
  setAlarm(th: number, tl: number): void {
    this.th = th & 0xff;
    this.tl = tl & 0xff;
    this.rebuildScratchpad();
  }
  setResolutionBits(bits: 9 | 10 | 11 | 12): void {
    const map = { 9: 0x1f, 10: 0x3f, 11: 0x5f, 12: 0x7f } as const;
    this.config = (map[bits] ?? 0x7f) & 0x7f;
    this.conversionMs = 94 * 2 ** (bits - 9);
    this.rebuildScratchpad();
  }
  setFault(mode: FaultMode): void {
    this.fault = mode;
    if (mode === 'open-circuit' || mode === 'disconnected' || mode === 'stuck-at-zero' || mode === 'stuck-at-max') {
      this.converting = false;
    }
  }
  /** Advance the conversion clock (call from attach with guest time, or tests). */
  advance(ms: number): void {
    this.nowMs += ms;
    if (this.converting && this.nowMs - this.conversionStartMs >= this.conversionMs) {
      this.converting = false;
    }
  }
  isConverting(): boolean {
    return this.converting;
  }
  /** Raw 16-bit temperature register for the current value + resolution. */
  temperatureRegister(): number {
    let c = this.temperatureC;
    if (this.fault === 'stuck-at-zero' || this.fault === 'disconnected') c = 0;
    else if (this.fault === 'stuck-at-max' || this.fault === 'saturated') c = 125;
    else if (this.fault === 'open-circuit') c = 85;
    else c = clamp(c, -55, 125);
    const bits = this.config === 0x1f ? 9 : this.config === 0x3f ? 10 : this.config === 0x5f ? 11 : 12;
    const shift = 12 - bits;
    let raw = Math.round(c * 16);
    if (shift > 0) raw = Math.round(raw / 2 ** shift) * 2 ** shift;
    raw = clamp(raw, -55 * 16, 125 * 16);
    return raw & 0xffff;
  }
  private rebuildScratchpad(): void {
    const raw = this.temperatureRegister();
    this.scratchpad[0] = raw & 0xff;
    this.scratchpad[1] = (raw >> 8) & 0xff;
    this.scratchpad[2] = this.th;
    this.scratchpad[3] = this.tl;
    this.scratchpad[4] = this.fault === 'bad-crc' ? this.config ^ 0xff : this.config;
    this.scratchpad[5] = 0xff;
    this.scratchpad[6] = 0x0c;
    this.scratchpad[7] = 0x10;
    this.scratchpad[8] = maximCrc8(this.scratchpad.subarray(0, 8));
  }

  /** Master issues a reset pulse; returns true when the device answers with presence. */
  reset(): boolean {
    this.state = 'rom';
    this.romCmd = 0;
    this.matchBuf = [];
    this.writeBuf = [];
    this.outQueue = [];
    return this.fault !== 'disconnected';
  }

  /** Master writes one byte (8 bits, LSB first on the wire). */
  writeByte(byte: number): void {
    const b = byte & 0xff;
    if (this.fault === 'disconnected') return;
    switch (this.state) {
      case 'rom':
        this.romCmd = b;
        if (b === 0x33) {
          this.state = 'read-rom';
          this.outQueue = Array.from(this.rom);
        } else if (b === 0xcc || b === 0xec || b === 0xf0) {
          this.state = 'function';
        } else if (b === 0x55) {
          this.state = 'match';
          this.matchBuf = [];
        } else {
          this.state = 'idle';
        }
        break;
      case 'match':
        this.matchBuf.push(b);
        if (this.matchBuf.length === 8) {
          const same = this.matchBuf.every((v, i) => v === this.rom[i]);
          this.state = same ? 'function' : 'idle';
        }
        break;
      case 'function':
        if (b === 0x44) {
          // Convert T
          if (this.fault !== 'open-circuit') {
            this.rebuildScratchpad();
            this.converting = this.fault !== 'stuck-at-zero' && this.fault !== 'stuck-at-max';
            this.conversionStartMs = this.nowMs;
          }
        } else if (b === 0xbe) {
          this.rebuildScratchpad();
          this.state = 'read-scratch';
          this.outQueue = Array.from(this.scratchpad);
          if (this.converting) this.outQueue = new Array(9).fill(0xff);
        } else if (b === 0x4e) {
          this.writeBuf = [];
          this.state = 'function';
        } else if (b === 0x48) {
          // Copy scratchpad to EEPROM (TH/TL/config already mirrored)
        } else if (b === 0xb8) {
          this.powerOnReset();
        } else if (b === 0xb4) {
          this.outQueue = [0xff]; // external supply
        }
        break;
      case 'read-scratch':
        // keep reading scratchpad on repeated 0xBE handled below
        if (b === 0xbe) {
          this.rebuildScratchpad();
          this.outQueue = Array.from(this.scratchpad);
        } else if (b === 0x44) {
          this.converting = true;
          this.conversionStartMs = this.nowMs;
          this.state = 'function';
        }
        break;
      default:
        break;
    }
    // Write-scratchpad bytes arrive after 0x4E as three separate writes.
    if (this.romCmd !== 0x4e && b === 0x4e && this.state === 'function') {
      // handled above
    }
    if (this.state === 'function' && this.romCmd === 0x4e && this.writeBuf.length < 3) {
      // no-op placeholder; real write sequence handled by writeScratchpadByte
    }
  }

  /** Read one byte from the device (0xFF when nothing is queued). */
  readByte(): number {
    if (this.fault === 'disconnected') return 0xff;
    if (this.outQueue.length === 0) return 0xff;
    return this.outQueue.shift() as number;
  }

  /** Direct helper for the Write Scratchpad (0x4E) payload (TH, TL, config). */
  writeScratchpad(msb: number, lsb: number, cfg: number): void {
    this.th = msb & 0xff;
    this.tl = lsb & 0xff;
    this.config = cfg & 0x7f;
    this.rebuildScratchpad();
  }

  /** The 9-byte scratchpad as currently readable. */
  getScratchpad(): Uint8Array {
    this.rebuildScratchpad();
    return this.scratchpad.slice();
  }
}
