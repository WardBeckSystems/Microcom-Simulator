/**
 * The crosspoint routing: it makes the active routes from the configuration and the live key and trigger state.
 * The port of mcommatrix/routing.py; the Rust copy is rust/src/routing.rs.
 *
 * "MODEL" marks a behaviour that the hardware documents do not give.
 *
 * Why a separate file: the routing is one job. `engine.ts` calls `compute` after each change.
 */
import type { FacilityConfiguration } from './config';
import type { Profile } from './profile';

/** The key kinds that talk. Why: a talk route has priority over a program or a camera party line. */
export const TALK_KINDS = new Set(['talk', 'grp', 'call', 'cam', 'iso', 'conf', 'event', 'perm', 'xt', 'ext']);
/** The key kinds that listen. */
export const LISTEN_KINDS = new Set(['listen', 'listen-lm']);

/** One crosspoint: source, destination, kind, the name of its cause, and gain. */
export interface Route { source: number; destination: number; kind: string; via: string; gain: number }
/** The wire form of a route: [source, destination, kind, gain, via]. */
export type RouteJson = [number, number, string, number, string];
/** Gives the wire form of a route (gain rounded to 0.001). */
export const routeJson = (route: Route): RouteJson => [route.source, route.destination, route.kind, Math.round(route.gain * 1000) / 1000, route.via];

/** A matrix-level extended key (cross-production). */
export interface ExtensionKey { label: string; targets: number[]; talk?: boolean; listen?: boolean }
/** The live keys: "port,slot" -> mode. */
export type Active = Map<string, 'latch' | 'press'>;
/** Gives the map key "port,slot" of a live key. */
export const akey = (globalPortId: number, slot: number) => `${globalPortId},${slot}`;
/** Gives [port, slot] from a map key "port,slot". */
export const unkey = (key: string) => key.split(',').map(Number) as [number, number];

/** Gives a number with 2 digits. */
const twoDigits = (value: number) => String(value).padStart(2, '0');

/** Gives [routes "source,destination" -> Route, relays "f,r" -> closed] for the configuration and the live state.
 * Why: the engine calls it after each change and sends the routes. */
