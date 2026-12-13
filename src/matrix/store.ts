/**
 * The state store of a page: it applies the messages of the engine and keeps derived indexes (routes by source and
 * by destination, tallies). It has no DOM.
 *
 * Why a separate file: each page (matrix, panels, strip, emulator, MicroCOM 2026) uses the same state. The views
 * subscribe to it.
 */
import {
  LISTEN_KINDS, PROTOCOL, TALK_KINDS,
  type CfgDelta, type ExtKey, type FacilityInfo, type LinkStatus, type LogEvent, type Port, type ProfileInfo,
  type Route, type RouteTuple, type ServerMsg, type Snapshot, type Station, type TalentMap, type TalentState,
  type Blip, type FacMeta, type NearPair, type PersonMeta, type SaidItem,
} from './types';
import { setFacilityPrefix } from './dom';

/** The topics that `Store.emit` sends. Why: a view listens only to the topics that change it. */
export type StoreTopic = 'snapshot' | 'routes' | 'event' | 'links' | 'station' | 'error' | 'conn' | 'ui'
  | 'hello' | 'panellink' | 'audio' | 'levels' | 'meta' | 'said' | 'near' | 'blip';
type Listener = (topic: StoreTopic, data?: unknown) => void;

/** The maximum number of log events that the store keeps. Why: the event log must not grow without a limit. */
export const MAX_EVENTS = 1000;
/** The time that the engine keeps the 'recently said' segments, in seconds. Why: the store removes older segments. */
export const SAID_KEEP = 600;

/** The three tally states of a port. Why: the tally lamps of the views show them. */
export interface Tally { talking: boolean; talkedTo: boolean; listening: boolean }
const NO_TALLY: Tally = { talking: false, talkedTo: false, listening: false };

/** Gives one number for a source and destination pair. Why: the route index uses it as a Map key. */
export const routeKey = (src: number, dst: number) => src * 4096 + dst;

/** Changes a wire route tuple into a Route object. Why: the views read named fields, not tuple positions. */
export function toRoute(t: RouteTuple): Route {
  return { src: t[0], dst: t[1], kind: t[2], gain: t[3], via: t[4] };
}

/**
 * The state of the matrix as one page sees it, with listeners.
 *
 * Why: the WebSocket client writes each message into it, and all views read from it. One place keeps the indexes in
 * step with the routes.
 */
export class Store {
  profile: ProfileInfo | null = null;
  ports: Port[] = [];                       // The index is gid − 1.
  facilities: FacilityInfo[] = [];
  links = new Map<number, LinkStatus>();
  routes: Route[] = [];
  routeIndex = new Map<number, Route>();    // routeKey(src, dst) → route
  bySrc = new Map<number, Route[]>();
  byDst = new Map<number, Route[]>();
  tally = new Map<number, Tally>();
  relays = new Map<string, boolean>();      // `${f}:${r}` (f 0-based)
  active = new Map<string, 'latch' | 'press'>(); // `${gid}:${slot}`
  xt = new Set<string>();                   // `${f}:${n}`
  events: LogEvent[] = [];                  // The oldest event is first.
  extKeys = new Map<number, ExtKey[]>();
  station: Station | null = null;
  connected = false;
  lastError = '';
  /** What this connection can do: the local operator (admin), or one panel that a link unlocks. */
  role: { admin: boolean; gid: number | null } = { admin: true, gid: null };
  /** The /ws protocol version of the engine (`proto` of its hello; 0 = an engine from before PROTOCOL). */
  proto = 0;
  /** The panel URLs that the engine sent, by gid. A user can share them. */
  panelLinks = new Map<number, string>();
  audioGid: number | null = null;
  /** The state of the talent turrets (IFB/Mic ports). No entry = mic on, no cough. */
  talent = new Map<number, TalentState>();
  /** The live RMS levels of the microphones, by gid (for the VU meters). */
  levels = new Map<number, number>();
  /** MicroCOM 2026: the people (by gid) and the places (by facility). */
  meta = new Map<number, PersonMeta>();
  facMeta = new Map<number, FacMeta>();
  /** The recently said segments (history replies and live 'said' messages), by id. */
  said = new Map<number, SaidItem>();
  /** The pairs of ports that the engine found in the same room. */
  near: NearPair[] = [];
  /** A counter. It increases at each routes or snapshot message, so that a view can see a change. */
  routesVersion = 0;

  private listeners = new Set<Listener>();

