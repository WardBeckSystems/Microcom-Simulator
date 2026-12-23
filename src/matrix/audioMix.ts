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
export interface MixEntry { source: number; gain: number; kind: Route['kind']; via: string }

/**
 * Gives the mix at the output of `destination`: each route to that port, with the input of the source times the route
 * gain. Sources with the input off, and muted routes (gain 0), are not in the mix. The list is sorted by source.
 */
export function computeMix(routesToDestination: Iterable<Route> | undefined, destination: number,
  sourceKind: (globalPortId: number) => SourceKind = () => 'tone'): MixEntry[] {
  const best = new Map<number, MixEntry>();
  for (const route of routesToDestination ?? []) {
    if (route.destination !== destination || route.source === destination || !(route.gain > 0)) continue;
    if (sourceKind(route.source) === 'off') continue;
    const current = best.get(route.source);
    if (!current || route.gain > current.gain) best.set(route.source, { source: route.source, gain: route.gain, kind: route.kind, via: route.via });
  }
  return [...best.values()].sort((first, second) => first.source - second.source);
}

/** The changes between two mixes. */
export interface MixDifference { add: MixEntry[]; change: MixEntry[]; remove: number[] }

/** Gives the changes between two mixes (by source). Why: the audio graph changes only the changed gains. */
export function compareMixes(previous: Map<number, number>, next: MixEntry[]): MixDifference {
  const out: MixDifference = { add: [], change: [], remove: [] };
  const seen = new Set<number>();
  for (const entry of next) {
    seen.add(entry.source);
    const previousGain = previous.get(entry.source);
    if (previousGain === undefined) out.add.push(entry);
    else if (Math.abs(previousGain - entry.gain) > 1e-6) out.change.push(entry);
  }
  for (const source of previous.keys()) if (!seen.has(source)) out.remove.push(source);
  return out;
}

/**
 * Gives a different test pitch for each port: semitone steps over 4 octaves from 110 hertz, detuned for each
 * production.
 */
export function toneFrequency(globalPortId: number, slice = 64): number {
  const local = (globalPortId - 1) % slice;
  const facility = Math.floor((globalPortId - 1) / slice);
  const semis = (local * 7) % 48;            // A walk in fifths: adjacent ports are far apart in pitch.
  return 110 * 2 ** (semis / 12) * (1 + facility * 0.0029);
}

/** Gives a linear gain as dBFS (with a floor). */
export function toDecibels(level: number, floor = -90): number {
  return level > 0 ? Math.max(floor, 20 * Math.log10(level)) : floor;
}
