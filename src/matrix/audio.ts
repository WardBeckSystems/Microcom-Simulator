/**
 * The Web Audio monitor: it plays the mix that the output of a destination port receives.
 *
 * - It makes a source node only when the input feeds the monitored port.
 * - The crosspoint gains ramp (approximately 20 milliseconds) on a change.
 *
 * Why a separate file: the audio graph is one job, apart from the pure mix logic (`audioMix.ts`). `monitor.ts` uses it.
 */
import { toneFrequency, type MixEntry, type SourceKind } from './audioMix';

/** The gain ramp time, in s. */
const RAMP = 0.02;

/** The audio node of one port input and its stop function. */
interface SourceNode { kind: SourceKind; out: AudioNode; stop: () => void }
/** One crosspoint in the monitor: its gain node, its source, and a pending dispose. */
interface Crosspoint { gain: GainNode; source: SourceNode | null; target: number; dispose?: ReturnType<typeof setTimeout> }

/** The audio monitor of the matrix page. Why: the operator hears what a port receives. */
export class AudioEngine {
  context: AudioContext | null = null;
  private master!: GainNode;
  private analyser!: AnalyserNode;
  private crosspoints = new Map<number, Crosspoint>();
  private kinds = new Map<number, SourceKind>();
  private files = new Map<number, AudioBuffer>();
  private fileNames = new Map<number, string>();
  private pink: AudioBuffer | null = null;
  private microphoneStream: MediaStream | null = null;
  private meterSamples = new Float32Array(2048);
  defaultKind: SourceKind = 'tone';
  microphoneGlobalPortId: number | null = null;
  slice = 64;
  volume = 0.5;
  muted = false;

  /** True when the audio context exists. */
  get enabled() { return !!this.context; }

  /** Makes the audio context, the master gain and the limiter. Call it from a user gesture. */
  async enable() {
    if (this.context) { await this.context.resume(); return; }
    const context = new AudioContext({ latencyHint: 'interactive' });
    this.context = context;
    this.master = context.createGain();
    this.master.gain.value = this.muted ? 0 : this.volume;
    const limiter = context.createDynamicsCompressor();
    limiter.threshold.value = -6; limiter.knee.value = 4; limiter.ratio.value = 12;
    limiter.attack.value = 0.003; limiter.release.value = 0.1;
    this.analyser = context.createAnalyser();
    this.analyser.fftSize = 2048;
    this.master.connect(limiter).connect(this.analyser).connect(context.destination);
    await context.resume();
  }

  /** Gives the source kind of port `globalPortId` (its override, else the default). */
  sourceKind(globalPortId: number): SourceKind {
    if (this.microphoneGlobalPortId === globalPortId) return 'mic';
    const override = this.kinds.get(globalPortId);
    if (override === 'mic') return this.defaultKind;     // The microphone moved to another port.
    return override ?? this.defaultKind;
  }

  hasOverride(globalPortId: number) { return this.kinds.has(globalPortId) || this.microphoneGlobalPortId === globalPortId; }
  fileName(globalPortId: number) { return this.fileNames.get(globalPortId); }

  setVolume(volume: number) { this.volume = volume; this.applyMaster(); }
  setMuted(muted: boolean) { this.muted = muted; this.applyMaster(); }
  /** Applies the volume and the mute to the master gain. */
  private applyMaster() {
    if (!this.context) return;
    this.master.gain.setTargetAtTime(this.muted ? 0 : this.volume, this.context.currentTime, RAMP / 3);
  }

  /** Selects the source of a port ('default' clears the override). */
  async setSource(globalPortId: number, kind: SourceKind | 'default') {
    if (kind === 'mic') {
      await this.ensureMicrophone();
      const previous = this.microphoneGlobalPortId;
      this.microphoneGlobalPortId = globalPortId;
      this.kinds.set(globalPortId, 'mic');
      if (previous !== null && previous !== globalPortId) { this.kinds.delete(previous); this.rebuild(previous); }
    } else {
      if (this.microphoneGlobalPortId === globalPortId) this.microphoneGlobalPortId = null;
      if (kind === 'default') this.kinds.delete(globalPortId); else this.kinds.set(globalPortId, kind);
    }
    this.rebuild(globalPortId);
  }

  /** Sets the default source kind of all ports. */
  setDefaultKind(kind: SourceKind) {
    this.defaultKind = kind;
    for (const globalPortId of this.crosspoints.keys()) if (!this.hasOverride(globalPortId)) this.rebuild(globalPortId);
  }

