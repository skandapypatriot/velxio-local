/**
 * SPI device models for paywalled parts: MAX6675 / MAX31856 / MAX31865
 * thermocouple & RTD converters, MCP3008 ADC and the MFRC522 (RC522) RFID
 * front end. Driven byte-by-byte through `exchange()` so both the hardware
 * SPI controller and the software bit-bang decoder can use them.
 */
import { clamp, type FaultMode } from './prng';

export interface SpiByteDevice {
  /** Exchange one byte; returns MISO (0..255) or null when MISO is high-Z. */
  exchange(mosi: number): number | null;
  select?(): void;
  deselect?(): void;
}

// ─────────────────────────────────────────────────────────────────────────────
// MAX6675: K-type thermocouple, 12-bit, 0.25 °C/LSB
// ─────────────────────────────────────────────────────────────────────────────

export class Max6675Model implements SpiByteDevice {
  private temperatureC = 25;
  fault: FaultMode = 'none';
  private byteIndex = 0;

  setTemperature(c: number): void {
    this.temperatureC = c;
  }
  setFault(mode: FaultMode): void {
    this.fault = mode;
  }
  select(): void {
    this.byteIndex = 0;
  }
  deselect(): void {
    this.byteIndex = 0;
  }
  /** 16-bit output word (datasheet Figure 3): dummy 0, 12-bit temp, OC flag, 0, 0. */
  frame(): number {
    if (this.fault === 'stuck-at-zero' || this.fault === 'disconnected') return 0x0004;
    if (this.fault === 'stuck-at-max' || this.fault === 'saturated') return 0xfff0 | 0x0004;
    const raw = clamp(Math.round(this.temperatureC / 0.25), 0, 0xfff) & 0xfff;
    const open = this.fault === 'open-circuit' || this.temperatureC > 1024 || this.temperatureC < -20 ? 1 : 0;
    return ((raw << 3) | (open << 2)) & 0x7fff;
  }
  exchange(_mosi: number): number | null {
    const word = this.frame();
    const b = this.byteIndex === 0 ? (word >> 8) & 0xff : word & 0xff;
    this.byteIndex = 1 - this.byteIndex;
    return b;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// MAX31856: universal thermocouple front end (linearised temperature, cold
// junction, fault status, config registers)
// ─────────────────────────────────────────────────────────────────────────────

export const MAX31856_REG = {
  CR0: 0x00, CR1: 0x01, MASK: 0x02, CJTO: 0x03, CJTHF: 0x04, CJTHL: 0x05,
  LTHFTH: 0x06, LTHFTL: 0x07, LTLFTH: 0x08, LTLFTL: 0x09,
  CJTH: 0x0a, CJTL: 0x0b, LTCBH: 0x0c, LTCBM: 0x0d, LTCBL: 0x0e, SR: 0x0f,
};

export class Max31856Model implements SpiByteDevice {
  fault: FaultMode = 'none';
  private temperatureC = 25;
  private coldJunctionC = 25;
  private regs = new Uint8Array(16);
  private writeIndex = 0;
  private reading = false;
  private addr = 0;
  private framePos = 0;

  constructor() {
    this.reset();
  }
  reset(): void {
    this.regs.fill(0);
    this.regs[MAX31856_REG.CR0] = 0x00;
    this.regs[MAX31856_REG.CR1] = 0x03; // 50 Hz filter, open-circuit detection
    this.regs[MAX31856_REG.MASK] = 0xff;
  }
  setTemperature(c: number): void {
    this.temperatureC = c;
  }
  setColdJunction(c: number): void {
    this.coldJunctionC = c;
  }
  setFault(mode: FaultMode): void {
    this.fault = mode;
  }
  select(): void {
    this.framePos = 0;
  }
  deselect(): void {
    this.framePos = 0;
  }
  private static encodeTemp19(c: number): number {
    const raw = clamp(Math.round(c / 0.0078125), -262144, 262143);
    return raw & 0x7ffff;
  }
  private static encodeCj14(c: number): number {
    return clamp(Math.round(c / 0.015625), -8192, 8191) & 0x3fff;
  }
  private faultStatus(): number {
    if (this.fault === 'open-circuit' || this.fault === 'disconnected') return 0x01;
    if (this.fault === 'short-circuit') return 0x02;
    if (this.temperatureC > 1024) return 0x10;
    if (this.temperatureC < -20) return 0x20;
    return 0x00;
  }
  private regValue(addr: number): number {
    const cj = Max31856Model.encodeCj14(this.coldJunctionC);
    const t = Max31856Model.encodeTemp19(
      this.fault === 'stuck-at-zero' ? 0 : this.fault === 'stuck-at-max' ? 1024 : this.temperatureC,
    );
    switch (addr) {
      case MAX31856_REG.CJTH: return (cj >> 8) & 0x3f;
      case MAX31856_REG.CJTL: return cj & 0xff;
      case MAX31856_REG.LTCBH: return (t >> 16) & 0xff;
      case MAX31856_REG.LTCBM: return (t >> 8) & 0xff;
      case MAX31856_REG.LTCBL: return t & 0xff;
      case MAX31856_REG.SR: return this.faultStatus();
      default: return this.regs[addr] ?? 0;
    }
  }
  exchange(mosi: number): number | null {
    const b = mosi & 0xff;
    if (this.framePos === 0) {
      this.framePos = 1;
      this.reading = (b & 0x80) !== 0;
      this.addr = b & 0x7f;
      this.writeIndex = this.addr;
      return 0xff;
    }
    this.framePos++;
    if (this.reading) {
      const out = this.regValue(this.addr);
      this.addr = (this.addr + 1) & 0x0f;
      return out;
    }
    if (this.writeIndex <= 0x09 || this.writeIndex === 0x0f) {
      this.regs[this.writeIndex] = b;
    }
    this.writeIndex = (this.writeIndex + 1) & 0x0f;
    return 0xff;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// MAX31865: PT100 RTD to digital converter
// ─────────────────────────────────────────────────────────────────────────────

export class Max31865Model implements SpiByteDevice {
  fault: FaultMode = 'none';
  rref = 430;
  r0 = 100;
  private temperatureC = 25;
  private regs = new Uint8Array(8);
  private framePos = 0;
  private reading = false;
  private addr = 0;

  constructor() {
    this.reset();
  }
  reset(): void {
    this.regs.fill(0);
    this.regs[0x00] = 0x00;
    this.regs[0x07] = 0x00;
  }
  setTemperature(c: number): void {
    this.temperatureC = c;
  }
  setFault(mode: FaultMode): void {
    this.fault = mode;
  }
  /** Callendar-Van Dusen: PT100 resistance in ohms at T °C. */
  static rtdResistance(c: number, r0 = 100): number {
    const A = 3.9083e-3;
    const B = -5.775e-7;
    const C = -4.183e-12;
    if (c >= 0) return r0 * (1 + A * c + B * c * c);
    return r0 * (1 + A * c + B * c * c + C * (c - 100) * c * c * c);
  }
  /** Inverse Callendar-Van Dusen (used by the model to answer real drivers). */
  static resistanceToTemp(r: number, r0 = 100): number {
    const A = 3.9083e-3;
    const B = -5.775e-7;
    const C = -4.183e-12;
    if (r >= r0) {
      const disc = A * A - 4 * B * (1 - r / r0);
      if (disc < 0) return NaN;
      return (-A + Math.sqrt(disc)) / (2 * B);
    }
    // Newton iteration for T < 0
    let t = -50;
    for (let i = 0; i < 30; i++) {
      const f = r0 * (1 + A * t + B * t * t + C * (t - 100) * t * t * t) - r;
      const df = r0 * (A + 2 * B * t + C * (4 * t ** 3 - 300 * t * t));
      if (df === 0) break;
      t -= f / df;
    }
    return t;
  }
  private adcCode(): { code: number; faultBit: number } {
    if (this.fault === 'open-circuit' || this.fault === 'disconnected') return { code: 0, faultBit: 1 };
    if (this.fault === 'short-circuit') return { code: 0, faultBit: 1 };
    if (this.fault === 'stuck-at-zero') return { code: 0, faultBit: 0 };
    if (this.fault === 'stuck-at-max' || this.fault === 'saturated') return { code: 0x7fff, faultBit: 0 };
    const r = Max31865Model.rtdResistance(clamp(this.temperatureC, -200, 850), this.r0);
    const code = clamp(Math.round((r * 32768) / this.rref), 0, 0x7fff);
    const outOfRange = this.temperatureC > 850 || this.temperatureC < -242;
    return { code, faultBit: outOfRange ? 1 : 0 };
  }
  private faultRegister(): number {
    if (this.fault === 'open-circuit' || this.fault === 'disconnected') return 0x01;
    if (this.fault === 'short-circuit') return 0x02;
    if (this.temperatureC > 850) return 0x0c; // over/under voltage + overtemp
    if (this.temperatureC < -242) return 0x08;
    return 0x00;
  }
  private regValue(addr: number): number {
    const { code, faultBit } = this.adcCode();
    // One-shot mode clears the mode bit after a conversion (datasheet 5.2.1).
    switch (addr) {
      case 0x00: {
        const cfg = this.regs[0x00] | 0x80; // VBIAS on during conversion
        return cfg;
      }
      case 0x01: return (code >> 8) & 0x7f;
      case 0x02: return ((code & 0xff) & 0xfe) | faultBit;
      case 0x03: return (this.regs[0x03] & 0xff) | 0x00;
      case 0x07: return this.faultRegister();
      default: return this.regs[addr] ?? 0;
    }
  }
  select(): void {
    this.framePos = 0;
  }
  deselect(): void {
    this.framePos = 0;
  }
  exchange(mosi: number): number | null {
    const b = mosi & 0xff;
    if (this.framePos === 0) {
      this.framePos = 1;
      this.reading = (b & 0x80) !== 0;
      this.addr = b & 0x7f;
      return 0xff;
    }
    if (this.reading) {
      const out = this.regValue(this.addr);
      this.addr = (this.addr + 1) & 0x07;
      return out;
    }
    // Write: config register
    if (this.addr === 0x00) {
      this.regs[0x00] = b;
      if (b & 0x02) this.regs[0x07] = 0; // clear fault status
    } else if (this.addr >= 0x03 && this.addr <= 0x06) {
      this.regs[this.addr] = b;
    }
    this.addr = (this.addr + 1) & 0x07;
    return 0xff;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// MCP3008: 8-channel 10-bit SPI ADC
// ─────────────────────────────────────────────────────────────────────────────

export class Mcp3008Model implements SpiByteDevice {
  fault: FaultMode = 'none';
  private channels = new Array<number>(8).fill(0); // voltages, 0..Vref
  vref = 3.3;
  private byteIndex = 0;
  private channel = 0;
  private singleEnded = true;
  private code = 0;

  constructor() {
    this.setChannelVoltage(0, 0);
  }
  setVref(v: number): void {
    this.vref = v;
  }
  setChannelVoltage(channel: number, volts: number): void {
    this.channels[channel & 7] = volts;
  }
  setChannelCode(channel: number, code: number): void {
    this.channels[channel & 7] = (clamp(Math.round(code), 0, 1023) / 1023) * this.vref;
  }
  setFault(mode: FaultMode): void {
    this.fault = mode;
  }
  select(): void {
    this.byteIndex = 0;
    this.code = 0;
  }
  deselect(): void {
    this.byteIndex = 0;
  }
  exchange(mosi: number): number | null {
    const b = mosi & 0xff;
    if (this.byteIndex === 0) {
      // Byte 0: start bit (any 1 bit); the chip ignores the rest.
      this.byteIndex = 1;
      return 0x00;
    }
    if (this.byteIndex === 1) {
      // Byte 1: SGL/DIFF at bit 7, channel in bits 6..4.
      this.singleEnded = (b & 0x80) !== 0;
      this.channel = (b >> 4) & 0x07;
      this.code = this.sample();
      this.byteIndex = 2;
      return 0x00;
    }
    if (this.byteIndex === 2) {
      this.byteIndex = 3;
      return (this.code >> 8) & 0x03;
    }
    this.byteIndex = 0;
    return this.code & 0xff;
  }
  private sample(): number {
    if (this.fault === 'stuck-at-zero' || this.fault === 'disconnected') return 0;
    if (this.fault === 'stuck-at-max' || this.fault === 'saturated') return 1023;
    if (!this.singleEnded) {
      const pos = this.channels[this.channel & 7];
      const neg = this.channels[(this.channel + 1) & 7];
      return clamp(Math.round(((pos - neg) / this.vref) * 1023), 0, 1023);
    }
    return clamp(Math.round((this.channels[this.channel & 7] / this.vref) * 1023), 0, 1023);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// MFRC522 (RC522) RFID front end — register map + VersionReg identity
// ─────────────────────────────────────────────────────────────────────────────

export class Rc522Model implements SpiByteDevice {
  fault: FaultMode = 'none';
  private regs = new Uint8Array(64);
  private addr = 0;
  private reading = false;
  private framePos = 0;
  /** UID of the virtual tag presented to the antenna (empty = no tag). */
  private tagUid: number[] | null = null;

  constructor() {
    this.reset();
  }
  reset(): void {
    this.regs.fill(0);
    this.regs[0x37] = 0x92; // VersionReg: MFRC522 v2.0
    this.regs[0x02] = 0x80; // CommandReg: idle
    this.regs[0x21] = 0x40; // CRCResultRegH reset
    this.tagUid = null;
  }
  presentTag(uid: number[] | null): void {
    this.tagUid = uid ? uid.map((b) => b & 0xff) : null;
  }
  setFault(mode: FaultMode): void {
    this.fault = mode;
  }
  select(): void {
    this.framePos = 0;
  }
  deselect(): void {
    this.framePos = 0;
  }
  exchange(mosi: number): number | null {
    const b = mosi & 0xff;
    if (this.framePos === 0) {
      this.addr = (b >> 1) & 0x3f;
      this.reading = (b & 0x80) !== 0;
      this.framePos = 1;
      return 0xff;
    }
    this.framePos = 0;
    if (this.reading) {
      if (this.fault === 'nack' || this.fault === 'disconnected') return 0xff;
      if (this.addr === 0x37) return 0x92;
      return this.regs[this.addr];
    }
    if (this.fault === 'nack' || this.fault === 'disconnected') return 0xff;
    if (this.addr === 0x01) {
      // CommandReg: unknown commands set the command-complete interrupt
      this.regs[0x05] |= 0x20;
      if (this.tagUid && b === 0x0c) {
        // Transceive: place the UID in the FIFO for the reader
        this.regs[0x09] = this.tagUid.length;
        for (let i = 0; i < this.tagUid.length; i++) this.regs[0x09 + ((i + 1) % 64)] = this.tagUid[i];
      }
    } else if (this.addr !== 0x37) {
      this.regs[this.addr] = b;
    }
    return 0xff;
  }
}