  /**
   * Adds a listener and gives the function that removes it. Why: views subscribe when they open and remove the
   * listener when they close.
   */
  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Sends a topic to each listener. Why: `apply` and the pages use it to tell the views about a change. */
  emit(topic: StoreTopic, data?: unknown) {
    for (const fn of this.listeners) fn(topic, data);
  }

  /** Records the state of the connection and sends 'conn'. Why: the WebSocket client calls it on open and close. */
  setConnected(on: boolean) {
    this.connected = on;
    this.emit('conn');
  }

  /** The number of ports in each facility (64 when there is no profile yet). Why: the gid arithmetic needs it. */
  get slice() { return this.profile?.slice ?? 64; }
  /** The number of facilities (32 when there is no profile yet). Why: the facility lists use it. */
  get facilityCount() { return this.profile?.facilities ?? 32; }
  /** The number of ports of the profile. Why: the views show it and loop over it. */
  get portCount() { return this.profile?.ports ?? this.ports.length; }

  /** Gives the port with this gid. Why: most views look up a port by gid. */
  port(gid: number): Port | undefined { return this.ports[gid - 1]; }
  /** Gives the label of a port, or `#<gid>` when the port is not known. Why: logs and keys show a name. */
  label(gid: number): string { return this.ports[gid - 1]?.label ?? `#${gid}`; }
  /** Gives the facility (0-based) of a gid. Why: each gid is in one facility of `slice` ports. */
  facilityOf(gid: number): number { return Math.floor((gid - 1) / this.slice); }
  /** Gives the gid of a local port number in a facility. Why: the reverse of `facilityOf`. */
  gid(facility: number, local: number): number { return facility * this.slice + local; }
  /** Gives the tally of a port (all off when it has no route). Why: the tally lamps read it. */
  getTally(gid: number): Tally { return this.tally.get(gid) ?? NO_TALLY; }
  /** Gives 'latch', 'press' or null for a key of a station. Why: the key lamps show it. */
  isActive(gid: number, slot: number) { return this.active.get(`${gid}:${slot}`) ?? null; }
  /** Gives the state of relay `r` of facility `f`. Why: the relay views show it. */
  relayClosed(f: number, r: number): boolean | undefined { return this.relays.get(`${f}:${r}`); }
  /** Tells if crosstalk `n` of facility `f` is on. Why: the XT keys show it. */
  xtOn(f: number, n: number) { return this.xt.has(`${f}:${n}`); }
  /** Gives the route from `src` to `dst`, if there is one. Why: the grid and the panels look up one crosspoint. */
  route(src: number, dst: number) { return this.routeIndex.get(routeKey(src, dst)); }

  /**
   * Applies one message of the engine to the state and sends its topic.
   *
   * Why: this is the only place where the engine's messages change the state. The WebSocket client calls it for each
   * message.
   */
  apply(msg: ServerMsg) {
    switch (msg.t) {
      case 'snapshot': this.applySnapshot(msg.state); this.emit('snapshot'); break;
      // The views draw a delta as they draw a snapshot: the same parts changed.
      case 'cfgdelta': this.applyCfgDelta(msg); this.emit('snapshot'); break;
      case 'routes':
        this.setRoutes(msg.routes);
        this.setRelays(msg.relays);
        this.setActive(msg.active);
        this.setXt(msg.xt);
        if (msg.talent) this.setTalent(msg.talent);
        this.emit('routes');
        break;
      case 'event': this.addEvent(msg.e); this.emit('event', msg.e); break;
      case 'links': this.setLinks(msg.links); this.emit('links'); break;
      case 'station': this.station = msg.station; this.emit('station'); break;
      case 'error': this.lastError = msg.message; this.emit('error', msg.message); break;
      case 'hello':
        this.role = { admin: msg.admin, gid: msg.gid };
        this.proto = msg.proto ?? 0;     // An engine from before PROTOCOL sends no proto.
        if (this.proto !== PROTOCOL) console.warn(`matrix engine speaks /ws protocol ${this.proto}, this page ${PROTOCOL}`);
        this.emit('hello');
        break;
      case 'panellink': this.panelLinks.set(msg.gid, msg.url); this.emit('panellink', msg); break;
      case 'audio': this.audioGid = msg.on ? msg.gid : null; this.emit('audio'); break;
      case 'levels':
        this.levels = new Map(Object.entries(msg.levels).map(([k, v]) => [Number(k), v]));
        this.emit('levels');
        break;
      case 'meta': this.meta.set(msg.gid, msg.meta); this.emit('meta', msg.gid); break;
      case 'facmeta': this.facMeta.set(msg.facility, msg.meta); this.emit('meta', -1 - msg.facility); break;
      case 'history': for (const it of msg.items) this.addSaid(it, false); this.emit('said', msg.gid); break;
      case 'said': this.addSaid(msg.item, true); this.emit('said', msg.item); break;
      case 'near': this.near = msg.near; this.emit('near'); break;
      case 'blip': { const { t: _t, ...b } = msg; this.emit('blip', b as Blip); break; }
    }
  }