  /** Loads an audio file as the source of port `globalPortId`. */
  async loadFile(globalPortId: number, file: File) {
    if (!this.context) await this.enable();
    const data = await file.arrayBuffer();
    this.files.set(globalPortId, await this.context!.decodeAudioData(data));
    this.fileNames.set(globalPortId, file.name);
    this.kinds.set(globalPortId, 'file');
    if (this.microphoneGlobalPortId === globalPortId) this.microphoneGlobalPortId = null;
    this.rebuild(globalPortId);
  }

  /** Opens the microphone when it is not open. */
  private async ensureMicrophone() {
    if (this.microphoneStream) return;
    this.microphoneStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: false } });
  }

  /** Applies a new mix for the monitored port (the entries from computeMix). */
  setMix(mix: MixEntry[]) {
    const context = this.context;
    if (!context) return;
    const now = context.currentTime;
    const want = new Map(mix.map(entry => [entry.source, entry.gain]));
    for (const [source, gain] of want) {
      let crosspoint = this.crosspoints.get(source);
      if (!crosspoint) {
        const gainNode = context.createGain();
        gainNode.gain.value = 0;
        gainNode.connect(this.master);
        crosspoint = { gain: gainNode, source: null, target: 0 };
        this.crosspoints.set(source, crosspoint);
        this.attach(source, crosspoint);
      }
      if (crosspoint.dispose) { clearTimeout(crosspoint.dispose); crosspoint.dispose = undefined; }
      if (crosspoint.target !== gain) {
        crosspoint.target = gain;
        crosspoint.gain.gain.cancelScheduledValues(now);
        crosspoint.gain.gain.setValueAtTime(crosspoint.gain.gain.value, now);
        crosspoint.gain.gain.linearRampToValueAtTime(gain, now + RAMP);
      }
    }
    for (const [source, crosspoint] of this.crosspoints) {
      if (want.has(source) || crosspoint.dispose) continue;
      crosspoint.target = 0;
      crosspoint.gain.gain.cancelScheduledValues(now);
      crosspoint.gain.gain.setValueAtTime(crosspoint.gain.gain.value, now);
      crosspoint.gain.gain.linearRampToValueAtTime(0, now + RAMP);
      crosspoint.dispose = setTimeout(() => {
        crosspoint.source?.stop();
        crosspoint.gain.disconnect();
        this.crosspoints.delete(source);
      }, RAMP * 1000 + 60);
    }
  }

  /** Replaces the source node of a port (after a change of source kind) with a short dip. */
  private rebuild(globalPortId: number) {
    const crosspoint = this.crosspoints.get(globalPortId);
    if (!crosspoint || !this.context) return;
    const old = crosspoint.source;
    const now = this.context.currentTime;
    crosspoint.gain.gain.cancelScheduledValues(now);
    crosspoint.gain.gain.setValueAtTime(crosspoint.gain.gain.value, now);
    crosspoint.gain.gain.linearRampToValueAtTime(0, now + RAMP);
    setTimeout(() => {
      old?.stop();
      if (this.crosspoints.get(globalPortId) !== crosspoint) return;
      this.attach(globalPortId, crosspoint);
      const time = this.context!.currentTime;
      crosspoint.gain.gain.setValueAtTime(0, time);
      crosspoint.gain.gain.linearRampToValueAtTime(crosspoint.target, time + RAMP);
    }, RAMP * 1000 + 10);
  }

  /** Connects a new source node to a crosspoint. */
  private attach(globalPortId: number, crosspoint: Crosspoint) {
    crosspoint.source = this.makeSource(globalPortId, this.sourceKind(globalPortId));
    crosspoint.source?.out.connect(crosspoint.gain);
  }

  /** Makes the source node of a port for a kind (tone, speech, noise, microphone, file), or null for off. */
  private makeSource(globalPortId: number, kind: SourceKind): SourceNode | null {
    const context = this.context!;
    const level = context.createGain();
    const nodes: AudioScheduledSourceNode[] = [];
    const start = (node: AudioScheduledSourceNode) => { nodes.push(node); node.start(); };
    switch (kind) {
      case 'off': return null;
      case 'tone': {
        const oscillator = context.createOscillator();
        oscillator.frequency.value = toneFrequency(globalPortId, this.slice);
        level.gain.value = 0.2;
        oscillator.connect(level); start(oscillator);
        break;
      }
      case 'speech': {                          // Speech-like: a buzzy carrier, a formant band, syllabic AM.
        const oscillator = context.createOscillator();
        oscillator.type = 'sawtooth';
        oscillator.frequency.value = 95 + ((globalPortId * 37) % 120);
        const vibrato = context.createOscillator(); vibrato.frequency.value = 0.7 + (globalPortId % 5) * 0.13;
        const vibratoDepth = context.createGain(); vibratoDepth.gain.value = 12;
        vibrato.connect(vibratoDepth).connect(oscillator.frequency);
        const bandpass = context.createBiquadFilter(); bandpass.type = 'bandpass';
        bandpass.frequency.value = 700 + ((globalPortId * 53) % 900); bandpass.Q.value = 1.2;
        const amplitude = context.createGain(); amplitude.gain.value = 0.5;
        const modulator = context.createOscillator(); modulator.frequency.value = 3 + (globalPortId % 7) * 0.35;
        const depth = context.createGain(); depth.gain.value = 0.5;
        modulator.connect(depth).connect(amplitude.gain);
        level.gain.value = 0.5;
        oscillator.connect(bandpass).connect(amplitude).connect(level);
        start(oscillator); start(vibrato); start(modulator);
        break;
      }
      case 'noise': {
        const bufferSource = context.createBufferSource();
        bufferSource.buffer = this.pinkNoise();
        bufferSource.loop = true;
        level.gain.value = 0.35;
        bufferSource.connect(level);
        nodes.push(bufferSource);
        bufferSource.start(0, Math.random() * bufferSource.buffer.duration);
        break;
      }
      case 'mic': {
        if (!this.microphoneStream) return null;
        const microphone = context.createMediaStreamSource(this.microphoneStream);
        level.gain.value = 1;
        microphone.connect(level);
        return { kind, out: level, stop: () => { microphone.disconnect(); level.disconnect(); } };
      }
      case 'file': {
        const audioBuffer = this.files.get(globalPortId);
        if (!audioBuffer) return null;
        const bufferSource = context.createBufferSource();
        bufferSource.buffer = audioBuffer; bufferSource.loop = true;
        level.gain.value = 0.8;
        bufferSource.connect(level); start(bufferSource);
        break;
      }
    }
    return {
      kind, out: level,
      stop: () => { for (const node of nodes) { try { node.stop(); } catch { /* Already stopped. */ } node.disconnect(); } level.disconnect(); },
    };
  }

  /** Gives a pink-noise buffer (made once). */
  private pinkNoise(): AudioBuffer {
    if (this.pink) return this.pink;
    const context = this.context!;
    const frameCount = context.sampleRate * 4;
    const audioBuffer = context.createBuffer(1, frameCount, context.sampleRate);
    const samples = audioBuffer.getChannelData(0);
    let pole0 = 0, pole1 = 0, pole2 = 0, pole3 = 0, pole4 = 0, pole5 = 0, pole6 = 0;   // The refined method of Paul Kellet.
    for (let frameIndex = 0; frameIndex < frameCount; frameIndex++) {
      const white = Math.random() * 2 - 1;
      pole0 = 0.99886 * pole0 + white * 0.0555179; pole1 = 0.99332 * pole1 + white * 0.0750759;
      pole2 = 0.96900 * pole2 + white * 0.1538520; pole3 = 0.86650 * pole3 + white * 0.3104856;
      pole4 = 0.55000 * pole4 + white * 0.5329522; pole5 = -0.7616 * pole5 - white * 0.0168980;
      samples[frameIndex] = (pole0 + pole1 + pole2 + pole3 + pole4 + pole5 + pole6 + white * 0.5362) * 0.11;
      pole6 = white * 0.115926;
    }
    return (this.pink = audioBuffer);
  }

  /** Gives the output level (after master + limiter): peak and RMS (Root Mean Square), linear. */
  level(): { peak: number; rms: number } {
    if (!this.context) return { peak: 0, rms: 0 };
    this.analyser.getFloatTimeDomainData(this.meterSamples);
    let peak = 0, sum = 0;
    for (const sample of this.meterSamples) { const magnitude = Math.abs(sample); if (magnitude > peak) peak = magnitude; sum += sample * sample; }
    return { peak, rms: Math.sqrt(sum / this.meterSamples.length) };
  }

  activeSources(): number[] { return [...this.crosspoints.keys()].filter(source => !this.crosspoints.get(source)!.dispose); }
}
