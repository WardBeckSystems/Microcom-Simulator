/**
 * The intercom audio through the emulated crosspoints (the port of mcommatrix/audio.py).
 *
 * - Clients send the microphone of their station as binary frames (16 kilohertz mono int16, 320 samples = 20 milliseconds).
 * - Each 20 milliseconds the hub takes one frame from each live source.
 * - For each station with a listening client, it adds the sources routed to it (with the route gain) and sends
 *   the mix back.
 * - Remote ports can carry a quiet synthetic program tone. Thus IFB (Interruptible Foldback) and program feeds are audible without a second
 *   person.
 *
 * Why a separate file: the audio mix is one job. `host.ts` makes the hub and feeds it.
 */
import type { Engine } from './engine';
import type { History } from './history';
import { AUXILIARY, SUB_MICROPHONE } from './venues';

/** The sample rate, in hertz. */
export const RATE = 16000;
/** The samples in one frame (20 milliseconds). */
export const FRAME = 320;
/** The bytes in one frame (int16). */
export const FRAME_BYTES = FRAME * 2;
/** The maximum frames queued for one source. Why: a fast client must not add delay. */
const MAXIMUM_QUEUE = 8;

/** Sends one binary frame to one client. */
export type Send = (data: ArrayBuffer) => void;

/** Gives the RMS (Root Mean Square) level of a frame. Why: the meters and the history detector use it. */
export const rmsOf = (frame: Float32Array) => { let sumOfSquares = 0; for (const sample of frame) sumOfSquares += sample * sample; return Math.sqrt(sumOfSquares / frame.length); };

/** The audio mixer of the matrix. Why: the panels hear the routes. */
export class AudioHub {
  sources = new Map<number, Float32Array[]>();
  listeners = new Map<number, Set<Send>>();
  sampleClock = 0;
  levels = new Map<number, number>();
  private sweepPhase: Record<number, number> = {};
  private nextFrameTime = 0;

  constructor(private engine: Engine, private tones = true, private history: History | null = null) {}

  // ---- Clients ---------------------------------------------------------------------
  /** Adds a client that listens at station `globalPortId`. */
  addListener(globalPortId: number, send: Send) {
    let sends = this.listeners.get(globalPortId);
    if (!sends) this.listeners.set(globalPortId, sends = new Set());
    sends.add(send);
  }

  /** Removes a client. When no client is left at the station, the station stops as a source. */
  removeListener(globalPortId: number, send: Send) {
    const sends = this.listeners.get(globalPortId);
    if (!sends) return;
    sends.delete(send);
    if (!sends.size) {
      this.listeners.delete(globalPortId);
      this.sources.delete(globalPortId);
      this.history?.sourceGone(globalPortId);
    }
  }

  /** Queues one microphone frame from station `globalPortId`. Frames of the wrong size are ignored. */
  microphoneFrame(globalPortId: number, data: ArrayBuffer) {
    if (data.byteLength !== FRAME_BYTES) return;
    let queue = this.sources.get(globalPortId);
    if (!queue) this.sources.set(globalPortId, queue = []);
    const view = new DataView(data);
    const frame = new Float32Array(FRAME);
    for (let sampleIndex = 0; sampleIndex < FRAME; sampleIndex++) frame[sampleIndex] = view.getInt16(sampleIndex * 2, true) / 32768.0;
    queue.push(frame);
    if (queue.length > MAXIMUM_QUEUE) queue.shift();
  }

  // ---- Synthetic program sources ----------------------------------------------------------
  /** Gives one frame of a soft two-tone 'program' bed, with a different pitch for each port. */
  tone(globalPortId: number): Float32Array {
    const out = new Float32Array(FRAME);
    const port = this.engine.profile.venues ? this.engine.profile.port(globalPortId) : null;
    if (port && (port.local === SUB_MICROPHONE || port.local === AUXILIARY)) {
      // SUB microphone and auxiliary of a venue: the descending sweep of the Bit Spitter (SWEEP DN), 7 kilohertz down to 70 hertz each 10 s.
      for (let sampleIndex = 0; sampleIndex < FRAME; sampleIndex++) {
        const sampleNumber = this.sampleClock + sampleIndex;
        const sweepFraction = (sampleNumber / RATE) % 10 / 10;
        this.sweepPhase[globalPortId] = ((this.sweepPhase[globalPortId] ?? 0) + 2 * Math.PI * 7000 * Math.pow(0.01, sweepFraction) / RATE) % (2 * Math.PI);
        out[sampleIndex] = 0.05 * Math.sin(this.sweepPhase[globalPortId]);
      }
      return out;
    }
    const frequency = 220.0 * 2 ** ((globalPortId % 12) / 12);
    for (let sampleIndex = 0; sampleIndex < FRAME; sampleIndex++) {
      const sampleNumber = this.sampleClock + sampleIndex;
      const envelope = 0.5 + 0.5 * Math.sin(2 * Math.PI * 0.5 * sampleNumber / RATE);
      out[sampleIndex] = 0.06 * envelope * (Math.sin(2 * Math.PI * frequency * sampleNumber / RATE) + 0.5 * Math.sin(2 * Math.PI * 1.5 * frequency * sampleNumber / RATE));
    }
    return out;
  }

