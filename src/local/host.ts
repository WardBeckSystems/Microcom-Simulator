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
import { apply, diff, facilitiesKeyed, facilitiesListed } from './diff';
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
export function viewScope(engine: Engine, gid: number): Set<number> {
  if (PRODUCER_MODELS.has(engine.panelModels[gid])) {
    const f = engine.profile.port(gid).facility, n = engine.profile.slice;
    return new Set(Array.from({ length: n }, (_, i) => f * n + 1 + i));
  }
  return new Set([gid]);
}

/** A JSON object. */
type R = Record<string, unknown>;

/** Gives the part of a message that a panel-link client can see, or null (server.py station_view).
 * Why: a panel must not get the data of other panels. */
export function stationView(msg: EngineMessage, gid: number, scope: Set<number>): EngineMessage | null {
  const t = msg.t;
  const routeOk = (r: number[]) => scope.has(r[0]) || scope.has(r[1]);
  const inScope = (d: R = {}) => Object.fromEntries(Object.entries(d).filter(([k]) => scope.has(Number(k))));
  if (t === 'snapshot') {
    const st = msg.state as R;
    return { t: 'snapshot', state: {
      profile: st.profile, ports: st.ports, facilities: [], links: [],
      routes: (st.routes as number[][]).filter(routeOk), relays: [],
      active: (st.active as number[][]).filter(a => a[0] === gid), xt: [], events: [],
      extKeys: {}, panelModels: {}, meta: st.meta ?? {}, facMeta: st.facMeta ?? {},
      talent: inScope(st.talent as R) } };
  }
  // A panel's snapshot holds all the ports and no summaries, extended keys or panel models: so does its delta.
  if (t === 'cfgdelta') return { t: 'cfgdelta', facility: msg.facility, ports: msg.ports };
  if (t === 'routes') {
    return { t: 'routes', routes: (msg.routes as number[][]).filter(routeOk), relays: [],
      active: (msg.active as number[][]).filter(a => a[0] === gid), xt: [], talent: inScope(msg.talent as R) };
  }
  if (t === 'meta' || t === 'facmeta' || t === 'blip') return msg;
  if (t === 'near') return { t: 'near', near: (msg.near as number[][]).filter(p => p.slice(0, 2).includes(gid)) };
  if (t === 'said') {
    const it = msg.item as { src: number; dsts: number[] };
    return scope.has(it.src) || it.dsts.some(d => scope.has(d)) ? msg : null;
  }
  if (t === 'levels') {
    const lv = inScope(msg.levels as R);
    return Object.keys(lv).length ? { t: 'levels', levels: lv } : null;
  }
  return null;                                    // Events and links: for the operator only.
}

/** The output of one connection: JSON messages and binary audio frames. */
export interface Out { json(m: EngineMessage): void; binary(b: ArrayBuffer): void }
/** One client connection: messages in, and close. */
export interface Conn { message(data: string | ArrayBuffer): void; close(): void }

/** The name of the base of the saved patch: this version of the venues' programming (BASE in rust/src/host.rs). */
export const BASE = 'venues-1';

