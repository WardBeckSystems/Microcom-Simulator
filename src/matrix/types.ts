/**
 * The wire types of the WebSocket API (Application Programming Interface) of the matrix engine (see
 * mcom-tui/mcommatrix/server.py).
 *
 * Why a separate file: this is the one written shape of /ws. The Python engine, the browser engine (source/local/) and
 * each page use it.
 */

/**
 * The version of the /ws message set. The engine sends it in 'hello' (server.py PROTOCOL, source/local/host.ts).
 *
 * Why: a page must know when its engine speaks a different protocol. A new field keeps the version. A message that
 * gets a new name, is removed or gets a new shape increases it on both engines at the same time.
 */
export const PROTOCOL = 2;   // 2: a configuration change sends 'cfgdelta' messages, not a whole snapshot (Microcom-Simulator#1).

/** The kinds of route that the engine makes. Why: the tallies and the views sort routes by kind. */
export type RouteKind =
  | 'talk' | 'listen' | 'listen-lm' | 'grp' | 'call' | 'cam' | 'iso' | 'conf'
  | 'event' | 'perm' | 'xt' | 'cpl' | 'pgm' | 'ext';

/**
 * [source, destination, kind, gain, via]: audio from the input (microphone) of source to the output (speaker) of
 * destination. Why: routes go on the wire as tuples to keep the messages small.
 */
export type RouteTuple = [number, number, RouteKind, number, string];
/**
 * [global port id, kind, label, mnemonic, overlay, termType, hasKeys]. Why: the snapshot sends the ports as tuples to
 * keep it small.
 */
export type PortTuple = [number, string, string, string, string, string, number];
/** [facility (0-based), relay (1-12), closed]. Why: a compact relay state on the wire. */
export type RelayTuple = [number, number, boolean];
/** [global port id, slot, 'latch' | 'press']: a key that is on. Why: a compact key state on the wire. */
export type ActiveTuple = [number, number, 'latch' | 'press'];

/**
 * One section of a profile: a port kind, its count and its label. Why: the profile tells the pages how the ports are
 * divided.
 */
export interface Section { kind: string; count: number; label: string }
/**
 * The size and the shape of the matrix (ports, facilities, slice, sections). Why: the pages compute global port ids and
 * lists from it.
 */
export interface ProfileInformation {
  name: string; facilityPrefix?: string; ports: number; slice: number; facilities: number;
  sections: Section[]; mcomSize: number; tcpBase: number;
}

/**
 * One EPC (Electronic Pegboard (the MicroCOM event and crosspoint list)) entry of a facility: in, out, type,
 * external port and comment. Why: the EPC screens show and edit it.
 */
export interface EpcEntry { in: number; out: number; type: number; ext: number; comment: string }

/**
 * The setup of one facility (keypads, phantoms, relays, EPC, call, camera, ISO (International Organization for
 * Standardization), IFB (Interruptible Foldback)). Why: the assignment screens show it.
 */
export interface FacilityInformation {
  id: number; configured: boolean; size: number; ifbMode: number; pgmLimit: number;
  keypad: string[]; phantom: string[]; relayOut: number[]; epc: EpcEntry[];
  call: number[][]; cam: number[]; camFlags: number[]; iso: number[];
  ifbBus: number[]; ifbPgm: number[];
}

/** The simulated faults of a facility link. Why: the operator tests how the panels act on a bad link. */
export interface Faults { offline: boolean; nak_every: number; busy: boolean }
/** The state of the link to one facility. Why: the link view and the status bar show it. */
export interface LinkStatus {
  facility: number; port: number; connected: boolean; faults: Faults; blocks: number; lastRx: number;
}

/** One event of the engine's log. Why: the event log view shows it. */
export interface LogEvent { id: number; t: number; kind: string; text: string; facility: number | null }

/**
 * A key added to a station by the operator (external key): label, targets, talk and listen. Why: the extkeys editor
 * sends it.
 */
