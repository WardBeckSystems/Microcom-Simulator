/**
 * The front door of the engine in the browser. It does what mcommatrix/server.py does for WebSocket clients:
 * hello, snapshot, the view of each role, request handling and intercom audio. It also holds the frame links and the
 * timers of the engine.
 *
 * It does not know the transport: `serve.ts` carries it over MessagePorts.
 *
 * Why a separate file: the sessions are one job, apart from the matrix (`engine.ts`). The Rust copy is
 * rust/src/host.rs.
 */
import { apply, difference, facilitiesKeyed, facilitiesListed } from './diff';
import { LAYOUT, keyed, listed, venueKeys } from './stable';
import { Access, mayOperate, type Role } from './access';
import { AudioHub, type Send } from './audio';
import * as demo from './demo';
import { Engine, type EngineMessage, type StateStore } from './engine';
import { History } from './history';
import { ByteReader, FacilityLink } from './link';
import { Profile, type ProfileRaw } from './profile';
import { PERIOD, Proximity } from './proximity';
import { PROTOCOL } from '../matrix/types';

/** The panel models that see their whole production. */
const PRODUCER_MODELS = new Set(['M2026P']);

/** Gives the ports that a panel link can see: its own port, or its whole production for a producer panel. */
export function viewScope(engine: Engine, globalPortId: number): Set<number> {
  if (PRODUCER_MODELS.has(engine.panelModels[globalPortId])) {
    const facility = engine.profile.port(globalPortId).facility, slice = engine.profile.slice;
    return new Set(Array.from({ length: slice }, (_, index) => facility * slice + 1 + index));
  }
  return new Set([globalPortId]);
}

/** A JSON (JavaScript Object Notation) object. */
type JsonObject = Record<string, unknown>;

/** Gives the part of a message that a panel-link client can see, or null (server.py station_view).
 * Why: a panel must not get the data of other panels. */
export function stationView(message: EngineMessage, globalPortId: number, scope: Set<number>): EngineMessage | null {
  const type = message.t;
  const routeOk = (route: number[]) => scope.has(route[0]) || scope.has(route[1]);
  const inScope = (entries: JsonObject = {}) => Object.fromEntries(Object.entries(entries).filter(([key]) => scope.has(Number(key))));
  if (type === 'snapshot') {
    const state = message.state as JsonObject;
    return { t: 'snapshot', state: {
      profile: state.profile, ports: state.ports, facilities: [], links: [],
      routes: (state.routes as number[][]).filter(routeOk), relays: [],
      active: (state.active as number[][]).filter(pair => pair[0] === globalPortId), xt: [], events: [],
      extKeys: {}, panelModels: {}, meta: state.meta ?? {}, facMeta: state.facMeta ?? {},
      talent: inScope(state.talent as JsonObject) } };
  }
  // A panel's snapshot holds all the ports and no summaries, extended keys or panel models: so does its delta.
  if (type === 'cfgdelta') return { t: 'cfgdelta', facility: message.facility, ports: message.ports };
  if (type === 'routes') {
    return { t: 'routes', routes: (message.routes as number[][]).filter(routeOk), relays: [],
      active: (message.active as number[][]).filter(pair => pair[0] === globalPortId), xt: [], talent: inScope(message.talent as JsonObject) };
  }
  if (type === 'meta' || type === 'facmeta' || type === 'blip') return message;
  if (type === 'near') return { t: 'near', near: (message.near as number[][]).filter(pair => pair.slice(0, 2).includes(globalPortId)) };
  if (type === 'said') {
    const it = message.item as { src: number; dsts: number[] };
    return scope.has(it.src) || it.dsts.some(destination => scope.has(destination)) ? message : null;
  }
  if (type === 'levels') {
    const levels = inScope(message.levels as JsonObject);
    return Object.keys(levels).length ? { t: 'levels', levels: levels } : null;
  }
  return null;                                    // Events and links: for the operator only.
}

/** The output of one connection: JSON messages and binary audio frames. */
export interface Out { json(message: EngineMessage): void; binary(frame: ArrayBuffer): void }
/** One client connection: messages in, and close. */
export interface Connection { message(data: string | ArrayBuffer): void; close(): void }

/** The name of the base of the saved patch: this version of the venues' programming (BASE in rust/src/host.rs). */
export const BASE = 'venues-2';
/** An older base whose patches still apply: venues-2 added the crew and its keys, so a patch of the user's changes keeps. */
const KEPT_BASE = 'venues-1';

