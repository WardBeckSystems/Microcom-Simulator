/**
 * The pure audio-mix logic: the port inputs (and their gains) that feed the output of a destination port.
 *
 * Why a separate file: pure functions can be tested without Web Audio (test/matrix/audioMix.test.ts). `audio.ts`
 * uses it.
 */
import type { Route } from './types';

/** The test source of a port input. */
export type SourceKind = 'tone' | 'speech' | 'noise' | 'off' | 'mic' | 'file';
/** All the source kinds, in menu order. */
export const SOURCE_KINDS: SourceKind[] = ['tone', 'speech', 'noise', 'off', 'mic', 'file'];

/** One source in a mix: port, gain, route kind and cause. */
export interface MixEntry { src: number; gain: number; kind: Route['kind']; via: string }

/**
 * Gives the mix at the output of `dst`: each route to that port, with the input of the source times the route gain.
 * Sources with the input off, and muted routes (gain 0), are not in the mix. The list is sorted by src.
 */
export function computeMix(routesToDst: Iterable<Route> | undefined, dst: number,
  sourceKind: (gid: number) => SourceKind = () => 'tone'): MixEntry[] {
  const best = new Map<number, MixEntry>();
  for (const r of routesToDst ?? []) {
    if (r.dst !== dst || r.src === dst || !(r.gain > 0)) continue;
    if (sourceKind(r.src) === 'off') continue;
    const cur = best.get(r.src);
    if (!cur || r.gain > cur.gain) best.set(r.src, { src: r.src, gain: r.gain, kind: r.kind, via: r.via });
  }
  return [...best.values()].sort((a, b) => a.src - b.src);
}

/** The changes between two mixes. */
export interface MixDiff { add: MixEntry[]; change: MixEntry[]; remove: number[] }

/** Gives the changes between two mixes (by source). Why: the audio graph changes only the changed gains. */
export function diffMix(prev: Map<number, number>, next: MixEntry[]): MixDiff {
  const out: MixDiff = { add: [], change: [], remove: [] };
  const seen = new Set<number>();
  for (const e of next) {
    seen.add(e.src);
    const g = prev.get(e.src);
    if (g === undefined) out.add.push(e);
    else if (Math.abs(g - e.gain) > 1e-6) out.change.push(e);
  }
  for (const src of prev.keys()) if (!seen.has(src)) out.remove.push(src);
  return out;
}

/** Gives a different test pitch for each port: semitone steps over 4 octaves from 110 Hz, detuned for each production. */
export function toneFrequency(gid: number, slice = 64): number {
  const local = (gid - 1) % slice;
  const facility = Math.floor((gid - 1) / slice);
  const semis = (local * 7) % 48;            // A walk in fifths: adjacent ports are far apart in pitch.
  return 110 * 2 ** (semis / 12) * (1 + facility * 0.0029);
}

/** Gives a linear gain as dBFS (with a floor). */
export function toDb(v: number, floor = -90): number {
  return v > 0 ? Math.max(floor, 20 * Math.log10(v)) : floor;
}
