/**
 * The differential test: the TypeScript PC against the Unicorn machine of mcom-tui. Both run the real MCOM.EXE with
 * the time frozen.
 *
 * It needs MCOM.EXE and the .venv of mcom-tui. Without them, it skips (the public repository has neither).
 *
 * Why a separate file: it is the only test that needs the original program.
 */
import { describe, expect, it } from 'vitest';
import { HAVE_EXECUTABLE, PYTHON, runPython, runTypescript, seed, type RunSpecification, traceDifference } from './emu-ref/harness';

/** True when MCOM.EXE and the Python of mcom-tui are there. Why: the test skips without them. */
const ready = HAVE_EXECUTABLE && !!PYTHON;
/** The files of a new drive: the program and its help. Why: the first-run test. */
const FRESH = seed(['MCOM.EXE', 'MCOM.HLP']);
/** The files of a drive with the sample setup. Why: the test with real data. */
const SAMPLE = seed(['MCOM.EXE', 'MCOM.HLP', 'MCOMFILE.MTX', 'MCOMFILE.TMA', 'MCOMFILE.OVA', 'MCOMFILE.EPC']);
/**
 * The number of instructions to trace (EMU_TRACE_N, default 300 000). Why: a longer trace finds later differences.
 */
const TRACE_COUNT = Number(process.env.EMU_TRACE_N ?? 300_000);
// The first run on a drive without MCOM.CFG: New Configuration, the size and ID pick lists, then the title.
const SETUP = '{WAIT 3.5}{ENTER}{WAIT 0.6}{ENTER}{WAIT 0.8}{ENTER}{WAIT 0.8}{ENTER}{WAIT 3}';

/**
 * Runs one specification on both machines and checks that the registers at the end of each slice are the same. Why: each test
 * case uses it.
 */
function compare(specification: RunSpecification) {
  const typescriptRun = runTypescript(specification);
  const pythonRun = runPython(specification);
  // The registers at the end of each slice of the host loop, for the whole session.
  expect(traceDifference(typescriptRun.sliceRegs, pythonRun.sliceRegs)?.replace('instruction', 'slice') ?? null).toBeNull();
  if (process.env.EMU_DUMP) console.log(`slices ts ${typescriptRun.sliceRegs.length / 14} py ${pythonRun.sliceRegs.length / 14}, instructions ${typescriptRun.instructions}\n${typescriptRun.screen}\n--- serial ${typescriptRun.serial.length} lines, matrix:\n${typescriptRun.matrix.join('\n')}\n--- files ${typescriptRun.files.join(' ')}`);
  return { ts: typescriptRun, py: pythonRun };
}

describe.skipIf(!ready)('TypeScript CPU vs Unicorn on MCOM.EXE', () => {
  it(`executes the first ${TRACE_COUNT} instructions identically`, () => {
    const { ts: typescriptRun, py: pythonRun } = compare({ seed: SAMPLE, trace: TRACE_COUNT, run_for: 3, com1: 'sim' });
    expect(traceDifference(typescriptRun.trace, pythonRun.trace)).toBeNull();
    expect(typescriptRun.trace.length / 14).toBe(TRACE_COUNT);
    expect(typescriptRun.screen).toBe(pythonRun.screen);
  }, 600_000);

  it('New Configuration on an empty drive: same screens and files', () => {
    const { ts: typescriptRun, py: pythonRun } = compare({ seed: FRESH, keys: SETUP, run_for: 2 });
    expect(typescriptRun.screen).toBe(pythonRun.screen);
    expect(Array.from(typescriptRun.vram)).toEqual(Array.from(pythonRun.vram));
    expect(typescriptRun.files).toEqual(pythonRun.files);
  }, 600_000);

  it('Define System menu and Matrix Index Table: same screen', () => {
    const { ts: typescriptRun, py: pythonRun } = compare({ seed: SAMPLE, keys: SETUP + '{LEFT}{LEFT}{ENTER}{WAIT 1}M{WAIT 1.5}DIR{ENTER}{ENTER}Director{ENTER}{WAIT 1}', run_for: 2, com1: 'sim' });
    expect(typescriptRun.screen).toBe(pythonRun.screen);
    expect(Array.from(typescriptRun.vram)).toEqual(Array.from(pythonRun.vram));
  }, 600_000);

  it('Index and Keypad upload to the simulated frame: same bytes on the wire', () => {
    const keys = SETUP + '{LEFT}{LEFT}{ENTER}{WAIT 1}{RIGHT}{WAIT 1}I{WAIT 3}{ENTER}{WAIT 12}';
    const { ts: typescriptRun, py: pythonRun } = compare({ seed: SAMPLE, keys, run_for: 3, com1: 'sim' });
    expect(typescriptRun.matrix.filter(line => line.includes('-> ACK')).length).toBeGreaterThan(8);
    expect(typescriptRun.serial).toEqual(pythonRun.serial);
    expect(typescriptRun.matrix).toEqual(pythonRun.matrix);
    expect(typescriptRun.screen).toBe(pythonRun.screen);
  }, 600_000);

  it('Data Link Test: same bytes on the wire', () => {
    const keys = SETUP + '{RIGHT}{ENTER}{WAIT 1}T{WAIT 6}{ESC}{WAIT 2}';
    const { ts: typescriptRun, py: pythonRun } = compare({ seed: SAMPLE, keys, run_for: 2, com1: 'sim' });
    expect(typescriptRun.serial).toEqual(pythonRun.serial);
    expect(typescriptRun.screen).toBe(pythonRun.screen);
  }, 600_000);
});
