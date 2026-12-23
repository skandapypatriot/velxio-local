/**
 * Local catalogue: turns the 91 component ads and 17 board ads of the OSS
 * "online only" shop window into real, registered parts and boards.
 */
import type { ComponentMetadata, ComponentCategory, PropertyDescriptor } from '../types/component-metadata';
import { ONLINE_ONLY_BOARD_ADS, ONLINE_ONLY_COMPONENT_ADS } from './onlineOnlyBoards';
import type { ProBoardDef } from './proBoardRegistry';
import { defineLocalBoardElement, defineLocalPartElement } from '../components/velxio-components/LocalPartElement';

export interface LocalPartSpec {
  pins: string[];
  props?: PropertyDescriptor[];
  keywords?: string[];
  tag?: string;
}

const P = (name: string, type: PropertyDescriptor['type'], defaultValue: unknown, extra: Partial<PropertyDescriptor> = {}): PropertyDescriptor => ({
  name, type, defaultValue, ...extra,
});

const I2C_ADDR = (def = '0x76') => P('i2cAddress', 'string', def, { label: 'I2C address' });

const I2C_PINS = ['VCC', 'GND', 'SDA', 'SCL'];

/** Pin lists and interactive properties for the unlock-build parts. */
export const LOCAL_PART_SPECS: Record<string, LocalPartSpec> = {
  // I2C sensors
  'pro-bme280': { pins: I2C_PINS, props: [I2C_ADDR('0x76'), P('temperature', 'number', 25, { label: 'Temperature (°C)' }), P('pressure', 'number', 1013.25, { label: 'Pressure (hPa)' }), P('humidity', 'number', 50, { label: 'Humidity (%)' })] },
  'pro-bme688': { pins: I2C_PINS, props: [I2C_ADDR('0x76'), P('temperature', 'number', 25), P('pressure', 'number', 1013.25), P('humidity', 'number', 50), P('gasResistance', 'number', 50000, { label: 'Gas resistance (Ω)' })] },
  'pro-scd41': { pins: I2C_PINS, keywords: ['co2', 'scd4x', 'sensirion'], props: [P('co2', 'number', 420, { label: 'CO₂ (ppm)' }), P('temperature', 'number', 25), P('humidity', 'number', 50), P('pressure', 'number', 1013)] },
  'pro-bh1750': { pins: I2C_PINS, props: [I2C_ADDR('0x23'), P('lux', 'number', 100, { label: 'Illuminance (lx)' })] },
  'pro-ina219': { pins: I2C_PINS, keywords: ['current', 'power', 'shunt'], props: [I2C_ADDR('0x40'), P('busVoltage', 'number', 5, { label: 'Bus voltage (V)' }), P('shuntMv', 'number', 10, { label: 'Shunt voltage (mV)' })] },
  'pro-ina226': { pins: I2C_PINS, keywords: ['current', 'power', 'shunt'], props: [I2C_ADDR('0x44'), P('busVoltage', 'number', 5), P('shuntMv', 'number', 10)] },
  'pro-max30102': { pins: I2C_PINS, keywords: ['heart', 'pulse', 'oximeter', 'spo2'], props: [P('bpm', 'number', 72, { label: 'Heart rate (BPM)' }), P('spo2', 'number', 98, { label: 'SpO₂ (%)' })] },
  'pro-mcp4725': { pins: ['VCC', 'GND', 'SDA', 'SCL', 'OUT'], keywords: ['dac', 'analog output'], props: [I2C_ADDR('0x60'), P('value', 'number', 0, { label: 'DAC code (0–4095)' })] },
  'pro-mcp23017': { pins: ['VCC', 'GND', 'SDA', 'SCL', 'RESET', 'INTA', 'INTB', ...Array.from({ length: 16 }, (_, i) => `GP${i < 8 ? 'A' : 'B'}${i % 8}`)], keywords: ['expander', 'gpio', 'io expander'], props: [I2C_ADDR('0x20')] },
  'pro-24lc256': { pins: ['VCC', 'GND', 'SDA', 'SCL', 'WP'], keywords: ['eeprom', 'i2c eeprom', 'memory'], props: [I2C_ADDR('0x50')] },
  'pro-24c01': { pins: ['VCC', 'GND', 'SDA', 'SCL', 'WP'], keywords: ['eeprom', 'i2c eeprom', 'memory'], props: [I2C_ADDR('0x50')] },
  // SPI
  'pro-max6675': { pins: ['VCC', 'GND', 'SCK', 'CS', 'SO'], keywords: ['thermocouple', 'k-type'], props: [P('temperature', 'number', 25, { label: 'Thermocouple (°C)' })] },
  'pro-max31856': { pins: ['VCC', 'GND', 'SCK', 'CS', 'SDI', 'SDO'], keywords: ['thermocouple', 'cold junction'], props: [P('temperature', 'number', 25), P('coldJunction', 'number', 25)] },
  'pro-max31865': { pins: ['VIN', 'GND', 'CLK', 'CS', 'SDI', 'SDO'], keywords: ['rtd', 'pt100', 'temperature'], props: [P('temperature', 'number', 25, { label: 'RTD temperature (°C)' })] },
  'pro-mcp3008': { pins: ['VDD', 'VREF', 'AGND', 'DGND', 'CLK', 'DOUT', 'DIN', 'CS', ...Array.from({ length: 8 }, (_, i) => `CH${i}`)], keywords: ['adc', '8 channel adc', 'spi adc'] },
  'pro-rc522': { pins: ['SDA', 'SCK', 'MOSI', 'MISO', 'IRQ', 'GND', 'RST', '3.3V'], keywords: ['rfid', 'nfc', 'mfrc522', '13.56mhz'], props: [P('tagUid', 'string', '', { label: 'Tag UID (hex, empty = no tag)' })] },
  // 1-Wire
  'pro-ds18b20': { pins: ['GND', 'DQ', 'VDD'], keywords: ['temperature', '1-wire', 'onewire'], props: [P('temperature', 'number', 25, { label: 'Temperature (°C)' })] },
  // Analog / digital sensors
  'pro-ph-4502c': { pins: ['VCC', 'GND', 'PO', 'DO', 'TO'], keywords: ['ph', 'water quality'], props: [P('ph', 'number', 7, { label: 'pH' })] },
  'dfr-ph-industrial': { pins: ['VCC', 'GND', 'PO', 'DO', 'TO'], keywords: ['ph', 'water quality'], props: [P('ph', 'number', 7)] },
  'dfr-soil-moisture': { pins: ['VCC', 'GND', 'AOUT'], keywords: ['soil', 'moisture', 'water'], props: [P('moisture', 'number', 40, { label: 'Soil moisture (%)' })] },
  'dfr-mq7-co': { pins: ['VCC', 'GND', 'AOUT', 'DOUT'], keywords: ['co', 'carbon monoxide', 'gas', 'mq7'], props: [P('coPpm', 'number', 20, { label: 'CO (ppm)' })] },
  'dfr-ecg-ad8232': { pins: ['GND', '3V3', 'OUTPUT', 'LO+', 'LO-', 'SDN'], keywords: ['ecg', 'heart', 'ad8232'], props: [P('phase', 'number', 0, { label: 'Waveform phase (0–1)' }), P('bpm', 'number', 72)] },
  'dfr-line-tracker': { pins: ['VCC', 'GND', 'D1', 'D2', 'D3', 'D4'], keywords: ['line', 'tracker', 'ir'], props: [P('blackMask', 'number', 0, { label: 'Black tape mask (bits)' })] },
  'pro-yf-s201': { pins: ['VCC', 'GND', 'SIG'], keywords: ['flow', 'water flow', 'yf-s201'], props: [P('flow', 'number', 0, { label: 'Flow (L/min)' })] },
  'pro-yf-s402c': { pins: ['VCC', 'GND', 'SIG'], keywords: ['flow', 'water flow'], props: [P('flow', 'number', 0, { label: 'Flow (L/min)' })] },
  'dfr-urm09-trig': { pins: ['VCC', 'GND', 'TRIG', 'ECHO'], keywords: ['ultrasonic', 'distance', 'urm09'], props: [P('distanceCm', 'number', 100, { label: 'Distance (cm)' })] },
  'dfr-urm37': { pins: ['VCC', 'GND', 'TRIG', 'ECHO'], keywords: ['ultrasonic', 'distance', 'urm37'], props: [P('distanceCm', 'number', 100)] },
};

