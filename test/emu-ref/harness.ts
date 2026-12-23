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

/** The folder of this file. Why: the paths of unicorn_ref.py and the repository start here. */
const HERE = dirname(fileURLToPath(import.meta.url));
/** The folder that holds mcom-web and mcom-tui. Why: the archive layout. */
export const REPOSITORY = resolve(HERE, '../../..');
/**
 * The folder with MCOM.EXE and the sample setup (MCOM_ORIGINAL, default the repository). Why: the original is not
 * published.
 */
export const ORIGINAL = process.env.MCOM_ORIGINAL ?? REPOSITORY;
/** The path of MCOM.EXE. Why: the tests skip when it is not there. */
export const MCOM_EXECUTABLE = join(ORIGINAL, 'MCOM.EXE');
/** The mcom-tui folder. Why: the reference runs from there. */
const TERMINAL_APPLICATION = join(REPOSITORY, 'mcom-tui');
/** The places where the Python of mcom-tui can be. Why: the archive can be in two layouts. */
const PYTHON_CANDIDATES = [join(TERMINAL_APPLICATION, '.venv/bin/python'), resolve(REPOSITORY, '../Microcom software/mcom-tui/.venv/bin/python')];
/** The Python that runs the reference (MCOM_PYTHON, else the first candidate found). Why: `runPy` needs it. */
export const PYTHON = process.env.MCOM_PYTHON ?? PYTHON_CANDIDATES.find(path => existsSync(path));
/** True when MCOM.EXE is there. Why: the tests skip without it. */
export const HAVE_EXECUTABLE = existsSync(MCOM_EXECUTABLE);

/** The registers in each trace record, in order. Why: both machines write the same 14 registers. */
export const REGS = ['cs', 'ip', 'ax', 'bx', 'cx', 'dx', 'si', 'di', 'bp', 'sp', 'ds', 'es', 'ss', 'flags'] as const;

/**
 * One run: the seed files, the keys, the run time, the trace length, the slice size, COM1 and the arguments. Why:
 * the same specification goes to both machines (as JSON (JavaScript Object Notation) to Python).
 */
