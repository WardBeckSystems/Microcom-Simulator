/**
 * The acoustic proximity of MicroCOM 2026, on the panel side.
 *
 * - While this panel has intercom audio on, it answers the calibration blips of the engine.
 * - When the blip is for this panel, the panel plays a short, quiet tone in the 18-19.5 kHz band through the speaker.
 * - Else, the panel measures that band on a raw microphone capture (echo cancellation, noise suppression and AGC (Automatic Gain Control) off,
 *   at the device sample rate). It compares the blip with the noise just before it and reports {t:'heard', snr}.
 * - The engine turns the reports into same-room pairs ({t:'near'}).
 *
 * Why a separate file: the audio side of proximity is one job. The panel page starts it with the audio.
 */
import type { Store } from '../matrix/store';
import type { Blip } from '../matrix/types';
import type { MatrixClient } from '../matrix/ws';
import { bandPower, blipFrequency, blipSnr, type BlockPower } from './goertzel';

/** The samples in one measured block. */
const BLOCK = 1024;
/** The AudioWorklet that sends the microphone in blocks of BLOCK samples. */
const TAP = `
class Tap extends AudioWorkletProcessor {
  constructor() { super(); this.samples = new Float32Array(${BLOCK}); this.sampleCount = 0; }
  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (!channel) return true;
    for (let position = 0; position < channel.length; position++) {
      this.samples[this.sampleCount++] = channel[position];
      if (this.sampleCount === ${BLOCK}) {
        this.port.postMessage({ time: currentTime, samples: this.samples }, [this.samples.buffer]);
        this.samples = new Float32Array(${BLOCK}); this.sampleCount = 0;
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
export interface ProximityStatus {
  state: 'off' | 'starting' | 'on' | 'unsupported' | 'error';
  rate: number; note: string;
  emitted: number; measured: number; lastSnr: number | null; lastEmitter: number | null;
}

/** A blip that waits for its measurement. */
interface Pending { blip: Blip; time: number; done: boolean }

/** The proximity agent of one panel page. Why: the engine needs the reports of the panels to find the same-room pairs. */
export class ProximityAgent {
  status: ProximityStatus = { state: 'off', rate: 0, note: '', emitted: 0, measured: 0, lastSnr: null, lastEmitter: null };
  onChange: (() => void) | null = null;
  private audioContext: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private blocks: BlockPower[] = [];
  private pending: Pending[] = [];
  private unsubscribe: (() => void) | null = null;

  /** `port()` gives the station whose audio this page has joined (null = audio off). */
  constructor(private store: Store, private client: MatrixClient, private globalPortId: () => number | null) {}

  /** True while the agent starts or runs. */
  get running() { return this.status.state === 'on' || this.status.state === 'starting'; }

  /** Starts the raw microphone capture and the blip subscription. */
  async start() {
    if (this.running) return;
    this.set({ state: 'starting', note: '' });
    this.unsubscribe = this.store.subscribe((topic, data) => { if (topic === 'blip') this.onBlip(data as Blip); });
    try {
      this.audioContext = new AudioContext({ latencyHint: 'interactive' });
      const rate = this.audioContext.sampleRate;
      if (rate < 40000) { this.set({ state: 'unsupported', rate, note: `device runs at ${rate} Hz; the 18–19.5 kHz band needs ≥ 40 kHz` }); return; }
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } });
      const url = URL.createObjectURL(new Blob([TAP], { type: 'text/javascript' }));
      await this.audioContext.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);
      const source = this.audioContext.createMediaStreamSource(this.stream);
      const tap = new AudioWorkletNode(this.audioContext, 'm26-tap', { numberOfInputs: 1, numberOfOutputs: 0 });
      tap.port.onmessage = event => this.onBlock(event.data as { time: number; samples: Float32Array });
      source.connect(tap);
      await this.audioContext.resume();
      this.set({ state: 'on', rate, note: '' });
    } catch (event) {
      this.set({ state: 'error', note: (event as Error).message });
      this.stopAudio();
    }
  }

  /** Stops the agent. */
  stop() {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.stopAudio();
    this.pending = [];
    this.set({ state: 'off', note: '' });
  }

  /** Closes the audio context and the microphone. */
  private stopAudio() {
    this.stream?.getTracks().forEach(track => track.stop());
    void this.audioContext?.close();
    this.audioContext = null;
    this.stream = null;
  }

  /** Changes the status and calls onChange. */
  private set(changes: Partial<ProximityStatus>) { Object.assign(this.status, changes); this.onChange?.(); }

  /** Handles a blip from the engine: plays it (when it is ours) or measures it (when it is another panel's). */
  onBlip(blip: Blip) {
    const me = this.globalPortId();
    if (!me || !this.audioContext || this.status.state !== 'on') return;
    if (blip.gid === me) this.emit(blip);
    else this.pending.push({ blip: blip, time: this.audioContext.currentTime, done: false });
  }

  /** Plays the blip tone at its time. */
  private emit(blip: Blip) {
    const audioContext = this.audioContext!;
    const frequency = blipFrequency(blip.band);
    const startTime = audioContext.currentTime + blip.in;
    const oscillator = audioContext.createOscillator();
    oscillator.frequency.value = frequency;
    const gain = audioContext.createGain();
    gain.gain.setValueAtTime(0, startTime);
    gain.gain.linearRampToValueAtTime(BLIP_LEVEL, startTime + 0.012);
    gain.gain.setValueAtTime(BLIP_LEVEL, startTime + blip.dur - 0.012);
    gain.gain.linearRampToValueAtTime(0, startTime + blip.dur);
    oscillator.connect(gain).connect(audioContext.destination);
    oscillator.start(startTime);
    oscillator.stop(startTime + blip.dur + 0.02);
    this.set({ emitted: this.status.emitted + 1 });
  }

  /** Adds the band power of one microphone block and reports each blip whose window has ended. */
  private onBlock(message: { time: number; samples: Float32Array }) {
    if (!this.pending.length || !this.audioContext) return;
    const band = this.pending[0].blip.band;
    this.blocks.push({ time: message.time, power: bandPower(message.samples, this.audioContext.sampleRate, band, blipFrequency(band)) });
    const now = this.audioContext.currentTime;
    for (const waiting of this.pending) {
      const { blip } = waiting;
      if (waiting.done || now < waiting.time + blip.in + blip.dur + 0.3) continue;
      waiting.done = true;
      // Baseline: from the announcement until just before the blip. Window: the blip (+ a margin for the network).
      const snr = blipSnr(this.blocks, waiting.time + 0.05, waiting.time + blip.in - 0.05, waiting.time + blip.in - 0.02, waiting.time + blip.in + blip.dur + 0.2);
      const me = this.globalPortId();
      if (snr !== null && me) {
        this.client.send({ t: 'heard', gid: me, blip: blip.id, emitter: blip.gid, snr });
        this.set({ measured: this.status.measured + 1, lastSnr: snr, lastEmitter: blip.gid });
      }
    }
    this.pending = this.pending.filter(waiting => !waiting.done);
    if (!this.pending.length) this.blocks = [];
    else this.blocks = this.blocks.filter(block => block.time > now - 4);
  }
}
