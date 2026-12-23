/**
 * Tests the parts of the browser engine that the parity test cannot reach: the byte protocol of the frame link, the
 * mixer and 'recently said', the proximity test, the connections with panel-link roles, and the panel routes of the
 * static site.
 *
 * Why a separate file: these tests drive the engine (src/local/) directly, without the Python engine.
 */
import { describe, expect, it, vi } from 'vitest';
import { Access } from '../src/local/access';
import { FRAME } from '../src/local/audio';
import { Host } from '../src/local/host';
import { ACKNOWLEDGE, CR, ENQ, SOH, SYN, checksum } from '../src/local/link';
import { panelRoutePath } from '../src/local/mode';
import { CLASSIC_PROFILE, Profile } from '../src/local/profile';
import { PROTOCOL } from '../src/matrix/types';
import { resolvePanel } from '../src/panel/route';
import type { EngineMessage } from '../src/local/engine';

/** Makes a host with the classic profile. Why: each test starts with a new engine. */
async function newHost() {
  const profile = new Profile(CLASSIC_PROFILE);
  return new Host(await Access.create(new Uint8Array(32).fill(1), profile.ports), profile, null, null);
}

/**
 * Makes one frame-link block: SOH (Start Of Heading, control character 01), type, block, its complement, 30 data bytes and the checksum. Why: the scripted PC
 * sends blocks.
 */
function block(blockType: number, blockNumber: number, data: number[]): Uint8Array {
  const payload = Uint8Array.from({ length: 30 }, (_, index) => data[index] ?? 0);
  return Uint8Array.from([SOH, blockType, blockNumber, 0xff - blockNumber, ...payload, checksum(payload)]);
}

/**
 * Makes a scripted PC on the frame link. It answers each ENQ (Enquiry, control character 05) with acknowledge when it has a block, then sends the block on
 * SYN (Synchronous Idle, control character 16). Why: the link tests need the other end.
 */
function pc(host: Host, facility: number, blocks: Uint8Array[]) {
  const received: number[] = [];
  const queue = [...blocks];
  let waitingSyn = false;
  const link = host.attachLink(facility, bytes => {
    for (const byte of bytes) {
      received.push(byte);
      if (byte === ENQ && queue.length && !waitingSyn) { waitingSyn = true; link.send(Uint8Array.of(ACKNOWLEDGE)); }
      else if (byte === SYN && waitingSyn) { waitingSyn = false; link.send(queue.shift()!); }
    }
  });
  return { rx: received, link, queue };
}