export interface RunSpecification {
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

/** Runs a specification on the TypeScript PC with the frozen-time host loop. Why: one side of the comparison. */
export function runTypescript(specification: RunSpecification): RunResult {
  const time = { now: T0 };
  const clock: Clock = {
    now: () => time.now,
    wall: () => new Date(WALL0 + (time.now - T0) * 1000),
    sleep: seconds => { time.now += seconds; },
  };
  const drive = new Drive();
  drive.now = () => WALL0;
  for (const [name, source] of Object.entries(specification.seed)) drive.writeFile(name, readFileSync(source), WALL0);
  const serial: string[] = [], matrix: string[] = [];
  const com1 = specification.com1 ?? 'none';
  const backend: Backend = com1.startsWith('sim')
    ? new MatrixSim(clock, com1.slice(4), line => matrix.push(line)) : nullBackend();
  const executable = drive.readFile('MICROCOM\\MCOM.EXE')!;
  const pc = new Pc({ drive, executable: executable, clock, com1: backend, commandArguments: specification.args, serialLog: line => serial.push(line) });

  const traceCount = specification.trace ?? 0;
  const trace = new Uint16Array(traceCount * 14);
  let recorded = 0;
  if (traceCount) {
    pc.machine.cpu.onStep = () => {
      if (recorded >= traceCount) { pc.machine.cpu.onStep = null; return; }
      REGS.forEach((register, index) => { trace[recorded * 14 + index] = pc.machine.get(register); });
      recorded++;
    };
  }
  const script = parseKeys(specification.keys ?? '');
  const keyDelay = specification.key_delay ?? 0.05;
  const runFor = specification.run_for ?? 1;
  let nextKeyAt = T0, deadline: number | null = null, slices = 0;
  const sliceRegs: number[] = [];
  const machine = pc.machine, runSlice = machine.runSlice.bind(machine);
  machine.runSlice = count => {
    try { return runSlice(count); } finally { for (const register of REGS) sliceRegs.push(machine.get(register)); }
  };
  for (;;) {
    const alive = pc.step(specification.slice ?? 200_000);
    if (!alive) break;
    slices++;
    time.now += 0.01;
    const now = time.now;
    if (script.length && now >= nextKeyAt) {
      const item = script.shift()!;
      if (Array.isArray(item)) nextKeyAt = now + item[1];
      else { pc.bios.pushKey(item); nextKeyAt = now + keyDelay; }
    } else if (!script.length && deadline === null && now >= nextKeyAt) deadline = now + runFor;
    if (deadline !== null && now > deadline) break;
  }
  pc.traffic.flush();
  return {
    trace: trace.subarray(0, recorded * 14), sliceRegs: Uint16Array.from(sliceRegs), instructions: pc.machine.cpu.instructionCount, vram: pc.vram(), screen: pc.screenText(), serial, matrix,
    slices, exit: pc.exitCode, files: drive.list().map(([path]) => path).sort(),
  };
}

/** Runs a specification on the Python/Unicorn reference and reads its output files. Why: the other side of the comparison. */
export function runPython(specification: RunSpecification): RunResult {
  if (!PYTHON) throw new Error('no mcom-tui .venv python');
  const folder = mkdtempSync(join(tmpdir(), 'mcomref-'));
  writeFileSync(join(folder, 'spec.json'), JSON.stringify(specification));
  execFileSync(PYTHON, [join(HERE, 'unicorn_ref.py'), TERMINAL_APPLICATION, join(folder, 'spec.json'), join(folder, 'out')], { stdio: 'inherit', timeout: 600_000 });
  const out = join(folder, 'out');
  const result = JSON.parse(readFileSync(join(out, 'result.json'), 'utf8'));
  const traceBytes = readFileSync(join(out, 'trace.bin'));
  const sliceBytes = readFileSync(join(out, 'slices.bin'));
  const lines = (file: string) => (existsSync(join(out, file)) ? readFileSync(join(out, file), 'latin1').split('\n').filter(Boolean) : []);
  return {
    trace: new Uint16Array(traceBytes.buffer.slice(traceBytes.byteOffset, traceBytes.byteOffset + traceBytes.byteLength)),
    sliceRegs: new Uint16Array(sliceBytes.buffer.slice(sliceBytes.byteOffset, sliceBytes.byteOffset + sliceBytes.byteLength)),
    vram: new Uint8Array(readFileSync(join(out, 'screen.vram'))),
    screen: readFileSync(join(out, 'screen.txt'), 'utf8').replace(/\n$/, ''),
    serial: lines('serial.log'), matrix: lines('matrix.log'), slices: result.slices, exit: result.exit, files: result.files,
  };
}

/** Gives the first instruction that differs in two traces, or null. Why: the test shows where the machines go apart. */
export function traceDifference(first: Uint16Array, second: Uint16Array): string | null {
  const recorded = Math.min(first.length, second.length) / 14;
  for (let index = 0; index < recorded; index++) {
    for (let registerNumber = 0; registerNumber < 14; registerNumber++) {
      if (first[index * 14 + registerNumber] !== second[index * 14 + registerNumber]) {
        const formatRegisters = (trace: Uint16Array, record: number) => REGS.map((register, column) => `${register}=${trace[record * 14 + column].toString(16).padStart(4, '0')}`).join(' ');
        return `instruction ${index}: ${REGS[registerNumber]} differs\n  prev ts: ${index ? formatRegisters(first, index - 1) : '-'}\n  prev py: ${index ? formatRegisters(second, index - 1) : '-'}\n  ts: ${formatRegisters(first, index)}\n  py: ${formatRegisters(second, index)}`;
      }
    }
  }
  if (first.length !== second.length) return `trace lengths differ: ts ${first.length / 14}, py ${second.length / 14}`;
  return null;
}

/** Gives the seed map of some original files (in C:\MICROCOM). Why: the tests seed the drive with them. */
export const seed = (names: string[]) =>
  Object.fromEntries(names.map(name => [`MICROCOM\\${name}`, join(ORIGINAL, name)]));
