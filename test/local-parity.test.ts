/**
 * Tests the browser engine (src/local) against the Python engine (mcom-tui/mcommatrix). The same request script goes
 * through both, and the test compares each reply and each broadcast.
 *
 * - With mcom-tui/.venv, the Python engine runs live.
 * - Without it (CI, the public microcom-sim repository), the test compares with the recorded trace of the Python engine,
 *   test/fixtures/local-parity.trace.json. The trace has one sha256 of canonical JSON (JavaScript Object Notation) for each part (initial, each
 *   step, final, blocks), so that the fixture stays a few kilobytes.
 * - A recorded mismatch names the step. Run with the venv for the full difference.
 * - Record again after a change of the script or of the Python engine: PARITY_RECORD=1 npx vitest run
 *   test/local-parity.test.ts
 * - With no mcom-tui/.venv, PARITY_RECORD=1 records the browser engine itself. Why: the Python engine is gone, the
 *   browser engine is the reference of the Tap engine (rust/tests/parity.rs reads a copy of the trace); a protocol
 *   change (PROTOCOL 2, 'cfgdelta', Microcom-Simulator#1) changes the trace of the steps it touches only.
 * - The recorded trace never holds the import of the MCOM (MicroCOM, the Ward-Beck intercom matrix and its assignment software) sample setup (that import reads the original MCOMFILE.* (the MicroCOM data files)).
 *
 * Why a separate file: this test keeps the two engines the same.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { Access, ADMIN } from '../src/local/access';
import { FacilityConfiguration, type Pending } from '../src/local/config';
import { Host, stationView, viewScope } from '../src/local/host';
import { CLASSIC_PROFILE, Profile } from '../src/local/profile';
import type { EngineMessage } from '../src/local/engine';

/** The mcom-tui folder. Why: the live Python engine runs from there. */
const TERMINAL_APPLICATION = resolve(import.meta.dirname, '../../mcom-tui');
/** The Python of mcom-tui. Why: the test runs live when it is there. */
const PYTHON = join(TERMINAL_APPLICATION, '.venv/bin/python');
/** The folder with the original MCOMFILE (MicroCOM data file) files, MCOMFILE.*. Why: the live run imports the sample setup. */
const ORIGINAL = resolve(TERMINAL_APPLICATION, '..');
/** The recorded trace. Why: the test uses it when the Python engine is not there. */
const TRACE = resolve(import.meta.dirname, 'fixtures/local-parity.trace.json');
/** True when the Python engine can run. Why: live or recorded. */
const LIVE = existsSync(PYTHON);
/** The talk-and-listen attribute. Why: the script makes TL keys. */
const TL = 0xc0;

/**
 * One step of the script: a message, the role that sends it, a flush or a view. Why: the same steps go to both
 * engines.
 */
type Step = { msg?: Record<string, unknown>; role?: number | null; flush?: boolean; view?: number };

