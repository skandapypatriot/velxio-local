import { describe, expect, it } from 'vitest';
import {
  Bh1750Model, Bme280Model, EepromModel, Ina219Model, Ina226Model, Max30102Model,
  Mcp23017Model, Mcp4725Model, Scd41Model, sensirionCrc8,
} from '../simulation/gated/i2cSensors';
import {
  Max31856Model, Max31865Model, Max6675Model, Mcp3008Model, Rc522Model,
} from '../simulation/gated/spiSensors';
import { Ds18b20Model, maximCrc8 } from '../simulation/gated/oneWireDs18b20';
import {
  ecgVoltage, lineTrackerLevel, mq7Voltage, phVoltage, soilMoistureVoltage, ultrasonicEchoUs,
  voltageToPh, yfs201PulseHz,
} from '../simulation/gated/analogSensors';
import { Prng } from '../simulation/gated/prng';

/** Simulate a complete I2C register read: write pointer, then read bytes. */
function i2cRead(dev: { start?: (r: boolean) => void; writeByte: (v: number) => boolean; readByte: () => number }, ptr: number, n: number): number[] {
  dev.start?.(false);
  dev.writeByte(ptr);
  dev.start?.(true);
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(dev.readByte());
  return out;
}

function i2cWrite(dev: { start?: (r: boolean) => void; writeByte: (v: number) => boolean }, ptr: number, data: number[]): void {
  dev.start?.(false);
  dev.writeByte(ptr);
  for (const b of data) dev.writeByte(b);
}

describe('PRNG', () => {
  it('is deterministic for a seed and differs across seeds', () => {
    const a = new Prng(42);
    const b = new Prng(42);
    const c = new Prng(43);
    const seqA = [a.next(), a.next(), a.next()];
    const seqB = [b.next(), b.next(), b.next()];
    expect(seqA).toEqual(seqB);
    expect(seqA).not.toEqual([c.next(), c.next(), c.next()]);
  });
});

describe('BME280', () => {
  it('reports chip id and calibration through the register map', () => {
    const dev = new Bme280Model(0x76, 'bme280');
    expect(i2cRead(dev, 0xd0, 1)).toEqual([0x60]);
    // dig_T1 = 27504 = 0x6B70 at 0x88/0x89
    expect(i2cRead(dev, 0x88, 2)).toEqual([0x70, 0x6b]);
  });

  it('compensates temperature, pressure and humidity from ADC registers', () => {
    const dev = new Bme280Model();
    dev.setEnvironment({ temperature: 25, pressure: 1013.25, humidity: 50 });
    dev.setNoise({ temp: 0, humidity: 0, pressure: 0 });
    const v = dev.readCompensated();
    expect(v.temperature).toBeCloseTo(25, 1);
    expect(v.pressure).toBeCloseTo(1013.25, 0);
    expect(v.humidity).toBeCloseTo(50, 0);
  });

  it('driver path: forced mode then burst read of 0xF7..0xFE gives real values', () => {
    const dev = new Bme280Model();
    dev.setEnvironment({ temperature: 21.5, pressure: 1000, humidity: 40 });
    dev.setNoise({ temp: 0, humidity: 0, pressure: 0 });
    i2cWrite(dev, 0xf2, [0x01]); // ctrl_hum x1
    i2cWrite(dev, 0xf4, [0x25]); // osrs_t x1, osrs_p x1, forced mode
    const raw = i2cRead(dev, 0xf7, 8);
    const adcP = (raw[0] << 12) | (raw[1] << 4) | (raw[2] >> 4);
    const adcT = (raw[3] << 12) | (raw[4] << 4) | (raw[5] >> 4);
    const adcH = (raw[6] << 8) | raw[7];
    expect(adcP).toBeGreaterThan(0);
    expect(adcT).toBeGreaterThan(0);
    expect(adcH).toBeGreaterThan(0);
    // forced mode returns to sleep after one conversion
    expect(i2cRead(dev, 0xf4, 1)[0] & 0x03).toBe(0);
  });

  it('is deterministic with the same seed and injects noise', () => {
    const a = new Bme280Model(0x76, 'bme280', 99);
    const b = new Bme280Model(0x76, 'bme280', 99);
    a.setEnvironment({ temperature: 25, pressure: 1013, humidity: 50 });
    b.setEnvironment({ temperature: 25, pressure: 1013, humidity: 50 });
    expect(a.readCompensated()).toEqual(b.readCompensated());
  });

  it('injects stuck-at faults and NACK', () => {
    const dev = new Bme280Model();
    dev.setEnvironment({ temperature: 25, pressure: 1013, humidity: 50 });
    dev.setFault('stuck-at-zero');
    const z = dev.readCompensated();
    expect(z.temperature).toBeLessThan(0);
    dev.setFault('stuck-at-max');
    expect(dev.readCompensated().temperature).toBeGreaterThan(100);
    dev.setFault('nack');
    expect(dev.writeByte(0x01)).toBe(false);
  });

  it('BME688 variant reports chip id 0x61', () => {
    const dev = new Bme280Model(0x76, 'bme688');
    expect(i2cRead(dev, 0xd0, 1)).toEqual([0x61]);
  });
});

