/**
 * The state store of a page: it applies the messages of the engine and keeps derived indexes (routes by source and
 * by destination, tallies). It has no DOM (Document Object Model).
 *
 * Why a separate file: each page (matrix, panels, strip, emulator, MicroCOM 2026) uses the same state. The views
 * subscribe to it.
 */
import {
  LISTEN_KINDS, PROTOCOL, TALK_KINDS,
  type ConfigurationDelta, type ExtendedKey, type FacilityInformation, type LinkStatus, type LogEvent, type Port, type ProfileInformation,
  type Route, type RouteTuple, type ServerMessage, type Snapshot, type Station, type TalentMap, type TalentState,
  type Blip, type FacilityMeta, type NearPair, type PersonMeta, type SaidItem,
} from './types';
import { setFacilityPrefix } from './dom';

/** The topics that `Store.emit` sends. Why: a view listens only to the topics that change it. */
export type StoreTopic = 'snapshot' | 'routes' | 'event' | 'links' | 'station' | 'error' | 'conn' | 'ui'
  | 'hello' | 'panellink' | 'audio' | 'levels' | 'meta' | 'said' | 'near' | 'blip';
type Listener = (topic: StoreTopic, data?: unknown) => void;

/** The maximum number of log events that the store keeps. Why: the event log must not grow without a limit. */
export const MAXIMUM_EVENTS = 1000;
/** The time that the engine keeps the 'recently said' segments, in seconds. Why: the store removes older segments. */
export const SAID_KEEP = 600;

/** The three tally states of a port. Why: the tally lamps of the views show them. */
export interface Tally { talking: boolean; talkedTo: boolean; listening: boolean }
const NO_TALLY: Tally = { talking: false, talkedTo: false, listening: false };

/** Gives one number for a source and destination pair. Why: the route index uses it as a Map key. */
export const routeKey = (source: number, destination: number) => source * 4096 + destination;

/** Changes a wire route tuple into a Route object. Why: the views read named fields, not tuple positions. */
export function toRoute(tuple: RouteTuple): Route {
  return { source: tuple[0], destination: tuple[1], kind: tuple[2], gain: tuple[3], via: tuple[4] };
}

/**
 * The state of the matrix as one page sees it, with listeners.
 *
 * Why: the WebSocket client writes each message into it, and all views read from it. One place keeps the indexes in
 * step with the routes.
 */
export class Store {
  profile: ProfileInformation | null = null;
  ports: Port[] = [];                       // The index is global port id − 1.
  facilities: FacilityInformation[] = [];
  links = new Map<number, LinkStatus>();
  routes: Route[] = [];
  routeIndex = new Map<number, Route>();    // routeKey(source, destination) → route
  routesBySource = new Map<number, Route[]>();
  routesByDestination = new Map<number, Route[]>();
  tally = new Map<number, Tally>();
  relays = new Map<string, boolean>();      // `facility:relay` (facility 0-based)
  active = new Map<string, 'latch' | 'press'>(); // `globalPortId:slot`
  externalTriggers = new Set<string>();                   // `facility:trigger`
  events: LogEvent[] = [];                  // The oldest event is first.
  externalKeys = new Map<number, ExtendedKey[]>();
  station: Station | null = null;
  connected = false;
  lastError = '';
  /** What this connection can do: the local operator (admin), or one panel that a link unlocks. */
  role: { admin: boolean; gid: number | null } = { admin: true, gid: null };
  /** The /ws protocol version of the engine (sent in its hello; 0 = an engine from before PROTOCOL). */
  protocolVersion = 0;
  /** The panel URLs that the engine sent, by global port id. A user can share them. */
  panelLinks = new Map<number, string>();
  audioGlobalPortId: number | null = null;
  /** The state of the talent turrets (IFB (Interruptible Foldback)/Mic ports). No entry = microphone on, no cough. */
  talent = new Map<number, TalentState>();
  /** The live RMS (Root Mean Square) levels of the microphones, by global port id (for the VU (Volume Unit) meters). */
  levels = new Map<number, number>();
  /** MicroCOM 2026: the people (by global port id) and the places (by facility). */
  meta = new Map<number, PersonMeta>();
  facilityMeta = new Map<number, FacilityMeta>();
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
  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Sends a topic to each listener. Why: `apply` and the pages use it to tell the views about a change. */
  emit(topic: StoreTopic, data?: unknown) {
    for (const listener of this.listeners) listener(topic, data);
  }