const FALLBACK_PINS_BY_CATEGORY: Record<string, string[]> = {
  sensors: I2C_PINS,
  displays: ['VCC', 'GND', 'SCK', 'MOSI', 'CS', 'DC', 'RST'],
  input: ['VCC', 'GND', 'OUT'],
  output: ['VCC', 'GND', 'IN'],
  communication: ['VCC', 'GND', 'TX', 'RX'],
  motors: ['VCC', 'GND', 'IN1', 'IN2'],
  connectivity: ['VCC', 'GND', 'TX', 'RX'],
};

export function specForPart(id: string, category: string): LocalPartSpec {
  const explicit = LOCAL_PART_SPECS[id];
  if (explicit) return explicit;
  return { pins: FALLBACK_PINS_BY_CATEGORY[category] ?? ['VCC', 'GND', 'IO'] };
}

function displayName(label: string): string {
  return label.replace(/\s*[-–]\s*available in the online editor\s*$/i, '').trim();
}

export function buildLocalCatalog(): ComponentMetadata[] {
  return ONLINE_ONLY_COMPONENT_ADS.map((ad) => {
    const spec = specForPart(ad.id, ad.category);
    const props = spec.props ?? [];
    const defaults: Record<string, unknown> = {};
    for (const p of props) defaults[p.name] = p.defaultValue;
    return {
      id: ad.id,
      tagName: spec.tag ?? `velxio-local-${ad.id}`,
      name: displayName(ad.label),
      category: ad.category as ComponentCategory,
      description: `${ad.description.replace(/\s*[-–]\s*available in the online editor\s*$/i, '').trim()} — local unlocked model.`,
      thumbnail: ad.thumbnailSvg,
      properties: props,
      defaultValues: defaults,
      pinCount: spec.pins.length,
      tags: [ad.id, ...ad.id.split('-'), ...(spec.keywords ?? []), 'local', 'unlocked'],
    } satisfies ComponentMetadata;
  });
}

