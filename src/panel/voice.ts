/**
 * The real intercom audio of a panel. The browser microphone feeds the matrix input of this station, and the page plays
 * the matrix output of the station (the voices of other people that the engine's crosspoints mix). The transport is the
 * WebSocket of the panel: 16 kHz mono int16, binary frames of 320 samples (20 milliseconds) in the two directions.
 *
 * Why a separate file: the audio is one job. panel/main.ts and strip/main.ts use it.
 */
import type { Store } from '../matrix/store';
import type { MatrixClient } from '../matrix/ws';

/** The sample rate of the wire audio, in hertz. Why: the engine mixes at 16 kHz. */
export const RATE = 16000;
/** The samples in each frame (20 milliseconds at 16 kHz). Why: the engine expects this frame size. */
export const FRAME = 320;

/**
 * The source of the two AudioWorklet processors: 'mcom-mic' (the microphone to 16 kHz frames) and 'mcom-spk' (16 kHz
 * frames to the device rate, with a jitter buffer of approximately 60 milliseconds). Why: a worklet must load from a
 * URL (Uniform Resource Locator), so the page makes a Blob URL of this text.
 */
const WORKLETS = `
const RATE = ${RATE}, FRAME = ${FRAME};
// Microphone: one-pole anti-alias low-pass, then linear-interpolated resampling to 16 kilohertz, posted in 20 milliseconds frames.
class MicrophoneProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.step = sampleRate / RATE;            // input samples per output sample
    this.smoothing = Math.min(1, 2 * Math.PI * 7000 / sampleRate);
    this.lowPassed = 0; this.previous = 0; this.inputPosition = 0; this.outputPosition = 1;
    this.frame = new Int16Array(FRAME); this.frameLength = 0;
  }
  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (!channel) return true;
    for (let sampleIndex = 0; sampleIndex < channel.length; sampleIndex++) {
      this.lowPassed += this.smoothing * (channel[sampleIndex] - this.lowPassed);
      this.inputPosition += 1;
      while (this.outputPosition <= this.inputPosition) {              // output position falls between the previous input and this input
        const sample = this.previous + (this.lowPassed - this.previous) * (this.outputPosition - (this.inputPosition - 1));
        this.frame[this.frameLength++] = Math.max(-32768, Math.min(32767, Math.round(sample * 32767)));
        if (this.frameLength === FRAME) {
          this.port.postMessage(this.frame.buffer, [this.frame.buffer]);
          this.frame = new Int16Array(FRAME); this.frameLength = 0;
        }
        this.outputPosition += this.step;
      }
      this.previous = this.lowPassed;
    }
    return true;
  }
}
// Speaker: 16 kilohertz frames queued (approximately 60 milliseconds jitter buffer), linear-interpolated up to the device rate.
class SpeakerProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.queue = []; this.current = null; this.readIndex = 0;
    this.step = RATE / sampleRate; this.fraction = 0; this.earlier = 0; this.later = 0; this.primed = false;
    this.port.onmessage = message => {
      this.queue.push(new Int16Array(message.data));
      if (this.queue.length > 12) this.queue.splice(0, this.queue.length - 6);   // drift: drop the backlog
    };
  }
  next() {
    if (!this.current || this.readIndex >= this.current.length) { this.current = this.queue.shift() || null; this.readIndex = 0; }
    if (!this.current) return null;
    return this.current[this.readIndex++] / 32768;
  }
  process(_inputs, outputs) {
    const output = outputs[0][0];
    if (!this.primed && this.queue.length >= 3) this.primed = true;
    for (let sampleIndex = 0; sampleIndex < output.length; sampleIndex++) {
      if (!this.primed) { this.later *= 0.98; output[sampleIndex] = this.later; continue; }
      this.fraction += this.step;
      while (this.fraction >= 1) {
        this.fraction -= 1;
        const sample = this.next();
        if (sample === null) { this.primed = false; break; }
        this.earlier = this.later; this.later = sample;
      }
      output[sampleIndex] = this.earlier + (this.later - this.earlier) * this.fraction;
    }
    return true;
  }
}
registerProcessor('mcom-mic', MicrophoneProcessor);
registerProcessor('mcom-spk', SpeakerProcessor);
`;

/** The state of the audio. Why: the voice card shows it. */
export type VoiceState = 'off' | 'starting' | 'on' | 'error';

/**
 * The audio of one panel: the microphone capture, the speaker playback, the meters and the mute.
 *
 * Why: a person must hear and talk through the matrix in a browser, without other software.
 */
export class Voice {
  state: VoiceState = 'off';
  error = '';
  muted = false;
  globalPortId: number | null = null;
  microphoneLevel = 0;
  outputLevel = 0;
  onChange: (() => void) | null = null;
  private context: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private speaker: AudioWorkletNode | null = null;
  private microphoneAnalyser: AnalyserNode | null = null;
  private outputAnalyser: AnalyserNode | null = null;
  private outputGain: GainNode | null = null;
  private gainValue = 1;
  private meterTimer: ReturnType<typeof setInterval> | null = null;