  /**
   * Records the state of the connection and sends the connection topic. Why: the WebSocket client calls it on open
   * and close.
   */
  setConnected(on: boolean) {
    this.connected = on;
    this.emit('conn');
  }

  /**
   * The number of ports in each facility (64 when there is no profile yet). Why: the global port id arithmetic needs
   * it.
   */
  get slice() { return this.profile?.slice ?? 64; }
  /** The number of facilities (32 when there is no profile yet). Why: the facility lists use it. */
  get facilityCount() { return this.profile?.facilities ?? 32; }
  /** The number of ports of the profile. Why: the views show it and loop over it. */
  get portCount() { return this.profile?.ports ?? this.ports.length; }

  /** Gives the port with this global port id. Why: most views look up a port by global port id. */
  port(globalPortId: number): Port | undefined { return this.ports[globalPortId - 1]; }
  /** Gives the label of a port, or `#<global port id>` when the port is not known. Why: logs and keys show a name. */
  label(globalPortId: number): string { return this.ports[globalPortId - 1]?.label ?? `#${globalPortId}`; }
  /** Gives the facility (0-based) of a global port id. Why: each global port id is in one facility of `slice` ports. */
  facilityOf(globalPortId: number): number { return Math.floor((globalPortId - 1) / this.slice); }
  /** Gives the global port id of a local port number in a facility. Why: the reverse of `facilityOf`. */
  globalPortId(facility: number, local: number): number { return facility * this.slice + local; }
  /** Gives the tally of a port (all off when it has no route). Why: the tally lamps read it. */
  getTally(globalPortId: number): Tally { return this.tally.get(globalPortId) ?? NO_TALLY; }
  /** Gives 'latch', 'press' or null for a key of a station. Why: the key lamps show it. */
  isActive(globalPortId: number, slot: number) { return this.active.get(`${globalPortId}:${slot}`) ?? null; }
  /** Gives the state of relay `relayNumber` of facility `facilityIndex`. Why: the relay views show it. */
  relayClosed(facilityIndex: number, relayNumber: number): boolean | undefined { return this.relays.get(`${facilityIndex}:${relayNumber}`); }
  /**
   * Tells if external trigger `triggerNumber` of facility `facilityIndex` is on. Why: the external trigger keys show
   * it.
   */
  externalTriggerOn(facilityIndex: number, triggerNumber: number) { return this.externalTriggers.has(`${facilityIndex}:${triggerNumber}`); }
  /**
   * Gives the route from `source` to `destination`, if there is one. Why: the grid and the panels look up one
   * crosspoint.
   */
  route(source: number, destination: number) { return this.routeIndex.get(routeKey(source, destination)); }

  /**
   * Applies one message of the engine to the state and sends its topic.
   *
   * Why: this is the only place where the engine's messages change the state. The WebSocket client calls it for each
   * message.
   */
  apply(message: ServerMessage) {
    switch (message.t) {
      case 'snapshot': this.applySnapshot(message.state); this.emit('snapshot'); break;
      // The views draw a delta as they draw a snapshot: the same parts changed.
      case 'cfgdelta': this.applyConfigurationDelta(message); this.emit('snapshot'); break;
      case 'routes':
        this.setRoutes(message.routes);
        this.setRelays(message.relays);
        this.setActive(message.active);
        this.setExternalTriggers(message.xt);
        if (message.talent) this.setTalent(message.talent);
        this.emit('routes');
        break;
      case 'event': this.addEvent(message.e); this.emit('event', message.e); break;
      case 'links': this.setLinks(message.links); this.emit('links'); break;
      case 'station': this.station = message.station; this.emit('station'); break;
      case 'error': this.lastError = message.message; this.emit('error', message.message); break;
      case 'hello':
        this.role = { admin: message.admin, gid: message.gid };
        this.protocolVersion = message.proto ?? 0;     // An engine from before PROTOCOL sends no protocol.
        if (this.protocolVersion !== PROTOCOL) console.warn(`matrix engine speaks /ws protocol ${this.protocolVersion}, this page ${PROTOCOL}`);
        this.emit('hello');
        break;
      case 'panellink': this.panelLinks.set(message.gid, message.url); this.emit('panellink', message); break;
      case 'audio': this.audioGlobalPortId = message.on ? message.gid : null; this.emit('audio'); break;
      case 'levels':
        this.levels = new Map(Object.entries(message.levels).map(([key, value]) => [Number(key), value]));
        this.emit('levels');
        break;
      case 'meta': this.meta.set(message.gid, message.meta); this.emit('meta', message.gid); break;
      case 'facmeta': this.facilityMeta.set(message.facility, message.meta); this.emit('meta', -1 - message.facility); break;
      case 'history': for (const it of message.items) this.addSaid(it, false); this.emit('said', message.gid); break;
      case 'said': this.addSaid(message.item, true); this.emit('said', message.item); break;
      case 'near': this.near = message.near; this.emit('near'); break;
      case 'blip': { const { t: _messageType, ...blip } = message; this.emit('blip', blip as Blip); break; }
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
      for (const [id, segment] of this.said) if (segment.t1 < now - SAID_KEEP) this.said.delete(id);
    }
  }