/** The request script. Why: it touches each message type of /ws. */
const steps: Step[] = [
  ...[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15].map(slot => ({ msg: { t: 'key', gid: 1, slot, action: 'toggle' } })),
  { msg: { t: 'station', gid: 1 } },
  { msg: { t: 'key', gid: 1, slot: 100, action: 'press' } },
  { msg: { t: 'key', gid: 1, slot: 101, action: 'toggle' } },
  { msg: { t: 'key', gid: 2, slot: 2, action: 'toggle' } },
  { msg: { t: 'key', gid: 2, slot: 3, action: 'toggle' } },
  { msg: { t: 'key', gid: 2, slot: 100, action: 'toggle' } },
  { msg: { t: 'key', gid: 5, slot: 0, action: 'press' } },
  { msg: { t: 'key', gid: 6, slot: 2, action: 'toggle' } },
  { msg: { t: 'key', gid: 14, slot: 0, action: 'toggle' } },
  { msg: { t: 'talent', gid: 25, mic: false } },
  { msg: { t: 'talent', gid: 26, cough: true } },
  { msg: { t: 'talent', gid: 5, mic: false } },
  { msg: { t: 'xt', facility: 0, n: 1, on: true } },
  { msg: { t: 'station', gid: 2 } },
  { msg: { t: 'station', gid: 25 } },
  { msg: { t: 'station', gid: 13 } },
  { msg: { t: 'station', gid: 16 } },
  { msg: { t: 'station', gid: 1985 } },
  { msg: { t: 'station', gid: 40 } },
  { msg: { t: 'key', gid: 5, slot: 0, action: 'release' } },
  { msg: { t: 'key', gid: 1, slot: 100, action: 'release' } },
  { msg: { t: 'setcfg', facility: 0, changes: { mnemonic: { 13: 'NEW1', 14: null }, keys: { 13: Array.from({ length: 40 }, (_, index) => (index < 3 ? [1 + index, TL | 0x20] : [0, 0])) } } } },
  { flush: true },
  { msg: { t: 'key', gid: 13, slot: 0, action: 'toggle' } },
  { msg: { t: 'key', gid: 1, slot: 2, action: 'toggle' } },
  { msg: { t: 'setcfg', facility: 1, changes: { epc: [{ in: 3, out: 1, type: 0x41, ext: 0, comment: '' }, { in: 5, out: 6, type: 0x40, ext: 0, comment: 'p' }], ifb_mode: '2', cam_flags: [0x80, 0, 0, 0, 0, 0, 0, 0] } } },
  { msg: { t: 'setcfg', facility: 1, changes: { bogus: 1 } } },
  { msg: { t: 'setcfg', facility: 1, changes: { iso: [1, 2] } } },
  { flush: true },
  { msg: { t: 'key', gid: 67, slot: 0, action: 'toggle' } },
  { msg: { t: 'getcfg', facility: 1 } },
  { msg: { t: 'panelmodel', gid: 3, model: 'M7864' } },
  { msg: { t: 'panelmodel', gid: 3, model: 'NOPE' } },
  { msg: { t: 'extkeys', gid: 3, keys: [{ label: 'ALL', targets: [1, 2, 4], talk: true, listen: true }, { label: 'L', targets: [65], talk: false, listen: true }] } },
  { flush: true },
  { msg: { t: 'key', gid: 3, slot: 100, action: 'toggle' } },
  { msg: { t: 'key', gid: 3, slot: 101, action: 'toggle' } },
  { msg: { t: 'meta', gid: 7, meta: { name: 'Pat Q', emoji: '🎥', role: '', location: { room: 'B', x: 3 } } } },
  { msg: { t: 'meta', gid: 7, meta: { bad: 1 } } },
  { msg: { t: 'facmeta', facility: 2, meta: { name: 'Show', lat: 1.5 } } },
  { msg: { t: 'history', gid: 2 } },
  { msg: { t: 'near' } },
  { msg: { t: 'heard', gid: 2, blip: 5, emitter: 3, snr: 12 } },
  { msg: { t: 'panellink', gid: 9 } },
  { msg: { t: 'nope' } },
  { msg: { t: 'key', gid: 5, slot: 1, action: 'toggle' }, role: 5 },
  { msg: { t: 'key', gid: 6, slot: 1, action: 'toggle' }, role: 5 },
  { msg: { t: 'meta', gid: 5, meta: { role: 'x' } }, role: 5 },
  { msg: { t: 'meta', gid: 5, meta: { name: 'Me' } }, role: 5 },
  { msg: { t: 'clear' }, role: 5 },
  { view: 5 }, { view: 2 }, { view: 25 },
  { msg: { t: 'xt', facility: 0, n: 1, on: false } },
  { msg: { t: 'clear' } },
  { msg: { t: 'getmeta', facility: 0 } },
  { msg: { t: 'getmeta', facility: 99 } },
];

/** Gives a generator of pseudo-random bytes from a seed. Why: the blocks must be the same at each run. */
function randomBytes(seed: number) { return () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 8) & 0xff; }
/**
 * Gives the frame-link blocks of the script (facility, type, block, data). Why: they test the upload of each table.
 */
