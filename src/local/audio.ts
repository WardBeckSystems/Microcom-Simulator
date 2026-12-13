/**
 * The intercom audio through the emulated crosspoints (the port of mcommatrix/audio.py).
 *
 * - Clients send the microphone of their station as binary frames (16 kHz mono int16, 320 samples = 20 ms).
 * - Each 20 ms the hub takes one frame from each live source.
 * - For each station with a listening client, it adds the sources routed to it (with the route gain) and sends
 *   the mix back.
 * - Remote ports can carry a quiet synthetic program tone. Thus IFB and program feeds are audible without a second
 *   person.
 *
 * Why a separate file: the audio mix is one job. `host.ts` makes the hub and feeds it.
 */
import type { Engine } from './engine';
import type { History } from './history';
import { AUX, SUB_MIC } from './venues';

/** The sample rate, in Hz. */
export const RATE = 16000;
/** The samples in one frame (20 ms). */
export const FRAME = 320;
/** The bytes in one frame (int16). */
export const FRAME_BYTES = FRAME * 2;
/** The maximum frames queued for one source. Why: a fast client must not add delay. */
const MAX_QUEUE = 8;

/** Sends one binary frame to one client. */
export type Send = (data: ArrayBuffer) => void;

/** Gives the RMS level of a frame. Why: the meters and the history detector use it. */
export const rmsOf = (f: Float32Array) => { let s = 0; for (const v of f) s += v * v; return Math.sqrt(s / f.length); };

/** The audio mixer of the matrix. Why: the panels hear the routes. */
export class AudioHub {
  sources = new Map<number, Float32Array[]>();
  listeners = new Map<number, Set<Send>>();
  t = 0;
  levels = new Map<number, number>();
  private sweepPhase: Record<number, number> = {};
  private nextT = 0;

  constructor(private engine: Engine, private tones = true, private history: History | null = null) {}

  // ---- Clients ---------------------------------------------------------------------
  /** Adds a client that listens at station `gid`. */
  addListener(gid: number, send: Send) {
    let s = this.listeners.get(gid);
    if (!s) this.listeners.set(gid, s = new Set());
    s.add(send);
  }

  /** Removes a client. When no client is left at the station, the station stops as a source. */
  removeListener(gid: number, send: Send) {
    const s = this.listeners.get(gid);
    if (!s) return;
    s.delete(send);
    if (!s.size) {
      this.listeners.delete(gid);
      this.sources.delete(gid);
      this.history?.sourceGone(gid);
    }
  }

  /** Queues one microphone frame from station `gid`. Frames of the wrong size are ignored. */
  micFrame(gid: number, data: ArrayBuffer) {
    if (data.byteLength !== FRAME_BYTES) return;
    let q = this.sources.get(gid);
    if (!q) this.sources.set(gid, q = []);
    const v = new DataView(data);
    const f = new Float32Array(FRAME);
    for (let i = 0; i < FRAME; i++) f[i] = v.getInt16(i * 2, true) / 32768.0;
    q.push(f);
    if (q.length > MAX_QUEUE) q.shift();
  }

  // ---- Synthetic program sources ----------------------------------------------------------
  /** Gives one frame of a soft two-tone 'program' bed, with a different pitch for each port. */
  tone(gid: number): Float32Array {
    const out = new Float32Array(FRAME);
    const port = this.engine.profile.venues ? this.engine.profile.port(gid) : null;
    if (port && (port.local === SUB_MIC || port.local === AUX)) {
      // SUB MIC and AUX of a venue: the descending sweep of the Bit Spitter (SWEEP DN), 7 kHz down to 70 Hz each 10 s.
      for (let i = 0; i < FRAME; i++) {
        const n = this.t + i;
        const x = (n / RATE) % 10 / 10;
        this.sweepPhase[gid] = ((this.sweepPhase[gid] ?? 0) + 2 * Math.PI * 7000 * Math.pow(0.01, x) / RATE) % (2 * Math.PI);
        out[i] = 0.05 * Math.sin(this.sweepPhase[gid]);
      }
      return out;
    }
    const f = 220.0 * 2 ** ((gid % 12) / 12);
    for (let i = 0; i < FRAME; i++) {
      const n = this.t + i;
      const env = 0.5 + 0.5 * Math.sin(2 * Math.PI * 0.5 * n / RATE);
      out[i] = 0.06 * env * (Math.sin(2 * Math.PI * f * n / RATE) + 0.5 * Math.sin(2 * Math.PI * 1.5 * f * n / RATE));
    }
    return out;
  }