export const LOCAL_CATALOG: ComponentMetadata[] = buildLocalCatalog();

export const LOCAL_BOARD_PINS: string[] = [
  '3V3', 'GND', '5V', 'EN',
  'IO0', 'IO1', 'IO2', 'IO3', 'IO4', 'IO5', 'IO6', 'IO7', 'IO8', 'IO9', 'IO10', 'IO11', 'IO12', 'IO13',
];

export function boardPinToNumber(pinName: string): number | null {
  if (/^(GND|5V|3V3|3\.3V|VIN|VBUS)$/i.test(pinName)) return -1;
  const m = /(?:IO|GP|GPIO|D)?(\d+)$/i.exec(pinName);
  return m ? parseInt(m[1], 10) : null;
}

export function buildLocalBoards(): ProBoardDef[] {
  return ONLINE_ONLY_BOARD_ADS.map((ad) => {
    const label = displayName(ad.label);
    const isPi = /unihiker/i.test(ad.id);
    const isEsp = /esp|m5stack|cardputer/i.test(ad.id);
    return {
      kind: ad.id,
      label,
      fqbn: null,
      description: `${ad.description.replace(/\s*[-–]\s*in-browser emulation\s*$/i, '').trim()} — registered locally. Hardware engine optional (see adapters).`,
      tag: `velxio-local-board-${ad.id}`,
      size: { w: 150, h: 130 },
      ...(isPi ? { piFamily: true } : {}),
      ...(isEsp && !isPi ? { esp32Family: 'esp32' as const } : {}),
      supportsMicroPython: true,
      pinToNumber: boardPinToNumber,
    } satisfies ProBoardDef;
  });
}

export const LOCAL_BOARDS: ProBoardDef[] = buildLocalBoards();

/** Define all custom elements. Safe to call repeatedly. */
export function ensureLocalElementsDefined(): void {
  for (const ad of ONLINE_ONLY_COMPONENT_ADS) {
    const spec = specForPart(ad.id, ad.category);
    if (spec.tag) continue;
    defineLocalPartElement(ad.id, displayName(ad.label), spec.pins, ad.thumbnailSvg);
  }
  for (const ad of ONLINE_ONLY_BOARD_ADS) {
    defineLocalBoardElement(ad.id, displayName(ad.label), LOCAL_BOARD_PINS, ad.thumbnailSvg);
  }
}
