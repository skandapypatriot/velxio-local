/**
 * Registers simulation logic for every gated (Pro) part in the unlocked build.
 * Parts attach to the shared bus fabric (I2C / SPI / 1-Wire) or inject analog
 * voltages through setAdcVoltage, exactly like the OSS parts do.
 */
import { PartSimulationRegistry, type AnySimulator } from '../parts/PartSimulationRegistry';
import { attachI2cPart, parseI2cAddress } from '../parts/i2cPart';
import { attachSpiDevice } from '../buses';
import type { SpiDevice } from '../buses/types';
import type { I2CDevice } from '../I2CBusManager';
import { registerSensorUpdate, unregisterSensorUpdate } from '../SensorUpdateRegistry';
import { analogRailVolts, emitPropertyChange, setAdcVoltage } from '../parts/partUtils';
import type { OneWireByteMaster } from '../oneWireHost';
import {
  Bh1750Model, Bme280Model, EepromModel, Ina219Model, Ina226Model, Max30102Model,
  Mcp23017Model, Mcp4725Model, Scd41Model, type ByteDevice,
} from './i2cSensors';
import {
  Max31856Model, Max31865Model, Max6675Model, Mcp3008Model, Rc522Model, type SpiByteDevice,
} from './spiSensors';
import { Ds18b20Model } from './oneWireDs18b20';
import {
  ecgVoltage, lineTrackerLevel, mq7Voltage, phVoltage, soilMoistureVoltage, ultrasonicEchoUs, yfs201PulseHz,
} from './analogSensors';
import { clamp } from './prng';
import { ONLINE_ONLY_COMPONENT_ADS } from '../../lib/onlineOnlyBoards';

const elAny = (element: HTMLElement) => element as unknown as Record<string, any>;

function propNumber(el: Record<string, any>, names: string[], fallback: number): number {
  for (const n of names) {
    const v = el[n];
    if (v !== undefined && v !== null && v !== '' && Number.isFinite(parseFloat(String(v)))) return parseFloat(String(v));
  }
  return fallback;
}

function registerI2cPart(
  ids: string[],
  make: (el: Record<string, any>, componentId: string) => { device: I2CDevice; address?: string },
  onUpdate?: (device: ByteDevice, values: Record<string, unknown>) => void,
  worker?: (el: Record<string, any>, device: ByteDevice) => { type: string; props?: Record<string, unknown> } | undefined,
): void {
  for (const id of ids) {
    PartSimulationRegistry.register(id, {
      attachEvents: (element, simulator, _getPin, componentId) => {
        const el = elAny(element);
        const { device } = make(el, componentId);
        const pins = (device as unknown as { pins?: { scl: string; sda: string } }).pins ?? { scl: 'SCL', sda: 'SDA' };
        // QEMU boards (ESP32) answer from the worker's own copy of the part;
        // in-browser engines decline the record and use this tab model.
        const remote = worker?.(el, device as unknown as ByteDevice);
        const handle = attachI2cPart({
          simulator: simulator as unknown,
          componentId,
          device,
          pins,
          ...(remote ? { worker: remote } : {}),
        });
        (el as Record<string, unknown>).__gatedModel = device;
        registerSensorUpdate(componentId, (values) => {
          onUpdate?.(device as unknown as ByteDevice, values);
          handle.updateWorker(values);
        });
        return () => {
          handle.dispose();
          unregisterSensorUpdate(componentId);
          delete (el as Record<string, unknown>).__gatedModel;
        };
      },
    });
  }
}

/** SPI part: attaches a byte-level model to the SPI fabric. */
function registerSpiPart(
  ids: string[],
  model: () => SpiByteDevice,
  pins: { sck: string; mosi?: string; miso?: string; cs?: string },
  dataOut?: 'miso' | 'mosi',
  telemetry?: (el: Record<string, any>) => void,
): void {
  for (const id of ids) {
    PartSimulationRegistry.register(id, {
      attachEvents: (element, _simulator, _getPin, componentId) => {
        const el = elAny(element);
        const dev = model();
        (el as Record<string, unknown>).__gatedModel = dev;
        const spi: SpiDevice = {
          select: () => dev.select?.(),
          deselect: () => dev.deselect?.(),
          transfer: (mosi: number) => dev.exchange(mosi & 0xff),
        };
        const handle = attachSpiDevice(
          {
            owner: componentId || id,
            componentId: componentId || id,
            pins,
            ...(dataOut ? { dataOut } : {}),
            csWhenFloating: 'deselected',
          },
          spi,
        );
        telemetry?.(el);
        return () => {
          handle.dispose();
          delete (el as Record<string, unknown>).__gatedModel;
        };
      },
    });
  }
}