  /**
   * Joins the audio again after each reconnect, and sends the binary frames of the engine to the speaker. Why: the
   * engine forgets the audio members when the socket drops.
   */
  constructor(store: Store, private client: MatrixClient) {
    // The engine forgets the audio members when the socket drops. Join again after each reconnect.
    store.subscribe(topic => { if (topic === 'hello' && this.state === 'on' && this.globalPortId) client.send({ t: 'audio', on: true, gid: this.globalPortId }); });
    client.onBinary = frame => { this.speaker?.port.postMessage(frame, [frame]); };
  }

  /**
   * Gives the reason why the browser cannot capture the microphone, or null. Why: the microphone needs a secure context
   * (HTTPS (HyperText Transfer Protocol Secure) or localhost) and AudioWorklet.
   */
  static supported(): string | null {
    if (!window.isSecureContext) return 'Microphone access needs HTTPS: open the https:// panel link.';
    if (!navigator.mediaDevices?.getUserMedia) return 'This browser cannot capture the microphone.';
    if (typeof AudioWorkletNode === 'undefined') return 'This browser has no AudioWorklet support.';
    return null;
  }

  /**
   * Starts the microphone and the speaker for port `globalPortId` and tells the engine. Why: the Join intercom audio
   * button.
   */
  async join(globalPortId: number) {
    const why = Voice.supported();
    if (why) { this.fail(why); return; }
    this.globalPortId = globalPortId;
    this.set('starting');
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
      const context = this.context = new AudioContext({ latencyHint: 'interactive' });
      const url = URL.createObjectURL(new Blob([WORKLETS], { type: 'text/javascript' }));
      await context.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);
      const source = context.createMediaStreamSource(this.stream);
      const microphone = new AudioWorkletNode(context, 'mcom-mic', { numberOfInputs: 1, numberOfOutputs: 0 });
      microphone.port.onmessage = messageEvent => { if (!this.muted) this.client.sendBinary(messageEvent.data as ArrayBuffer); };
      this.microphoneAnalyser = context.createAnalyser(); this.microphoneAnalyser.fftSize = 512;
      source.connect(microphone); source.connect(this.microphoneAnalyser);
      this.speaker = new AudioWorkletNode(context, 'mcom-spk', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1] });
      this.outputAnalyser = context.createAnalyser(); this.outputAnalyser.fftSize = 512;
      this.outputGain = context.createGain();
      this.outputGain.gain.value = this.gainValue;
      this.speaker.connect(this.outputGain).connect(this.outputAnalyser).connect(context.destination);
      await context.resume();
      this.client.send({ t: 'audio', on: true, gid: globalPortId });
      this.meterTimer = setInterval(() => this.meter(), 80);
      this.set('on');
    } catch (error) {
      this.leave();
      this.fail(error instanceof DOMException && error.name === 'NotAllowedError'
        ? 'Microphone permission was refused.' : `Audio failed: ${(error as Error).message}`);
    }
  }

  /** Stops the audio and tells the engine. Why: the Leave audio button, and a failed join. */
  leave() {
    this.client.send({ t: 'audio', on: false });
    if (this.meterTimer) clearInterval(this.meterTimer);
    this.meterTimer = null;
    this.stream?.getTracks().forEach(track => track.stop());
    void this.context?.close();
    this.context = this.stream = this.speaker = this.microphoneAnalyser = this.outputAnalyser = this.outputGain = null;
    this.microphoneLevel = this.outputLevel = 0;
    if (this.state !== 'error') this.set('off');
  }

  /**
   * Sets the earpiece or speaker level (0 … 1), for example from the HEADSET knob of the turret. Why: the level
   * changes in 20 milliseconds without a click.
   */
  setOutputGain(level: number) {
    this.gainValue = level;
    if (this.outputGain && this.context) this.outputGain.gain.setTargetAtTime(level, this.context.currentTime, 0.02);
  }

  /** Mutes or unmutes the microphone. Why: the Mute microphone button. A muted microphone sends no frames. */
  setMuted(muted: boolean) {
    this.muted = muted;
    this.stream?.getAudioTracks().forEach(track => { track.enabled = !muted; });
    this.onChange?.();
  }

  /**
   * Measures the RMS (Root Mean Square) level of the microphone and of the speaker. Why: the voice card shows the
   * two meters (each 80 milliseconds).
   */
  private meter() {
    const rootMeanSquare = (analyser: AnalyserNode | null) => {
      if (!analyser) return 0;
      const samples = new Float32Array(analyser.fftSize);
      analyser.getFloatTimeDomainData(samples);
      return Math.sqrt(samples.reduce((total, level) => total + level * level, 0) / samples.length);
    };
    this.microphoneLevel = this.muted ? 0 : rootMeanSquare(this.microphoneAnalyser);
    this.outputLevel = rootMeanSquare(this.outputAnalyser);
    this.onChange?.();
  }

  /** Sets the state and tells the listener. Why: the voice card follows the state. */
  private set(state: VoiceState) { this.state = state; if (state !== 'error') this.error = ''; this.onChange?.(); }
  /** Sets the error state with a message. Why: the voice card shows why the audio failed. */
  private fail(message: string) { this.error = message; this.state = 'error'; this.onChange?.(); }
}
