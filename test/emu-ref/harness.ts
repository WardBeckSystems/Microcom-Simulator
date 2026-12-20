/**
 * Runs MCOM.EXE on the TypeScript PC with the same frozen-time host loop as unicorn_ref.py, and runs the
 * Python/Unicorn reference.
 *
 * Why a separate file: test/emu-diff.test.ts compares the two runs. This file holds the two runners and the
 * comparison.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Drive } from '../../src/emu/drive';
import { parseKeys } from '../../src/emu/keys';
import type { Clock } from '../../src/emu/machine';
import { Pc } from '../../src/emu/pc';
import { MatrixSim } from '../../src/emu/sim';
import { nullBackend, type Backend } from '../../src/emu/uart';

/** The folder of this file. Why: the paths of unicorn_ref.py and the repo start here. */
const HERE = dirname(fileURLToPath(import.meta.url));
/** The folder that holds mcom-web and mcom-tui. Why: the archive layout. */
export const REPO = resolve(HERE, '../../..');
/**
 * The folder with MCOM.EXE and the sample setup (MCOM_ORIGINAL, default the repo). Why: the original is not
 * published.
 */
export const ORIGINAL = process.env.MCOM_ORIGINAL ?? REPO;
/** The path of MCOM.EXE. Why: the tests skip when it is not there. */
export const MCOM_EXE = join(ORIGINAL, 'MCOM.EXE');
/** The mcom-tui folder. Why: the reference runs from there. */
const TUI = join(REPO, 'mcom-tui');
/** The places where the Python of mcom-tui can be. Why: the archive can be in two layouts. */
const PY_CANDIDATES = [join(TUI, '.venv/bin/python'), resolve(REPO, '../Microcom software/mcom-tui/.venv/bin/python')];
/** The Python that runs the reference (MCOM_PYTHON, else the first candidate found). Why: `runPy` needs it. */
export const PYTHON = process.env.MCOM_PYTHON ?? PY_CANDIDATES.find(p => existsSync(p));
/** True when MCOM.EXE is there. Why: the tests skip without it. */
export const HAVE_EXE = existsSync(MCOM_EXE);

/** The registers in each trace record, in order. Why: both machines write the same 14 registers. */
export const REGS = ['cs', 'ip', 'ax', 'bx', 'cx', 'dx', 'si', 'di', 'bp', 'sp', 'ds', 'es', 'ss', 'flags'] as const;

/**
 * One run: the seed files, the keys, the run time, the trace length, the slice size, COM1 and the arguments. Why:
 * the same spec goes to both machines (as JSON to Python).
 */
export interface Spec {
  seed: Record<string, string>;     // DOS path (below C:\) → host file.
  keys?: string;
  run_for?: number;
  trace?: number;
  slice?: number;
  com1?: string;
  key_delay?: number;
  args?: string;
}

/**
 * The result of one run: the traces, the screen, the serial and matrix logs, the exit code and the files. Why: the
 * test compares the two results.
 */
export interface RunResult {
  trace: Uint16Array;
  sliceRegs: Uint16Array;
  instructions?: number;
  vram: Uint8Array;
  screen: string;
  serial: string[];
  matrix: string[];
  slices: number;
  exit: number | null;
  files: string[];
}

/** The start time of the frozen clock, in seconds. Why: both machines start at the same time. */
const T0 = 1000;
/** The wall-clock time at T0. Why: DOS sees the same date in both machines. */
const WALL0 = new Date(2026, 0, 2, 10, 0, 0).getTime();