  /**
   * Adds or updates a said segment, and removes the segments that are older than the engine's 10-minute buffer.
   *
   * Why: a live segment comes first without text; a later message adds the text and the words.
   */
  addSaid(it: SaidItem, live: boolean, now = Date.now() / 1000) {
    const old = this.said.get(it.id);
    this.said.set(it.id, old ? { ...old, ...it, text: it.text ?? old.text, words: it.words ?? old.words } : it);
    if (live || this.said.size > 2000) {
      for (const [id, s] of this.said) if (s.t1 < now - SAID_KEEP) this.said.delete(id);
    }
  }

  /** Gives the person data of a port (empty when not known). Why: MicroCOM 2026 shows names and roles. */
  personOf(gid: number): PersonMeta { return this.meta.get(gid) ?? {}; }

  /**
   * Replaces the whole state with a snapshot of the engine. Why: a page gets a snapshot when it connects and after a
   * big change.
   */
  applySnapshot(s: Snapshot) {
    this.profile = s.profile;
    setFacilityPrefix(s.profile.facilityPrefix);
    const slice = s.profile.slice;
    this.ports = s.ports.map(p => ({
      gid: p[0], kind: p[1], label: p[2], mnemonic: (p[3] ?? '').trim(), overlay: (p[4] ?? '').trim(),
      termType: p[5] ?? '', hasKeys: !!p[6],
      facility: Math.floor((p[0] - 1) / slice), local: ((p[0] - 1) % slice) + 1,
    }));
    this.facilities = s.facilities;
    this.setLinks(s.links);
    this.setRoutes(s.routes);
    this.setRelays(s.relays);
    this.setActive(s.active);
    this.setXt(s.xt);
    this.events = s.events.slice(-MAX_EVENTS);
    this.extKeys = new Map(Object.entries(s.extKeys ?? {}).map(([k, v]) => [Number(k), v]));
    this.setTalent(s.talent ?? {});
    this.meta = new Map(Object.entries(s.meta ?? {}).map(([k, v]) => [Number(k), v]));
    this.facMeta = new Map(Object.entries(s.facMeta ?? {}).map(([k, v]) => [Number(k), v]));
  }

  /**
   * Replaces the ports, the summary and the extended keys of one facility with a `cfgdelta`. A part that the delta
   * does not carry stays (a panel link gets the ports only).
   *
   * Why: a configuration change sends one facility, not a whole snapshot (Microcom-Simulator#1).
   */
  applyCfgDelta(d: CfgDelta) {
    if (!this.profile) return;
    const slice = this.profile.slice, lo = d.facility * slice + 1, hi = lo + slice;
    for (const p of d.ports) {
      this.ports[p[0] - 1] = {
        gid: p[0], kind: p[1], label: p[2], mnemonic: (p[3] ?? '').trim(), overlay: (p[4] ?? '').trim(),
        termType: p[5] ?? '', hasKeys: !!p[6], facility: d.facility, local: ((p[0] - 1) % slice) + 1,
      };
    }
    if (d.fac) this.facilities[d.facility] = d.fac;
    if (d.extKeys) {
      for (const g of [...this.extKeys.keys()]) if (g >= lo && g < hi) this.extKeys.delete(g);
      for (const [k, v] of Object.entries(d.extKeys)) this.extKeys.set(Number(k), v);
    }
  }

  /** Replaces the turret states. Why: snapshot and routes messages carry them. */
  setTalent(t: TalentMap) {
    this.talent = new Map(Object.entries(t).map(([k, v]) => [Number(k), v]));
  }

  /** Gives the turret state of a port (mic on, no cough when not known). Why: the turret view reads it. */
  talentOf(gid: number): TalentState { return this.talent.get(gid) ?? { mic: true, cough: false }; }

