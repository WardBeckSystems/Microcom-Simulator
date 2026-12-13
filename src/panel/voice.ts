/**
 * The real intercom audio of a panel. The browser mic feeds the matrix input of this station, and the page plays the
 * matrix output of the station (the voices of other people that the engine's crosspoints mix). The transport is the
 * WebSocket of the panel: 16 kHz mono int16, binary frames of 320 samples (20 ms) in the two directions.
 *
 * Why a separate file: the audio is one job. panel/main.ts and strip/main.ts use it.
 */
import type { Store } from '../matrix/store';
import type { MatrixClient } from '../matrix/ws';

/** The sample rate of the wire audio, in Hz. Why: the engine mixes at 16 kHz. */
export const RATE = 16000;
/** The samples in each frame (20 ms at 16 kHz). Why: the engine expects this frame size. */
export const FRAME = 320;

/**
 * The source of the two AudioWorklet processors: 'mcom-mic' (the mic to 16 kHz frames) and 'mcom-spk' (16 kHz frames
 * to the device rate, with a jitter buffer of approx. 60 ms). Why: a worklet must load from a URL, so the page makes
 * a Blob URL of this text.
 */
const WORKLETS = `
const RATE = ${RATE}, FRAME = ${FRAME};
// Mic: one-pole anti-alias low-pass, then linear-interpolated resampling to 16 kHz, posted in 20 ms frames.
class MicProc extends AudioWorkletProcessor {
  constructor() {
    super();
    this.step = sampleRate / RATE;            // input samples per output sample
    this.alpha = Math.min(1, 2 * Math.PI * 7000 / sampleRate);
    this.lp = 0; this.prev = 0; this.i = 0; this.t = 1;
    this.buf = new Int16Array(FRAME); this.n = 0;
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let k = 0; k < ch.length; k++) {
      this.lp += this.alpha * (ch[k] - this.lp);
      this.i += 1;
      while (this.t <= this.i) {              // output position falls between input i-1 and i
        const v = this.prev + (this.lp - this.prev) * (this.t - (this.i - 1));
        this.buf[this.n++] = Math.max(-32768, Math.min(32767, Math.round(v * 32767)));
        if (this.n === FRAME) {
          this.port.postMessage(this.buf.buffer, [this.buf.buffer]);
          this.buf = new Int16Array(FRAME); this.n = 0;
        }
        this.t += this.step;
      }
      this.prev = this.lp;
    }
    return true;
  }
}
// Speaker: 16 kHz frames queued (~60 ms jitter buffer), linear-interpolated up to the device rate.
class SpkProc extends AudioWorkletProcessor {
  constructor() {
    super();
    this.q = []; this.cur = null; this.idx = 0;
    this.step = RATE / sampleRate; this.frac = 0; this.a = 0; this.b = 0; this.primed = false;
    this.port.onmessage = e => {
      this.q.push(new Int16Array(e.data));
      if (this.q.length > 12) this.q.splice(0, this.q.length - 6);   // drift: drop backlog
    };
  }
  next() {
    if (!this.cur || this.idx >= this.cur.length) { this.cur = this.q.shift() || null; this.idx = 0; }
    if (!this.cur) return null;
    return this.cur[this.idx++] / 32768;
  }
  process(_in, outputs) {
    const out = outputs[0][0];
    if (!this.primed && this.q.length >= 3) this.primed = true;
    for (let k = 0; k < out.length; k++) {
      if (!this.primed) { this.b *= 0.98; out[k] = this.b; continue; }
      this.frac += this.step;
      while (this.frac >= 1) {
        this.frac -= 1;
        const v = this.next();
        if (v === null) { this.primed = false; break; }
        this.a = this.b; this.b = v;
      }
      out[k] = this.a + (this.b - this.a) * this.frac;
    }
    return true;
  }
}
registerProcessor('mcom-mic', MicProc);
registerProcessor('mcom-spk', SpkProc);
`;

/** The state of the audio. Why: the voice card shows it. */
export type VoiceState = 'off' | 'starting' | 'on' | 'error';

/**
 * The audio of one panel: the mic capture, the speaker playback, the meters and the mute.
 *
 * Why: a person must hear and talk through the matrix in a browser, without other software.
 */
export class Voice {
  state: VoiceState = 'off';
  error = '';
  muted = false;
  gid: number | null = null;
  micLevel = 0;
  outLevel = 0;
  onChange: (() => void) | null = null;
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private spk: AudioWorkletNode | null = null;
  private micAn: AnalyserNode | null = null;
  private outAn: AnalyserNode | null = null;
  private outGain: GainNode | null = null;
  private gainValue = 1;
  private meterTimer: ReturnType<typeof setInterval> | null = null;

