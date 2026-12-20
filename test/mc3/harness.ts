/**
 * The test harness of MicroCOM III: a matrix engine in memory that speaks the WebSocket protocol, and helpers that
 * drive the app.
 *
 * Why a separate file: test/mc3/app.test.ts and test/mc3/arrays.test.ts use it.
 */
import { App } from '../../src/mc3/core/app';
import type { FacilityConfiguration, WebSocketLike } from '../../src/mc3/core/engine';
import { parseKeys } from '../../src/mc3/core/keys';
import { emptyConfiguration } from '../../src/mc3/core/model';

/** The mnemonics of the first 24 ports of each demo production. Why: the tests find ports by these names. */
const ROLES = ['DIR', 'PRD', 'TD', 'AUD', 'CAM1', 'CAM2', 'CAM3', 'CAM4', 'CAM5', 'CAM6', 'CAM7', 'CAM8',
  'FM1', 'FM2', 'GFX', 'VTR', 'LD', 'EVS', 'SHD', 'TX', 'ENG', 'RF', 'CAP', 'STG'];

/**
 * Makes the demo configuration of production `f`: 64 named ports, terminals, keys, groups and keypad codes. Why: the
 * screens need data.
 */
function demoConfiguration(facility: number): FacilityConfiguration {
  const configuration = emptyConfiguration();
  configuration.size = 96;
  for (let bus = 1; bus <= 64; bus++) {
    const mn = bus <= 24 ? ROLES[bus - 1] : bus <= 32 ? `IF${String(bus - 24).padStart(2, '0')}` : bus <= 48 ? `R${String(bus - 32).padStart(2, '0')}` : `U${String(bus - 48).padStart(2, '0')}`;
    configuration.mnemonic[bus] = mn.padEnd(4);
    configuration.attr[bus] = 0xc0 | (bus > 24 && bus <= 32 ? 2 : 0);
    configuration.desc[bus] = `PROD${String(facility + 1).padStart(2, '0')} port ${bus}`;
    configuration.term[bus] = bus <= 24 ? (bus === 1 ? '6' : bus === 3 ? '2' : '1') : '0';
  }
  const keys = Array.from({ length: 40 }, () => [0, 0]);
  keys[0] = [5, 0xc0]; keys[1] = [1, 0xc1]; keys[2] = [3, 0x40];
  configuration.keys['1'] = keys;
  configuration.groups['1'] = [5, 6, 7, 0, 0, 0, ...new Array(18).fill(0)];
  configuration.keypad = ['$0..', '$1..', '$2..', ...new Array(12).fill('    '), 'IF..', '    ', '    '];
  return configuration;
}

/**
 * A matrix engine in memory: the configurations, the extended keys and the panel models of `n` productions (32, or
 * 150 as the venues' matrix). Why: the app tests need an engine without a server.
 */
export class FakeEngine {
  readonly facilityCount: number;
  configurations: FacilityConfiguration[];
  extendedKeys: Record<string, { label: string; targets: number[]; talk: boolean; listen: boolean }[]> = {
    '1': [{ label: 'P02', targets: [65], talk: true, listen: true }],
  };
  panelModels: Record<string, string> = { '2': 'M7832' };
  meta: Record<string, Record<string, unknown>> = { '1': { name: 'Ava Adams', role: 'Director', emoji: '🎬', location: { room: 'Control Room 1', row: 1, seat: 1 } } };
  facilityMetadata: Record<string, Record<string, unknown>> = { '0': { name: 'Hockey Night', site: 'Toronto' }, '29': { name: 'Science Now', site: 'Calgary' } };
  received: Record<string, unknown>[] = [];
  sockets: FakeWebSocket[] = [];

  /** Makes the configurations of the `n` productions. Why: the venues' matrix has more than 32. */
  constructor(facilityCount = 32) {
    this.facilityCount = facilityCount;
    this.configurations = Array.from({ length: facilityCount }, (_, facility) => demoConfiguration(facility));
  }

  /** Gives the snapshot of the fake engine. Why: each new socket gets one. */
  snapshot() {
    const ports: unknown[] = [];
    for (let facility = 0; facility < this.facilityCount; facility++) {
      for (let bus = 1; bus <= 64; bus++) {
        const kind = bus <= 24 ? 'panel' : bus <= 32 ? 'ifb' : bus <= 48 ? 'remote' : 'util';
        const configuration = this.configurations[facility];
        ports.push([facility * 64 + bus, kind, `PROD${String(facility + 1).padStart(2, '0')} X${bus}`, configuration.mnemonic[bus] ?? '', configuration.overlay[bus] ?? '', configuration.term[bus] ?? '', 0]);
      }
    }
    return {
      profile: { name: 'test', facilityPrefix: 'PROD', ports: this.facilityCount * 64, slice: 64, facilities: this.facilityCount, sections: [], mcomSize: 96, tcpBase: 7000 },
      ports, facilities: this.configurations.map((configuration, id) => ({ id, configured: configuration.size > 0 })), links: [], routes: [], relays: [], active: [],
      xt: [], events: [], extKeys: this.extendedKeys, panelModels: this.panelModels, talent: {}, meta: this.meta, facMeta: this.facilityMetadata,
    };
  }