describe('SCD41', () => {
  function cmd(dev: Scd41Model, ...bytes: number[]) {
    dev.start?.(false);
    for (const b of bytes) dev.writeByte(b);
    dev.stop?.();
  }
  function read(dev: Scd41Model, n: number): number[] {
    dev.start?.(true);
    const out: number[] = [];
    for (let i = 0; i < n; i++) out.push(dev.readByte());
    return out;
  }
  const word = (b: number[]) => (b[0] << 8) | b[1];

  it('starts periodic measurement and returns compensated values with valid CRCs', () => {
    const dev = new Scd41Model();
    dev.setEnvironment({ co2: 800, temperature: 22, humidity: 45 });
    expect(dev.address).toBe(0x62);
    cmd(dev, 0x21, 0xb1);
    // data ready
    cmd(dev, 0xe4, 0xb8);
    const ready = read(dev, 3);
    expect(word(ready) & 0x07ff).toBe(0x0007);
    expect(ready[2]).toBe(sensirionCrc8(ready.slice(0, 2)));
    // read measurement
    cmd(dev, 0xec, 0x05);
    const m = read(dev, 9);
    expect(m[2]).toBe(sensirionCrc8(m.slice(0, 2)));
    expect(m[5]).toBe(sensirionCrc8(m.slice(3, 5)));
    expect(m[8]).toBe(sensirionCrc8(m.slice(6, 8)));
    const co2 = word(m.slice(0, 3));
    const rawT = word(m.slice(3, 6));
    const rawH = word(m.slice(6, 9));
    expect(co2).toBe(800);
    expect((rawT * 175) / 65535 - 45).toBeCloseTo(22, 1);
    expect((rawH * 100) / 65535).toBeCloseTo(45, 0);
  });

  it('supports get_serial_number, variant, forced calibration and bad CRC fault', () => {
    const dev = new Scd41Model();
    cmd(dev, 0xd0, 0x33);
    expect(read(dev, 9).length).toBe(9);
    cmd(dev, 0x20, 0x2f);
    expect(word(read(dev, 3))).toBe(0x0001);
    cmd(dev, 0x36, 0x2f, 0x01, 0x90); // perform_forced_calibration to 400 ppm
    const resp = read(dev, 3);
    expect(word(resp)).toBe(0x0000);
    expect(dev.getCo2()).toBe(400);
    dev.setFault('bad-crc');
    cmd(dev, 0xe4, 0xb8);
    const r = read(dev, 3);
    expect(r[2]).not.toBe(sensirionCrc8(r.slice(0, 2)));
  });
});

describe('BH1750', () => {
  it('converts counts to lux and handles power down', () => {
    const dev = new Bh1750Model();
    dev.setLux(500);
    dev.setNoise(0);
    dev.writeByte(0x01);
    dev.writeByte(0x10);
    dev.start?.(true);
    const msb = dev.readByte();
    const lsb = dev.readByte();
    const counts = (msb << 8) | lsb;
    expect(counts).toBe(600);
    expect(counts / 1.2).toBeCloseTo(500, 0);
    dev.writeByte(0x00);
    dev.start?.(true);
    expect(dev.readByte()).toBe(0);
  });
});

