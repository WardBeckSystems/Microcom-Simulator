/**
 * Tests the layout of the M2026 panel face (src/m2026/face.ts): the parts fit the rack and do not overlap.
 *
 * Why a separate file: one test file for each source file.
 */
import { describe, expect, it } from 'vitest';
import { layoutM2026, microcomKeys, PAD } from '../../src/m2026/face';
import { RACK_WIDTH, RACK_UNIT } from '../../src/matrix/panelSvg';
import type { Station, StationKey } from '../../src/matrix/types';

/** Makes an M2026 station with `busCount` bus keys and `extendedCount` extended keys. Why: the layout depends on the key count. */
function station(busCount: number, extendedCount = 0): Station {
  const keys: StationKey[] = Array.from({ length: busCount }, (_, slot) => ({ slot, label: String(slot + 1), kind: 'bus', name: 'CAM1', mode: 'TL', target: 5, on: null }));
  keys.push({ slot: busCount, label: String(busCount + 1), kind: 'empty', name: '', on: null });
  for (let index = 0; index < extendedCount; index++) keys.push({ slot: 100 + index, label: `X${index + 1}`, kind: 'ext', name: 'D02', targets: [65], on: null });
  return { gid: 1, label: 'PROD01 PNL01', kind: 'panel', facility: 0, local: 1, type: '1', typeName: 'M7880', mnemonic: 'DIR ',
    overlay: '', keys, groups: [], panelModel: 'M2026' };
}

/** Tells if a box is inside a W × H area. Why: each part must be on the face. */
const inside = (box: { left: number; top: number; width: number; height: number }, areaWidth: number, areaHeight: number) =>
  box.left >= 0 && box.top >= 0 && box.left + box.width <= areaWidth && box.top + box.height <= areaHeight;
/** Tells if two boxes overlap. Why: parts must not cover each other. */
const overlap = (box: { left: number; top: number; width: number; height: number }, other: { left: number; top: number; width: number; height: number }) =>
  box.left < other.left + other.width && other.left < box.left + box.width && box.top < other.top + other.height && other.top < box.top + box.height;

describe('M2026 layout', () => {
  it('always has 32 keys: programmed, then matrix keys, then blanks (empties dropped)', () => {
    const keys = microcomKeys(station(10, 3));
    expect(keys).toHaveLength(32);
    expect(keys.slice(10, 13).map(key => key.kind)).toEqual(['ext', 'ext', 'ext']);
    expect(keys[13].kind).toBe('empty');
    expect(keys.map(key => key.label)).toEqual(Array.from({ length: 32 }, (_, index) => String(index + 1)));
  });
  it('is a 4RU station / 5RU producer with two rows of 16 keys', () => {
    const stationLayout = layoutM2026(station(20), false), producerLayout = layoutM2026(station(20), true);
    expect(stationLayout.height).toBeCloseTo(4 * RACK_UNIT);
    expect(producerLayout.height).toBeCloseTo(5 * RACK_UNIT);
    expect(stationLayout.talent).toBeNull();
    expect(producerLayout.talent).not.toBeNull();
    expect(new Set(stationLayout.keys.map(key => key.ledWindow.top)).size).toBe(2);
    expect(stationLayout.keys.filter(key => key.ledWindow.top === stationLayout.keys[0].ledWindow.top)).toHaveLength(16);
  });
  it('keeps screens, keys and controls on the faceplate without overlaps', () => {
    for (const producer of [false, true]) {
      const layout = layoutM2026(station(32), producer);
      const parts = [layout.screen, layout.ticker, layout.productionSelector, layout.map, layout.pad, layout.knobs, ...(layout.talent ? [layout.talent] : [])];
      for (const part of [...parts, ...layout.keys.map(key => key.ledWindow), ...layout.keys.map(key => key.paddle)]) expect(inside(part, RACK_WIDTH, layout.height)).toBe(true);
      for (const cell of layout.keys) for (const other of parts) {
        expect(overlap(cell.ledWindow, other)).toBe(false);
        expect(overlap(cell.paddle, other)).toBe(false);
      }
      expect(overlap(layout.map, layout.pad)).toBe(false);
      expect(overlap(layout.screen, layout.map)).toBe(false);
    }
  });
  it('maps the 4x4 keypad to navigation and screen actions', () => {
    expect(PAD).toHaveLength(16);
    expect(PAD.map(key => key[1])).toEqual(expect.arrayContaining(['up', 'down', 'left', 'right', 'ok', 'zin', 'zout', 'here', 'there', 'every', 'play', 'ack']));
  });
});