function blockSet(): [number, number, number, number[]][] {
  const random = randomBytes(7);
  const randomData = (count = 30) => Array.from({ length: count }, random);
  const term = (bus: number, _blockNumber: number, blockCount: number, keyCount: number) => {
    const data = randomData(); data[0] = bus; data[27] = blockCount; data[29] = keyCount; return data;
  };
  const indexBlock = (blockNumber: number) => { const data = randomData(); for (let entry = 0; entry < 6; entry++) for (let letter = 0; letter < 4; letter++) data[entry * 5 + letter] = 0x41 + ((data[entry * 5 + letter] + blockNumber) % 26); return data; };
  const zero = Array(30).fill(0);
  const epc1 = randomData(); epc1[28] = 2; epc1[29] = 8;
  const epc2 = randomData(); epc2[28] = 2; epc2[29] = 8;
  return [
    [0, 0x0f, 1, indexBlock(1)], [0, 0x0f, 2, indexBlock(2)], [0, 0x0f, 3, zero], [0, 0x0a, 1, randomData()], [0, 0x0a, 3, randomData()],
    [0, 0x0d, 1, indexBlock(3)], [0, 0x0d, 0x31, indexBlock(4)], [0, 0x0d, 0x3a, indexBlock(5)], [0, 0x50, 1, randomData()], [0, 0x50, 2, randomData()], [0, 0x50, 13, randomData()],
    [0, 0xa6, 1, randomData()], [0, 0xa6, 4, randomData()], [0, 0xa5, 1, randomData()], [0, 0xa5, 4, randomData()], [0, 0xa5, 5, randomData()],
    [0, 0xa9, 2, randomData()], [0, 0xa9, 12, randomData()], [0, 0xa0, 1, epc1], [0, 0xa0, 2, epc2],
    [0, 0xf0, 1, term(7, 1, 1, 10)], [0, 0xf0, 5, term(7, 5, 1, 10)],
    [1, 0xf0, 2, term(9, 2, 4, 36)], [1, 0xf0, 1, term(9, 1, 4, 36)], [1, 0xf0, 3, term(9, 3, 4, 36)], [1, 0xf0, 4, term(9, 4, 4, 36)],
    [1, 0xf0, 1, term(10, 1, 2, 16)], [1, 0xf0, 2, term(10, 2, 2, 16)],
    [1, 0xf0, 1, term(11, 1, 2, 20)], [1, 0xf0, 2, term(11, 2, 2, 20)],
    [1, 0xf0, 1, term(12, 1, 1, 7)], [1, 0x77, 1, randomData()],
  ];
}

/**
 * Keeps only the kind, the text and the facility of each event. Why: the ids and the times differ between the
 * engines.
 */
const strip = (events: { kind: string; text: string; facility: number | null }[]) => events.map(event => [event.kind, event.text, event.facility]);
/** Gives a JSON copy. Why: undefined fields and class instances compare as plain JSON. */
const plain = <Value>(value: Value): Value => JSON.parse(JSON.stringify(value));

/** Runs the script on the browser engine and gives each reply and broadcast. Why: one side of the comparison. */
async function runTypescript(blocks: ReturnType<typeof blockSet>) {
  const profile = new Profile(CLASSIC_PROFILE);
  const access = await Access.create(new Uint8Array(32), profile.ports);
  const host = new Host(access, profile, null, null);
  const engine = host.engine;
  engine.events = [];
  engine.links.clear();
  const published: EngineMessage[] = [];
  engine.publish = message => { published.push(message); };
  const snap = () => { const snapshot = plain(engine.snapshot()) as Record<string, unknown>; snapshot.events = strip(snapshot.events as never); return snapshot; };
  const out: Record<string, unknown> = { initial: snap(), steps: [] };
  for (const step of steps) {
    published.length = 0;
    let reply: unknown = null;
    if (step.view) {
      const view = stationView({ t: 'snapshot', state: plain(engine.snapshot()) }, step.view, viewScope(engine, step.view))!;
      const st = view.state as Record<string, unknown>;
      st.events = strip(st.events as never);
      reply = view;
    } else if (step.flush) {
      engine.flush();
    } else {
      const role = step.role == null ? ADMIN : { admin: false, globalPortId: step.role };
      try {
        const answer = host.handle(role, step.msg!) as Record<string, unknown> | null;
        if (answer && answer.t === 'panellink') answer.url = '<url>';
        reply = answer;
      } catch { reply = { t: 'error' }; }
    }
    const sent = published.map(message => {
      if (message.t === 'event') return { t: 'event', e: strip([message.e as never])[0] };
      if (message.t === 'snapshot') { const st = plain(message.state) as Record<string, unknown>; st.events = strip(st.events as never); return { t: 'snapshot', state: st }; }
      return plain(message);
    });
    (out.steps as unknown[]).push({ reply: plain(reply), published: sent });
  }
  out.final = snap();
  const descs: (string | null)[] = [];
  const pending: Pending = new Map();
  const configurations = new Map<number, FacilityConfiguration>();
  for (const [facility, blockType, blockNumber, data] of blocks) {
    if (!configurations.has(facility)) configurations.set(facility, new FacilityConfiguration());
    descs.push(configurations.get(facility)!.applyBlock(blockType, blockNumber, Uint8Array.from(data), pending));
  }
  out.blocks = { descs, cfgs: Object.fromEntries([...configurations].map(([facility, configuration]) => [String(facility), configuration.toJson()])) };
  return out;
}