  /** Gives the ports that carry a synthetic tone (the remotes), or none when tones are off. */
  private synthetic(): Set<number> {
    if (!this.tones) return new Set();
    return new Set(this.engine.profile.portList.filter(port => port.kind === 'remote').map(port => port.globalPortId));
  }

  /** Publishes the live microphone levels (called approximately 8 times a second). Why: the panels show the levels. */
  meters() {
    if (!this.levels.size) return;
    for (const globalPortId of [...this.levels.keys()]) {
      if (!this.sources.has(globalPortId)) {
        const level = this.levels.get(globalPortId)! * 0.5;
        if (level < 1e-4) this.levels.delete(globalPortId); else this.levels.set(globalPortId, level);
      }
    }
    this.engine.publish({ t: 'levels', levels: Object.fromEntries([...this.levels].map(([globalPortId, level]) => [String(globalPortId), Math.round(level * 1e4) / 1e4])) });
  }

  // ---- Mixer ---------------------------------------------------------------------------------
  /** Mixes as many 20-millisecond frames as the clock time asks for. Run it each few milliseconds. */
  pump(nowSeconds: number) {
    const period = FRAME / RATE;
    if (!this.nextFrameTime) this.nextFrameTime = nowSeconds;
    if (nowSeconds - this.nextFrameTime > 0.2) this.nextFrameTime = nowSeconds;       // Far behind (the page was suspended?): start again from now.
    while (this.nextFrameTime <= nowSeconds) {
      this.nextFrameTime += period;
      if (this.listeners.size) this.tick();
      this.sampleClock += FRAME;
    }
  }

  /** Mixes one 20-millisecond frame for each listening station and sends it. */
  tick() {
    const frames = new Map<number, Float32Array>();
    for (const [globalPortId, queue] of this.sources) {
      if (queue.length) {
        const frame = queue.shift()!;
        frames.set(globalPortId, frame);
        this.levels.set(globalPortId, Math.max(rmsOf(frame), (this.levels.get(globalPortId) ?? 0) * 0.85));
      }
    }
    const syntheticPorts = this.synthetic();
    const incoming = new Map<number, { source: number; gain: number }[]>();
    for (const destination of this.listeners.keys()) incoming.set(destination, []);
    const reach = new Map<number, Set<number>>();
    for (const source of frames.keys()) reach.set(source, new Set());
    for (const route of this.engine.routes.values()) {
      if (route.gain <= 0) continue;
      reach.get(route.source)?.add(route.destination);
      if (incoming.has(route.destination) && (frames.has(route.source) || syntheticPorts.has(route.source))) incoming.get(route.destination)!.push(route);
    }
    if (this.history) {                    // The 'recently said' capture (the 2026 panel screens).
      for (const [source, frame] of frames) this.history.frame(source, frame, rmsOf(frame), reach.get(source)!);
      for (const source of [...this.history.open.keys()]) {
        if (!frames.has(source)) this.history.frame(source, new Float32Array(FRAME), 0.0, new Set());
      }
    }
    for (const [destination, routesIn] of incoming) {
      if (!routesIn.length) continue;
      const mix = new Float32Array(FRAME);
      for (const route of routesIn) {
        const sourceFrame = frames.get(route.source) ?? this.tone(route.source);
        for (let sampleIndex = 0; sampleIndex < FRAME; sampleIndex++) mix[sampleIndex] += sourceFrame[sampleIndex] * route.gain;
      }
      const out = new ArrayBuffer(FRAME_BYTES);
      const view = new DataView(out);
      for (let sampleIndex = 0; sampleIndex < FRAME; sampleIndex++) view.setInt16(sampleIndex * 2, Math.trunc(Math.max(-1, Math.min(1, mix[sampleIndex])) * 32767), true);
      for (const send of [...(this.listeners.get(destination) ?? [])]) {
        try { send(out.slice(0)); } catch { /* A connection that closes. The disconnect removes it. */ }
      }
    }
  }
}