  /** Gives the person data of a port (empty when not known). Why: MicroCOM 2026 shows names and roles. */
  personOf(globalPortId: number): PersonMeta { return this.meta.get(globalPortId) ?? {}; }

  /**
   * Replaces the whole state with a snapshot of the engine. Why: a page gets a snapshot when it connects and after a
   * big change.
   */
  applySnapshot(snapshot: Snapshot) {
    this.profile = snapshot.profile;
    setFacilityPrefix(snapshot.profile.facilityPrefix);
    const slice = snapshot.profile.slice;
    this.ports = snapshot.ports.map(port => ({
      gid: port[0], kind: port[1], label: port[2], mnemonic: (port[3] ?? '').trim(), overlay: (port[4] ?? '').trim(),
      termType: port[5] ?? '', hasKeys: !!port[6],
      facility: Math.floor((port[0] - 1) / slice), local: ((port[0] - 1) % slice) + 1,
    }));
    this.facilities = snapshot.facilities;
    this.setLinks(snapshot.links);
    this.setRoutes(snapshot.routes);
    this.setRelays(snapshot.relays);
    this.setActive(snapshot.active);
    this.setExternalTriggers(snapshot.xt);
    this.events = snapshot.events.slice(-MAXIMUM_EVENTS);
    this.externalKeys = new Map(Object.entries(snapshot.extKeys ?? {}).map(([key, value]) => [Number(key), value]));
    this.setTalent(snapshot.talent ?? {});
    this.meta = new Map(Object.entries(snapshot.meta ?? {}).map(([key, value]) => [Number(key), value]));
    this.facilityMeta = new Map(Object.entries(snapshot.facMeta ?? {}).map(([key, value]) => [Number(key), value]));
  }

  /**
   * Replaces the ports, the summary and the extended keys of one facility with a `cfgdelta`. A part that the delta
   * does not carry stays (a panel link gets the ports only).
   *
   * Why: a configuration change sends one facility, not a whole snapshot (Microcom-Simulator#1).
   */
  applyConfigurationDelta(delta: ConfigurationDelta) {
    if (!this.profile) return;
    const slice = this.profile.slice, first = delta.facility * slice + 1, end = first + slice;
    for (const portTuple of delta.ports) {
      this.ports[portTuple[0] - 1] = {
        gid: portTuple[0], kind: portTuple[1], label: portTuple[2], mnemonic: (portTuple[3] ?? '').trim(), overlay: (portTuple[4] ?? '').trim(),
        termType: portTuple[5] ?? '', hasKeys: !!portTuple[6], facility: delta.facility, local: ((portTuple[0] - 1) % slice) + 1,
      };
    }
    if (delta.fac) this.facilities[delta.facility] = delta.fac;
    if (delta.extKeys) {
      for (const globalPortId of [...this.externalKeys.keys()]) if (globalPortId >= first && globalPortId < end) this.externalKeys.delete(globalPortId);
      for (const [key, value] of Object.entries(delta.extKeys)) this.externalKeys.set(Number(key), value);
    }
  }

  /** Replaces the turret states. Why: snapshot and routes messages carry them. */
  setTalent(talentMap: TalentMap) {
    this.talent = new Map(Object.entries(talentMap).map(([key, value]) => [Number(key), value]));
  }

  /** Gives the turret state of a port (microphone on, no cough when not known). Why: the turret view reads it. */
  talentOf(globalPortId: number): TalentState { return this.talent.get(globalPortId) ?? { mic: true, cough: false }; }