export interface ExtendedKey { label: string; targets: number[]; talk: boolean; listen: boolean }

/**
 * The whole state of the engine. Why: a page gets it when it connects, so that it needs no other message to start.
 */
export interface Snapshot {
  profile: ProfileInformation;
  ports: PortTuple[];
  facilities: FacilityInformation[];
  links: LinkStatus[];
  routes: RouteTuple[];
  relays: RelayTuple[];
  active: ActiveTuple[];
  xt: [number, number][];
  events: LogEvent[];
  extKeys: Record<string, ExtendedKey[]>;
  talent?: TalentMap;
  /** MicroCOM 2026: the people and the places. */
  meta?: Record<string, PersonMeta>;
  /**
   * True when `meta` is left out: a page asks for the people of a facility with {t:'getmeta', facility} and gets
   * {t:'metas', facility, meta}. Why: the Tap's operator snapshot is 1719 kilobytes with the people of 150 productions
   * (Microcom-Simulator#1).
   */
  metaOnDemand?: boolean;
  facMeta?: Record<string, FacilityMeta>;
}

/**
 * The configuration broadcast of one facility: its ports, its summary, and the extended keys and panel models of its
 * ports (whole: a port that is not listed has none). A page replaces these parts of its snapshot. A panel link gets
 * the ports only.
 *
 * Why: one key edit sends one facility (~5 kilobytes), not the snapshot of all 150 (1719 kilobytes)
 * (Microcom-Simulator#1).
 */
export interface ConfigurationDelta {
  t: 'cfgdelta'; facility: number; ports: PortTuple[]; fac?: FacilityInformation;
  extKeys?: Record<string, ExtendedKey[]>; panelModels?: Record<string, string>;
}

/**
 * Where a person is: site, building, floor, room, seat, or map coordinates. Why: MicroCOM 2026 shows people on a
 * map.
 */
export interface Location {
  site?: string; building?: string; floor?: number; room?: string; row?: number; seat?: number;
  x?: number; y?: number; lat?: number; lon?: number;
}
/** The data of a person at a port: name, role, emoji, location. Why: MicroCOM 2026 shows people, not port numbers. */
export interface PersonMeta { name?: string; role?: string; emoji?: string; location?: Location }
/** The data of a place (a facility): name, site, building, position. Why: MicroCOM 2026 shows places on a map. */
export interface FacilityMeta { name?: string; site?: string; building?: string; lat?: number; lon?: number }
/** [start, end, word]: the times are seconds from the start of the segment. Why: the history view marks each word. */
export type SaidWord = [number, number, string];
/**
 * One segment of speech: source, destinations, times, and the text when it is known. Why: the 'recently said'
 * history shows it.
 */
export interface SaidItem {
  id: number; src: number; dsts: number[]; t0: number; t1: number;
  text: string | null; words: SaidWord[] | null;
}
/**
 * A short test sound that a port plays for the proximity test. Why: the panels hear blips of other ports and report
 * them.
 */
export interface Blip { id: number; gid: number; in: number; dur: number; band: [number, number] }
/**
 * [a, b, smoothed SNR (Signal-to-Noise Ratio) decibels]: two ports that the engine found in the same room. Why: the
 * engine mutes a talk route between ports in one room.
 */
export type NearPair = [number, number, number];

/** One key of a station's panel, as the engine reports it. Why: the panel views draw keys from it. */
export interface StationKey {
  slot: number; label: string; kind: 'bus' | 'phantom' | 'ext' | 'empty'; name: string;
  mode?: string; target?: number | null; targets?: number[]; bus?: number;
  code?: number; attr?: number; on: null | 'latch' | 'press';
}

/**
 * A station (one port with keys) as the engine reports it. Why: the panel views show its keys, groups and turret
 * state.
 */
export interface Station {
  gid: number; label: string; kind: string; facility: number; local: number; type: string;
  typeName: string; mnemonic: string; overlay: string; keys: StationKey[]; groups: number[];
  panelModel?: string | null; capacity?: number;
  talent?: { mic: boolean; cough: boolean; ifb: number; pgm: number | null } | null;
}