/** The requests that a panel-link client can send. */
const STATION_OPERATIONS = new Set(['key', 'station', 'panellink', 'talent', 'meta', 'history', 'heard', 'near']);
/** Reads a number from a request; throws when it is not a number. */
const readNumber = (value: unknown) => {
  const parsed = typeof value === 'string' && /^\s*[+-]?\d+\s*$/.test(value) ? parseInt(value, 10) : value;
  if (typeof parsed !== 'number' || !Number.isFinite(parsed)) throw new Error(`invalid number ${JSON.stringify(value)}`);
  return Math.trunc(parsed);
};
/** Gives the bytes of a base64 string. */
const base64Bytes = (text: string) => Uint8Array.from(atob(text), character => character.charCodeAt(0));

/** The engine with its audio, history, proximity, frame links and timers. Why: one value serves all the pages. */
export class Host {
  readonly engine: Engine;
  readonly history: History;
  readonly audio: AudioHub;
  readonly proximity: Proximity;
  readonly links = new Map<number, FacilityLink>();
  private timers: ReturnType<typeof setTimeout>[] = [];

  /** Makes the engine (the venues' programming plus the saved patch, or the classic state) and its parts. */
  constructor(readonly access: Access, profile: Profile, store: StateStore | null, state: unknown, tones = true) {
    if (profile.venues) {
      // The venues' programming, built again at each start, with the changes on it (as rust/src/host.rs).
      // The store keeps {base, patch} (diff.ts). An older whole state is left behind.
      const saver: StateStore | null = store ? { save: text => store.save(this.saved(text as Record<string, unknown>)) } : null;
      this.engine = new Engine(profile, saver, null);
      [this.engine.facilities, this.engine.extendedKeys, this.engine.panelModels] = demo.build(profile);
      [this.engine.meta, this.engine.facilityMetadata] = demo.buildMeta(profile, this.engine.facilities);
      const built = this.engine.state();
      this.base = keyed(built, this.venueKeys, profile.slice);
      const stored = state as { base?: string; layout?: string; patch?: unknown } | null;
      // A patch keyed by venue (layout "venue", stable.ts), or an older one keyed by production number.
      const byVenue = !!stored && stored.layout === LAYOUT;
      if (stored && (stored.base === BASE || stored.base === KEPT_BASE)) {
        const st = byVenue
          ? listed(apply(this.base, stored.patch ?? {}) as Record<string, unknown>, this.venueKeys, profile.slice, profile.facilities)
          : facilitiesListed(apply(facilitiesKeyed(built), stored.patch ?? {}) as Record<string, unknown>, profile.facilities);
        this.engine.load(st);
        this.engine.setTalentState(st.talent);
        if (!byVenue) this.engine.log('config', 'saved state keyed by production number: saved again keyed by venue');
      } else {
        this.engine.log('config', 'venue programming loaded for every production');
      }
      this.engine.recompute(false);
      if (!(stored && stored.base === BASE && byVenue)) this.engine.save();
    } else {
      this.engine = new Engine(profile, store, state);
      if (!state) {
        [this.engine.facilities, this.engine.extendedKeys, this.engine.panelModels] = demo.build(profile);
        [this.engine.meta, this.engine.facilityMetadata] = demo.buildMeta(profile, this.engine.facilities);
        this.engine.log('config', 'demo programming loaded for all facilities');
        this.engine.recompute(false);
        this.engine.save();
      }
    }
    this.history = new History(this.engine);
    this.audio = new AudioHub(this.engine, tones, this.history);
    this.proximity = new Proximity(this.engine, this.audio, this.history);
    for (let facility = 0; facility < profile.facilities; facility++) {
      const link = new FacilityLink(this.engine, facility, profile.tcpBase + facility);
      this.links.set(facility, link);
      this.engine.links.set(facility, link);
    }
    const matrixProfile = profile;
    this.engine.log('system', `matrix up: ${matrixProfile.ports} ports, ${matrixProfile.facilities} facilities x ${matrixProfile.slice}; ` +
      'running in this browser (local engine), serial links in-browser');
  }

  /** The venues' programming as built, keyed by venue (stable.ts; the saved patch is against it). */
  private base: Record<string, unknown> = {};
  /** The venue keys of the productions, in order. Why: `saved` keys the state with the same list as `base`. */
  private readonly venueKeys = venueKeys();

  /** Gives the changes from the venues' programming: {base, layout, patch}, keyed by venue. Why: the store saves only this. */
  saved(state: Record<string, unknown> = this.engine.state()) {
    return { base: BASE, layout: LAYOUT, patch: difference(keyed(state, this.venueKeys, this.engine.profile.slice), this.base) ?? {} };
  }

  /** Makes a profile. Why: `serve.ts` needs the port count before it makes the host. */
  static profileFrom(raw?: Partial<ProfileRaw>) { return new Profile(raw); }