describe('frame link (link.py protocol)', () => {
  it('polls with ENQ, takes blocks after ACK/SYN, ACKs good ones and applies them', async () => {
    vi.useFakeTimers();
    const host = await newHost();
    const name = [0x44, 0x49, 0x52, 0x20];   // the director mnemonic
    const scriptedPc = pc(host, 3, [block(0x0f, 1, [...name, 0xc0, 0x54, 0x44, 0x20, 0x20, 0xc0]), block(0x0f, 2, [1, 2])]);
    await vi.advanceTimersByTimeAsync(3000);
    expect(scriptedPc.rx[0]).toBe(ENQ);
    expect(scriptedPc.rx.filter(byte => byte === SYN)).toHaveLength(2);
    expect(scriptedPc.rx.filter(byte => byte === ACKNOWLEDGE)).toHaveLength(2);
    expect(host.engine.facilities[3].mnemonic[1]).toBe('DIR ');
    expect(host.engine.facilities[3].mnemonic[2]).toBe('TD  ');
    expect(host.engine.linkStatus()[3]).toMatchObject({ connected: true, blocks: 2, port: 7003 });
    scriptedPc.link.close();
    await vi.advanceTimersByTimeAsync(1000);
    expect(host.engine.linkStatus()[3]).toMatchObject({ connected: false });
    expect(host.engine.events.map(event => event.text)).toEqual(expect.arrayContaining(['MCOM connected from this browser',
      'Index upload received (2 blocks)', 'MCOM disconnected']));
    vi.useRealTimers();
  });

  it('rejects a bad checksum with CR and honours nak_every / offline faults', async () => {
    vi.useFakeTimers();
    const host = await newHost();
    const bad = block(0x0a, 1, [0x31, 0x32]);
    bad[34] ^= 1;
    const scriptedPc = pc(host, 0, [bad]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(scriptedPc.rx).toContain(CR);
    host.handle({ admin: true, globalPortId: null }, { t: 'fault', facility: 0, faults: { offline: true } });
    const before = scriptedPc.rx.length;
    await vi.advanceTimersByTimeAsync(2000);
    expect(scriptedPc.rx.length).toBeLessThanOrEqual(before + 1);       // offline: no more ENQ
    scriptedPc.link.close();
    vi.useRealTimers();
  });

  it('echoes a Data Link Test block (ENQ bytes zeroed)', async () => {
    vi.useFakeTimers();
    const host = await newHost();
    const sentBlock = block(0xaa, 1, [5, 6, 7]);
    const scriptedPc = pc(host, 1, [sentBlock]);
    await vi.advanceTimersByTimeAsync(1000);
    const index = scriptedPc.rx.indexOf(SYN);
    expect(scriptedPc.rx.slice(index + 1, index + 34)).toEqual([...sentBlock.slice(1, 34)].map(byte => (byte === ENQ ? 0 : byte)));
    scriptedPc.link.send(Uint8Array.of(0x04));
    scriptedPc.link.close();
    vi.useRealTimers();
  });
});

describe('connections and audio', () => {
  it('a panel-link token sees only its station; the operator sees everything', async () => {
    const host = await newHost();
    const got: EngineMessage[] = [], operator: EngineMessage[] = [];
    const panel = host.connect(host.access.panelToken(5), 'https://x.github.io/sim/panel.html', { json: message => got.push(message), binary: () => {} });
    host.connect(null, 'https://x.github.io/sim/matrix.html', { json: message => operator.push(message), binary: () => {} });
    expect(got[0]).toEqual({ t: 'hello', admin: false, gid: 5, proto: PROTOCOL });
    expect(operator[0]).toEqual({ t: 'hello', admin: true, gid: null, proto: PROTOCOL });
    const snap = got[1].state as Record<string, unknown[]>;
    expect(snap.facilities).toEqual([]);
    panel.message(JSON.stringify({ t: 'key', gid: 6, slot: 0 }));
    expect(got.at(-1)).toEqual({ t: 'error', message: 'this link only operates its own panel' });
    panel.message(JSON.stringify({ t: 'panellink', gid: 5 }));
    expect(got.at(-1)).toEqual({ t: 'panellink', gid: 5,
      url: `https://x.github.io/sim/panel.html?p=PROD01/PNL05&k=${encodeURIComponent(host.access.panelToken(5))}` });
    panel.message(JSON.stringify({ t: 'key', gid: 5, slot: 0, action: 'toggle' }));
    expect(got.some(message => message.t === 'event')).toBe(false);          // Only the operator gets the log.
    expect(operator.some(message => message.t === 'event')).toBe(true);
  });

  it('mixes routed microphones into each listening station and records what was said', async () => {
    const host = await newHost();
    const engine = host.engine;
    engine.key(5, 0, 'toggle');                            // Key 1 of CAM1 talks to the director (bus 1).
    const toDirector: ArrayBuffer[] = [], said: EngineMessage[] = [];
    engine.subscribers.add(message => { if (message.t === 'said') said.push(message); });
    const director = host.connect(null, 'http://h/', { json: () => {}, binary: bytes => toDirector.push(bytes) });
    director.message(JSON.stringify({ t: 'audio', on: true, gid: 1 }));
    const cam = host.connect(null, 'http://h/', { json: () => {}, binary: () => {} });
    cam.message(JSON.stringify({ t: 'audio', on: true, gid: 5 }));
    const tone = new ArrayBuffer(FRAME * 2);
    const view = new DataView(tone);
    for (let index = 0; index < FRAME; index++) view.setInt16(index * 2, Math.round(8000 * Math.sin(index / 5)), true);
    for (let frame = 0; frame < 40; frame++) { cam.message(tone.slice(0)); host.audio.tick(); }
    expect(toDirector.length).toBe(40);
    const out = new Int16Array(toDirector[5]);
    expect(Math.max(...out)).toBeGreaterThan(7000);   // The director hears CAM1 at unity gain.
    for (let frame = 0; frame < 40; frame++) host.audio.tick();   // 0.8 s of silence closes the segment.
    expect(said).toHaveLength(1);
    const item = said[0].item as { id: number; src: number; dsts: number[]; text: null };
    expect(item).toMatchObject({ src: 5, dsts: [1, 6, 7, 8, 9, 10, 11, 12], text: null });   // The director and the CMA1 party line.
    const wav = host.clip(null, item.id)!;
    expect(new TextDecoder().decode(wav.slice(0, 4))).toBe('RIFF');
    expect(host.clip(host.access.panelToken(20), item.id)).toBeNull();  // It was not said to PNL20.
    expect(host.clip(host.access.panelToken(1), item.id)).not.toBeNull();
  });

  it('proximity: a blip heard by another joined station becomes a near pair', async () => {
    const host = await newHost();
    for (const globalPortId of [20, 21]) host.connect(null, 'http://h/', { json: () => {}, binary: () => {} }).message(JSON.stringify({ t: 'audio', on: true, gid: globalPortId }));
    const realNow = Date.now;
    Date.now = () => realNow() + 60_000;              // Both are idle for more than 10 s.
    host.proximity.round();
    Date.now = realNow;
    const current = host.proximity.current!;
    const other = current.emitter === 20 ? 21 : 20;
    host.proximity.heard(other, current.id, current.emitter, 14);
    expect(host.proximity.near()).toEqual([[20, 21, 14]]);
  });
});

describe('static-site panel routes', () => {
  const ports = new Profile(CLASSIC_PROFILE).portList.map(port => ({ gid: port.globalPortId, facility: port.facility, local: port.local, kind: port.kind, label: port.label, mnemonic: '', overlay: '', termType: '', hasKeys: false }));
  const place = (pathname: string, search = '', hash = '') => ({ pathname, search, hash });
  it('maps panel.html?p=… and #… onto server paths', () => {
    expect(panelRoutePath(place('/sim/panel.html', '?p=PROD01/PNL02&k=x'))).toBe('/panel/PROD01/PNL02');
    expect(panelRoutePath(place('/sim/panel.html', '', '#PROD32/1'))).toBe('/panel/PROD32/1');
    expect(panelRoutePath(place('/sim/panel.html'))).toBe('/panels');
    expect(panelRoutePath(place('/panel/F01/PNL01'))).toBe('/panel/F01/PNL01');
    expect(resolvePanel(panelRoutePath(place('/x/panel.html', '?p=PROD01/PNL02')), ports as never)).toEqual({ kind: 'panel', globalPortId: 2 });
  });
});