// ── I2C sensors ──────────────────────────────────────────────────────────────

registerI2cPart(['pro-bme280', 'bme280-reg'], (el) => {
  const addr = parseI2cAddress(el.i2cAddress ?? el.address, 0x76) === 0x77 ? 0x77 : 0x76;
  const dev = new Bme280Model(addr, 'bme280');
  dev.setEnvironment({
    temperature: propNumber(el, ['temperature'], 25),
    pressure: propNumber(el, ['pressure'], 1013.25),
    humidity: propNumber(el, ['humidity'], 50),
  });
  return { device: dev };
}, (dev, values) => {
  if (dev instanceof Bme280Model) {
    const env: Record<string, number> = {};
    if ('temperature' in values) env.temperature = Number(values.temperature);
    if ('pressure' in values) env.pressure = Number(values.pressure);
    if ('humidity' in values) env.humidity = Number(values.humidity);
    dev.setEnvironment(env);
  }
}, (el) => ({
  type: 'bme280',
  props: {
    temperature: propNumber(el, ['temperature'], 25),
    pressure: propNumber(el, ['pressure'], 1013.25),
    humidity: propNumber(el, ['humidity'], 50),
  },
}));

registerI2cPart(['pro-bme688', 'pro-bme680', 'bme688'], (el) => {
  const addr = parseI2cAddress(el.i2cAddress ?? el.address, 0x76) === 0x77 ? 0x77 : 0x76;
  const dev = new Bme280Model(addr, 'bme688');
  dev.setEnvironment({
    temperature: propNumber(el, ['temperature'], 25),
    pressure: propNumber(el, ['pressure'], 1013.25),
    humidity: propNumber(el, ['humidity'], 50),
    gasResistance: propNumber(el, ['gasResistance'], 50000),
  });
  return { device: dev };
}, (dev, values) => {
  if (dev instanceof Bme280Model) {
    const env: Record<string, number> = {};
    if ('temperature' in values) env.temperature = Number(values.temperature);
    if ('pressure' in values) env.pressure = Number(values.pressure);
    if ('humidity' in values) env.humidity = Number(values.humidity);
    if ('gasResistance' in values) env.gasResistance = Number(values.gasResistance);
    dev.setEnvironment(env);
  }
});

registerI2cPart(['pro-scd41', 'scd41'], (el) => {
  const dev = new Scd41Model();
  dev.setEnvironment({
    co2: propNumber(el, ['co2'], 420),
    temperature: propNumber(el, ['temperature'], 25),
    humidity: propNumber(el, ['humidity'], 50),
    pressure: propNumber(el, ['pressure'], 1013),
  });
  return { device: dev };
}, (dev, values) => {
  if (dev instanceof Scd41Model) dev.setEnvironment(values as Record<string, number>);
});

registerI2cPart(['pro-bh1750', 'bh1750'], (el) => {
  const addr = parseI2cAddress(el.i2cAddress ?? el.address, 0x23) === 0x5c ? 0x5c : 0x23;
  const dev = new Bh1750Model(addr);
  dev.setLux(propNumber(el, ['lux'], 100));
  return { device: dev };
}, (dev, values) => {
  if (dev instanceof Bh1750Model && 'lux' in values) dev.setLux(Number(values.lux));
});

registerI2cPart(['pro-ina219', 'ina219'], (el) => {
  const dev = new Ina219Model(parseI2cAddress(el.i2cAddress ?? el.address, 0x40));
  dev.setInput({ busVoltage: propNumber(el, ['busVoltage'], 5), shuntMv: propNumber(el, ['shuntMv'], 10) });
  return { device: dev };
}, (dev, values) => {
  if (dev instanceof Ina219Model && ('busVoltage' in values || 'shuntMv' in values)) {
    dev.setInput({ busVoltage: Number(values.busVoltage ?? 5), shuntMv: Number(values.shuntMv ?? 10) });
  }
});

