/**
 * Tests the Goertzel filter and the blip detection of the proximity test (src/m2026/goertzel.ts).
 *
 * Why a separate file: one test file for each source file.
 */
import { describe, expect, it } from 'vitest';
import { bandPower, blipFrequency, blipSnr, goertzel, measureBlocks, synthesize } from '../../src/m2026/goertzel';

/** The sample rate and the blip band of the tests. Why: the panels use 48 kHz and 18 … 19.5 kHz. */
const RATE = 48000, BAND: [number, number] = [18000, 19500];

describe('goertzel', () => {
  it('measures a sine amplitude squared at its frequency', () => {
    const samples = synthesize(RATE, 1024 / RATE, { frequency: 18750, amplitude: 0.5 });
    expect(goertzel(samples, 18750, RATE)).toBeCloseTo(0.25, 2);
    expect(goertzel(samples, 1000, RATE)).toBeLessThan(1e-4);
  });
  it('finds a tone anywhere in the band, but not outside it', () => {
    for (const frequency of [18050, 18750, 19400]) {
      expect(bandPower(synthesize(RATE, 0.03, { frequency: frequency, amplitude: 0.1 }).subarray(0, 1024), RATE, BAND)).toBeGreaterThan(0.004);
    }
    expect(bandPower(synthesize(RATE, 0.03, { frequency: 1000, amplitude: 0.5 }).subarray(0, 1024), RATE, BAND)).toBeLessThan(1e-4);
  });
  it('cannot hear the band at a 16 kHz device rate', () => {
    expect(bandPower(synthesize(16000, 0.1, { frequency: 7000, amplitude: 0.5 }), 16000, BAND)).toBe(0);
  });
});

describe('blip detection', () => {
  it('reports a high SNR for a quiet blip over noise, timed after a baseline', () => {
    // 0.6 s of noise, then a 0.25 s burst at 18.75 kHz and −32 dBFS, then noise.
    const samples = synthesize(RATE, 1.2, { frequency: 18750, amplitude: 0.025, from: 0.6, to: 0.85, noise: 0.02, seed: 7 });
    const blocks = measureBlocks(samples, RATE, BAND);
    const snr = blipSnr(blocks, 0.05, 0.55, 0.6, 0.9)!;
    expect(snr).toBeGreaterThan(15);
  });
  it('reports ~0 dB when nothing was played', () => {
    const samples = synthesize(RATE, 1.2, { noise: 0.02, seed: 3 });
    const snr = blipSnr(measureBlocks(samples, RATE, BAND), 0.05, 0.55, 0.6, 0.9)!;
    expect(Math.abs(snr)).toBeLessThan(8);         // under the engine's NEAR_DB threshold
  });
  it('a distant (attenuated) blip scores lower than a near one', () => {
    const near = synthesize(RATE, 1.2, { frequency: 18500, amplitude: 0.03, from: 0.6, to: 0.85, noise: 0.01, seed: 5 });
    const far = synthesize(RATE, 1.2, { frequency: 18500, amplitude: 0.003, from: 0.6, to: 0.85, noise: 0.01, seed: 5 });
    const score = (samples: Float32Array) => blipSnr(measureBlocks(samples, RATE, BAND), 0.05, 0.55, 0.6, 0.9)!;
    expect(score(near)).toBeGreaterThan(score(far) + 10);
  });
  it('ignores broadband clicks and digital silence', () => {
    const samples = synthesize(RATE, 1.2, {});                          // silence
    for (const time of [0.7, 0.75, 0.8]) samples[Math.round(time * RATE) + 300] = 0.8;   // clicks (impulses) in the window
    expect(blipSnr(measureBlocks(samples, RATE, BAND), 0.05, 0.55, 0.6, 0.9)!).toBeLessThan(8);
    const tone = synthesize(RATE, 1.2, { frequency: 18750, amplitude: 0.001, from: 0.6, to: 0.85 });   // -60 dBFS over silence
    expect(blipSnr(measureBlocks(tone, RATE, BAND), 0.05, 0.55, 0.6, 0.9)!).toBeGreaterThan(20);
  });
  it('with a focus frequency, ignores other tones in the band', () => {
    const focus = blipFrequency(BAND);
    expect(focus).toBe(18750);
    const other = synthesize(RATE, 1.2, { frequency: 19000, amplitude: 0.05, from: 0.6, to: 0.85, noise: 0.002, seed: 9 });   // e.g. a beep harmonic
    expect(blipSnr(measureBlocks(other, RATE, BAND, focus), 0.05, 0.55, 0.6, 0.9)!).toBeLessThan(8);
    const ours = synthesize(RATE, 1.2, { frequency: focus, amplitude: 0.01, from: 0.6, to: 0.85, noise: 0.002, seed: 9 });
    expect(blipSnr(measureBlocks(ours, RATE, BAND, focus), 0.05, 0.55, 0.6, 0.9)!).toBeGreaterThan(20);
  });
  it('returns null without baseline or window blocks', () => {
    expect(blipSnr([{ time: 1, power: 1 }], 0, 0.5, 0.6, 0.9)).toBeNull();
  });
});