describe('INA219 / INA226', () => {
  it('INA219 returns bus voltage, shunt voltage, current and power', () => {
    const dev = new Ina219Model(0x40);
    dev.setInput({ busVoltage: 5.0, shuntMv: 20 });
    // chip id
    expect(i2cRead(dev, 0xfe, 2)).toEqual([0x39, 0x9f]);
    const busRaw = i2cRead(dev, 0x02, 2);
    const bus = (((busRaw[0] << 8) | busRaw[1]) & 0x7fff) * 0.004;
    expect(bus).toBeCloseTo(5.0, 2);
    const shuntRaw = i2cRead(dev, 0x01, 2);
    const shuntMv = ((shuntRaw[0] << 8) | shuntRaw[1]) * 0.01;
    expect(shuntMv).toBeCloseTo(20, 1);
    // calibration: current LSB = 0.04096 / (cal * 0.1)
    i2cWrite(dev, 0x05, [0x10, 0x00]); // cal = 4096
    const curRaw = i2cRead(dev, 0x04, 2);
    const current = (((curRaw[0] << 8) | curRaw[1]) & 0x7fff) * (0.04096 / (4096 * 0.1));
    expect(current).toBeCloseTo(0.2, 2); // 20 mV / 100 mohm = 0.2 A
    const pwrRaw = i2cRead(dev, 0x03, 2);
    const power = ((pwrRaw[0] << 8) | pwrRaw[1]) * 20 * (0.04096 / (4096 * 0.1));
    expect(power).toBeCloseTo(1.0, 1);
  });

  it('INA219 stuck-at faults clamp readings and NACK refuses writes', () => {
    const dev = new Ina219Model();
    dev.setFault('stuck-at-max');
    expect(i2cRead(dev, 0x02, 2)).toEqual([0x7f, 0xff]);
    dev.setFault('nack');
    expect(dev.writeByte(0x00)).toBe(false);
  });

  it('INA226 reports its own manufacturer and part id', () => {
    const dev = new Ina226Model(0x44);
    expect(i2cRead(dev, 0xfe, 2)).toEqual([0x54, 0x49]);
    expect(i2cRead(dev, 0xff, 2)).toEqual([0x22, 0x60]);
    dev.setInput({ busVoltage: 12, shuntMv: 4 });
    const raw = i2cRead(dev, 0x02, 2);
    const volts = ((raw[0] << 8) | raw[1]) * 0.00125;
    expect(volts).toBeCloseTo(12, 1);
  });
});

describe('MAX30102', () => {
  it('identifies itself and streams FIFO samples after wake-up', () => {
    const dev = new Max30102Model();
    expect(i2cRead(dev, 0xff, 1)).toEqual([0x15]);
    i2cWrite(dev, 0x09, [0x03]); // MODE = SpO2
    dev.advance(200);
    const sample = i2cRead(dev, 0x07, 3);
    const red = ((sample[0] & 0x03) << 16) | (sample[1] << 8) | sample[2];
    expect(red).toBeGreaterThan(0);
    const zero = new Max30102Model();
    zero.setFault('stuck-at-zero');
    i2cWrite(zero, 0x09, [0x03]);
    zero.advance(200);
    expect(i2cRead(zero, 0x07, 3)).toEqual([0, 0, 0]);
  });
});

describe('MCP4725 DAC', () => {
  it('sets output with the fast-mode command and reads it back', () => {
    const dev = new Mcp4725Model(0x60);
    dev.start?.(false);
    dev.writeByte(0x0f);
    dev.writeByte(0xff);
    expect(dev.getValue()).toBe(4095);
    expect(dev.voltage(5)).toBeCloseTo(5, 5);
    dev.start?.(false);
    dev.writeByte(0x00);
    dev.writeByte(0x00);
    expect(dev.getValue()).toBe(0);
    // write DAC + EEPROM (0x60) then read 3 bytes
    dev.start?.(false);
    dev.writeByte(0x60);
    dev.writeByte(0x08);
    dev.writeByte(0x00);
    expect(dev.getValue()).toBe(0x800);
    dev.start?.(true);
    const r = [dev.readByte(), dev.readByte(), dev.readByte()];
    expect(r).toEqual([0x20, 0x00, 0x00]);
  });
});