registerI2cPart(['pro-ina226', 'ina226'], (el) => {
  const dev = new Ina226Model(parseI2cAddress(el.i2cAddress ?? el.address, 0x44));
  dev.setInput({ busVoltage: propNumber(el, ['busVoltage'], 5), shuntMv: propNumber(el, ['shuntMv'], 10) });
  return { device: dev };
}, (dev, values) => {
  if (dev instanceof Ina219Model && ('busVoltage' in values || 'shuntMv' in values)) {
    dev.setInput({ busVoltage: Number(values.busVoltage ?? 5), shuntMv: Number(values.shuntMv ?? 10) });
  }
});

registerI2cPart(['pro-max30102', 'max30102'], (el) => {
  const dev = new Max30102Model();
  dev.setVitals({ bpm: propNumber(el, ['bpm'], 72), spo2: propNumber(el, ['spo2'], 98) });
  return { device: dev };
}, (dev, values) => {
  if (dev instanceof Max30102Model && ('bpm' in values || 'spo2' in values)) {
    dev.setVitals({ bpm: Number(values.bpm ?? 72), spo2: Number(values.spo2 ?? 98) });
  }
});

registerI2cPart(['pro-mcp4725', 'mcp4725'], (el) => {
  const dev = new Mcp4725Model(parseI2cAddress(el.i2cAddress ?? el.address, 0x60));
  dev.setValue(propNumber(el, ['value', 'dacValue'], 0));
  return { device: dev };
}, (dev, values) => {
  if (dev instanceof Mcp4725Model && ('value' in values || 'dacValue' in values)) {
    dev.setValue(Number(values.value ?? values.dacValue ?? 0));
  }
});

registerI2cPart(['pro-mcp23017', 'mcp23017'], (el) => {
  const dev = new Mcp23017Model(parseI2cAddress(el.i2cAddress ?? el.address, 0x20));
  return { device: dev };
});

registerI2cPart(['pro-24lc256', '24lc256'], () => ({ device: new EepromModel('24lc256', 0x50) }));
registerI2cPart(['pro-24c01', '24c01'], () => ({ device: new EepromModel('24c01', 0x50) }));

// ── SPI sensors ──────────────────────────────────────────────────────────────

registerSpiPart(['pro-max6675', 'max6675'], () => {
  const m = new Max6675Model();
  m.setTemperature(25);
  return m;
}, { sck: 'SCK', mosi: 'SO', miso: 'SO', cs: 'CS' }, 'miso');

registerSpiPart(['pro-max31856', 'max31856'], () => new Max31856Model(), {
  sck: 'SCK', mosi: 'SDI', miso: 'SDO', cs: 'CS',
}, 'miso');

registerSpiPart(['pro-max31865', 'max31865'], () => new Max31865Model(), {
  sck: 'CLK', mosi: 'SDI', miso: 'SDO', cs: 'CS',
}, 'miso');

registerSpiPart(['pro-mcp3008', 'mcp3008'], () => new Mcp3008Model(), {
  sck: 'CLK', mosi: 'DIN', miso: 'DOUT', cs: 'CS',
}, 'miso');

registerSpiPart(['pro-rc522', 'rc522'], () => new Rc522Model(), {
  sck: 'SCK', mosi: 'MOSI', miso: 'MISO', cs: 'SDA',
}, 'miso');

// ── 1-Wire DS18B20 ───────────────────────────────────────────────────────────

/** Adapts the byte-level DS18B20 model to the board's OneWireByteMaster. */
export function ds18b20ByteMaster(model: Ds18b20Model): OneWireByteMaster {
  const romHex = Array.from(model.rom).map((b) => b.toString(16).padStart(2, '0')).join('');
  const master: OneWireByteMaster = {
    reset: () => model.reset(),
    writeByte: (v) => model.writeByte(v),
    readByte: () => model.readByte(),
    readBlock: (n) => Array.from({ length: n }, () => model.readByte()),
    writeBlock: (bytes) => bytes.forEach((b) => model.writeByte(b)),
    touchBit: (bit) => {
      if (bit) model.writeByte(0xff);
      return bit;
    },
    readBit: () => 1,
    writeBit: () => {},
    triplet: (direction) => [0, 1, direction],
    roms: () => [romHex],
  };
  return master;
}

