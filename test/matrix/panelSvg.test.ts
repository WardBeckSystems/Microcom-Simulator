/**
 * Tests the panel layout (layoutPanel in source/matrix/panelSvg.ts).
 *
 * Why a separate file: one test file for each source file.
 */
import { describe, expect, it } from 'vitest';
import { layoutPanel, RACK_WIDTH } from '../../src/matrix/panelSvg';
import type { Station, StationKey } from '../../src/matrix/types';

/** The key labels of some terminal types. Why: the layout follows the physical panel. */
const LABELS: Record<string, string[]> = {
  '1': ['1', '2', '3', '4', '5', '6', 'A', 'B', 'C', 'D'],
  '2': ['1', '2', '3', '4', '5', '6', 'A', 'B', 'C', 'D', '7', '8', '9', '10', '11', '12', '13', '14', '15', '16'],
  '6': [...Array.from({ length: 12 }, (_, index) => String(index + 1)), 'A', 'B', 'C', 'D',
    ...Array.from({ length: 16 }, (_, index) => `2:${index + 1}`)],
  '9': ['#0', '#9', '#1', '#2', '#3', '#4'],
};

/** Makes a station of a terminal type with `ext` extended keys. Why: the layout depends on the type. */
function station(type: string, external = 0): Station {
  const keys: StationKey[] = LABELS[type].map((label, slot) => ({ slot, label, kind: 'bus', name: 'CAM1', mode: 'TL', on: null }));
  for (let index = 0; index < external; index++) keys.push({ slot: 100 + index, label: `X${index + 1}`, kind: 'ext', name: 'F02', targets: [65], on: null });
  return { gid: 1, label: 'F01 PNL01', kind: 'panel', facility: 0, local: 1, type, typeName: 'M7880', mnemonic: 'DIR ',
    overlay: '', keys, groups: [] };
}

describe('layoutPanel', () => {
  it('splits M7880 into 6 station keys and 4 function keys on one 2RU unit', () => {
    const layout = layoutPanel(station('1'));
    expect(layout.units).toHaveLength(1);
    expect(layout.units[0].units).toBe(2);
    expect(layout.units[0].groups.map(group => group.isFunctionKey)).toEqual([false, true]);
    expect(layout.units[0].keys.filter(key => key.isFunctionKey).map(key => key.key.label)).toEqual(['A', 'B', 'C', 'D']);
  });

  it('puts M7880/81 keys 7-16 on an M7881 expansion unit', () => {
    const layout = layoutPanel(station('2'));
    expect(layout.units.map(unit => unit.model)).toEqual(['M7880', 'M7881']);
    expect(layout.units[1].keys.map(key => key.key.label)).toEqual(['7', '8', '9', '10', '11', '12', '13', '14', '15', '16']);
  });

  it('draws the 32-key M7880D/F as one 3RU station with two key rows', () => {
    const layout = layoutPanel(station('6', 2));
    expect(layout.units.map(unit => [unit.model, unit.units])).toEqual([['M7880D/F', 3], ['MATRIX EXT', 2]]);
    const rows = new Set(layout.units[0].keys.map(key => key.top));
    expect(layout.units[0].keys).toHaveLength(32);
    expect(rows.size).toBe(2);
    expect(layout.units[1].keys.map(key => key.slot)).toEqual([100, 101]);
  });

  it('fills M7832 / M7864 matrix panels to 32 / 64 keys in rows of 16', () => {
    for (const [model, keyCount, units] of [['M7832', 32, 3], ['M7864', 64, 5]] as const) {
      const panel = { ...station('1', 5), panelModel: model };
      const layout = layoutPanel(panel);
      expect(layout.units).toHaveLength(1);
      expect(layout.units[0].units).toBe(units);
      const keys = layout.units[0].keys;
      expect(keys).toHaveLength(keyCount);
      expect(new Set(keys.map(key => key.top)).size).toBe(keyCount / 16);
      expect(keys.map(key => key.key.label)).toEqual(Array.from({ length: keyCount }, (_, index) => String(index + 1)));
      expect(keys.filter(key => key.slot >= 100)).toHaveLength(5);           // matrix keys follow MCOM (MicroCOM (the Ward-Beck intercom matrix and its assignment software)) keys
      expect(keys.filter(key => key.key.kind === 'empty')).toHaveLength(keyCount - 15);
    }
  });

  it('keeps keys inside the key area without overlapping', () => {
    for (const panel of [...Object.keys(LABELS).map(type => station(type, 3)), { ...station('1', 40), panelModel: 'M7864' }]) {
      for (const unit of layoutPanel(panel).units) {
        const keys = [...unit.keys].sort((first, second) => first.top - second.top || first.left - second.left);
        keys.forEach((key, index) => {
          if (index && keys[index - 1].top !== key.top) return;
          expect(key.left).toBeGreaterThanOrEqual(unit.keyAreaLeft - 0.01);
          expect(key.left + key.width).toBeLessThanOrEqual(Math.min(unit.keyAreaRight, RACK_WIDTH) + 0.01);
          if (index) expect(key.left).toBeGreaterThanOrEqual(keys[index - 1].left + keys[index - 1].width);
        });
      }
    }
  });
});
