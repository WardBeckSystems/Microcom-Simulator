/**
 * Tests the transport between the page and the engine (socket.ts, serve.ts) from end to end. It uses the in-page
 * engine that runs when SharedWorker is missing (Node has no SharedWorker and no IndexedDB: no persistence, demo
 * state).
 *
 * Why a separate file: it tests the transport, not the engine.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { ACKNOWLEDGE, ENQ, SOH, SYN, checksum } from '../src/local/link';

import { PROTOCOL } from '../src/matrix/types';
/** The modules under test. Why: they load after the globals are set. */
type Modules = typeof import('../src/local/socket') & typeof import('../src/local/frameLink');
let modules: Modules;

beforeAll(async () => {
  const globals = globalThis as Record<string, unknown>;
  globals.location ??= new URL('https://example.github.io/microcom-sim/matrix.html');
  globals.addEventListener ??= () => {};
  modules = { ...(await import('../src/local/socket')), ...(await import('../src/local/frameLink')) };
});

/** Waits until a condition is true, at most `milliseconds` (default 5000). Why: the transport answers in later tasks. */
const until = async (condition: () => boolean, milliseconds = 5000) => {
  const startTime = Date.now();
  while (!condition()) { if (Date.now() - startTime > milliseconds) throw new Error('timeout'); await new Promise(resolve => setTimeout(resolve, 10)); }
};

describe('local engine transport', () => {
  it('a LocalSocket opens, gets hello + snapshot, and answers requests', async () => {
    expect(modules.localEngineKind()).toBe('inpage');
    const socket = modules.openEngineSocket('wss://example.github.io/ws');
    const got: Record<string, unknown>[] = [];
    let opened = false;
    socket.onopen = () => { opened = true; };
    socket.onmessage = event => { if (typeof event.data === 'string') got.push(JSON.parse(event.data)); };
    await until(() => got.length >= 2);
    expect(opened).toBe(true);
    expect(got[0]).toEqual({ t: 'hello', admin: true, gid: null, proto: PROTOCOL });
    expect(got[1].t).toBe('snapshot');
    socket.send(JSON.stringify({ t: 'station', gid: 1 }));
    await until(() => got.some(message => message.t === 'station'));
    socket.send(JSON.stringify({ t: 'panellink', gid: 2 }));
    await until(() => got.some(message => message.t === 'panellink'));
    expect(String(got.find(message => message.t === 'panellink')!.url)).toMatch(/^https:\/\/example\.github\.io\/microcom-sim\/panel\.html\?p=PROD01\/PNL02&k=/);
    socket.close();
    expect(socket.readyState).toBe(3);
  });

  it('openFrameLink carries the frame protocol: ENQ, ACK -> SYN, block -> ACK', async () => {
    const link = modules.openFrameLink(2);
    const received: number[] = [];
    link.onData(bytes => received.push(...bytes));
    await until(() => received.includes(ENQ), 3000);
    link.send(Uint8Array.of(ACKNOWLEDGE));
    await until(() => received.includes(SYN), 3000);
    const data = Uint8Array.from({ length: 30 }, (_, index) => (index < 4 ? 0x41 + index : index === 4 ? 0xc0 : 0));
    link.send(Uint8Array.from([SOH, 0x0f, 1, 0xfe, ...data, checksum(data)]));
    await until(() => received.slice(received.indexOf(SYN)).includes(ACKNOWLEDGE), 3000);
    link.close();
    // The facility now has the uploaded mnemonic. Ask through a socket after the ticker ran.
    const socket = modules.openEngineSocket('wss://x/ws');
    const got: Record<string, unknown>[] = [];
    socket.onmessage = event => { if (typeof event.data === 'string') got.push(JSON.parse(event.data)); };
    await until(() => got.length >= 2);
    await new Promise(resolve => setTimeout(resolve, 300));
    socket.send(JSON.stringify({ t: 'getcfg', facility: 2 }));
    await until(() => got.some(message => message.t === 'cfg'));
    expect((got.find(message => message.t === 'cfg')!.cfg as { mnemonic: Record<string, string> }).mnemonic['1']).toBe('ABCD');
    socket.close();
  }, 15000);
});
