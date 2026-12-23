/**
 * The detection of the proximity blip (pure functions): the Goertzel tone power across the calibration band, and the
 * SNR (Signal-to-Noise Ratio) of a blip window against the noise floor measured just before it.
 *
 * Why a separate file: the signal mathematics can be tested without audio (test/m2026/goertzel.test.ts).
 * `proximity.ts` uses it.
 */

/** Gives the power (amplitude²) of `frequency` in samples[start, start+length) at `rate` hertz (a sine of amplitude A → ≈A²). */
export function goertzel(samples: ArrayLike<number>, frequency: number, rate: number, start = 0, length = samples.length - start): number {
  if (length <= 0) return 0;
  const bin = Math.round((length * frequency) / rate);
  const angle = (2 * Math.PI * bin) / length;
  const coefficient = 2 * Math.cos(angle);
  let previous = 0, beforePrevious = 0;
  for (let index = 0; index < length; index++) {
    const state = samples[start + index] + coefficient * previous - beforePrevious;
    beforePrevious = previous; previous = state;
  }
  const power = previous * previous + beforePrevious * beforePrevious - coefficient * previous * beforePrevious;
  return Math.max(0, power) * (2 / length) ** 2;
}

/** Gives the frequencies to probe across a band: each DFT (Discrete Fourier Transform) bin of a `length`-sample block that is in the band. */
export function bandFrequencies(band: [number, number], rate: number, length: number): number[] {
  const out: number[] = [];
  for (let bin = Math.ceil((band[0] * length) / rate); bin <= Math.floor((band[1] * length) / rate); bin++) out.push((bin * rate) / length);
  return out;
}

/** The Hann windows, by length. */
const hann = new Map<number, Float32Array>();
/** Gives the Hann window of length n (made once). */
function hannOf(length: number): Float32Array {
  let taper = hann.get(length);
  if (!taper) {
    taper = new Float32Array(length);
    for (let index = 0; index < length; index++) taper[index] = 0.5 - 0.5 * Math.cos((2 * Math.PI * index) / (length - 1));
    hann.set(length, taper);
  }
  return taper;
}

/** Gives the blip tone that each MicroCOM 2026 panel plays: the centre of the calibration band. */
export const blipFrequency = (band: [number, number]) => (band[0] + band[1]) / 2;

/**
 * Gives the tonal power of one block: the strongest bin within ±`focusHertz` of `focus` (default: the whole band) minus
 * the median bin of the band (Hann-windowed Goertzel over each bin in the band).
 * - A tone there scores ≈ its amplitude².
 * - Broadband clicks and noise lift all bins the same, so they score 0.
 * - A block with its strongest tone at another frequency in the band scores 0.
 */
export function bandPower(samples: ArrayLike<number>, rate: number, band: [number, number], focus?: number, focusHertz = 80): number {
  if (rate < 2 * band[1] || samples.length < 16) return 0;      // The device cannot carry the band.
  const length = samples.length, taper = hannOf(length), windowed = new Float32Array(length);
  for (let index = 0; index < length; index++) windowed[index] = samples[index] * taper[index];
  const frequencies = bandFrequencies(band, rate, length);
  if (!frequencies.length) return 0;
  const power = frequencies.map(frequency => goertzel(windowed, frequency, rate));
  let peak = 0, elsewhere = 0;
  frequencies.forEach((frequency, index) => {
    if (focus === undefined || Math.abs(frequency - focus) <= focusHertz) peak = Math.max(peak, power[index]);
    else elsewhere = Math.max(elsewhere, power[index]);
  });
  if (elsewhere > peak) return 0;                          // The strongest tone of the band is not ours.
  const median = [...power].sort((first, second) => first - second)[Math.floor(power.length / 2)];
  return Math.max(0, peak - median) * 4;                   // Hann coherent gain 0.5 → amplitude².
}

/** The noise floor for SNRs (amplitude², ≈ -90 dBFS). Why: digital silence must not make a blip look loud. */
export const NOISE_FLOOR = 1e-9;

/** The band `power` of the block at `time` (seconds). */
export interface BlockPower { time: number; power: number }

/**
 * Gives the SNR (decibels) of a blip: the strongest block in [t0, t1] against the median block power in the baseline window
 * [b0, b1). Gives null when a window has no blocks.
 */
export function blipSnr(blocks: BlockPower[], baselineStart: number, baselineEnd: number, windowStart: number, windowEnd: number): number | null {
  const base = blocks.filter(block => block.time >= baselineStart && block.time < baselineEnd).map(block => block.power).sort((first, second) => first - second);
  const windowPowers = blocks.filter(block => block.time >= windowStart && block.time <= windowEnd).map(block => block.power);
  if (!base.length || !windowPowers.length) return null;
  const noise = Math.max(NOISE_FLOOR, base[Math.floor(base.length / 2)]);
  const signal = Math.max(NOISE_FLOOR, ...windowPowers);
  return Math.round(10 * Math.log10(signal / noise) * 10) / 10;
}

/** Gives a synthetic signal for tests and emission: a sine burst plus optional white noise (deterministic LCG). */
export function synthesize(rate: number, seconds: number, options: { frequency?: number; amplitude?: number; from?: number; to?: number; noise?: number; seed?: number } = {}): Float32Array {
  const length = Math.round(rate * seconds);
  const samples = new Float32Array(length);
  let seed = options.seed ?? 1;
  const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32 - 0.5; };
  for (let index = 0; index < length; index++) {
    const time = index / rate;
    let value = (options.noise ?? 0) * random() * 2;
    if (options.frequency && time >= (options.from ?? 0) && time < (options.to ?? seconds)) value += (options.amplitude ?? 0.1) * Math.sin(2 * Math.PI * options.frequency * time);
    samples[index] = value;
  }
  return samples;
}

/** Cuts a signal into blocks and measures the band power of each block (as the panel does live). Why: the tests. */
export function measureBlocks(samples: Float32Array, rate: number, band: [number, number], focus?: number, block = 1024): BlockPower[] {
  const out: BlockPower[] = [];
  for (let index = 0; index + block <= samples.length; index += block) {
    out.push({ time: (index + block / 2) / rate, power: bandPower(samples.subarray(index, index + block), rate, band, focus) });
  }
  return out;
}
