/**
 * The acoustic proximity calibration (MicroCOM 2026), the port of mcommatrix/proximity.py.
 *
 * - The idle panels play a short, quiet 18-19.5 kHz blip, one panel at a time.
 * - Each other panel with audio on measures that band and reports the SNR (Signal-to-Noise Ratio).
 * - The engine keeps a smoothed 'near' score for each pair. The pages do the detection.
 *
 * Why a separate file: proximity is one job. `host.ts` runs the rounds and passes the reports.
 */
import type { Blip, NearPair } from '../matrix/types';
import type { AudioHub } from './audio';
import type { Engine } from './engine';
import type { History } from './history';
import { now } from './engine';

/** The band of the blip, in hertz. */
const BAND: [number, number] = [18000, 19500];
/** The minimum SNR in decibels for a pair to be 'near'. */
const NEAR_DECIBELS = 8.0;
/** The mean time between rounds, in s. Why: `host.ts` sets its timer from it. */
export const PERIOD = 15.0;

/** The proximity scores and the round in progress. Why: the MicroCOM 2026 map shows who is in the same room. */
export class Proximity {
  scores = new Map<string, number>();                 // "emitter,listener" -> the smoothed SNR in decibels
  current: { id: number; emitter: number; listeners: Set<number> } | null = null;
  private lastBusy = new Map<number, number>();

  constructor(private engine: Engine, private hub: AudioHub, private history: History) {}

  /** Gives true when panel `port` had no talk for 10 s. Why: a blip must not go over a conversation. */
  idle(globalPortId: number): boolean {
    if (this.history.open.has(globalPortId)) { this.lastBusy.set(globalPortId, now()); return false; }
    for (const route of this.engine.routes.values()) {
      if ((route.source === globalPortId || route.destination === globalPortId) && !['pgm', 'cpl', 'perm'].includes(route.kind) && route.gain > 0) {
        this.lastBusy.set(globalPortId, now());
        return false;
      }
    }
    return now() - (this.lastBusy.get(globalPortId) ?? 0) > 10;
  }

  /** Runs one calibration round. The host calls it each PERIOD * uniform(0.7, 1.3) s. */
  round() {
    const joined = [...this.hub.listeners.keys()];
    if (joined.length < 2) return;
    const idle = joined.filter(port => this.idle(port));
    if (!idle.length) return;
    const emitter = idle[Math.floor(Math.random() * idle.length)];
    this.current = { id: Math.floor(now() * 1000), emitter: emitter, listeners: new Set(joined.filter(port => port !== emitter)) };
    const blip: Blip = { id: this.current.id, gid: emitter, in: 0.6, dur: 0.25, band: [...BAND] };   // The Blip of the panels (src/m2026/proximity.ts).
    this.engine.publish({ t: 'blip', ...blip });
  }

  /** Adds the SNR that a listener reported for the current blip. Why: the `heard` request of a panel. */
  heard(listener: number, blipId: number, emitter: number, snrDecibels: number) {
    const current = this.current;
    if (!current || current.id !== blipId || current.emitter !== emitter || !current.listeners.has(listener)) return;
    current.listeners.delete(listener);
    const key = `${emitter},${listener}`;
    const old = this.scores.get(key);
    this.scores.set(key, old === undefined ? snrDecibels : 0.7 * old + 0.3 * snrDecibels);
    this.engine.publish({ t: 'near', near: this.near() });
  }

  /** Gives the symmetric 'same room' pairs: [a, b, score]. Why: the `near` broadcast sends them. */
  near(): NearPair[] {
    const out = new Map<string, number>();
    for (const [key, score] of this.scores) {
      const [first, second] = key.split(',').map(Number);
      const pairKey = `${Math.min(first, second)},${Math.max(first, second)}`;
      out.set(pairKey, Math.max(out.get(pairKey) ?? -99.0, score));
    }
    return [...out].filter(([, score]) => score >= NEAR_DECIBELS).map(([key, score]) => {
      const [first, second] = key.split(',').map(Number);
      return [first, second, Math.round(score * 10) / 10];
    });
  }
}