PartSimulationRegistry.register('pro-ds18b20', {
  attachEvents: (element, simulator, getArduinoPin, componentId) => {
    const el = elAny(element);
    const model = new Ds18b20Model();
    model.setTemperature(propNumber(el, ['temperature'], 25));
    (el as Record<string, unknown>).__gatedModel = model;
    const pin = getArduinoPin('DQ');
    const shim = simulator as unknown as {
      attachOneWireMaster?: (pin: number, m: OneWireByteMaster) => void;
      detachOneWireMaster?: (pin: number) => void;
    };
    if (pin !== null && pin >= 0 && typeof shim.attachOneWireMaster === 'function') {
      shim.attachOneWireMaster(pin, ds18b20ByteMaster(model));
    }
    registerSensorUpdate(componentId, (values) => {
      if ('temperature' in values) {
        model.setTemperature(Number(values.temperature));
        el.temperature = values.temperature;
        emitPropertyChange(componentId, 'temperature', values.temperature);
      }
    });
    return () => {
      if (pin !== null && pin >= 0) shim.detachOneWireMaster?.(pin);
      unregisterSensorUpdate(componentId);
      delete (el as Record<string, unknown>).__gatedModel;
    };
  },
});

// ── Analog / digital behavioural parts ──────────────────────────────────────

function attachAnalogPart(
  id: string,
  pinName: string,
  compute: (el: Record<string, any>, vcc: number, simulator: AnySimulator) => number,
  update: (el: Record<string, any>, values: Record<string, unknown>, vcc: number) => number | null,
): void {
  PartSimulationRegistry.register(id, {
    attachEvents: (element, simulator, getArduinoPin, componentId) => {
      const el = elAny(element);
      const vcc = analogRailVolts(simulator);
      const pin = getArduinoPin(pinName);
      if (pin !== null && pin >= 0) setAdcVoltage(simulator, pin, compute(el, vcc, simulator));
      registerSensorUpdate(componentId, (values) => {
        const v = update(el, values, vcc);
        if (v !== null && pin !== null && pin >= 0) setAdcVoltage(simulator, pin, v);
      });
      return () => unregisterSensorUpdate(componentId);
    },
  });
}

attachAnalogPart(
  'pro-ph-4502c',
  'PO',
  (el, vcc) => phVoltage(propNumber(el, ['ph'], 7), vcc),
  (el, values, vcc) => {
    if ('ph' in values) {
      el.ph = values.ph;
      emitPropertyChange('pro-ph-4502c', 'ph', values.ph);
      return phVoltage(Number(values.ph), vcc);
    }
    return null;
  },
);

attachAnalogPart(
  'dfr-ph-industrial',
  'PO',
  (el, vcc) => phVoltage(propNumber(el, ['ph'], 7), vcc),
  (el, values, vcc) => {
    if ('ph' in values) {
      el.ph = values.ph;
      return phVoltage(Number(values.ph), vcc);
    }
    return null;
  },
);

attachAnalogPart(
  'dfr-soil-moisture',
  'AOUT',
  (el, vcc) => soilMoistureVoltage(propNumber(el, ['moisture'], 40), vcc),
  (el, values, vcc) => {
    if ('moisture' in values) {
      el.moisture = values.moisture;
      return soilMoistureVoltage(Number(values.moisture), vcc);
    }
    return null;
  },
);

attachAnalogPart(
  'dfr-mq7-co',
  'AOUT',
  (el, vcc) => mq7Voltage(propNumber(el, ['coPpm', 'ppm'], 20), vcc),
  (el, values, vcc) => {
    if ('coPpm' in values || 'ppm' in values) {
      const ppm = Number(values.coPpm ?? values.ppm);
      el.coPpm = ppm;
      return mq7Voltage(ppm, vcc);
    }
    return null;
  },
);

attachAnalogPart(
  'dfr-ecg-ad8232',
  'OUTPUT',
  (el, vcc) => ecgVoltage(propNumber(el, ['phase'], 0), vcc),
  (_el, values, vcc) => ('phase' in values ? ecgVoltage(Number(values.phase), vcc) : null),
);

// Line tracker: two digital outputs (D1..Dn) driven from a "black" mask.
PartSimulationRegistry.register('dfr-line-tracker', {
  attachEvents: (element, simulator, getArduinoPin, componentId) => {
    const el = elAny(element);
    const pins = [1, 2, 3, 4].map((n) => getArduinoPin(`D${n}`)).filter((p): p is number => p !== null && p >= 0);
    const drive = (mask: number) => {
      pins.forEach((pin, i) => simulator.setPinState(pin, lineTrackerLevel((mask & (1 << i)) !== 0)));
    };
    drive(propNumber(el, ['blackMask'], 0));
    registerSensorUpdate(componentId, (values) => {
      if ('blackMask' in values) drive(Number(values.blackMask));
    });
    return () => unregisterSensorUpdate(componentId);
  },
});

