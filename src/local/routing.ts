/**
 * The crosspoint routing: it makes the active routes from the configuration and the live key and trigger state.
 * The port of mcommatrix/routing.py; the Rust copy is rust/src/routing.rs.
 *
 * "MODEL" marks a behaviour that the hardware documents do not give.
 *
 * Why a separate file: the routing is one job. `engine.ts` calls `compute` after each change.
 */
import type { FacilityConfig } from './config';
import type { Profile } from './profile';

/** The key kinds that talk. Why: a talk route has priority over a program or a camera party line. */
export const TALK_KINDS = new Set(['talk', 'grp', 'call', 'cam', 'iso', 'conf', 'event', 'perm', 'xt', 'ext']);
/** The key kinds that listen. */
export const LISTEN_KINDS = new Set(['listen', 'listen-lm']);

/** One crosspoint: source, destination, kind, the name of its cause, and gain. */
export interface Route { src: number; dst: number; kind: string; via: string; gain: number }
/** The wire form of a route: [src, dst, kind, gain, via]. */
export type RouteJson = [number, number, string, number, string];
/** Gives the wire form of a route (gain rounded to 0.001). */
export const routeJson = (r: Route): RouteJson => [r.src, r.dst, r.kind, Math.round(r.gain * 1000) / 1000, r.via];

/** A matrix-level extended key (cross-production). */
export interface ExtKey { label: string; targets: number[]; talk?: boolean; listen?: boolean }
/** The live keys: "gid,slot" -> mode. */
export type Active = Map<string, 'latch' | 'press'>;
/** Gives the map key "gid,slot" of a live key. */
export const akey = (gid: number, slot: number) => `${gid},${slot}`;
/** Gives [gid, slot] from a map key "gid,slot". */
export const unkey = (k: string) => k.split(',').map(Number) as [number, number];

/** Gives a number with 2 digits. */
const p2 = (n: number) => String(n).padStart(2, '0');

/** Gives [routes "src,dst" -> Route, relays "f,r" -> closed] for the configuration and the live state.
 * Why: the engine calls it after each change and sends the routes. */