  /**
   * Replaces the routes and makes the indexes and the tallies again.
   *
   * Why: the views need routes by source, by destination and by pair, and the tally of each port. A route with gain
   * 0 is not a tally.
   */
  setRoutes(tuples: RouteTuple[]) {
    const routes = tuples.map(toRoute);
    const index = new Map<number, Route>();
    const routesBySource = new Map<number, Route[]>();
    const routesByDestination = new Map<number, Route[]>();
    const tally = new Map<number, Tally>();
    const tallyOf = (globalPortId: number) => {
      let entry = tally.get(globalPortId);
      if (!entry) tally.set(globalPortId, entry = { talking: false, talkedTo: false, listening: false });
      return entry;
    };
    for (const route of routes) {
      index.set(routeKey(route.source, route.destination), route);
      let sameSource = routesBySource.get(route.source); if (!sameSource) routesBySource.set(route.source, sameSource = []); sameSource.push(route);
      let sameDestination = routesByDestination.get(route.destination); if (!sameDestination) routesByDestination.set(route.destination, sameDestination = []); sameDestination.push(route);
      if (route.gain <= 0) continue;
      if (TALK_KINDS.has(route.kind)) { tallyOf(route.source).talking = true; tallyOf(route.destination).talkedTo = true; }
      else if (LISTEN_KINDS.has(route.kind)) tallyOf(route.destination).listening = true;
    }
    this.routes = routes;
    this.routeIndex = index;
    this.routesBySource = routesBySource;
    this.routesByDestination = routesByDestination;
    this.tally = tally;
    this.routesVersion++;
  }

  /** Replaces the relay states. Why: snapshot and routes messages carry them. */
  setRelays(relays: [number, number, boolean][]) {
    this.relays = new Map(relays.map(([facilityIndex, relay, closed]) => [`${facilityIndex}:${relay}`, closed]));
  }

  /** Replaces the states of the pressed and latched keys. Why: snapshot and routes messages carry them. */
  setActive(active: [number, number, 'latch' | 'press'][]) {
    this.active = new Map(active.map(([globalPortId, slot, mode]) => [`${globalPortId}:${slot}`, mode]));
  }

  /** Replaces the external triggers that are on. Why: snapshot and routes messages carry them. */
  setExternalTriggers(triggers: [number, number][]) {
    this.externalTriggers = new Set(triggers.map(([facilityIndex, triggerNumber]) => `${facilityIndex}:${triggerNumber}`));
  }

  /** Replaces the link states of the facilities. Why: snapshot and links messages carry them. */
  setLinks(links: LinkStatus[]) {
    this.links = new Map(links.map(link => [link.facility, link]));
  }

  /** Adds an event to the log and removes the oldest events after MAX_EVENTS. Why: the event log view reads it. */
  addEvent(event: LogEvent) {
    this.events.push(event);
    if (this.events.length > MAXIMUM_EVENTS) this.events.splice(0, this.events.length - MAXIMUM_EVENTS);
  }

  /** Gives the number of routes with a gain above 0. Why: the status bar shows it. */
  activeRouteCount(): number {
    let count = 0;
    for (const route of this.routes) if (route.gain > 0) count++;
    return count;
  }
  /** Gives the number of closed relays. Why: the status bar shows it. */
  closedRelayCount(): number {
    let count = 0;
    for (const closed of this.relays.values()) if (closed) count++;
    return count;
  }
  /** Gives the number of connected facility links. Why: the status bar shows it. */
  connectedLinkCount(): number {
    let count = 0;
    for (const link of this.links.values()) if (link.connected) count++;
    return count;
  }

  /**
   * Gives maximum `limit` ports that match a text (label, mnemonic, overlay or global port id). Why: the search
   * boxes use it.
   */
  searchPorts(query: string, limit = 200): Port[] {
    const text = query.trim().toLowerCase();
    if (!text) return this.ports.slice(0, limit);
    const number = /^\d+$/.test(text) ? Number(text) : NaN;
    const out: Port[] = [];
    for (const port of this.ports) {
      if (port.gid === number || port.label.toLowerCase().includes(text) || port.mnemonic.toLowerCase().includes(text)
        || (port.overlay && port.overlay.toLowerCase().includes(text))) {
        out.push(port);
        if (out.length >= limit) break;
      }
    }
    return out;
  }

  /** Gives the ports of facility `facilityIndex`. Why: the ports table shows one facility. */
  facilityPorts(facilityIndex: number): Port[] {
    return this.ports.slice(facilityIndex * this.slice, (facilityIndex + 1) * this.slice);
  }

  /** Gives the label and the mnemonic of a port. Why: keys and logs show a name that a person can read. */
  portName(globalPortId: number): string {
    const port = this.port(globalPortId);
    if (!port) return `#${globalPortId}`;
    return port.mnemonic ? `${port.label} ${port.mnemonic}` : port.label;
  }
}