/** The requests that a panel-link client can send. */
const STATION_OPS = new Set(['key', 'station', 'panellink', 'talent', 'meta', 'history', 'heard', 'near']);
/** Reads a number from a request; throws when it is not a number. */
const num = (x: unknown) => {
  const n = typeof x === 'string' && /^\s*[+-]?\d+\s*$/.test(x) ? parseInt(x, 10) : x;
  if (typeof n !== 'number' || !Number.isFinite(n)) throw new Error(`invalid number ${JSON.stringify(x)}`);
  return Math.trunc(n);
};
/** Gives the bytes of a base64 string. */
const b64bytes = (s: string) => Uint8Array.from(atob(s), c => c.charCodeAt(0));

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
      const saver: StateStore | null = store ? { save: s => store.save(this.saved(s as Record<string, unknown>)) } : null;
      this.engine = new Engine(profile, saver, null);
      [this.engine.facilities, this.engine.extendedKeys, this.engine.panelModels] = demo.build(profile);
      [this.engine.meta, this.engine.facilityMetadata] = demo.buildMeta(profile, this.engine.facilities);
      const built = this.engine.state();
      this.base = keyed(built, this.venueKeys, profile.slice);
      const s = state as { base?: string; layout?: string; patch?: unknown } | null;
      // A patch keyed by venue (layout "venue", stable.ts), or an older one keyed by production number.
      const byVenue = !!s && s.layout === LAYOUT;
      if (s && s.base === BASE) {
        const st = byVenue
          ? listed(apply(this.base, s.patch ?? {}) as Record<string, unknown>, this.venueKeys, profile.slice, profile.facilities)
          : facilitiesListed(apply(facilitiesKeyed(built), s.patch ?? {}) as Record<string, unknown>, profile.facilities);
        this.engine.load(st);
        this.engine.setTalentState(st.talent);
        if (!byVenue) this.engine.log('config', 'saved state keyed by production number: saved again keyed by venue');
      } else {
        this.engine.log('config', 'venue programming loaded for every production');
      }
      this.engine.recompute(false);
      if (!(s && s.base === BASE && byVenue)) this.engine.save();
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
    for (let f = 0; f < profile.facilities; f++) {
      const link = new FacilityLink(this.engine, f, profile.tcpBase + f);
      this.links.set(f, link);
      this.engine.links.set(f, link);
    }
    const p = profile;
    this.engine.log('system', `matrix up: ${p.ports} ports, ${p.facilities} facilities x ${p.slice}; ` +
      'running in this browser (local engine), serial links in-browser');
  }

  /** The venues' programming as built, keyed by venue (stable.ts; the saved patch is against it). */
  private base: Record<string, unknown> = {};
  /** The venue keys of the productions, in order. Why: `saved` keys the state with the same list as `base`. */
  private readonly venueKeys = venueKeys();

  /** Gives the changes from the venues' programming: {base, layout, patch}, keyed by venue. Why: the store saves only this. */
  saved(state: Record<string, unknown> = this.engine.state()) {
    return { base: BASE, layout: LAYOUT, patch: diff(keyed(state, this.venueKeys, this.engine.profile.slice), this.base) ?? {} };
  }

  /** Makes a profile. Why: `serve.ts` needs the port count before it makes the host. */
  static profileFrom(raw?: Partial<ProfileRaw>) { return new Profile(raw); }

  /** Starts the clocks of the engine (ticker, mixer, meters, proximity). */
  start() {
    this.timers.push(setInterval(() => this.engine.tick(), 150));
    this.timers.push(setInterval(() => this.audio.pump(performance.now() / 1000), 10));
    this.timers.push(setInterval(() => this.audio.meters(), 120));
    const prox = () => {
      this.timers.push(setTimeout(() => { this.proximity.round(); prox(); }, PERIOD * (0.7 + 0.6 * Math.random()) * 1000));
    };
    prox();
  }

  /** Stops the clocks. Why: the tests stop the host. */
  stop() {
    for (const t of this.timers) { clearInterval(t); clearTimeout(t); }
    this.timers = [];
    this.engine.save();
  }

  // ---- A client connection (server.py ws_handler) --------------------------------------------
  /** Connects a client with its token: sends hello and the snapshot, and subscribes it to the broadcasts. */
  connect(token: string | null, pageUrl: string, out: Out): Conn {
    const engine = this.engine;
    const role = this.access.role(token);
    const view = role.admin ? (m: EngineMessage) => m : (m: EngineMessage) => stationView(m, role.globalPortId!, viewScope(engine, role.globalPortId!));
    let audioGid: number | null = null;
    const sendAudio: Send = b => out.binary(b);
    const sub = (m: EngineMessage) => { const v = view(m); if (v) out.json(v); };
    out.json({ t: 'hello', admin: role.admin, gid: role.globalPortId, proto: PROTOCOL });
    const first = view({ t: 'snapshot', state: engine.snapshot() });
    if (first) out.json(first);
    engine.subscribers.add(sub);
    let closed = false;
    return {
      message: data => {
        if (closed) return;
        if (data instanceof ArrayBuffer) {
          if (audioGid) this.audio.microphoneFrame(audioGid, data);
          return;
        }
        let reply: EngineMessage | null;
        try {
          const msg = JSON.parse(data) as R;
          if (msg.t === 'audio') {
            const gid = num(msg.gid || role.globalPortId || 0);
            if (!mayOperate(role, gid)) throw new Error('not your panel');
            if (audioGid) { this.audio.removeListener(audioGid, sendAudio); audioGid = null; }
            if (msg.on && gid) { this.audio.addListener(gid, sendAudio); audioGid = gid; }
            reply = { t: 'audio', on: !!audioGid, gid: audioGid };
          } else {
            reply = this.handle(role, msg, pageUrl);
          }
        } catch (e) {
          reply = { t: 'error', message: e instanceof Error ? e.message : String(e) };
        }
        if (reply) out.json(reply);
      },
      close: () => {
        if (closed) return;
        closed = true;
        engine.subscribers.delete(sub);
        if (audioGid) this.audio.removeListener(audioGid, sendAudio);
      },
    };
  }

  /** Gives the panel URL of a station on the site of the page that asks: panel.html?p=PROD01/PNL01&k=<token>. */
  panelLink(gid: number, pageUrl: string): string {
    const [fac, name] = this.engine.profile.port(gid).label.split(' ');
    const u = new URL('panel.html', pageUrl);
    u.search = `?p=${encodeURIComponent(fac)}/${encodeURIComponent(name)}&k=${encodeURIComponent(this.access.panelToken(gid))}`;
    return u.href;
  }

  /** Handles one request and gives the direct reply, if there is one (server.py handle()). */
  handle(role: Role, msg: R, pageUrl = 'http://localhost/'): EngineMessage | null {
    const engine = this.engine;
    const t = msg.t as string;
    if (!role.admin) {
      if (!STATION_OPS.has(t) || num(msg.gid ?? 0) !== role.globalPortId) throw new Error('this link only operates its own panel');
      if (t === 'meta' && Object.keys((msg.meta as R) ?? {}).some(k => k !== 'name' && k !== 'emoji')) {
        throw new Error('a panel may only set its own name and emoji');
      }
    }
    const need = (k: string) => { if (!(k in msg)) throw new Error(`'${k}'`); return msg[k]; };
    switch (t) {
      case 'key': engine.key(num(need('gid')), num(need('slot')), (msg.action as string) ?? 'toggle'); break;
      case 'station': return { t: 'station', station: engine.station(num(need('gid'))) };
      case 'meta': engine.setMeta(num(need('gid')), need('meta') as R); break;
      case 'facmeta': engine.setFacilityMetadata(num(need('facility')), need('meta') as R); break;
      case 'getcfg': { const f = num(need('facility')); return { t: 'cfg', facility: f, cfg: engine.getConfiguration(f) }; }
      case 'getmeta': {
        // The people of one production (the Tap's operator snapshot leaves them out, Microcom-Simulator#1).
        const f = num(need('facility'));
        if (!(f >= 0 && f < engine.profile.facilities)) throw new Error('no such production');
        const n = engine.profile.slice, lo = f * n + 1, hi = lo + n;
        return { t: 'metas', facility: f,
          meta: Object.fromEntries(Object.entries(engine.meta).filter(([g]) => Number(g) >= lo && Number(g) < hi)) };
      }
      case 'setcfg': engine.setConfiguration(num(need('facility')), need('changes') as R); break;
      case 'heard': this.proximity.heard(num(need('gid')), num(need('blip')), num(need('emitter')), Number(need('snr'))); break;
      case 'near': {
        const pairs = this.proximity.near();
        return { t: 'near', near: role.admin ? pairs : pairs.filter(p => p.slice(0, 2).includes(role.globalPortId!)) };
      }
      case 'history': {
        const gid = num(need('gid'));
        return { t: 'history', gid, items: this.history.forPorts(viewScope(engine, gid)) };
      }
      case 'talent': engine.setTalent(num(need('gid')), msg.mic as boolean | undefined, msg.cough as boolean | undefined); break;
      case 'panellink': { const gid = num(need('gid')); return { t: 'panellink', gid, url: this.panelLink(gid, pageUrl) }; }
      case 'xt': engine.setExternalTrigger(num(need('facility')), num(need('n')), !!need('on')); break;
      case 'clear': engine.clear(); break;
      case 'extkeys': engine.setExtendedKeys(num(need('gid')), need('keys') as never); break;
      case 'mcrvenue': engine.setMasterControlVenue(num(need('facility'))); break;
      case 'panelmodel': engine.setPanelModel(num(need('gid')), (msg.model as string) || null); break;
      case 'fault': {
        const link = this.links.get(num(need('facility')));
        if (!link) throw new Error(String(msg.facility));
        Object.assign(link.faults, need('faults'));
        engine.log('link', `fault injection ${pyDict(link.faults)}`, link.facility);
        engine.changed('links');
        break;
      }
      case 'import': {
        // The browser engine has no file system: the client sends the files of the setup (base64), not a directory.
        const files = msg.files as Record<string, string> | undefined;
        if (!files?.mtx) throw new Error('import: the browser engine needs files {mtx, ova?, tma?, epc?} (base64), not a directory');
        const dec = (k: string) => (files[k] ? b64bytes(files[k]) : undefined);
        engine.importSetup(num(need('facility')), { mtx: dec('mtx')!, ova: dec('ova'), tma: dec('tma'), epc: dec('epc') },
          (msg.setup as string) ?? 'MCOMFILE');
        break;
      }
      default: return { t: 'error', message: `unknown request '${t}'` };
    }
    return null;
  }

  /** Gives a recorded talk segment as WAV, for the operator or a station that received it (server.py api_clip). */
  clip(token: string | null, id: number): ArrayBuffer | null {
    const role = this.access.role(token);
    const seg = this.history.get(id);
    if (!seg) return null;
    const scope = role.admin ? new Set<number>() : viewScope(this.engine, role.globalPortId!);
    if (!(role.admin || scope.has(seg.src) || [...seg.dsts].some(d => scope.has(d)))) return null;
    return History.wav(seg);
  }

  /** Attaches a PC (COM1 of MCOM.EXE) to the frame link of production f. */
  attachLink(f: number, toPc: (b: Uint8Array) => void): { send(b: Uint8Array): void; close(): void } {
    const link = this.links.get(f);
    if (!link) throw new Error(`no such facility ${f}`);
    const reader = new ByteReader();
    queueMicrotask(() => void link.serve(reader, toPc));     // After the caller has the handle.
    return { send: b => reader.push(b), close: () => reader.end() };
  }
}

/** Gives an object as Python prints a dict. Why: the event texts equal the Python engine's. */
function pyDict(o: object): string {
  const v = (x: unknown) => (x === true ? 'True' : x === false ? 'False' : typeof x === 'string' ? `'${x}'` : String(x));
  return `{${Object.entries(o).map(([k, x]) => `'${k}': ${v(x)}`).join(', ')}}`;
}