export function compute(profile: Profile, facilities: FacilityConfig[], active: Active, xt: Set<string>,
  extKeys: Record<number, ExtKey[]>, talentMuted: Set<number> = new Set()): [Map<string, Route>, Map<string, boolean>] {
  const routes = new Map<string, Route>();
  const add = (src: number | null, dst: number | null, kind: string, via: string, gain = 1.0) => {
    if (!src || !dst || src === dst) return;
    const k = `${src},${dst}`;
    const cur = routes.get(k);
    if (!cur || gain > cur.gain || ((cur.kind === 'cpl' || cur.kind === 'pgm') && TALK_KINDS.has(kind))) {
      routes.set(k, { src, dst, kind, via, gain });
    }
  };
  const inhibit: string[] = [];
  const conferences = new Map<string, { f: number; n: number; members: Set<number> }>();
  const eventsOn = new Set<string>();

  // ---- Static routes: EPC permanent and external, camera party lines, IFB program feeds -----
  facilities.forEach((cfg, f) => {
    const g = (b: number) => profile.gid(f, b);
    for (const e of cfg.epc) {
      const src = g(e.in), dst = g(e.out), t = e.type, ext = e.ext;
      if (t === 0x40) add(src, dst, 'perm', `${profile.fname(f)} EPC PERM`);
      else if (t === 0x41) inhibit.push(`${src},${dst}`);
      else if (t === 0x42 && xt.has(`${f},${ext}`)) add(src, dst, 'xt', `${profile.fname(f)} EPC XT${p2(ext)}`);
    }
    for (let a = 0; a < 8; a++) {                            // MODEL: CPL = the cameras hear each other.
      const cams = cfg.cam.slice(a * 12, (a + 1) * 12).filter(c => c).map(g);
      if (cfg.cam_flags[a] & 0x80 && cams.length > 1) {
        for (const s of cams) for (const d of cams) add(s, d, 'cpl', `${profile.fname(f)} CMA${a + 1} CPL`, 0.7);
      }
    }
    for (let i = 0; i < 48; i++) {                           // MODEL: the IFB bus carries the program.
      const bus = cfg.ifb_bus[i], pgm = cfg.ifb_pgm[i];
      if (bus && pgm && bus !== 0xff && pgm !== 0xff) add(g(pgm), g(bus), 'pgm', `${profile.fname(f)} IFB${p2(i + 1)} PGM`);
    }
  });

  // ---- Keys --------------------------------------------------------------------------
  for (const k of active.keys()) {
    const [gid, slot] = unkey(k);
    const port = profile.port(gid);
    const f = port.facility, b = port.local;
    const cfg = facilities[f];
    const g = (x: number) => profile.gid(f, x);
    if (slot >= 100) {                                       // A matrix-level extended key.
      const ek = extKeys[gid] ?? [];
      if (slot - 100 < ek.length) {
        const key = ek[slot - 100];
        for (const t of key.targets) {
          if (key.talk ?? true) add(gid, t, 'ext', `${port.label} ${key.label}`);
          if (key.listen) add(t, gid, 'listen', `${port.label} ${key.label}`);
        }
      }
      continue;
    }
    const keys = cfg.keys[b];
    if (!keys || slot >= keys.length) continue;
    const [code, attr] = keys[slot];
    if (!code || code === 0xff) continue;
    const via = `${port.label} key ${slot + 1}`;
    if (attr & 0x05) {                                       // A phantom code.
      if (attr === 0xc1) {
        for (const t of (cfg.groups[b] ?? []).slice((code - 1) * 6, code * 6)) if (t) add(gid, g(t), 'grp', `${via} GRP${code}`);
      } else if (attr === 0xc4 && code >= 1 && code <= 12) {
        for (const t of cfg.call[code - 1]) if (t) add(gid, g(t), 'call', `${via} CA${p2(code)}`);
      } else if (attr === 0xc3 && code >= 1 && code <= 8) {
        for (const t of cfg.cam.slice((code - 1) * 12, code * 12)) if (t) add(gid, g(t), 'cam', `${via} CMA${code}`);
      } else if (attr === 0xcb && code >= 1 && code <= 24) {
        add(gid, g(cfg.iso[code - 1]), 'iso', `${via} IS${p2(code)}`);
      } else if (attr === 0xc5) {
        const ck = `${f},${code}`;
        if (!conferences.has(ck)) conferences.set(ck, { f, n: code, members: new Set() });
        conferences.get(ck)!.members.add(gid);
      } else if (attr === 0xc6) {
        eventsOn.add(`${f},${code}`);
      }
      continue;
    }
    const target = g(code);
    if (target === null) continue;
    if (attr & 0x40) add(gid, target, 'talk', via);
    if (attr & 0x80) add(target, gid, attr & 0x20 ? 'listen-lm' : 'listen', via);
  }

  // ---- Conferences and pegboard events ---------------------------------------------------
  for (const { f, n, members } of conferences.values()) {    // MODEL: the members are on one party line.
    for (const s of members) for (const d of members) add(s, d, 'conf', `${profile.fname(f)} CNF${n}`);
  }
  facilities.forEach((cfg, f) => {
    for (const e of cfg.epc) {
      const t = e.type;
      if ((t & 0x06) === 0x04 && eventsOn.has(`${f},${e.ext}`)) {
        const src = profile.gid(f, e.in), dst = profile.gid(f, e.out);
        const via = `${profile.fname(f)} EPC EV${p2(e.ext)}`;
        if (t & 0x40) add(src, dst, 'event', via);
        if (t & 0x80) add(dst, src, t & 0x20 ? 'listen-lm' : 'listen', via);
      }
    }
  });

  // ---- Post-processing: L/M muting, IFB interrupt, inhibits ---------------------------------
  const talkers = new Set<number>(), talkedTo = new Set<number>();
  for (const r of routes.values()) if (TALK_KINDS.has(r.kind)) { talkers.add(r.src); talkedTo.add(r.dst); }
  for (const r of routes.values()) {
    if (r.kind === 'listen-lm' && talkers.has(r.dst)) r.gain = 0.0;   // Listen/mute: muted while the panel talks.
    if (r.kind === 'pgm' && talkedTo.has(r.dst)) r.gain = 0.1;        // MODEL: the IFB interrupt dims the program.
  }
  for (const k of inhibit) routes.delete(k);

  // ---- Talent microphones (IFB/Mic ports) are listen sources only. Cough and MIC OFF mute them --------
  for (const [k, r] of [...routes]) {
    if (profile.port(r.src).kind !== 'ifb') continue;
    if (!LISTEN_KINDS.has(r.kind)) routes.delete(k);
    else if (talentMuted.has(r.src)) r.gain = 0.0;
  }

  // ---- Relays: a relay closes when a selected input talks to the relay's output bus ----------------
  const relays = new Map<string, boolean>();
  facilities.forEach((cfg, f) => {
    for (let r = 0; r < 12; r++) {
      const out = cfg.relay_out[r];
      if (!out || out === 0xff) continue;
      const dst = profile.gid(f, out);
      let closed = false;
      for (const rt of routes.values()) {
        if (rt.dst === dst && TALK_KINDS.has(rt.kind) && rt.gain > 0) {
          const sp = profile.port(rt.src);
          if (sp.facility === f && cfg.maskBit(r, sp.local)) { closed = true; break; }
        }
      }
      relays.set(`${f},${r + 1}`, closed);
    }
  });
  return [routes, relays];
}