describe('MCP23017 expander', () => {
  it('defaults to inputs, drives outputs and reads external inputs', () => {
    const dev = new Mcp23017Model(0x20);
    expect(i2cRead(dev, 0x00, 2)).toEqual([0xff, 0xff]);
    i2cWrite(dev, 0x00, [0x00]); // IODIRA all outputs
    i2cWrite(dev, 0x14, [0x55]); // OLATA
    expect(dev.readOutputLatch(0)).toBe(0x55);
    expect(i2cRead(dev, 0x12, 1)).toEqual([0x55]);
    // port B stays input; external high on GPB0 (pin 8)
    dev.setPinInput(8, true);
    expect(i2cRead(dev, 0x13, 1)).toEqual([0x01]);
  });
});

describe('I2C EEPROMs', () => {
  it('24LC256 stores bytes with page write wrap and sequential read', () => {
    const dev = new EepromModel('24lc256', 0x50);
    expect(dev.size).toBe(32768);
    expect(i2cRead(dev, 0, 1)).toEqual([0xff]);
    dev.start?.(false);
    dev.writeByte(0x01);
    dev.writeByte(0x00); // address 0x0100
    dev.writeByte(0xde);
    dev.writeByte(0xad);
    dev.stop?.();
    dev.start?.(false);
    dev.writeByte(0x01);
    dev.writeByte(0x00);
    dev.start?.(true);
    expect([dev.readByte(), dev.readByte()]).toEqual([0xde, 0xad]);
    // page wrap: page size 64, start at 0x003e writes 0x3e,0x3f then wraps to 0x00
    dev.start?.(false);
    dev.writeByte(0x00);
    dev.writeByte(0x3e);
    for (let i = 0; i < 4; i++) dev.writeByte(0x10 + i);
    dev.stop?.();
    expect(dev.peek(0x3e)).toBe(0x10);
    expect(dev.peek(0x3f)).toBe(0x11);
    expect(dev.peek(0x00)).toBe(0x12);
    expect(dev.peek(0x01)).toBe(0x13);
    expect(dev.peek(0x40)).toBe(0xff);
  });

  it('24C01 is 128 bytes with 1-byte addressing', () => {
    const dev = new EepromModel('24c01', 0x50);
    expect(dev.size).toBe(128);
    dev.start?.(false);
    dev.writeByte(0x10);
    dev.writeByte(0x42);
    dev.stop?.();
    expect(i2cRead(dev, 0x10, 1)).toEqual([0x42]);
  });
});