  /** Starts the clocks of the engine (ticker, mixer, meters, proximity). */
  start() {
    this.timers.push(setInterval(() => this.engine.tick(), 150));
    this.timers.push(setInterval(() => this.audio.pump(performance.now() / 1000), 10));
    this.timers.push(setInterval(() => this.audio.meters(), 120));
    const scheduleProximity = () => {
      this.timers.push(setTimeout(() => { this.proximity.round(); scheduleProximity(); }, PERIOD * (0.7 + 0.6 * Math.random()) * 1000));
    };
    scheduleProximity();
  }

  /** Stops the clocks. Why: the tests stop the host. */
  stop() {
    for (const timer of this.timers) { clearInterval(timer); clearTimeout(timer); }
    this.timers = [];
    this.engine.save();
  }

  // ---- A client connection (server.py ws_handler) --------------------------------------------
  /** Connects a client with its token: sends hello and the snapshot, and subscribes it to the broadcasts. */
  connect(token: string | null, pageUrl: string, out: Out): Connection {
    const engine = this.engine;
    const role = this.access.role(token);
    const view = role.admin ? (message: EngineMessage) => message : (message: EngineMessage) => stationView(message, role.globalPortId!, viewScope(engine, role.globalPortId!));
    let audioPortId: number | null = null;
    const sendAudio: Send = frame => out.binary(frame);
    const sub = (message: EngineMessage) => { const visible = view(message); if (visible) out.json(visible); };
    out.json({ t: 'hello', admin: role.admin, gid: role.globalPortId, proto: PROTOCOL });
    const first = view({ t: 'snapshot', state: engine.snapshot() });
    if (first) out.json(first);
    engine.subscribers.add(sub);
    let closed = false;
    return {
      message: data => {
        if (closed) return;
        if (data instanceof ArrayBuffer) {
          if (audioPortId) this.audio.microphoneFrame(audioPortId, data);
          return;
        }
        let reply: EngineMessage | null;
        try {
          const request = JSON.parse(data) as JsonObject;
          if (request.t === 'audio') {
            const globalPortId = readNumber(request.gid || role.globalPortId || 0);
            if (!mayOperate(role, globalPortId)) throw new Error('not your panel');
            if (audioPortId) { this.audio.removeListener(audioPortId, sendAudio); audioPortId = null; }
            if (request.on && globalPortId) { this.audio.addListener(globalPortId, sendAudio); audioPortId = globalPortId; }
            reply = { t: 'audio', on: !!audioPortId, gid: audioPortId };
          } else {
            reply = this.handle(role, request, pageUrl);
          }
        } catch (error) {
          reply = { t: 'error', message: error instanceof Error ? error.message : String(error) };
        }
        if (reply) out.json(reply);
      },
      close: () => {
        if (closed) return;
        closed = true;
        engine.subscribers.delete(sub);
        if (audioPortId) this.audio.removeListener(audioPortId, sendAudio);
      },
    };
  }

  /** Gives the panel URL (Uniform Resource Locator) of a station on the site of the page that asks: panel.html?p=PROD01/PNL01&k=<token>. */
  panelLink(globalPortId: number, pageUrl: string): string {
    const [facilityName, name] = this.engine.profile.port(globalPortId).label.split(' ');
    const url = new URL('panel.html', pageUrl);
    url.search = `?p=${encodeURIComponent(facilityName)}/${encodeURIComponent(name)}&k=${encodeURIComponent(this.access.panelToken(globalPortId))}`;
    return url.href;
  }