  /**
   * Joins the audio again after each reconnect, and sends the binary frames of the engine to the speaker. Why: the
   * engine forgets the audio members when the socket drops.
   */
  constructor(store: Store, private client: MatrixClient) {
    // The engine forgets the audio members when the socket drops. Join again after each reconnect.
    store.subscribe(t => { if (t === 'hello' && this.state === 'on' && this.gid) client.send({ t: 'audio', on: true, gid: this.gid }); });
    client.onBinary = buf => { this.spk?.port.postMessage(buf, [buf]); };
  }

  /**
   * Gives the reason why the browser cannot capture the mic, or null. Why: the mic needs a secure context (HTTPS or
   * localhost) and AudioWorklet.
   */
  static supported(): string | null {
    if (!window.isSecureContext) return 'Microphone access needs HTTPS: open the https:// panel link.';
    if (!navigator.mediaDevices?.getUserMedia) return 'This browser cannot capture the microphone.';
    if (typeof AudioWorkletNode === 'undefined') return 'This browser has no AudioWorklet support.';
    return null;
  }

  /** Starts the mic and the speaker for port `gid` and tells the engine. Why: the Join intercom audio button. */
  async join(gid: number) {
    const why = Voice.supported();
    if (why) { this.fail(why); return; }
    this.gid = gid;
    this.set('starting');
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
      const ctx = this.ctx = new AudioContext({ latencyHint: 'interactive' });
      const url = URL.createObjectURL(new Blob([WORKLETS], { type: 'text/javascript' }));
      await ctx.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);
      const src = ctx.createMediaStreamSource(this.stream);
      const mic = new AudioWorkletNode(ctx, 'mcom-mic', { numberOfInputs: 1, numberOfOutputs: 0 });
      mic.port.onmessage = e => { if (!this.muted) this.client.sendBinary(e.data as ArrayBuffer); };
      this.micAn = ctx.createAnalyser(); this.micAn.fftSize = 512;
      src.connect(mic); src.connect(this.micAn);
      this.spk = new AudioWorkletNode(ctx, 'mcom-spk', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1] });
      this.outAn = ctx.createAnalyser(); this.outAn.fftSize = 512;
      this.outGain = ctx.createGain();
      this.outGain.gain.value = this.gainValue;
      this.spk.connect(this.outGain).connect(this.outAn).connect(ctx.destination);
      await ctx.resume();
      this.client.send({ t: 'audio', on: true, gid });
      this.meterTimer = setInterval(() => this.meter(), 80);
      this.set('on');
    } catch (e) {
      this.leave();
      this.fail(e instanceof DOMException && e.name === 'NotAllowedError'
        ? 'Microphone permission was refused.' : `Audio failed: ${(e as Error).message}`);
    }
  }

  /** Stops the audio and tells the engine. Why: the Leave audio button, and a failed join. */
  leave() {
    this.client.send({ t: 'audio', on: false });
    if (this.meterTimer) clearInterval(this.meterTimer);
    this.meterTimer = null;
    this.stream?.getTracks().forEach(t => t.stop());
    void this.ctx?.close();
    this.ctx = this.stream = this.spk = this.micAn = this.outAn = this.outGain = null;
    this.micLevel = this.outLevel = 0;
    if (this.state !== 'error') this.set('off');
  }

  /**
   * Sets the earpiece or speaker level (0 … 1), for example from the HEADSET knob of the turret. Why: the level
   * changes in 20 ms without a click.
   */
  setOutputGain(v: number) {
    this.gainValue = v;
    if (this.outGain && this.ctx) this.outGain.gain.setTargetAtTime(v, this.ctx.currentTime, 0.02);
  }

  /** Mutes or unmutes the mic. Why: the Mute mic button. A muted mic sends no frames. */
  setMuted(m: boolean) {
    this.muted = m;
    this.stream?.getAudioTracks().forEach(t => { t.enabled = !m; });
    this.onChange?.();
  }

  /** Measures the RMS level of the mic and of the speaker. Why: the voice card shows the two meters (each 80 ms). */
  private meter() {
    const rms = (an: AnalyserNode | null) => {
      if (!an) return 0;
      const d = new Float32Array(an.fftSize);
      an.getFloatTimeDomainData(d);
      return Math.sqrt(d.reduce((a, v) => a + v * v, 0) / d.length);
    };
    this.micLevel = this.muted ? 0 : rms(this.micAn);
    this.outLevel = rms(this.outAn);
    this.onChange?.();
  }

  /** Sets the state and tells the listener. Why: the voice card follows the state. */
  private set(s: VoiceState) { this.state = s; if (s !== 'error') this.error = ''; this.onChange?.(); }
  /** Sets the error state with a message. Why: the voice card shows why the audio failed. */
  private fail(msg: string) { this.error = msg; this.state = 'error'; this.onChange?.(); }
}