// YF-S201 / YF-S402C flow sensor: pulse frequency = 7.5 Hz per L/min.
for (const [id, lpmProp] of [['pro-yf-s201', 'flow'], ['pro-yf-s402c', 'flow']] as const) {
  PartSimulationRegistry.register(id, {
    attachEvents: (element, simulator, getArduinoPin, componentId) => {
      const el = elAny(element);
      const pin = getArduinoPin('SIG') ?? getArduinoPin('D0') ?? getArduinoPin('OUT');
      let timer: ReturnType<typeof setInterval> | null = null;
      let level = false;
      let lpm = propNumber(el, [lpmProp], 0);
      const reschedule = () => {
        if (timer) clearInterval(timer);
        timer = null;
        const hz = yfs201PulseHz(lpm);
        if (hz <= 0 || pin === null || pin < 0) return;
        const periodMs = clamp(500 / hz, 1, 10000);
        timer = setInterval(() => {
          level = !level;
          simulator.setPinState(pin, level);
        }, periodMs);
      };
      reschedule();
      registerSensorUpdate(componentId, (values) => {
        if (lpmProp in values) {
          lpm = Number(values[lpmProp]);
          reschedule();
        }
      });
      return () => {
        if (timer) clearInterval(timer);
        unregisterSensorUpdate(componentId);
      };
    },
  });
}

// Ultrasonic rangefinders: TRIG pulse -> ECHO pulse of 58 us/cm.
for (const id of ['dfr-urm09-trig', 'dfr-urm37']) {
  PartSimulationRegistry.register(id, {
    attachEvents: (element, simulator, getArduinoPin, componentId) => {
      const el = elAny(element);
      const trig = getArduinoPin('TRIG') ?? getArduinoPin('TRIGGER');
      const echo = getArduinoPin('ECHO') ?? getArduinoPin('DIST');
      const pinManager = (simulator as unknown as { pinManager?: { onPinChange: (p: number, cb: (p: number, s: boolean) => void) => () => void } }).pinManager;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const unsub = trig !== null && pinManager
        ? pinManager.onPinChange(trig, (_p, high) => {
            if (!high || echo === null || echo < 0) return;
            const us = ultrasonicEchoUs(propNumber(el, ['distanceCm', 'distance'], 100));
            simulator.setPinState(echo, true);
            timer = setTimeout(() => { simulator.setPinState(echo, false); }, us / 1000);
          })
        : null;
      registerSensorUpdate(componentId, (values) => {
        if ('distanceCm' in values) el.distanceCm = values.distanceCm;
      });
      return () => {
        unsub?.();
        if (timer) clearTimeout(timer);
        unregisterSensorUpdate(componentId);
      };
    },
  });
}

// Generic fallback for other gated parts (displays, audio, sensors without a
// register model yet): publish declared properties so the controls work.
export const GATED_FALLBACK_IDS: readonly string[] = [
  'pro-st7735', 'pro-st7789', 'pro-ili9341-touch', 'pro-ili9488', 'pro-oled-128x32', 'pro-oled-72x40',
  'pro-max7219', 'pro-tm1637-display', 'pro-pcm5102a', 'pro-nrf24l01', 'pro-sim800l',
  'dfr-c4001-mmwave', 'dfr-huskylens', 'dfr-df2301q-voice', 'grove-gesture-pag7660',
  'm5stack-chain-8x8', 'm5stack-chain-mono-8x8', 'seeed-round-display', 'respeaker-lite',
];

for (const id of GATED_FALLBACK_IDS) {
  if (PartSimulationRegistry.get(id)) continue;
  PartSimulationRegistry.register(id, {
    attachEvents: (_element, _simulator, _getPin, componentId) => {
      registerSensorUpdate(componentId, () => {});
      return () => unregisterSensorUpdate(componentId);
    },
  });
}

for (const ad of ONLINE_ONLY_COMPONENT_ADS) {
  if (PartSimulationRegistry.get(ad.id)) continue;
  PartSimulationRegistry.register(ad.id, {
    attachEvents: (_element, _simulator, _getPin, componentId) => {
      registerSensorUpdate(componentId, () => {});
      return () => unregisterSensorUpdate(componentId);
    },
  });
}

/** Entry point called once from the local overlay. */
export function registerGatedParts(): void {
  // Registrations happen at module import; this is a named hook for the overlay.
}
