/**
 * 'Recently said' (the screen of the MicroCOM 2026 panel): talk segments from live microphones, kept 10 minutes
 * (the port of mcommatrix/history.py).
 *
 * - An energy detector with a hangover cuts each live source into segments.
 * - While a segment is open, the history records each station that receives it. Thus each panel can list what was
 *   said to it and play it again.
 * - Captions: the Python engine runs faster-whisper. The browser engine has no speech-to-text, so the items keep
 *   text = null (the panel shows the audio only).
 *
 * Why a separate file: the history is one job. `audio.ts` feeds it, and `host.ts` answers the history requests.
 */
import type { SaidItem, SaidWord } from '../matrix/types';
import type { Engine } from './engine';
import { RATE } from './audio';
import { now } from './engine';

/** The time that a segment is kept, in s. */
const KEEP_SECONDS = 600;
/** The RMS (Root Mean Square) level that opens a segment (and keeps it open). */
const OPEN_RMS = 0.02;
/** The silence that closes a segment, in s. */
const CLOSE_AFTER = 0.6;
/** The minimum length of a segment that is kept, in s. */
const MINIMUM_SECONDS = 0.35;
/** The maximum length of a segment, in s. */
const MAXIMUM_SECONDS = 30;

/** One talk segment: its source, the stations that received it, and its audio frames. Why: one item of the list. */
export class Segment {
  destinations = new Set<number>();
  frames: Float32Array[] = [];
  endTime = 0;
  quiet = 0;
  text: string | null = null;
  words: SaidWord[] | null = null;
  constructor(readonly id: number, readonly source: number, readonly startTime: number) {}

  /** Gives what the panels receive ('said' / 'history'): the one SaidItem type of src/matrix/types.ts. */
  item(): SaidItem {
    return { id: this.id, src: this.source, dsts: [...this.destinations].sort((first, second) => first - second), t0: this.startTime,
      t1: this.endTime || now(), text: this.text, words: this.words };
  }
}

/** The open and the done segments. Why: the panels list and play what was said to them. */
export class History {
  open = new Map<number, Segment>();
  done: Segment[] = [];
  private ids = 1;

  constructor(private engine: Engine) {}

  // ---- Capture (the audio hub calls it each 20 milliseconds for each live source frame) -------------------
  /** Adds one 20-millisecond frame of source `source`; opens or closes its segment. Why: the audio hub calls it. */
  frame(source: number, pcm: Float32Array, rms: number, destinations: Set<number>) {
    let segment = this.open.get(source);
    if (!segment) {
      if (rms < OPEN_RMS) return;
      segment = new Segment(this.ids++, source, now() - 0.02);
      this.open.set(source, segment);
    }
    segment.frames.push(pcm);
    for (const destination of destinations) segment.destinations.add(destination);
    segment.quiet = rms < OPEN_RMS ? segment.quiet + 0.02 : 0.0;
    if (segment.quiet >= CLOSE_AFTER || segment.frames.length * 0.02 >= MAXIMUM_SECONDS) this.close(source);
  }

  /** Closes the segment of a source that left. Why: a closed client sends no more frames. */
  sourceGone(source: number) { if (this.open.has(source)) this.close(source); }

  /** Closes the segment of `source`, cuts the silence at its end, keeps it when long enough and publishes it. */
  private close(source: number) {
    const segment = this.open.get(source)!;
    this.open.delete(source);
    segment.endTime = now() - segment.quiet;
    const keep = Math.round((segment.frames.length * 0.02 - segment.quiet) / 0.02) + 5;
    segment.frames = segment.frames.slice(0, Math.max(keep, 1));
    if (segment.frames.length * 0.02 < MINIMUM_SECONDS || !segment.destinations.size) return;
    this.done.push(segment);
    this.expire();
    this.engine.publish({ t: 'said', item: segment.item() });
  }

  /** Removes the segments older than KEEP_SECONDS. */
  private expire() {
    const cutoff = now() - KEEP_SECONDS;
    while (this.done.length && this.done[0].endTime < cutoff) this.done.shift();
  }

  // ---- Queries ---------------------------------------------------------------------------------
  /** Gives the items to or from the given ports. Why: the `history` request of a panel. */
  forPorts(ports: Set<number>) {
    this.expire();
    return this.done.filter(segment => ports.has(segment.source) || [...segment.destinations].some(destination => ports.has(destination))).map(segment => segment.item());
  }

  /** Gives the segment with id `id`. Why: a clip request plays it. */
  get(id: number): Segment | undefined { return this.done.find(segment => segment.id === id); }

  /** Gives a segment as a 16-bit mono WAV (Waveform Audio File Format) file. Why: the page plays the clip from it. */
  static wav(segment: Segment): ArrayBuffer {
    const sampleCount = segment.frames.reduce((total, frame) => total + frame.length, 0);
    const buffer = new ArrayBuffer(44 + sampleCount * 2);
    const view = new DataView(buffer);
    const writeText = (offset: number, text: string) => { for (let index = 0; index < text.length; index++) view.setUint8(offset + index, text.charCodeAt(index)); };
    writeText(0, 'RIFF'); view.setUint32(4, 36 + sampleCount * 2, true); writeText(8, 'WAVE');
    writeText(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
    view.setUint32(24, RATE, true); view.setUint32(28, RATE * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
    writeText(36, 'data'); view.setUint32(40, sampleCount * 2, true);
    let offset = 44;
    for (const frame of segment.frames) for (const sample of frame) { view.setInt16(offset, Math.trunc(Math.max(-1, Math.min(1, sample)) * 32767), true); offset += 2; }
    return buffer;
  }
}