  /**
   * Answers one message of the app (getcfg, setcfg, extkeys, panelmodel, meta, facmeta). Why: the app's requests
   * need replies.
   */
  handle(socket: FakeWebSocket, message: Record<string, unknown>) {
    this.received.push(message);
    const reply = (body: unknown) => queueMicrotask(() => socket.onmessage?.({ data: JSON.stringify(body) }));
    const facility = Number(message.facility);
    switch (message.t) {
      case 'getcfg': reply({ t: 'cfg', facility, cfg: JSON.parse(JSON.stringify(this.configurations[facility])) }); break;
      case 'setcfg': {
        const configuration = this.configurations[facility] as unknown as Record<string, unknown>;
        for (const [key, value] of Object.entries(message.changes as Record<string, unknown>)) {
          if (!(key in configuration)) { reply({ t: 'error', message: `unknown configuration field '${key}'` }); return; }
          if (value && typeof value === 'object' && !Array.isArray(value)) {
            const map = configuration[key] as Record<string, unknown>;
            for (const [entryKey, entryValue] of Object.entries(value)) { if (entryValue === null) delete map[entryKey]; else map[entryKey] = entryValue; }
          } else configuration[key] = value;
        }
        break;
      }
      case 'extkeys': if ((message.keys as unknown[]).length) this.extendedKeys[String(message.gid)] = message.keys as never; else delete this.extendedKeys[String(message.gid)]; break;
      case 'panelmodel': if (message.model) this.panelModels[String(message.gid)] = String(message.model); else delete this.panelModels[String(message.gid)]; break;
      case 'meta': this.meta[String(message.gid)] = { ...(this.meta[String(message.gid)] ?? {}), ...(message.meta as object) }; break;
      case 'facmeta': this.facilityMetadata[String(message.facility)] = { ...(this.facilityMetadata[String(message.facility)] ?? {}), ...(message.meta as object) }; break;
      default: break;
    }
  }

  /** Makes a fake socket to this engine. Why: the App takes a socket factory. */
  factory = (url: string): WebSocketLike => {
    const socket = new FakeWebSocket(this, url);
    this.sockets.push(socket);
    return socket;
  };
}

/** A socket to the fake engine. Why: the App needs a WebSocketLike. */
export class FakeWebSocket implements WebSocketLike {
  readyState = 0;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  readonly eng: FakeEngine;
  readonly url: string;

  /** Opens the socket in the next task and sends hello and a snapshot. Why: the same start as a real engine. */
  constructor(eng: FakeEngine, url: string) {
    this.eng = eng;
    this.url = url;
    setTimeout(() => {
      this.readyState = 1;
      this.onopen?.({});
      this.onmessage?.({ data: JSON.stringify({ t: 'hello', admin: true, gid: null }) });
      this.onmessage?.({ data: JSON.stringify({ t: 'snapshot', state: eng.snapshot() }) });
    }, 0);
  }

  /** Sends a message to the fake engine. Why: the App sends JSON (JavaScript Object Notation). */
  send(data: string) { this.eng.handle(this, JSON.parse(data)); }
  /** Closes the socket. Why: the App closes on quit. */
  close() { this.readyState = 3; this.onclose?.({}); }
}

/** Waits one task. Why: `settle` steps the app. */
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

/**
 * Waits until the app waits for a key with nothing in the queue (at most 2000 tasks). Why: the tests read the screen
 * only when the app is idle.
 */
export async function settle(app: App) {
  let stable = 0;
  for (let index = 0; index < 2000 && stable < 3; index++) {
    await tick();
    stable = app.runtime.blocked ? stable + 1 : 0;
  }
}

/**
 * Starts an app on the fake engine with a fast time scale and a fixed date, and waits until it is idle. Why: each
 * test starts with it.
 */
export async function startApp(production = 29, productions = 32) {
  const eng = new FakeEngine(productions);
  const printed: [string, string][] = [];
  const app = new App({ url: 'ws://test/ws', factory: eng.factory, server: '127.0.0.1:8048', production,
    host: { print: (printer, text) => { printed.push([printer, text]); return printer; } } });
  app.runtime.timeScale = 0.001;
  app.runtime.now = () => new Date(2026, 9, 21, 19, 46);
  const done = app.run();
  await settle(app);
  return { app, eng, printed, done };
}

/**
 * Types a key script ({F10}, {DOWN}, text …) one key at a time, and waits until the app is idle after each key. Why:
 * the tests drive the screens.
 */
export async function type(app: App, script: string) {
  for (const key of parseKeys(script)) {
    app.runtime.push(key);
    await settle(app);
  }
}

/** Gives the text of the screen. Why: the tests check the screen. */
export const screen = (app: App) => app.runtime.screen.text();