/** Runs a spec on the TypeScript PC with the frozen-time host loop. Why: one side of the comparison. */
export function runTs(spec: Spec): RunResult {
  const t = { now: T0 };
  const clock: Clock = {
    now: () => t.now,
    wall: () => new Date(WALL0 + (t.now - T0) * 1000),
    sleep: s => { t.now += s; },
  };
  const drive = new Drive();
  drive.now = () => WALL0;
  for (const [name, src] of Object.entries(spec.seed)) drive.writeFile(name, readFileSync(src), WALL0);
  const serial: string[] = [], matrix: string[] = [];
  const com1 = spec.com1 ?? 'none';
  const be: Backend = com1.startsWith('sim')
    ? new MatrixSim(clock, com1.slice(4), l => matrix.push(l)) : nullBackend();
  const exe = drive.readFile('MICROCOM\\MCOM.EXE')!;
  const pc = new Pc({ drive, executable: exe, clock, com1: be, commandArguments: spec.args, serialLog: l => serial.push(l) });

  const N = spec.trace ?? 0;
  const trace = new Uint16Array(N * 14);
  let n = 0;
  if (N) {
    pc.machine.cpu.onStep = () => {
      if (n >= N) { pc.machine.cpu.onStep = null; return; }
      REGS.forEach((r, i) => { trace[n * 14 + i] = pc.machine.get(r); });
      n++;
    };
  }
  const script = parseKeys(spec.keys ?? '');
  const keyDelay = spec.key_delay ?? 0.05;
  const runFor = spec.run_for ?? 1;
  let nextKeyAt = T0, deadline: number | null = null, slices = 0;
  const sliceRegs: number[] = [];
  const m = pc.machine, runSlice = m.runSlice.bind(m);
  m.runSlice = count => {
    try { return runSlice(count); } finally { for (const r of REGS) sliceRegs.push(m.get(r)); }
  };
  for (;;) {
    const alive = pc.step(spec.slice ?? 200_000);
    if (!alive) break;
    slices++;
    t.now += 0.01;
    const now = t.now;
    if (script.length && now >= nextKeyAt) {
      const item = script.shift()!;
      if (Array.isArray(item)) nextKeyAt = now + item[1];
      else { pc.bios.pushKey(item); nextKeyAt = now + keyDelay; }
    } else if (!script.length && deadline === null && now >= nextKeyAt) deadline = now + runFor;
    if (deadline !== null && now > deadline) break;
  }
  pc.traffic.flush();
  return {
    trace: trace.subarray(0, n * 14), sliceRegs: Uint16Array.from(sliceRegs), instructions: pc.machine.cpu.instructionCount, vram: pc.vram(), screen: pc.screenText(), serial, matrix,
    slices, exit: pc.exitCode, files: drive.list().map(([p]) => p).sort(),
  };
}

/** Runs a spec on the Python/Unicorn reference and reads its output files. Why: the other side of the comparison. */
export function runPy(spec: Spec): RunResult {
  if (!PYTHON) throw new Error('no mcom-tui .venv python');
  const dir = mkdtempSync(join(tmpdir(), 'mcomref-'));
  writeFileSync(join(dir, 'spec.json'), JSON.stringify(spec));
  execFileSync(PYTHON, [join(HERE, 'unicorn_ref.py'), TUI, join(dir, 'spec.json'), join(dir, 'out')], { stdio: 'inherit', timeout: 600_000 });
  const out = join(dir, 'out');
  const res = JSON.parse(readFileSync(join(out, 'result.json'), 'utf8'));
  const tb = readFileSync(join(out, 'trace.bin'));
  const sb = readFileSync(join(out, 'slices.bin'));
  const lines = (f: string) => (existsSync(join(out, f)) ? readFileSync(join(out, f), 'latin1').split('\n').filter(Boolean) : []);
  return {
    trace: new Uint16Array(tb.buffer.slice(tb.byteOffset, tb.byteOffset + tb.byteLength)),
    sliceRegs: new Uint16Array(sb.buffer.slice(sb.byteOffset, sb.byteOffset + sb.byteLength)),
    vram: new Uint8Array(readFileSync(join(out, 'screen.vram'))),
    screen: readFileSync(join(out, 'screen.txt'), 'utf8').replace(/\n$/, ''),
    serial: lines('serial.log'), matrix: lines('matrix.log'), slices: res.slices, exit: res.exit, files: res.files,
  };
}

/** Gives the first instruction that differs in two traces, or null. Why: the test shows where the machines go apart. */
export function traceDiff(a: Uint16Array, b: Uint16Array): string | null {
  const n = Math.min(a.length, b.length) / 14;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < 14; j++) {
      if (a[i * 14 + j] !== b[i * 14 + j]) {
        const fmt = (t: Uint16Array, k: number) => REGS.map((r, x) => `${r}=${t[k * 14 + x].toString(16).padStart(4, '0')}`).join(' ');
        return `instruction ${i}: ${REGS[j]} differs\n  prev ts: ${i ? fmt(a, i - 1) : '-'}\n  prev py: ${i ? fmt(b, i - 1) : '-'}\n  ts: ${fmt(a, i)}\n  py: ${fmt(b, i)}`;
      }
    }
  }
  if (a.length !== b.length) return `trace lengths differ: ts ${a.length / 14}, py ${b.length / 14}`;
  return null;
}

/** Gives the seed map of some original files (in C:\MICROCOM). Why: the tests seed the drive with them. */
export const seed = (names: string[]) =>
  Object.fromEntries(names.map(n => [`MICROCOM\\${n}`, join(ORIGINAL, n)]));
