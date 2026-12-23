/**
 * Tests the audio mix of the matrix page (source/matrix/audioMix.ts).
 *
 * Why a separate file: one test file for each source file.
 */
import { describe, expect, it } from 'vitest';
import { computeMix, compareMixes, toDecibels, toneFrequency } from '../../src/matrix/audioMix';
import { Store } from '../../src/matrix/store';
import { snapshot } from './fixtures';

describe('audio mix', () => {
  const store = new Store();
  store.apply({ t: 'snapshot', state: snapshot([
    [5, 1, 'listen', 1, 'key'],
    [6, 1, 'cpl', 0.7, 'cpl'],
    [7, 1, 'listen-lm', 0, 'muted while talking'],
    [41, 1, 'pgm', 0.1, 'IFB interrupted'],
    [1, 9, 'talk', 1, 'other direction'],
    [8, 2, 'talk', 1, 'other destination'],
  ]) });

  it('mixes every route into the destination, scaled by route gain', () => {
    const mix = computeMix(store.routesByDestination.get(1), 1);
    expect(mix.map(entry => [entry.source, entry.gain])).toEqual([[5, 1], [6, 0.7], [41, 0.1]]);
    expect(computeMix(store.routesByDestination.get(9), 9).map(entry => entry.source)).toEqual([1]);
    expect(computeMix(store.routesByDestination.get(3), 3)).toEqual([]);
  });

  it('omits inputs switched off', () => {
    const mix = computeMix(store.routesByDestination.get(1), 1, globalPortId => (globalPortId === 6 ? 'off' : 'tone'));
    expect(mix.map(entry => entry.source)).toEqual([5, 41]);
  });

  it('diffs mixes for gain ramps', () => {
    const previous = new Map([[5, 1], [6, 1], [99, 1]]);
    const difference = compareMixes(previous, computeMix(store.routesByDestination.get(1), 1));
    expect(difference.add.map(entry => entry.source)).toEqual([41]);
    expect(difference.change.map(entry => [entry.source, entry.gain])).toEqual([[6, 0.7]]);
    expect(difference.remove).toEqual([99]);
  });

  it('gives neighbouring ports distinct test pitches', () => {
    const pitches = Array.from({ length: 48 }, (_, index) => toneFrequency(index + 1));
    expect(new Set(pitches.map(pitch => pitch.toFixed(2))).size).toBe(48);
    expect(Math.min(...pitches)).toBeGreaterThanOrEqual(110);
    expect(toneFrequency(65)).not.toBe(toneFrequency(1));
    expect(toDecibels(1)).toBe(0);
    expect(toDecibels(0)).toBe(-90);
  });
});