  /**
   * Replaces the routes and makes the indexes and the tallies again.
   *
   * Why: the views need routes by source, by destination and by pair, and the tally of each port. A route with gain
   * 0 is not a tally.
   */
  setRoutes(tuples: RouteTuple[]) {
    const routes = tuples.map(toRoute);
    const idx = new Map<number, Route>();
    const bySrc = new Map<number, Route[]>();
    const byDst = new Map<number, Route[]>();
    const tally = new Map<number, Tally>();
    const t = (g: number) => {
      let v = tally.get(g);
      if (!v) tally.set(g, v = { talking: false, talkedTo: false, listening: false });
      return v;
    };
    for (const r of routes) {
      idx.set(routeKey(r.src, r.dst), r);
      let a = bySrc.get(r.src); if (!a) bySrc.set(r.src, a = []); a.push(r);
      let b = byDst.get(r.dst); if (!b) byDst.set(r.dst, b = []); b.push(r);
      if (r.gain <= 0) continue;
      if (TALK_KINDS.has(r.kind)) { t(r.src).talking = true; t(r.dst).talkedTo = true; }
      else if (LISTEN_KINDS.has(r.kind)) t(r.dst).listening = true;
    }
    this.routes = routes;
    this.routeIndex = idx;
    this.bySrc = bySrc;
    this.byDst = byDst;
    this.tally = tally;
    this.routesVersion++;
  }

  /** Replaces the relay states. Why: snapshot and routes messages carry them. */
  setRelays(relays: [number, number, boolean][]) {
    this.relays = new Map(relays.map(([f, r, c]) => [`${f}:${r}`, c]));
  }

  /** Replaces the states of the pressed and latched keys. Why: snapshot and routes messages carry them. */
  setActive(active: [number, number, 'latch' | 'press'][]) {
    this.active = new Map(active.map(([g, s, m]) => [`${g}:${s}`, m]));
  }

  /** Replaces the crosstalks that are on. Why: snapshot and routes messages carry them. */
  setXt(xt: [number, number][]) {
    this.xt = new Set(xt.map(([f, n]) => `${f}:${n}`));
  }

  /** Replaces the link states of the facilities. Why: snapshot and links messages carry them. */
  setLinks(links: LinkStatus[]) {
    this.links = new Map(links.map(l => [l.facility, l]));
  }

  /** Adds an event to the log and removes the oldest events after MAX_EVENTS. Why: the event log view reads it. */
  addEvent(e: LogEvent) {
    this.events.push(e);
    if (this.events.length > MAX_EVENTS) this.events.splice(0, this.events.length - MAX_EVENTS);
  }

  /** Gives the number of routes with a gain above 0. Why: the status bar shows it. */
  activeRouteCount(): number {
    let n = 0;
    for (const r of this.routes) if (r.gain > 0) n++;
    return n;
  }
  /** Gives the number of closed relays. Why: the status bar shows it. */
  closedRelayCount(): number {
    let n = 0;
    for (const c of this.relays.values()) if (c) n++;
    return n;
  }
  /** Gives the number of connected facility links. Why: the status bar shows it. */
  connectedLinkCount(): number {
    let n = 0;
    for (const l of this.links.values()) if (l.connected) n++;
    return n;
  }

  /** Gives max. `limit` ports that match a text (label, mnemonic, overlay or gid). Why: the search boxes use it. */
  searchPorts(q: string, limit = 200): Port[] {
    const s = q.trim().toLowerCase();
    if (!s) return this.ports.slice(0, limit);
    const num = /^\d+$/.test(s) ? Number(s) : NaN;
    const out: Port[] = [];
    for (const p of this.ports) {
      if (p.gid === num || p.label.toLowerCase().includes(s) || p.mnemonic.toLowerCase().includes(s)
        || (p.overlay && p.overlay.toLowerCase().includes(s))) {
        out.push(p);
        if (out.length >= limit) break;
      }
    }
    return out;
  }

  /** Gives the ports of facility `f`. Why: the ports table shows one facility. */
  facilityPorts(f: number): Port[] {
    return this.ports.slice(f * this.slice, (f + 1) * this.slice);
  }

  /** Gives the label and the mnemonic of a port. Why: keys and logs show a name that a person can read. */
  portName(gid: number): string {
    const p = this.port(gid);
    if (!p) return `#${gid}`;
    return p.mnemonic ? `${p.label} ${p.mnemonic}` : p.label;
  }
}
