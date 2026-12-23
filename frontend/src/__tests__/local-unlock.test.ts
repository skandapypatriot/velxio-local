import { describe, expect, it } from 'vitest';
import { ONLINE_ONLY_BOARD_ADS, ONLINE_ONLY_COMPONENT_ADS } from '../lib/onlineOnlyBoards';
import {
  buildLocalCatalog, LOCAL_BOARDS, LOCAL_CATALOG, LOCAL_PART_SPECS, boardPinToNumber, specForPart,
} from '../lib/localCatalog';
import { getProBoard, registerProBoards } from '../lib/proBoardRegistry';
import { PartSimulationRegistry } from '../simulation/parts/PartSimulationRegistry';
import { componentsToBomCsv, buildSchematicSvg } from '../utils/localExports';
import { ds18b20ByteMaster } from '../simulation/gated';
import { Ds18b20Model } from '../simulation/gated/oneWireDs18b20';

describe('local catalogue', () => {
  it('registers every component ad as a real component', () => {
    expect(LOCAL_CATALOG.length).toBe(ONLINE_ONLY_COMPONENT_ADS.length);
    const ids = new Set(LOCAL_CATALOG.map((c) => c.id));
    for (const ad of ONLINE_ONLY_COMPONENT_ADS) {
      expect(ids.has(ad.id)).toBe(true);
      const meta = LOCAL_CATALOG.find((c) => c.id === ad.id)!;
      expect(meta.name.length).toBeGreaterThan(0);
      expect(meta.tagName.startsWith('velxio-local-')).toBe(true);
      expect(meta.thumbnail).toContain('<svg');
      expect(meta.pinCount).toBeGreaterThanOrEqual(2);
      expect(meta.description).not.toMatch(/available in the online editor/i);
    }
    expect(buildLocalCatalog().length).toBe(LOCAL_CATALOG.length);
  });

  it('gives modeled parts their documented pin names and defaults', () => {
    expect(LOCAL_PART_SPECS['pro-bme280'].pins).toEqual(['VCC', 'GND', 'SDA', 'SCL']);
    expect(LOCAL_PART_SPECS['pro-mcp3008'].pins).toContain('CH7');
    expect(LOCAL_PART_SPECS['pro-rc522'].pins).toContain('SDA');
    const bme = LOCAL_CATALOG.find((c) => c.id === 'pro-bme280')!;
    expect(bme.defaultValues.i2cAddress).toBe('0x76');
    expect(bme.defaultValues.temperature).toBe(25);
    expect(specForPart('unknown-part', 'sensors').pins.length).toBeGreaterThan(0);
  });

  it('registers every board ad as a real board', () => {
    expect(LOCAL_BOARDS.length).toBe(ONLINE_ONLY_BOARD_ADS.length);
    registerProBoards(LOCAL_BOARDS);
    for (const ad of ONLINE_ONLY_BOARD_ADS) {
      const def = getProBoard(ad.id);
      expect(def, ad.id).toBeTruthy();
      expect(def!.tag).toBe(`velxio-local-board-${ad.id}`);
      expect(def!.pinToNumber?.('IO4')).toBe(4);
      expect(def!.pinToNumber?.('GND')).toBe(-1);
    }
    expect(boardPinToNumber('GP12')).toBe(12);
    expect(boardPinToNumber('3V3')).toBe(-1);
    expect(boardPinToNumber('nope')).toBeNull();
    const pi = getProBoard('unihiker-m10')!;
    expect(pi.piFamily).toBe(true);
  });
});

describe('gated part simulations', () => {
  it('registers simulation logic for every catalogue part id', () => {
    const catalogIds = LOCAL_CATALOG.map((c) => c.id);
    const missing: string[] = [];
    for (const id of catalogIds) {
      // some modelled parts are registered under their ad id; every ad must have logic
      if (!PartSimulationRegistry.get(id)) missing.push(id);
    }
    expect(missing).toEqual([]);
  });

  it('registers the modelled sensors with attachEvents', () => {
    for (const id of ['pro-bme280', 'pro-bme688', 'pro-scd41', 'pro-bh1750', 'pro-ina219', 'pro-ina226',
      'pro-max30102', 'pro-mcp4725', 'pro-mcp23017', 'pro-24lc256', 'pro-24c01', 'pro-max6675',
      'pro-max31856', 'pro-max31865', 'pro-mcp3008', 'pro-rc522', 'pro-ds18b20', 'dfr-soil-moisture',
      'dfr-ecg-ad8232', 'dfr-line-tracker', 'pro-yf-s201', 'dfr-urm09-trig']) {
      expect(PartSimulationRegistry.get(id)?.attachEvents, id).toBeTypeOf('function');
    }
  });

  it('1-Wire byte master adapter exposes ROM id and byte operations', () => {
    const model = new Ds18b20Model();
    const master = ds18b20ByteMaster(model);
    expect(master.roms()[0]).toHaveLength(16);
    expect(master.reset()).toBe(true);
    master.writeByte(0x33);
    const rom = master.readBlock(8);
    expect(rom).toEqual(Array.from(model.rom));
    expect(master.triplet(0)).toEqual([0, 1, 0]);
  });
});

describe('local exports', () => {
  it('builds a BOM CSV with counts', () => {
    const csv = componentsToBomCsv(
      [{ id: 'c1', metadataId: 'pro-bme280' }, { id: 'c2', metadataId: 'pro-bme280' }, { id: 'c3', metadataId: 'led' }],
      {
        'pro-bme280': { id: 'pro-bme280', name: 'BME280', category: 'sensors' } as never,
        led: { id: 'led', name: 'LED', category: 'output' } as never,
      },
    );
    const rows = csv.trim().split('\n');
    expect(rows[0]).toBe('Reference,Component ID,Name,Category,Quantity');
    expect(rows.some((r) => r.includes('BME280') && r.endsWith(',2'))).toBe(true);
    expect(rows.some((r) => r.includes('LED') && r.endsWith(',1'))).toBe(true);
  });

  it('builds a schematic SVG with parts, wires and escaping', () => {
    const svg = buildSchematicSvg(
      [{ id: 'p1', x: 10, y: 20, metadataId: 'pro<&>bme' }],
      [{ start: { x: 0, y: 0 }, end: { x: 80, y: 40 } }],
      600,
      400,
    );
    expect(svg).toContain('<svg');
    expect(svg).toContain('<path');
    expect(svg).toContain('pro&lt;&amp;&gt;bme');
    expect(svg).toContain('width="600"');
  });
});