/** Gives JSON with sorted keys. Why: the digest must be the same for each engine that made the object. */
const canon = (value: unknown): string => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(value => (value === undefined ? 'null' : canon(value))).join(',')}]`;
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object).filter(key => object[key] !== undefined).sort().map(key => `${JSON.stringify(key)}:${canon(object[key])}`).join(',')}}`;
};
/** Gives the sha256 of the canonical JSON. Why: the recorded trace holds digests. */
const digest = (value: unknown) => `sha256:${createHash('sha256').update(canon(plain(value))).digest('hex')}`;
/**
 * Compares a result with the Python result: the object itself (live) or its digest (recorded). Why: one check for
 * both modes.
 */
const expectSame = (actual: unknown, expected: unknown, what: string) =>
  typeof expected === 'string' && expected.startsWith('sha256:') ? expect(digest(actual), what).toBe(expected) : expect(actual).toEqual(expected);

describe.skipIf(!LIVE && !existsSync(TRACE))(`local engine = Python engine (${LIVE ? 'live' : 'recorded trace'})`, () => {
  const blocks = blockSet();
  let pythonResult: any;
  let typescriptResult: Awaited<ReturnType<typeof runTypescript>>;

  // Do this in beforeAll, not in the describe body. Vitest runs the body of a skipped describe while it collects the tests.
  beforeAll(() => {
    const script = digest({ steps, blocks });   // A recorded trace is valid only for the script that made it.
    if (!LIVE && process.env.PARITY_RECORD === '1') return;   // Recorded from the browser engine in 'runs the script'.
    if (!LIVE) {
      const recorded = JSON.parse(readFileSync(TRACE, 'utf8'));
      if (recorded.script !== script) throw new Error(`${TRACE} was recorded from another script: re-record with PARITY_RECORD=1 (needs mcom-tui/.venv)`);
      pythonResult = recorded.trace;
      return;
    }
    const folder = mkdtempSync(join(tmpdir(), 'mcom-parity-'));
    const scriptPath = join(folder, 'script.json');
    writeFileSync(scriptPath, JSON.stringify({ steps, blocks, mcomDir: ORIGINAL }));
    pythonResult = JSON.parse(execFileSync(PYTHON, [join(TERMINAL_APPLICATION, 'harness/engine_trace.py'), scriptPath], { maxBuffer: 1 << 28 }).toString());
    if (process.env.PARITY_RECORD === '1') {
      // Do not record what was read from MCOMFILE.* (py.mcom).
      const trace = { initial: digest(pythonResult.initial), steps: (pythonResult.steps as unknown[]).map(digest), final: digest(pythonResult.final), blocks: digest(pythonResult.blocks) };
      writeFileSync(TRACE, JSON.stringify({ script, trace }, null, 1) + '\n');
    }
  }, 60000);

  it('runs the script', async () => {
    typescriptResult = await runTypescript(blocks);
    if (!LIVE && process.env.PARITY_RECORD === '1') {
      pythonResult = { initial: digest(typescriptResult.initial), steps: (typescriptResult.steps as unknown[]).map(digest), final: digest(typescriptResult.final), blocks: digest(typescriptResult.blocks) };
      writeFileSync(TRACE, JSON.stringify({ script: digest({ steps, blocks }), trace: pythonResult }, null, 1) + '\n');
    }
  }, 30000);

  it('starts from the same demo programming', () => expectSame(typescriptResult.initial, pythonResult.initial, 'initial'));

  it('answers and broadcasts the same for every request', () => {
    const typescriptSteps = typescriptResult.steps as unknown[];
    steps.forEach((step, index) => typeof pythonResult.steps[index] === 'string'
      ? expectSame(typescriptSteps[index], pythonResult.steps[index], `step ${index} ${JSON.stringify(step)}`)
      : expect({ i: index, s: step, ...(typescriptSteps[index] as object) }).toEqual({ i: index, s: step, ...pythonResult.steps[index] }));
  });

  it('ends in the same state', () => expectSame(typescriptResult.final, pythonResult.final, 'final'));

  it('decodes serial upload blocks the same', () => expectSame(typescriptResult.blocks, pythonResult.blocks, 'blocks'));

  it.skipIf(!LIVE || !existsSync(join(ORIGINAL, 'MCOMFILE.MTX')))('imports the MCOM sample setup the same', async () => {
    const { readFileSync } = await import('node:fs');
    const readSample = (extension: string) => { const path = join(ORIGINAL, `MCOMFILE.${extension}`); return existsSync(path) ? new Uint8Array(readFileSync(path)) : undefined; };
    const configuration = FacilityConfiguration.fromMcomFiles({ mtx: readSample('MTX')!, ova: readSample('OVA'), tma: readSample('TMA'), epc: readSample('EPC') });
    expect(plain(configuration.toJson())).toEqual(pythonResult.mcom);
  });
});
