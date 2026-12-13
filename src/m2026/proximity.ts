/**
 * The acoustic proximity of MicroCOM 2026, on the panel side.
 *
 * - While this panel has intercom audio on, it answers the calibration blips of the engine.
 * - When the blip is for this panel, the panel plays a short, quiet tone in the 18-19.5 kHz band through the speaker.
 * - Else, the panel measures that band on a raw microphone capture (echo cancellation, noise suppression and AGC off,
 *   at the device sample rate). It compares the blip with the noise just before it and reports {t:'heard', snr}.
 * - The engine turns the reports into same-room pairs ({t:'near'}).
 *
 * Why a separate file: the audio side of proximity is one job. The panel page starts it with the audio.
 */
import type { Store } from '../matrix/store';
import type { Blip } from '../matrix/types';
import type { MatrixClient } from '../matrix/ws';
import { bandPower, blipFreq, blipSnr, type BlockPower } from './goertzel';

/** The samples in one measured block. */
const BLOCK = 1024;
/** The AudioWorklet that sends the microphone in blocks of BLOCK samples. */
const TAP = `
class Tap extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(${BLOCK}); this.n = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      this.buf[this.n++] = ch[i];
      if (this.n === ${BLOCK}) {
        this.port.postMessage({ t: currentTime, x: this.buf }, [this.buf.buffer]);
        this.buf = new Float32Array(${BLOCK}); this.n = 0;
      }
    }
    return true;
  }
}
registerProcessor('m26-tap', Tap);
`;

/** The level of the blip: ≈ -26 dBFS. It is quiet, and above the hearing range of most adults. */
export const BLIP_LEVEL = 0.05;

/** The state of the proximity agent, for the panel's status line. */
export interface ProxStatus {
  state: 'off' | 'starting' | 'on' | 'unsupported' | 'error';
  rate: number; note: string;
  emitted: number; measured: number; lastSnr: number | null; lastEmitter: number | null;
}

/** A blip that waits for its measurement. */
interface Pending { blip: Blip; t: number; done: boolean }

/** The proximity agent of one panel page. Why: the engine needs the reports of the panels to find the same-room pairs. */
export class ProximityAgent {
  status: ProxStatus = { state: 'off', rate: 0, note: '', emitted: 0, measured: 0, lastSnr: null, lastEmitter: null };
  onChange: (() => void) | null = null;
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private blocks: BlockPower[] = [];
  private pending: Pending[] = [];
  private unsub: (() => void) | null = null;

  /** `gid()` gives the station whose audio this page has joined (null = audio off). */
  constructor(private store: Store, private client: MatrixClient, private gid: () => number | null) {}

  /** True while the agent starts or runs. */
  get running() { return this.status.state === 'on' || this.status.state === 'starting'; }

  /** Starts the raw microphone capture and the blip subscription. */
  async start() {
    if (this.running) return;
    this.set({ state: 'starting', note: '' });
    this.unsub = this.store.subscribe((t, data) => { if (t === 'blip') this.onBlip(data as Blip); });
    try {
      this.ctx = new AudioContext({ latencyHint: 'interactive' });
      const rate = this.ctx.sampleRate;
      if (rate < 40000) { this.set({ state: 'unsupported', rate, note: `device runs at ${rate} Hz; the 18–19.5 kHz band needs ≥ 40 kHz` }); return; }
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } });
      const url = URL.createObjectURL(new Blob([TAP], { type: 'text/javascript' }));
      await this.ctx.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);
      const src = this.ctx.createMediaStreamSource(this.stream);
      const tap = new AudioWorkletNode(this.ctx, 'm26-tap', { numberOfInputs: 1, numberOfOutputs: 0 });
      tap.port.onmessage = e => this.onBlock(e.data as { t: number; x: Float32Array });
      src.connect(tap);
      await this.ctx.resume();
      this.set({ state: 'on', rate, note: '' });
    } catch (e) {
      this.set({ state: 'error', note: (e as Error).message });
      this.stopAudio();
    }
  }

  /** Stops the agent. */
  stop() {
    this.unsub?.();
    this.unsub = null;
    this.stopAudio();
    this.pending = [];
    this.set({ state: 'off', note: '' });
  }

  /** Closes the audio context and the microphone. */
  private stopAudio() {
    this.stream?.getTracks().forEach(t => t.stop());
    void this.ctx?.close();
    this.ctx = null;
    this.stream = null;
  }

  /** Changes the status and calls onChange. */
  private set(p: Partial<ProxStatus>) { Object.assign(this.status, p); this.onChange?.(); }

  /** Handles a blip from the engine: plays it (when it is ours) or measures it (when it is another panel's). */
  onBlip(b: Blip) {
    const me = this.gid();
    if (!me || !this.ctx || this.status.state !== 'on') return;
    if (b.gid === me) this.emit(b);
    else this.pending.push({ blip: b, t: this.ctx.currentTime, done: false });
  }

  /** Plays the blip tone at its time. */
  private emit(b: Blip) {
    const ctx = this.ctx!;
    const f = blipFreq(b.band);
    const t0 = ctx.currentTime + b.in;
    const osc = ctx.createOscillator();
    osc.frequency.value = f;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(BLIP_LEVEL, t0 + 0.012);
    g.gain.setValueAtTime(BLIP_LEVEL, t0 + b.dur - 0.012);
    g.gain.linearRampToValueAtTime(0, t0 + b.dur);
    osc.connect(g).connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + b.dur + 0.02);
    this.set({ emitted: this.status.emitted + 1 });
  }

  /** Adds the band power of one microphone block and reports each blip whose window has ended. */
  private onBlock(m: { t: number; x: Float32Array }) {
    if (!this.pending.length || !this.ctx) return;
    const band = this.pending[0].blip.band;
    this.blocks.push({ t: m.t, p: bandPower(m.x, this.ctx.sampleRate, band, blipFreq(band)) });
    const now = this.ctx.currentTime;
    for (const p of this.pending) {
      const { blip } = p;
      if (p.done || now < p.t + blip.in + blip.dur + 0.3) continue;
      p.done = true;
      // Baseline: from the announcement until just before the blip. Window: the blip (+ a margin for the network).
      const snr = blipSnr(this.blocks, p.t + 0.05, p.t + blip.in - 0.05, p.t + blip.in - 0.02, p.t + blip.in + blip.dur + 0.2);
      const me = this.gid();
      if (snr !== null && me) {
        this.client.send({ t: 'heard', gid: me, blip: blip.id, emitter: blip.gid, snr });
        this.set({ measured: this.status.measured + 1, lastSnr: snr, lastEmitter: blip.gid });
      }
    }
    this.pending = this.pending.filter(p => !p.done);
    if (!this.pending.length) this.blocks = [];
    else this.blocks = this.blocks.filter(b => b.t > now - 4);
  }
}