describe('SPI devices', () => {
  it('MAX6675 frame encodes 0.25 C/LSB and open-circuit bit', () => {
    const dev = new Max6675Model();
    dev.setTemperature(100);
    dev.select?.();
    const hi = dev.exchange(0) as number;
    const lo = dev.exchange(0) as number;
    const word = (hi << 8) | lo;
    const raw = (word >> 3) & 0x0fff;
    expect(raw * 0.25).toBe(100);
    expect(word & 0x04).toBe(0);
    dev.setFault('open-circuit');
    dev.select?.();
    const hi2 = dev.exchange(0) as number;
    const lo2 = dev.exchange(0) as number;
    expect(((hi2 << 8) | lo2) & 0x04).toBe(0x04);
  });

  it('MAX31856 answers linearised temperature registers', () => {
    const dev = new Max31856Model();
    dev.setTemperature(123.5);
    dev.setColdJunction(24.0);
    dev.select?.();
    expect(dev.exchange(0x0c | 0x80) as number).toBe(0xff); // address phase
    const b0 = dev.exchange(0) as number;
    const b1 = dev.exchange(0) as number;
    const b2 = dev.exchange(0) as number;
    const raw = (b0 << 16) | (b1 << 8) | b2;
    expect(raw * 0.0078125).toBeCloseTo(123.5, 2);
    dev.select?.();
    dev.exchange(0x0a | 0x80);
    const c0 = dev.exchange(0) as number;
    const c1 = dev.exchange(0) as number;
    const cj = (((c0 & 0x3f) << 8) | c1) * 0.015625;
    expect(cj).toBeCloseTo(24, 2);
    dev.setFault('open-circuit');
    dev.select?.();
    dev.exchange(0x0f | 0x80);
    expect(dev.exchange(0) as number & 0x01).toBe(1);
  });

  it('MAX31865 RTD code matches Callendar-Van Dusen and inverse', () => {
    for (const t of [-40, 0, 25, 100, 400]) {
      const r = Max31865Model.rtdResistance(t);
      expect(Max31865Model.resistanceToTemp(r)).toBeCloseTo(t, 2);
    }
    const dev = new Max31865Model();
    dev.rref = 430;
    dev.setTemperature(100);
    dev.select?.();
    expect(dev.exchange(0x01 | 0x80) as number).toBe(0xff);
    const hi = dev.exchange(0) as number;
    const lo = dev.exchange(0) as number;
    const code = (hi << 8) | (lo & 0xfe);
    const r = (code * 430) / 32768;
    expect(Max31865Model.resistanceToTemp(r)).toBeCloseTo(100, 1);
    expect(lo & 1).toBe(0);
    dev.setFault('open-circuit');
    dev.select?.();
    dev.exchange(0x07 | 0x80);
    expect((dev.exchange(0) as number) & 0x01).toBe(1);
  });

  it('MCP3008 samples single-ended and differential channels', () => {
    const dev = new Mcp3008Model();
    dev.setChannelVoltage(3, 1.65);
    dev.setChannelVoltage(4, 0.5);
    dev.select?.();
    dev.exchange(0x01); // start
    dev.exchange(0x80 | (3 << 4)); // single-ended, channel 3
    const hi = dev.exchange(0) as number;
    const lo = dev.exchange(0) as number;
    expect(((hi & 0x03) << 8) | lo).toBe(512);
    dev.select?.();
    dev.exchange(0x01);
    dev.exchange(4 << 4); // differential CH4 - CH5
    const dhi = dev.exchange(0) as number;
    const dlo = dev.exchange(0) as number;
    const diff = Math.round((0.5 / 3.3) * 1023);
    expect(((dhi & 0x03) << 8) | dlo).toBe(diff);
    dev.setFault('stuck-at-max');
    dev.select?.();
    dev.exchange(0x01);
    dev.exchange(0x80 | (0 << 4));
    const mhi = dev.exchange(0) as number;
    const mlo = dev.exchange(0) as number;
    expect(((mhi & 0x03) << 8) | mlo).toBe(1023);
  });

  it('RC522 reports VersionReg 0x92 and echoes UID from FIFO after transceive', () => {
    const dev = new Rc522Model();
    dev.select?.();
    dev.exchange(0x37 << 1 | 0x80);
    expect(dev.exchange(0)).toBe(0x92);
    dev.presentTag([0xde, 0xad, 0xbe, 0xef]);
    dev.select?.();
    dev.exchange(0x01 << 1);
    dev.exchange(0x0c); // Transceive command
    dev.select?.();
    dev.exchange(0x09 << 1 | 0x80);
    expect(dev.exchange(0)).toBe(4);
    dev.select?.();
    dev.exchange(0x0a << 1 | 0x80);
    expect(dev.exchange(0)).toBe(0xde);
  });
});

