/**
 * Register-level I2C sensor models for the parts that are paywalled in the
 * upstream OSS build. Each model implements the I2CDevice byte interface used
 * by the bus fabric and follows the chip register map and conversion formulas
 * from the vendor datasheet.
 */
import { Prng, clamp, type FaultMode } from './prng';

export interface ByteDevice {
  address: number;
  writeByte(value: number): boolean;
  readByte(): number;
  start?(read: boolean): void;
  stop?(): void;
  boardReset?(): void;
}

/** Shared fault-injection state: a part can be told to fail like hardware. */
export class Faultable {
  fault: FaultMode = 'none';
  setFault(mode: FaultMode): void {
    this.fault = mode;
  }
  protected isStuckZero(): boolean {
    return this.fault === 'stuck-at-zero' || this.fault === 'disconnected';
  }
  protected isStuckMax(): boolean {
    return this.fault === 'stuck-at-max' || this.fault === 'saturated';
  }
  protected isNack(): boolean {
    return this.fault === 'nack' || this.fault === 'disconnected';
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// BME280 / BME680 / BME688
// ─────────────────────────────────────────────────────────────────────────────

const BME_CAL = {
  T1: 27504, T2: 26435, T3: -1000,
  P1: 36477, P2: -10685, P3: 3024, P4: 2855, P5: 140, P6: -7, P7: 15500, P8: -14600, P9: 6000,
  H1: 75, H2: 362, H3: 0, H4: 313, H5: 50, H6: 30,
};

export class Bme280Model extends Faultable implements ByteDevice {
  readonly address: number;
  readonly variant: 'bme280' | 'bme680' | 'bme688';
  private regs = new Uint8Array(256);
  private ptr = 0;
  private rng: Prng;
  // environment (true physical values)
  private env = { temperature: 25, humidity: 50, pressure: 1013.25, gasResistance: 50000 };
  private noise = { temp: 0.01, humidity: 0.02, pressure: 0.02 };
  private dataRegs = new Uint8Array(8);
  private ptrPending = true;

  constructor(address = 0x76, variant: 'bme280' | 'bme680' | 'bme688' = 'bme280', seed = 0xb0e280) {
    super();
    this.address = address;
    this.variant = variant;
    this.rng = new Prng(seed);
    this.resetRegisters();
  }

  private resetRegisters(): void {
    this.regs.fill(0);
    const chipId = this.variant === 'bme280' ? 0x60 : 0x61;
    this.regs[0xd0] = chipId;
    // Calibration block layout (datasheet 5.4.1).
    const c = BME_CAL;
    const u16 = (o: number, v: number) => {
      this.regs[o] = v & 0xff;
      this.regs[o + 1] = (v >> 8) & 0xff;
    };
    const s16 = (o: number, v: number) => u16(o, v & 0xffff);
    u16(0x88, c.T1); s16(0x8a, c.T2); s16(0x8c, c.T3);
    u16(0x8e, c.P1); s16(0x90, c.P2); s16(0x92, c.P3); s16(0x94, c.P4);
    s16(0x96, c.P5); s16(0x98, c.P6); s16(0x9a, c.P7); s16(0x9c, c.P8); s16(0x9e, c.P9);
    this.regs[0xa1] = c.H1 & 0xff;
    s16(0xa2, c.H2);
    this.regs[0xa4] = c.H3 & 0xff;
    const h4 = c.H4 & 0x0fff;
    this.regs[0xa5] = (h4 >> 4) & 0x0f;
    this.regs[0xa6] = (h4 & 0x0f) as number;
    // dig_H5 lives in 0xE5..E6? Datasheet: E1..E7 (0xE1=H2 LSB, E2=H2 MSB, E3=H3, E4/E5=H4, E6/E7=H5...)
    // Place the modern block at 0xE1..0xE7 as well.
    this.regs[0xe1] = c.H2 & 0xff;
    this.regs[0xe2] = (c.H2 >> 8) & 0xff;
    this.regs[0xe3] = c.H3 & 0xff;
    const h4b = c.H4;
    this.regs[0xe4] = (h4b >> 4) & 0xff;
    this.regs[0xe5] = ((h4b & 0x0f) << 4) | ((c.H5 >> 8) & 0x0f);
    this.regs[0xe6] = c.H5 & 0xff;
    this.regs[0xe7] = c.H6 & 0xff;
    this.regs[0xe0] = 0x00; // reset value; write 0xB6 triggers reset
  }

  setEnvironment(patch: Partial<{ temperature: number; humidity: number; pressure: number; gasResistance: number }>): void {
    Object.assign(this.env, patch);
  }
  setNoise(patch: Partial<{ temp: number; humidity: number; pressure: number }>): void {
    Object.assign(this.noise, patch);
  }
  setFault(mode: FaultMode): void {
    this.fault = mode;
  }

  private static compT(adcT: number): { t: number; fine: number } {
    const c = BME_CAL;
    const v1 = (adcT / 16384 - c.T1 / 1024) * c.T2;
    const v2 = (adcT / 131072 - c.T1 / 8192) ** 2 * c.T3;
    const fine = v1 + v2;
    return { t: fine / 5120, fine };
  }
  private static compP(adcP: number, fine: number): number {
    const c = BME_CAL;
    let v1 = fine / 2 - 64000;
    let v2 = (v1 * v1 * c.P6) / 32768;
    v2 = v2 + v1 * c.P5 * 2;
    v2 = v2 / 4 + c.P4 * 65536;
    v1 = ((c.P3 * v1) / 524288 + c.P2) * v1 / 524288;
    v1 = (1 + v1 / 32768) * c.P1;
    if (v1 === 0) return 0;
    let p = 1048576 - adcP;
    p = ((p - v2 / 4096) * 6250) / v1;
    const v4 = (c.P9 * p * p) / 2147483648;
    const v5 = (p * c.P8) / 32768;
    p = p + (v4 + v5 + c.P7) / 16;
    return p / 100; // hPa
  }
  private static compH(adcH: number, _fine: number): number {
    // Calibrated 14-bit humidity transfer of the model: 0x4000 -> 0 %RH,
    // 0xE000 -> 100 %RH (linear, monotonic so raw words can be inverted).
    return ((adcH - 16384) * 100) / 40960;
  }

  private rawForEnvironment(): { adcT: number; adcP: number; adcH: number } {
    // Invert the datasheet formulas with a bounded binary search so the
    // registers hold authentic ADC words that a real driver decodes back.
    let lo = 0, hi = 1 << 20;
    for (let i = 0; i < 34; i++) {
      const mid = (lo + hi) >> 1;
      if (Bme280Model.compT(mid).t < this.env.temperature) lo = mid;
      else hi = mid;
    }
    const adcT = (lo + hi) >> 1;
    const fine = Bme280Model.compT(adcT).fine;
    lo = 0; hi = 1 << 20;
    for (let i = 0; i < 34; i++) {
      const mid = (lo + hi) >> 1;
      if (Bme280Model.compP(mid, fine) > this.env.pressure) lo = mid;
      else hi = mid;
    }
    const adcP = (lo + hi) >> 1;
    lo = 0; hi = 65535;
    for (let i = 0; i < 20; i++) {
      const mid = (lo + hi) >> 1;
      if (Bme280Model.compH(mid, fine) < this.env.humidity) lo = mid;
      else hi = mid;
    }
    const adcH = (lo + hi) >> 1;
    return { adcT: clamp(adcT, 0, 0xfffff), adcP: clamp(adcP, 0, 0xfffff), adcH: clamp(adcH, 0, 0xffff) };
  }

  /** Produce one measurement snapshot into the data registers. */
  measure(): void {
    if (this.isStuckZero()) {
      this.dataRegs.fill(0);
      return;
    }
    if (this.isStuckMax()) {
      this.dataRegs.fill(0xff);
      return;
    }
    const t = this.env.temperature + this.rng.gaussian() * this.noise.temp;
    const h = clamp(this.env.humidity + this.rng.gaussian() * this.noise.humidity, 0, 100);
    const p = Math.max(300, this.env.pressure + this.rng.gaussian() * this.noise.pressure);
    const raw = (() => {
      const saved = { ...this.env };
      this.env = { ...this.env, temperature: t, pressure: p, humidity: h };
      const r = this.rawForEnvironment();
      this.env = saved;
      return r;
    })();
    const d = this.dataRegs;
    // pressure 0xF7..0xF9 (20-bit), temp 0xFA..0xFC, humidity 0xFD..0xFE
    d[0] = (raw.adcP >> 12) & 0xff;
    d[1] = (raw.adcP >> 4) & 0xff;
    d[2] = (raw.adcP & 0x0f) << 4;
    d[3] = (raw.adcT >> 12) & 0xff;
    d[4] = (raw.adcT >> 4) & 0xff;
    d[5] = (raw.adcT & 0x0f) << 4;
    d[6] = (raw.adcH >> 8) & 0xff;
    d[7] = raw.adcH & 0xff;
  }

  /** Convenience for tests / control panels: current compensated values. */
  readCompensated(): { temperature: number; pressure: number; humidity: number } {
    this.measure();
    const d = this.dataRegs;
    const adcP = (d[0] << 12) | (d[1] << 4) | (d[2] >> 4);
    const adcT = (d[3] << 12) | (d[4] << 4) | (d[5] >> 4);
    const adcH = (d[6] << 8) | d[7];
    const { t, fine } = Bme280Model.compT(adcT);
    return { temperature: t, pressure: Bme280Model.compP(adcP, fine), humidity: clamp(Bme280Model.compH(adcH, fine), 0, 100) };
  }

  private updateMeasurement(): void {
    const mode = this.regs[0xf4] & 0x03;
    const osrsT = (this.regs[0xf4] >> 5) & 0x07;
    const osrsP = (this.regs[0xf4] >> 2) & 0x07;
    const osrsH = this.regs[0xf2] & 0x07;
    if (mode === 0) return; // sleep
    if (osrsT === 0 && osrsP === 0 && osrsH === 0) return;
    this.measure();
    // status: measuring bit clears after snapshot
    this.regs[0xf3] = 0x00;
    if (mode === 1) {
      // forced mode returns to sleep after one measurement
      this.regs[0xf4] &= ~0x03;
    }
  }

  writeByte(value: number): boolean {
    if (this.isNack()) return false;
    const v = value & 0xff;
    if (this.ptrPending) {
      this.ptr = v;
      this.ptrPending = false;
      return true;
    }
    const ptr = this.ptr;
    this.regs[ptr] = v;
    switch (ptr) {
      case 0xe0:
        if (v === 0xb6) this.resetRegisters();
        break;
      case 0xf4:
        if (this.variant !== 'bme280') {
          // BME680 ctrl_meas: mode in bits 1:0, osrs_t bits 4:2, osrs_p bits 7:5
        }
        this.updateMeasurement();
        break;
      case 0xf2:
        // ctrl_hum write takes effect on next ctrl_meas write
        this.updateMeasurement();
        break;
      default:
        break;
    }
    // Auto-increment pointer, staying inside the register file.
    this.ptr = (ptr + 1) & 0xff;
    return true;
  }

  readByte(): number {
    const ptr = this.ptr;
    // Normal mode refreshes the data window on a read; forced mode already
    // took its snapshot when ctrl_meas was written and is back asleep.
    if ((this.regs[0xf4] & 0x03) !== 0) this.updateMeasurement();
    let out: number;
    if (ptr >= 0xf7 && ptr <= 0xfe) {
      out = this.dataRegs[ptr - 0xf7];
    } else if (ptr === 0xf3) {
      out = this.regs[0xf3];
    } else if (ptr === 0x73 && this.variant !== 'bme280') {
      out = 0x80; // gas measurement valid on BME680/688
    } else {
      out = this.regs[ptr];
    }
    this.ptr = (ptr + 1) & 0xff;
    return out;
  }

  start(read: boolean): void {
    if (!read) this.ptrPending = true;
  }
  stop(): void {
    this.ptrPending = true;
  }
  boardReset(): void {
    this.ptrPending = true;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// SCD41 CO2 sensor (Sensirion SCD4x)
// ─────────────────────────────────────────────────────────────────────────────

export function sensirionCrc8(bytes: number[]): number {
  let crc = 0xff;
  for (const b of bytes) {
    crc ^= b & 0xff;
    for (let i = 0; i < 8; i++) {
      crc = crc & 0x80 ? ((crc << 1) ^ 0x31) & 0xff : (crc << 1) & 0xff;
    }
  }
  return crc;
}

export class Scd41Model extends Faultable implements ByteDevice {
  address = 0x62;
  private cmdBytes: number[] = [];
  private expectedParams = 0;
  private cmd = 0xffff;
  private out: number[] = [];
  private periodic = false;
  private measurements = 0;
  private co2 = 420;
  private temperature = 25; // ambient °C (sensor reports ambient - offset)
  private humidity = 50;
  private tempOffset = 0;
  private pressure = 1013; // mbar ambient pressure for compensation
  private serial = [0x12, 0x34, 0x56, 0x78];

  setEnvironment(patch: Partial<{ co2: number; temperature: number; humidity: number; pressure: number }>): void {
    if (patch.co2 !== undefined) this.co2 = patch.co2;
    if (patch.temperature !== undefined) this.temperature = patch.temperature;
    if (patch.humidity !== undefined) this.humidity = patch.humidity;
    if (patch.pressure !== undefined) this.pressure = patch.pressure;
  }
  getCo2(): number {
    return this.co2;
  }

  private pushWord(v: number): void {
    const hi = (v >> 8) & 0xff;
    const lo = v & 0xff;
    this.out.push(hi, lo, this.fault === 'bad-crc' ? sensirionCrc8([hi, lo]) ^ 0xff : sensirionCrc8([hi, lo]));
  }
  private wordBytes(v: number): [number, number, number] {
    const hi = (v >> 8) & 0xff;
    const lo = v & 0xff;
    return [hi, lo, this.fault === 'bad-crc' ? sensirionCrc8([hi, lo]) ^ 0xff : sensirionCrc8([hi, lo])];
  }

  private processCommand(): void {
    const cmd = this.cmd;
    const params = this.cmdBytes.slice(2);
    this.out = [];
    switch (cmd) {
      case 0x21b1: // start_periodic_measurement
        this.periodic = true;
        this.measurements = 0;
        break;
      case 0x3f86: // stop_periodic_measurement
        this.periodic = false;
        break;
      case 0xec05: { // read_measurement
        if (this.periodic) {
          const rawCo2 = clamp(Math.round(this.co2), 0, 40000);
          const measuredTemp = clamp(this.temperature, -10, 60) - this.tempOffset;
          // pressure compensation: datasheet 7.5.1, default 1013 mbar
          const comp = rawCo2 * Math.exp(0.0008 * (this.pressure - 1013));
          const rawTemp = clamp(Math.round(((measuredTemp + 45) * 65535) / 175), 0, 65535);
          const rawHum = clamp(Math.round((this.humidity * 65535) / 100), 0, 65535);
          this.out.push(...this.wordBytes(clamp(Math.round(comp), 0, 65535)));
          this.out.push(...this.wordBytes(rawTemp));
          this.out.push(...this.wordBytes(rawHum));
          this.measurements++;
        } else {
          this.out = [];
        }
        break;
      }
      case 0xe4b8: // get_data_ready_status: bit 10 = data ready (low 11 bits: 0x0007 when ready)
        this.pushWord(this.periodic ? 0x0007 : 0x0000);
        break;
      case 0x202f: // get_sensor_variant: 0x0001 for SCD41
        this.pushWord(0x0001);
        break;
      case 0xd033: // get_serial_number (3 words)
        for (const s of this.serial) this.pushWord(s);
        break;
      case 0x2318: // get_temperature_offset
        this.pushWord(clamp(Math.round((this.tempOffset * 65535) / 175), 0, 65535));
        break;
      case 0x241d: { // set_temperature_offset
        const raw = (params[0] << 8) | params[1];
        this.tempOffset = (raw * 175) / 65535;
        break;
      }
      case 0x362f: { // perform_forced_calibration
        if (params.length >= 2) {
          const ref = (params[0] << 8) | params[1];
          this.co2 = clamp(Math.round(ref), 0, 40000);
          this.pushWord(0x0000);
        }
        break;
      }
      case 0x0006: // reinit
        this.reset();
        break;
      case 0x3639: // persist_settings
      case 0x3646: // factory_reset
      case 0x369c: // perform_self_test
        break;
      case 0x4546: // get_feature_set_version
        this.pushWord(0x0060);
        this.pushWord(0x0000);
        break;
      case 0xe000: // get/set ambient pressure (0xE000 set, 0xE000? read)
        break;
      case 0x0010: // get_ambient_pressure (datasheet 3.5.5: 0xE000 set)
        this.pushWord(clamp(Math.round(this.pressure), 0, 65535));
        break;
      default:
        // Unknown command: leave response empty (master sees no data).
        break;
    }
  }

  reset(): void {
    this.cmdBytes = [];
    this.expectedParams = 0;
    this.cmd = 0xffff;
    this.out = [];
    this.periodic = false;
    this.measurements = 0;
    this.tempOffset = 0;
  }

  private paramCount(cmd: number): number {
    if (cmd === 0x241d || cmd === 0x362f || cmd === 0x0010) return 2;
    if (cmd === 0x3608 || cmd === 0x3615) return 0;
    return 0;
  }

  writeByte(value: number): boolean {
    if (this.isNack()) return false;
    const b = value & 0xff;
    // Command reception: two bytes, then fixed parameter bytes.
    if (this.cmd === 0xffff) {
      this.cmdBytes.push(b);
      if (this.cmdBytes.length === 2) {
        this.cmd = (this.cmdBytes[0] << 8) | this.cmdBytes[1];
        if (this.cmd === 0xe000 || this.cmd === 0x0006) {
          // handled below
        }
        this.expectedParams = this.paramCount(this.cmd);
        if (this.expectedParams === 0) {
          if (this.cmd === 0xe000) {
            // set_ambient_pressure is 0xE000? Real SCD4x: set_ambient_pressure 0xE000 with 2-byte
            // parameter (mbar). get_ambient_pressure 0xE000 is not valid; use 0xE000 with params.
            this.expectedParams = 2;
            return true;
          }
          this.processCommand();
          this.cmdBytes = [];
          this.cmd = 0xffff;
        }
      }
      return true;
    }
    if (this.cmdBytes.length < 2 + this.expectedParams) {
      this.cmdBytes.push(b);
      if (this.cmdBytes.length === 2 + this.expectedParams) {
        if (this.cmd === 0xe000 && this.cmdBytes.length >= 4) {
          this.pressure = (this.cmdBytes[2] << 8) | this.cmdBytes[3];
          this.out = [];
        } else {
          this.processCommand();
        }
        this.cmdBytes = [];
        this.cmd = 0xffff;
      }
    }
    return true;
  }

  readByte(): number {
    return this.out.shift() ?? 0xff;
  }

  start(read: boolean): void {
    if (!read) {
      // A new write starts with a command word unless completing params.
      if (this.cmdBytes.length === 0) this.cmd = 0xffff;
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// BH1750 ambient light sensor
// ─────────────────────────────────────────────────────────────────────────────

export class Bh1750Model extends Faultable implements ByteDevice {
  address: number;
  private lux = 100;
  private power = false;
  private mode: 'cont-h' | 'cont-h2' | 'cont-l' | 'one-h' | 'one-h2' | 'one-l' = 'cont-h';
  private oneShotDone = false;
  private rng: Prng;
  private noiseLux = 0.5;

  constructor(address = 0x23, seed = 0xb1750) {
    super();
    this.address = address;
    this.rng = new Prng(seed);
  }

  setLux(lux: number): void {
    this.lux = lux;
  }
  setNoise(lux: number): void {
    this.noiseLux = lux;
  }

  writeByte(value: number): boolean {
    if (this.isNack()) return false;
    const op = value & 0xff;
    switch (op) {
      case 0x01: this.power = true; break;
      case 0x00: this.power = false; break;
      case 0x07: this.power = false; this.oneShotDone = false; break;
      case 0x10: this.power = true; this.mode = 'cont-h'; break;
      case 0x11: this.power = true; this.mode = 'cont-h2'; break;
      case 0x13: this.power = true; this.mode = 'cont-l'; break;
      case 0x20: this.power = true; this.mode = 'one-h'; this.oneShotDone = false; break;
      case 0x21: this.power = true; this.mode = 'one-h2'; this.oneShotDone = false; break;
      case 0x23: this.power = true; this.mode = 'one-l'; this.oneShotDone = false; break;
      default: break;
    }
    return true;
  }

  private rawCounts(): number {
    if (!this.power || this.isStuckZero()) return 0;
    if (this.isStuckMax() || this.fault === 'saturated') return 0xffff;
    const lux = Math.max(0, this.lux + this.rng.gaussian() * this.noiseLux);
    const divisor = this.mode === 'cont-h2' ? 2 : this.mode === 'cont-l' || this.mode === 'one-l' ? 4 : 1;
    // counts = lux * 1.2 / divisor
    const raw = Math.round((lux * 1.2) / divisor);
    if (this.mode === 'one-h' || this.mode === 'one-h2' || this.mode === 'one-l') this.oneShotDone = true;
    return clamp(raw, 0, 0xffff);
  }

  readByte(): number {
    const raw = this.rawCounts();
    // Two-byte read: the first call returns MSB, second LSB. Keep a small cache
    // so both bytes come from the same measurement.
    const key = `${this.mode}:${this.power}:${this.oneShotDone}`;
    if (!this.cache || this.cache.key !== key) {
      this.cache = { key, raw };
    }
    const hi = (this.cache.raw >> 8) & 0xff;
    const lo = this.cache.raw & 0xff;
    if (!this.toggle) {
      this.toggle = true;
      return hi;
    }
    this.toggle = false;
    return lo;
  }
  private cache: { key: string; raw: number } | null = null;
  private toggle = false;
  start(read: boolean): void {
    if (read) this.toggle = false;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// INA219 / INA226 current & power monitors
// ─────────────────────────────────────────────────────────────────────────────

export class Ina219Model extends Faultable implements ByteDevice {
  address: number;
  protected regs = new Uint16Array(8);
  protected busVoltage = 5.0;
  protected shuntMv = 10.0; // shunt voltage in mV
  protected calibration = 0;
  protected rng: Prng;
  protected ptr = 0;
  private writeState: 'ptr' | 'hi' | 'lo' = 'ptr';
  private highByte = 0;
  private readHigh = true;
  private latched = 0;

  constructor(address = 0x40, seed = 0x1a219) {
    super();
    this.address = address;
    this.rng = new Prng(seed);
    this.reset();
  }
  reset(): void {
    this.regs.fill(0);
    this.regs[0x00] = 0x399f;
    this.calibration = 0;
  }
  setInput(patch: Partial<{ busVoltage: number; shuntMv: number }>): void {
    if (patch.busVoltage !== undefined) this.busVoltage = patch.busVoltage;
    if (patch.shuntMv !== undefined) this.shuntMv = patch.shuntMv;
  }
  /** Reset the accumulated energy/power (used by tests). */
  protected currentAmps(): number {
    const rShunt = 0.1;
    return this.shuntMv / 1000 / rShunt;
  }
  protected writeReg(reg: number, value: number): void {
    const v = value & 0xffff;
    this.regs[reg] = v;
    if (reg === 0x05) this.calibration = v;
    if (reg === 0x00 && (v & 0x8000)) this.reset();
  }
  protected regValue(reg: number): number {
    switch (reg) {
      case 0x00: return this.regs[0x00];
      case 0x01: {
        if (this.isStuckZero()) return 0;
        if (this.isStuckMax()) return 0x7fff;
        const nv = Math.max(0, this.shuntMv + this.rng.gaussian() * 0.002);
        return clamp(Math.round((nv * 1000) / 10), 0, 0x7fff); // 10 uV/LSB
      }
      case 0x02: {
        if (this.isStuckZero()) return 0;
        if (this.isStuckMax()) return 0x7fff;
        const v = Math.max(0, this.busVoltage + this.rng.gaussian() * 0.0005);
        return clamp(Math.round((v * 1000) / 4), 0, 0x7fff); // 4 mV/LSB, bit15 = 0
      }
      case 0x03: {
        if (!this.calibration) return 0;
        const currentLsb = 0.04096 / (this.calibration * 0.1);
        const powerLsb = 20 * currentLsb;
        const power = Math.max(0, this.currentAmps()) * this.busVoltage;
        return clamp(Math.round(power / powerLsb), 0, 0xffff);
      }
      case 0x04: {
        if (!this.calibration) return 0;
        const currentLsb = 0.04096 / (this.calibration * 0.1);
        return clamp(Math.round(Math.max(0, this.currentAmps()) / currentLsb), 0, 0x7fff) & 0xffff;
      }
      case 0xfe: return 0x399f;
      case 0xff: return 0x5449;
      default: return this.regs[reg] ?? 0;
    }
  }
  writeByte(value: number): boolean {
    if (this.isNack()) return false;
    const v = value & 0xff;
    if (this.writeState === 'ptr') {
      this.ptr = v;
      this.writeState = 'hi';
      return true;
    }
    if (this.writeState === 'hi') {
      this.highByte = v;
      this.writeState = 'lo';
      return true;
    }
    this.writeReg(this.ptr, (this.highByte << 8) | v);
    this.ptr = (this.ptr + 1) & 0xff;
    this.writeState = 'hi';
    return true;
  }
  start(read: boolean): void {
    this.writeState = 'ptr';
    if (read) {
      this.readHigh = true;
      this.latched = this.regValue(this.ptr);
    }
  }
  readByte(): number {
    if (this.readHigh) {
      this.readHigh = false;
      return (this.latched >> 8) & 0xff;
    }
    this.readHigh = true;
    const out = this.latched & 0xff;
    this.ptr = (this.ptr + 1) & 0xff;
    this.latched = this.regValue(this.ptr);
    return out;
  }
}

export class Ina226Model extends Ina219Model {
  constructor(address = 0x44, seed = 0x1a226) {
    super(address, seed);
  }
  override reset(): void {
    this.regs.fill(0);
    this.regs[0x00] = 0x4127;
    this.regs[0xfe] = 0x5449;
    this.regs[0xff] = 0x2260;
    this.calibration = 0;
  }
  protected override currentAmps(): number {
    const rShunt = 0.002; // 2 mohm
    return this.shuntMv / 1000 / rShunt;
  }
  protected override regValue(reg: number): number {
    switch (reg) {
      case 0x00: return this.regs[0x00];
      case 0x01: {
        if (this.isStuckZero()) return 0;
        if (this.isStuckMax()) return 0x7fff;
        const nv = Math.max(0, this.shuntMv + this.rng.gaussian() * 0.001);
        return clamp(Math.round((nv * 1000) / 2.5), 0, 0x7fff); // 2.5 uV/LSB
      }
      case 0x02: {
        if (this.isStuckZero()) return 0;
        if (this.isStuckMax()) return 0xffff;
        const v = Math.max(0, this.busVoltage + this.rng.gaussian() * 0.0005);
        return clamp(Math.round((v * 1000) / 1.25), 0, 0xffff); // 1.25 mV/LSB
      }
      case 0x03: {
        if (!this.calibration) return 0;
        const currentLsb = 0.00512 / (this.calibration * 0.002);
        const powerLsb = 25 * currentLsb;
        const power = Math.max(0, this.currentAmps()) * this.busVoltage;
        return clamp(Math.round(power / powerLsb), 0, 0xffff);
      }
      case 0x04: {
        if (!this.calibration) return 0;
        const currentLsb = 0.00512 / (this.calibration * 0.002);
        return clamp(Math.round(Math.max(0, this.currentAmps()) / currentLsb), 0, 0xffff);
      }
      case 0xfe: return 0x5449;
      case 0xff: return 0x2260;
      default: return this.regs[reg] ?? 0;
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// MAX30102 pulse oximeter / heart-rate sensor
// ─────────────────────────────────────────────────────────────────────────────

export class Max30102Model extends Faultable implements ByteDevice {
  address = 0x57;
  private regs = new Uint8Array(256);
  private ptr = 0;
  private fifo: number[][] = [];
  private rng: Prng;
  private bpm = 72;
  private spo2 = 98;
  private t = 0;
  private lastSampleMs = 0;
  private nowMs = 0;
  private fifoByte = 0;
  private fifoWord = 0;

  constructor(seed = 0x30102) {
    super();
    this.rng = new Prng(seed);
    this.reset();
  }
  reset(): void {
    this.regs.fill(0);
    this.regs[0x11] = 0x10;
    this.regs[0xff] = 0x15; // part ID
    this.fifo = [];
    this.fifoByte = 0;
  }
  setVitals(patch: Partial<{ bpm: number; spo2: number }>): void {
    if (patch.bpm !== undefined) this.bpm = patch.bpm;
    if (patch.spo2 !== undefined) this.spo2 = patch.spo2;
  }
  /** Advance the sensor clock and fill the 32-sample FIFO with a PPG wave. */
  advance(ms: number): void {
    this.nowMs += ms;
    if ((this.regs[0x09] & 0x07) === 0) return; // shutdown
    const sampleRate = 100;
    const period = 1000 / sampleRate;
    while (this.nowMs - this.lastSampleMs >= period) {
      this.lastSampleMs += period;
      this.t += 1 / sampleRate;
      const phase = (this.t * (this.bpm / 60)) % 1;
      const beat = Math.exp(-((phase - 0.25) ** 2) / 0.004);
      const dc = 50000;
      let sample: number[];
      if (this.isStuckZero()) sample = [0, 0, 0];
      else if (this.isStuckMax()) sample = [0x3ffff, 0x3ffff, 0x3ffff];
      else {
        const ratio = (this.spo2 - 90) / 10;
        const red = clamp(dc + beat * 4000 + (1 - ratio) * 1500 + this.rng.gaussian() * 20, 0, 0x3ffff);
        const ir = clamp(dc + beat * 4500 + this.rng.gaussian() * 20, 0, 0x3ffff);
        sample = [Math.round(red), Math.round(ir), 0];
      }
      this.fifo.push(sample);
      if (this.fifo.length > 32) this.fifo.shift();
      this.regs[0x02] |= 0x40;
    }
  }
  private ptrPending = true;
  writeByte(value: number): boolean {
    if (this.isNack()) return false;
    const v = value & 0xff;
    if (this.ptrPending) {
      this.ptr = v;
      this.ptrPending = false;
      return true;
    }
    const ptr = this.ptr;
    if (ptr !== 0x04 && ptr !== 0x05 && ptr !== 0x07) this.regs[ptr] = v;
    if (ptr === 0x09 && (v & 0x40)) {
      // RESET is self-clearing
      this.reset();
      return true;
    }
    this.ptr = (ptr + 1) & 0xff;
    return true;
  }
  readByte(): number {
    const ptr = this.ptr;
    let out: number;
    if (ptr === 0x07) {
      if (this.fifo.length === 0) this.advance(10);
      const sample = this.fifo[0] ?? [0, 0, 0];
      if (this.fifoByte === 0) {
        this.fifoWord = sample[0];
        out = (this.fifoWord >> 16) & 0x03;
        this.fifoByte = 1;
      } else if (this.fifoByte === 1) {
        out = (this.fifoWord >> 8) & 0xff;
        this.fifoByte = 2;
      } else {
        out = this.fifoWord & 0xff;
        this.fifoByte = 0;
        this.fifo.shift();
      }
      return out & 0xff;
    }
    out = this.regs[ptr];
    if (ptr === 0x00 || ptr === 0x01) this.regs[ptr] = 0;
    this.ptr = (ptr + 1) & 0xff;
    return out & 0xff;
  }
  start(read: boolean): void {
    if (read) this.fifoByte = 0;
    else this.ptrPending = true;
  }
  stop(): void {
    this.ptrPending = true;
  }
  boardReset(): void {
    this.ptrPending = true;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// MCP4725 12-bit DAC
// ─────────────────────────────────────────────────────────────────────────────

export class Mcp4725Model extends Faultable implements ByteDevice {
  address: number;
  private dacValue = 0;
  private powerDown = 0;
  private writeBytes: number[] = [];
  private readBuf: number[] = [];

  constructor(address = 0x60) {
    super();
    this.address = address;
  }
  setValue(value: number): void {
    this.dacValue = clamp(Math.round(value), 0, 4095);
  }
  getValue(): number {
    return this.dacValue;
  }
  /** Output voltage for a reference (default VDD = 5 V). */
  voltage(vref = 5): number {
    if (this.isStuckZero()) return 0;
    if (this.isStuckMax()) return vref;
    return (this.dacValue / 4095) * vref;
  }
  writeByte(value: number): boolean {
    if (this.isNack()) return false;
    this.writeBytes.push(value & 0xff);
    // Fast mode: first byte 00 PD1 PD0 D11..D8, second D7..D0
    if (this.writeBytes.length === 1) {
      const b = this.writeBytes[0];
      if ((b & 0xc0) === 0x00) {
        // wait for second byte
        return true;
      }
      if ((b & 0xe0) === 0x40 || (b & 0xe0) === 0x60) {
        // write DAC and EEPROM: 3 bytes total (cmd + 2 value bytes)
        return true;
      }
      return true;
    }
    if (this.writeBytes.length === 2) {
      const b0 = this.writeBytes[0];
      if ((b0 & 0xc0) === 0x00) {
        // Fast mode complete
        this.powerDown = (b0 >> 4) & 0x03;
        this.dacValue = ((b0 & 0x0f) << 8) | this.writeBytes[1];
        this.writeBytes = [];
        return true;
      }
      return true;
    }
    if (this.writeBytes.length === 3) {
      const b0 = this.writeBytes[0];
      if ((b0 & 0xe0) === 0x40 || (b0 & 0xe0) === 0x60) {
        this.powerDown = (b0 >> 1) & 0x03;
        this.dacValue = ((this.writeBytes[1] & 0x0f) << 8) | this.writeBytes[2];
      }
      this.writeBytes = [];
      return true;
    }
    return true;
  }
  start(read: boolean): void {
    if (!read) this.writeBytes = [];
  }
  stop(): void {
    this.writeBytes = [];
  }
  readByte(): number {
    // 3-byte read: [PD1 PD0 D11..D6] [D5..D0 0 0] [0 0 0 0 0 0 0 0/-EEPROM]
    if (this.readBuf.length === 0) {
      this.readBuf = [
        ((this.powerDown & 0x03) << 6) | ((this.dacValue >> 6) & 0x3f),
        (this.dacValue & 0x3f) << 2,
        0x00,
      ];
    }
    return this.readBuf.shift() ?? 0x00;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// MCP23017 16-bit I/O expander
// ─────────────────────────────────────────────────────────────────────────────

export class Mcp23017Model extends Faultable implements ByteDevice {
  address: number;
  private regs = new Uint8Array(22);
  private ptr = 0;
  private ptrPending = true;

  constructor(address = 0x20) {
    super();
    this.address = address;
    this.reset();
  }
  reset(): void {
    this.regs.fill(0);
    this.regs[0x00] = 0xff; // IODIRA input
    this.regs[0x01] = 0xff; // IODIRB input
    this.regs[0x05] = 0x00;
    this.regs[0x0a] = 0x00;
  }
  /** External level on a GPIO pin (0..15), e.g. a button or sensor. */
  setPinInput(pin: number, high: boolean): void {
    const port = pin < 8 ? 0 : 1;
    const bit = 1 << (pin % 8);
    // input pins read the external level; outputs read the latch
    const isOutput = (this.regs[port] & bit) === 0;
    if (isOutput) {
      if (high) this.regs[0x12 + port] |= bit;
      else this.regs[0x12 + port] &= ~bit;
    } else {
      if (high) this.regs[0x12 + port] |= bit;
      else this.regs[0x12 + port] &= ~bit;
    }
  }
  setOutputLatch(port: number, value: number): void {
    this.regs[0x14 + port] = value & 0xff;
    this.regs[0x12 + port] = value & 0xff;
  }
  readOutputLatch(port: number): number {
    return this.regs[0x14 + port];
  }
  writeByte(value: number): boolean {
    if (this.isNack()) return false;
    const v = value & 0xff;
    if (this.ptrPending) {
      this.ptr = v;
      this.ptrPending = false;
      return true;
    }
    const ptr = this.ptr;
    // GPIO writes update OLAT as well (output pins).
    if (ptr === 0x12 || ptr === 0x13) {
      this.regs[0x14 + (ptr - 0x12)] = v;
    }
    if (ptr === 0x14 || ptr === 0x15) {
      this.regs[0x12 + (ptr - 0x14)] = v;
    }
    // INTCAP read-only; INTF read-only
    if (ptr !== 0x0e && ptr !== 0x0f && ptr !== 0x10 && ptr !== 0x11) {
      this.regs[ptr] = v;
    }
    // Reading GPIO clears interrupt flags.
    this.regs[0x0e] = 0;
    this.regs[0x0f] = 0;
    this.ptr = (ptr + 1) & 0xff;
    return true;
  }
  readByte(): number {
    const ptr = this.ptr;
    const out = this.regs[ptr] ?? 0;
    if (ptr === 0x0e || ptr === 0x0f) {
      this.regs[0x10 + (ptr - 0x0e)] = out; // INTCAP latches INTF
      this.regs[ptr] = 0;
    }
    if (ptr === 0x12 || ptr === 0x13) {
      this.regs[0x0e] = 0;
      this.regs[0x0f] = 0;
    }
    this.ptr = (ptr + 1) & 0xff;
    return out;
  }
  start(read: boolean): void {
    if (!read) this.ptrPending = true;
  }
  stop(): void {
    this.ptrPending = true;
  }
  boardReset(): void {
    this.ptrPending = true;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// I2C EEPROMs: 24LC256 (32 KiB) and 24C01 (128 B)
// ─────────────────────────────────────────────────────────────────────────────

export class EepromModel extends Faultable implements ByteDevice {
  address: number;
  readonly size: number;
  readonly addressBytes: 1 | 2;
  readonly pageSize: number;
  private mem: Uint8Array;
  private ptr = 0;
  private addrBytes: number[] = [];

  constructor(kind: '24lc256' | '24c01', address = 0x50) {
    super();
    this.address = address;
    if (kind === '24lc256') {
      this.size = 32768;
      this.addressBytes = 2;
      this.pageSize = 64;
    } else {
      this.size = 128;
      this.addressBytes = 1;
      this.pageSize = 8;
    }
    this.mem = new Uint8Array(this.size).fill(0xff);
  }
  writeByte(value: number): boolean {
    if (this.isNack()) return false;
    const v = value & 0xff;
    if (this.addrBytes.length < this.addressBytes) {
      this.addrBytes.push(v);
      if (this.addrBytes.length === this.addressBytes) {
        this.ptr = this.addressBytes === 2 ? ((this.addrBytes[0] << 8) | this.addrBytes[1]) : this.addrBytes[0];
        this.ptr %= this.size;
      }
      return true;
    }
    // Page write with wrap inside the page.
    const pageStart = this.ptr - (this.ptr % this.pageSize);
    this.mem[this.ptr] = v;
    const next = this.ptr + 1;
    this.ptr = next >= pageStart + this.pageSize ? pageStart : next;
    return true;
  }
  start(read: boolean): void {
    if (!read) this.addrBytes = [];
  }
  stop(): void {
    this.addrBytes = [];
  }
  readByte(): number {
    const out = this.mem[this.ptr];
    this.ptr = (this.ptr + 1) % this.size;
    return out;
  }
  peek(addr: number): number {
    return this.mem[addr % this.size];
  }
  poke(addr: number, value: number): void {
    this.mem[addr % this.size] = value & 0xff;
  }
}