/** Each message from the engine to a page. Why: `Store.apply` switches on `t`. */
export type ServerMessage =
  | { t: 'snapshot'; state: Snapshot }
  | ConfigurationDelta
  | { t: 'routes'; routes: RouteTuple[]; relays: RelayTuple[]; active: ActiveTuple[]; xt: [number, number][]; talent?: TalentMap }
  | { t: 'levels'; levels: Record<string, number> }
  | { t: 'event'; e: LogEvent }
  | { t: 'links'; links: LinkStatus[] }
  | { t: 'station'; station: Station | null }
  | { t: 'error'; message: string }
  | { t: 'hello'; admin: boolean; gid: number | null; proto?: number }
  | { t: 'panellink'; gid: number; url: string }
  | { t: 'audio'; on: boolean; gid: number | null }
  | { t: 'meta'; gid: number; meta: PersonMeta }
  | { t: 'facmeta'; facility: number; meta: FacilityMeta }
  | { t: 'history'; gid: number; items: SaidItem[] }
  | { t: 'said'; item: SaidItem }
  | ({ t: 'blip' } & Blip)
  | { t: 'near'; near: NearPair[] };

/** Each message from a page to the engine. Why: `MatrixClient.send` takes only these. */
export type ClientMessage =
  | { t: 'key'; gid: number; slot: number; action: 'press' | 'release' | 'toggle' }
  | { t: 'xt'; facility: number; n: number; on: boolean }
  | { t: 'clear' }
  | { t: 'station'; gid: number }
  | { t: 'extkeys'; gid: number; keys: ExtendedKey[] }
  | { t: 'panelmodel'; gid: number; model: string | null }
  | { t: 'panellink'; gid: number }
  | { t: 'audio'; on: boolean; gid?: number }
  | { t: 'talent'; gid: number; mic?: boolean; cough?: boolean }
  | { t: 'fault'; facility: number; faults: Partial<Faults> }
  | { t: 'meta'; gid: number; meta: Partial<PersonMeta> }
  | { t: 'facmeta'; facility: number; meta: Partial<FacilityMeta> }
  | { t: 'history'; gid: number }
  | { t: 'heard'; gid: number; blip: number; emitter: number; snr: number }
  | { t: 'near' };

/** The route kinds that count as "talking" (the same as routing.TALK_KINDS). Why: the tallies use it. */
export const TALK_KINDS: ReadonlySet<RouteKind> = new Set<RouteKind>(
  ['talk', 'grp', 'call', 'cam', 'iso', 'conf', 'event', 'perm', 'xt', 'ext']);
/** The route kinds that count as "listening". Why: the tallies use it. */
export const LISTEN_KINDS: ReadonlySet<RouteKind> = new Set<RouteKind>(['listen', 'listen-lm']);

/** Each route kind, in display order. Why: the route filters list them. */
export const ROUTE_KINDS: RouteKind[] = [
  'talk', 'listen', 'listen-lm', 'grp', 'call', 'cam', 'iso', 'conf', 'event', 'perm', 'xt',
  'cpl', 'pgm', 'ext'];

/** One route with named fields. Why: `toRoute` makes it from a RouteTuple. */
export interface Route { source: number; destination: number; kind: RouteKind; gain: number; via: string }

/** The microphone and COUGH state of a talent turret. Why: the turret view and the engine share it. */
export interface TalentState { mic: boolean; cough: boolean }
/**
 * The turret states by global port id (as a string key). Why: JSON (JavaScript Object Notation) objects have string
 * keys.
 */
export type TalentMap = Record<string, TalentState>;

/** One port with named fields, its facility and its local number. Why: the store makes it from a PortTuple. */
export interface Port {
  gid: number; kind: string; label: string; mnemonic: string; overlay: string;
  termType: string; hasKeys: boolean; facility: number; local: number;
}