  /** Gives the ports that carry a synthetic tone (the remotes), or none when tones are off. */
  private synthetic(): Set<number> {
    if (!this.tones) return new Set();
    return new Set(this.engine.profile.portList.filter(p => p.kind === 'remote').map(p => p.gid));
  }

  /** Publishes the live mic levels (called approx. 8 times a second). Why: the panels show the levels. */
  meters() {
    if (!this.levels.size) return;
    for (const g of [...this.levels.keys()]) {
      if (!this.sources.has(g)) {
        const v = this.levels.get(g)! * 0.5;
        if (v < 1e-4) this.levels.delete(g); else this.levels.set(g, v);
      }
    }
    this.engine.publish({ t: 'levels', levels: Object.fromEntries([...this.levels].map(([g, v]) => [String(g), Math.round(v * 1e4) / 1e4])) });
  }

  // ---- Mixer ---------------------------------------------------------------------------------
  /** Mixes as many 20 ms frames as the clock time asks for. Run it each few ms. */
  pump(nowSec: number) {
    const period = FRAME / RATE;
    if (!this.nextT) this.nextT = nowSec;
    if (nowSec - this.nextT > 0.2) this.nextT = nowSec;       // Far behind (the page was suspended?): start again from now.
    while (this.nextT <= nowSec) {
      this.nextT += period;
      if (this.listeners.size) this.tick();
      this.t += FRAME;
    }
  }

  /** Mixes one 20 ms frame for each listening station and sends it. */
  tick() {
    const frames = new Map<number, Float32Array>();
    for (const [gid, q] of this.sources) {
      if (q.length) {
        const fr = q.shift()!;
        frames.set(gid, fr);
        this.levels.set(gid, Math.max(rmsOf(fr), (this.levels.get(gid) ?? 0) * 0.85));
      }
    }
    const synth = this.synthetic();
    const incoming = new Map<number, { src: number; gain: number }[]>();
    for (const dst of this.listeners.keys()) incoming.set(dst, []);
    const reach = new Map<number, Set<number>>();
    for (const src of frames.keys()) reach.set(src, new Set());
    for (const r of this.engine.routes.values()) {
      if (r.gain <= 0) continue;
      reach.get(r.src)?.add(r.dst);
      if (incoming.has(r.dst) && (frames.has(r.src) || synth.has(r.src))) incoming.get(r.dst)!.push(r);
    }
    if (this.history) {                    // The 'recently said' capture (the 2026 panel screens).
      for (const [src, fr] of frames) this.history.frame(src, fr, rmsOf(fr), reach.get(src)!);
      for (const src of [...this.history.open.keys()]) {
        if (!frames.has(src)) this.history.frame(src, new Float32Array(FRAME), 0.0, new Set());
      }
    }
    for (const [dst, rs] of incoming) {
      if (!rs.length) continue;
      const mix = new Float32Array(FRAME);
      for (const r of rs) {
        const src = frames.get(r.src) ?? this.tone(r.src);
        for (let i = 0; i < FRAME; i++) mix[i] += src[i] * r.gain;
      }
      const out = new ArrayBuffer(FRAME_BYTES);
      const v = new DataView(out);
      for (let i = 0; i < FRAME; i++) v.setInt16(i * 2, Math.trunc(Math.max(-1, Math.min(1, mix[i])) * 32767), true);
      for (const send of [...(this.listeners.get(dst) ?? [])]) {
        try { send(out.slice(0)); } catch { /* A connection that closes. The disconnect removes it. */ }
      }
    }
  }
}