export function compute(profile: Profile, facilities: FacilityConfiguration[], active: Active, externalTriggers: Set<string>,
  extendedKeys: Record<number, ExtensionKey[]>, talentMuted: Set<number> = new Set()): [Map<string, Route>, Map<string, boolean>] {
  const routes = new Map<string, Route>();
  const add = (source: number | null, destination: number | null, kind: string, via: string, gain = 1.0) => {
    if (!source || !destination || source === destination) return;
    const key = `${source},${destination}`;
    const current = routes.get(key);
    if (!current || gain > current.gain || ((current.kind === 'cpl' || current.kind === 'pgm') && TALK_KINDS.has(kind))) {
      routes.set(key, { source: source, destination: destination, kind, via, gain });
    }
  };
  const inhibit: string[] = [];
  const conferences = new Map<string, { facility: number; conferenceNumber: number; members: Set<number> }>();
  const eventsOn = new Set<string>();

  // ---- Static routes: EPC (Electronic Pegboard, the MicroCOM event and crosspoint list) permanent and external, camera party lines, IFB (Interruptible Foldback) program feeds -----
  facilities.forEach((configuration, facility) => {
    const globalOf = (bus: number) => profile.globalPortId(facility, bus);
    for (const entry of configuration.epc) {
      const source = globalOf(entry.in), destination = globalOf(entry.out), type = entry.type, eventNumber = entry.ext;
      if (type === 0x40) add(source, destination, 'perm', `${profile.facilityName(facility)} EPC PERM`);
      else if (type === 0x41) inhibit.push(`${source},${destination}`);
      else if (type === 0x42 && externalTriggers.has(`${facility},${eventNumber}`)) add(source, destination, 'xt', `${profile.facilityName(facility)} EPC XT${twoDigits(eventNumber)}`);
    }
    for (let arrayIndex = 0; arrayIndex < 8; arrayIndex++) {                            // MODEL: CPL = the cameras hear each other.
      const cams = configuration.cam.slice(arrayIndex * 12, (arrayIndex + 1) * 12).filter(camera => camera).map(globalOf);
      if (configuration.cam_flags[arrayIndex] & 0x80 && cams.length > 1) {
        for (const talker of cams) for (const hearer of cams) add(talker, hearer, 'cpl', `${profile.facilityName(facility)} CMA${arrayIndex + 1} CPL`, 0.7);
      }
    }
    for (let index = 0; index < 48; index++) {                           // MODEL: the IFB bus carries the program.
      const bus = configuration.ifb_bus[index], program = configuration.ifb_pgm[index];
      if (bus && program && bus !== 0xff && program !== 0xff) add(globalOf(program), globalOf(bus), 'pgm', `${profile.facilityName(facility)} IFB${twoDigits(index + 1)} PGM`);
    }
  });

  // ---- Keys --------------------------------------------------------------------------
  for (const key of active.keys()) {
    const [globalPortId, slot] = unkey(key);
    const port = profile.port(globalPortId);
    const facility = port.facility, bus = port.local;
    const configuration = facilities[facility];
    const globalOf = (bus: number) => profile.globalPortId(facility, bus);
    if (slot >= 100) {                                       // A matrix-level extended key.
      const portKeys = extendedKeys[globalPortId] ?? [];
      if (slot - 100 < portKeys.length) {
        const key = portKeys[slot - 100];
        for (const target of key.targets) {
          if (key.talk ?? true) add(globalPortId, target, 'ext', `${port.label} ${key.label}`);
          if (key.listen) add(target, globalPortId, 'listen', `${port.label} ${key.label}`);
        }
      }
      continue;
    }
    const keys = configuration.keys[bus];
    if (!keys || slot >= keys.length) continue;
    const [code, attribute] = keys[slot];
    if (!code || code === 0xff) continue;
    const via = `${port.label} key ${slot + 1}`;
    if (attribute & 0x05) {                                       // A phantom code.
      if (attribute === 0xc1) {
        for (const target of (configuration.groups[bus] ?? []).slice((code - 1) * 6, code * 6)) if (target) add(globalPortId, globalOf(target), 'grp', `${via} GRP${code}`);
      } else if (attribute === 0xc4 && code >= 1 && code <= 12) {
        for (const target of configuration.call[code - 1]) if (target) add(globalPortId, globalOf(target), 'call', `${via} CA${twoDigits(code)}`);
      } else if (attribute === 0xc3 && code >= 1 && code <= 8) {
        for (const target of configuration.cam.slice((code - 1) * 12, code * 12)) if (target) add(globalPortId, globalOf(target), 'cam', `${via} CMA${code}`);
      } else if (attribute === 0xcb && code >= 1 && code <= 24) {
        add(globalPortId, globalOf(configuration.iso[code - 1]), 'iso', `${via} IS${twoDigits(code)}`);
      } else if (attribute === 0xc5) {
        const conferenceKey = `${facility},${code}`;
        if (!conferences.has(conferenceKey)) conferences.set(conferenceKey, { facility: facility, conferenceNumber: code, members: new Set() });
        conferences.get(conferenceKey)!.members.add(globalPortId);
      } else if (attribute === 0xc6) {
        eventsOn.add(`${facility},${code}`);
      }
      continue;
    }
    const target = globalOf(code);
    if (target === null) continue;
    if (attribute & 0x40) add(globalPortId, target, 'talk', via);
    if (attribute & 0x80) add(target, globalPortId, attribute & 0x20 ? 'listen-lm' : 'listen', via);
  }

  // ---- Conferences and pegboard events ---------------------------------------------------
  for (const { facility: facility, conferenceNumber: conferenceNumber, members } of conferences.values()) {    // MODEL: the members are on one party line.
    for (const talker of members) for (const hearer of members) add(talker, hearer, 'conf', `${profile.facilityName(facility)} CNF${conferenceNumber}`);
  }
  facilities.forEach((configuration, facility) => {
    for (const entry of configuration.epc) {
      const type = entry.type;
      if ((type & 0x06) === 0x04 && eventsOn.has(`${facility},${entry.ext}`)) {
        const source = profile.globalPortId(facility, entry.in), destination = profile.globalPortId(facility, entry.out);
        const via = `${profile.facilityName(facility)} EPC EV${twoDigits(entry.ext)}`;
        if (type & 0x40) add(source, destination, 'event', via);
        if (type & 0x80) add(destination, source, type & 0x20 ? 'listen-lm' : 'listen', via);
      }
    }
  });

  // ---- Post-processing: L/M muting, IFB interrupt, inhibits ---------------------------------
  const talkers = new Set<number>(), talkedTo = new Set<number>();
  for (const route of routes.values()) if (TALK_KINDS.has(route.kind)) { talkers.add(route.source); talkedTo.add(route.destination); }
  for (const route of routes.values()) {
    if (route.kind === 'listen-lm' && talkers.has(route.destination)) route.gain = 0.0;   // Listen/mute: muted while the panel talks.
    if (route.kind === 'pgm' && talkedTo.has(route.destination)) route.gain = 0.1;        // MODEL: the IFB interrupt dims the program.
  }
  for (const key of inhibit) routes.delete(key);

  // ---- Talent microphones (IFB/Microphone ports) are listen sources only. Cough and microphone off mute them --------
  for (const [key, route] of [...routes]) {
    if (profile.port(route.source).kind !== 'ifb') continue;
    if (!LISTEN_KINDS.has(route.kind)) routes.delete(key);
    else if (talentMuted.has(route.source)) route.gain = 0.0;
  }

  // ---- Relays: a relay closes when a selected input talks to the relay's output bus ----------------
  const relays = new Map<string, boolean>();
  facilities.forEach((configuration, facility) => {
    for (let relay = 0; relay < 12; relay++) {
      const out = configuration.relay_out[relay];
      if (!out || out === 0xff) continue;
      const destination = profile.globalPortId(facility, out);
      let closed = false;
      for (const route of routes.values()) {
        if (route.destination === destination && TALK_KINDS.has(route.kind) && route.gain > 0) {
          const sp = profile.port(route.source);
          if (sp.facility === facility && configuration.maskBit(relay, sp.local)) { closed = true; break; }
        }
      }
      relays.set(`${facility},${relay + 1}`, closed);
    }
  });
  return [routes, relays];
}