  /** Handles one request and gives the direct reply, if there is one (server.py handle()). */
  handle(role: Role, message: JsonObject, pageUrl = 'http://localhost/'): EngineMessage | null {
    const engine = this.engine;
    const type = message.t as string;
    if (!role.admin) {
      if (!STATION_OPERATIONS.has(type) || readNumber(message.gid ?? 0) !== role.globalPortId) throw new Error('this link only operates its own panel');
      if (type === 'meta' && Object.keys((message.meta as JsonObject) ?? {}).some(key => key !== 'name' && key !== 'emoji')) {
        throw new Error('a panel may only set its own name and emoji');
      }
    }
    const need = (key: string) => { if (!(key in message)) throw new Error(`'${key}'`); return message[key]; };
    switch (type) {
      case 'key': engine.key(readNumber(need('gid')), readNumber(need('slot')), (message.action as string) ?? 'toggle'); break;
      case 'station': return { t: 'station', station: engine.station(readNumber(need('gid'))) };
      case 'meta': engine.setMeta(readNumber(need('gid')), need('meta') as JsonObject); break;
      case 'facmeta': engine.setFacilityMetadata(readNumber(need('facility')), need('meta') as JsonObject); break;
      case 'getcfg': { const facility = readNumber(need('facility')); return { t: 'cfg', facility: facility, cfg: engine.getConfiguration(facility) }; }
      case 'getmeta': {
        // The people of one production (the Tap's operator snapshot leaves them out, Microcom-Simulator#1).
        const facility = readNumber(need('facility'));
        if (!(facility >= 0 && facility < engine.profile.facilities)) throw new Error('no such production');
        const slice = engine.profile.slice, lowest = facility * slice + 1, highest = lowest + slice;
        return { t: 'metas', facility: facility,
          meta: Object.fromEntries(Object.entries(engine.meta).filter(([group]) => Number(group) >= lowest && Number(group) < highest)) };
      }
      case 'setcfg': engine.setConfiguration(readNumber(need('facility')), need('changes') as JsonObject); break;
      case 'heard': this.proximity.heard(readNumber(need('gid')), readNumber(need('blip')), readNumber(need('emitter')), Number(need('snr'))); break;
      case 'near': {
        const pairs = this.proximity.near();
        return { t: 'near', near: role.admin ? pairs : pairs.filter(pair => pair.slice(0, 2).includes(role.globalPortId!)) };
      }
      case 'history': {
        const globalPortId = readNumber(need('gid'));
        return { t: 'history', gid: globalPortId, items: this.history.forPorts(viewScope(engine, globalPortId)) };
      }
      case 'talent': engine.setTalent(readNumber(need('gid')), message.mic as boolean | undefined, message.cough as boolean | undefined); break;
      case 'panellink': { const globalPortId = readNumber(need('gid')); return { t: 'panellink', gid: globalPortId, url: this.panelLink(globalPortId, pageUrl) }; }
      case 'xt': engine.setExternalTrigger(readNumber(need('facility')), readNumber(need('n')), !!need('on')); break;
      case 'clear': engine.clear(); break;
      case 'extkeys': engine.setExtendedKeys(readNumber(need('gid')), need('keys') as never); break;
      case 'mcrvenue': engine.setMasterControlVenue(readNumber(need('facility'))); break;
      case 'panelmodel': engine.setPanelModel(readNumber(need('gid')), (message.model as string) || null); break;
      case 'fault': {
        const link = this.links.get(readNumber(need('facility')));
        if (!link) throw new Error(String(message.facility));
        Object.assign(link.faults, need('faults'));
        engine.log('link', `fault injection ${pythonDictionary(link.faults)}`, link.facility);
        engine.changed('links');
        break;
      }
      case 'import': {
        // The browser engine has no file system: the client sends the files of the setup (base64), not a directory.
        const files = message.files as Record<string, string> | undefined;
        if (!files?.mtx) throw new Error('import: the browser engine needs files {mtx, ova?, tma?, epc?} (base64), not a directory');
        const decode = (key: string) => (files[key] ? base64Bytes(files[key]) : undefined);
        engine.importSetup(readNumber(need('facility')), { mtx: decode('mtx')!, ova: decode('ova'), tma: decode('tma'), epc: decode('epc') },
          (message.setup as string) ?? 'MCOMFILE');
        break;
      }
      default: return { t: 'error', message: `unknown request '${type}'` };
    }
    return null;
  }

  /** Gives a recorded talk segment as WAV (Waveform Audio File Format), for the operator or a station that received it (server.py api_clip). */
  clip(token: string | null, id: number): ArrayBuffer | null {
    const role = this.access.role(token);
    const segment = this.history.get(id);
    if (!segment) return null;
    const scope = role.admin ? new Set<number>() : viewScope(this.engine, role.globalPortId!);
    if (!(role.admin || scope.has(segment.source) || [...segment.destinations].some(destination => scope.has(destination)))) return null;
    return History.wav(segment);
  }

  /** Attaches a PC (COM1 of MCOM.EXE) to the frame link of production f. */
  attachLink(facility: number, toPc: (frame: Uint8Array) => void): { send(frame: Uint8Array): void; close(): void } {
    const link = this.links.get(facility);
    if (!link) throw new Error(`no such facility ${facility}`);
    const reader = new ByteReader();
    queueMicrotask(() => void link.serve(reader, toPc));     // After the caller has the handle.
    return { send: frame => reader.push(frame), close: () => reader.end() };
  }
}

/** Gives an object as Python prints a dict. Why: the event texts equal the Python engine's. */
function pythonDictionary(object: object): string {
  const pythonValue = (value: unknown) => (value === true ? 'True' : value === false ? 'False' : typeof value === 'string' ? `'${value}'` : String(value));
  return `{${Object.entries(object).map(([key, value]) => `'${key}': ${pythonValue(value)}`).join(', ')}}`;
}