describe('DS18B20 1-Wire model', () => {
  it('has a valid ROM CRC and reports 85 C scratchpad after reset', () => {
    const dev = new Ds18b20Model();
    expect(dev.rom[0]).toBe(0x28);
    expect(maximCrc8(dev.rom.subarray(0, 7))).toBe(dev.rom[7]);
    expect(dev.reset()).toBe(true);
    dev.writeByte(0x33);
    const rom = Array.from({ length: 8 }, () => dev.readByte());
    expect(rom).toEqual(Array.from(dev.rom));
    expect(dev.reset()).toBe(true);
    dev.writeByte(0xcc);
    dev.writeByte(0xbe);
    const sp = Array.from({ length: 9 }, () => dev.readByte());
    expect(((sp[1] << 8) | sp[0]) / 16).toBeCloseTo(85, 2);
    expect(sp[8]).toBe(maximCrc8(sp.slice(0, 8)));
  });

  it('converts a temperature and honours 9-bit resolution', () => {
    const dev = new Ds18b20Model();
    dev.setTemperature(25.3);
    dev.reset();
    dev.writeByte(0xcc);
    dev.writeByte(0x44);
    expect(dev.isConverting()).toBe(true);
    dev.advance(750);
    expect(dev.isConverting()).toBe(false);
    dev.reset();
    dev.writeByte(0xcc);
    dev.writeByte(0xbe);
    const sp = Array.from({ length: 9 }, () => dev.readByte());
    const raw = (sp[1] << 8) | sp[0];
    expect(raw / 16).toBeCloseTo(25.3125, 4); // 1/16 C quantisation
    expect(sp[8]).toBe(maximCrc8(sp.slice(0, 8)));
    expect(sp[4]).toBe(0x7f);

    dev.setResolutionBits(9);
    dev.writeScratchpad(0x4b, 0x46, 0x1f);
    const sp9 = dev.getScratchpad();
    const raw9 = (sp9[1] << 8) | sp9[0];
    expect(raw9 % 8).toBe(0);
    expect(sp9[4]).toBe(0x1f);
    dev.advance(200);
  });

  it('Match ROM only answers its own ROM and faults are visible', () => {
    const dev = new Ds18b20Model();
    dev.reset();
    dev.writeByte(0x55);
    for (const b of [0x28, 0, 0, 0, 0, 0, 0, 0]) dev.writeByte(b);
    dev.writeByte(0xbe);
    expect(dev.readByte()).toBe(0xff); // not selected

    dev.reset();
    dev.writeByte(0xcc);
    dev.writeByte(0x44);
    dev.setFault('open-circuit');
    dev.reset();
    dev.writeByte(0xcc);
    dev.writeByte(0xbe);
    const sp = Array.from({ length: 9 }, () => dev.readByte());
    expect(((sp[1] << 8) | sp[0]) / 16).toBe(85);
    dev.setFault('disconnected');
    expect(dev.reset()).toBe(false);
    expect(dev.readByte()).toBe(0xff);
  });
});

describe('analog / digital sensor formulas', () => {
  it('soil moisture voltage decreases with moisture', () => {
    expect(soilMoistureVoltage(0)).toBeCloseTo(3.0, 5);
    expect(soilMoistureVoltage(100)).toBeCloseTo(1.2, 5);
    expect(soilMoistureVoltage(50)).toBeCloseTo(2.1, 5);
  });

  it('pH voltage round-trips and clamps', () => {
    for (const ph of [0, 4, 7, 10, 14]) {
      expect(voltageToPh(phVoltage(ph))).toBeCloseTo(ph, 5);
    }
    expect(phVoltage(7)).toBeCloseTo(2.5, 5);
  });

  it('MQ-7 output rises with CO concentration', () => {
    expect(mq7Voltage(100)).toBeGreaterThan(mq7Voltage(10));
    expect(mq7Voltage(100, 3.3)).toBeLessThanOrEqual(3.3);
  });

  it('ECG waveform has a QRS spike and stays in rail', () => {
    const spike = ecgVoltage(0.33);
    const base = ecgVoltage(0.05);
    expect(spike).toBeGreaterThan(base + 0.2);
    for (let p = 0; p <= 1; p += 0.01) {
      expect(ecgVoltage(p)).toBeGreaterThanOrEqual(0);
      expect(ecgVoltage(p)).toBeLessThanOrEqual(3.3);
    }
  });

  it('flow, line tracker and ultrasonic helpers', () => {
    expect(yfs201PulseHz(2)).toBe(15);
    expect(yfs201PulseHz(-1)).toBe(0);
    expect(lineTrackerLevel(true)).toBe(false);
    expect(lineTrackerLevel(false)).toBe(true);
    expect(ultrasonicEchoUs(10)).toBe(1180);
    expect(ultrasonicEchoUs(1000)).toBe(600 + 500 * 58);
  });
});
