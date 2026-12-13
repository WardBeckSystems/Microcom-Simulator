/**
 * The demo programming of each production (the port of mcommatrix/demo.py). A new matrix then has something to route.
 *
 * In each classic production:
 * - 1-24 panels (1 = director, 2 = producer, 3 = TD, 4 = audio, 5-12 cameras CAM1-8, 13-24 other crew)
 * - 25-32 IFB/Mic, 33-48 remotes, 49-64 utility
 *
 * In the venues' matrix, `buildVenues` programs each production from its venue. The MicroCOM 2026 people and places
 * are in `people.ts` (re-exported here as `buildMeta` and `Meta`).
 *
 * Why a separate file: the programming of the productions is one job. `host.ts` and `engine.ts` use it.
 * The Rust copy is rust/src/demo.rs.
 */
import { FacilityConfig, KEY_LABELS } from './config';
import type { Profile } from './profile';
import type { ExtKey } from './routing';
import { pad2, pad3 } from './profile';
import { AUX, SUB_MIC, VENUES, masterControl } from './venues';

export { buildMeta, type Meta } from './people';

/** The mnemonics of panels 1-24 in a classic production. */
const ROLES = ['DIR', 'PRD', 'TD', 'AUD', 'CAM1', 'CAM2', 'CAM3', 'CAM4', 'CAM5', 'CAM6', 'CAM7', 'CAM8',
  'FM1', 'FM2', 'GFX', 'VTR', 'LD', 'EVS', 'SHD', 'TX', 'ENG', 'RF', 'CAP', 'STG'];
/** The attribute byte of a talk/listen key. */
const TL = 0xc0;
/** Gives the text padded or cut to 4 characters (a MicroCOM mnemonic). */
const ljust4 = (s: string) => s.padEnd(4).slice(0, 4);

/** Gives the demo programming: [configurations, extended keys by port, panel models by port].
 * The venues' profile goes to `buildVenues`. Why: a new matrix needs programming to route. */
export function build(profile: Profile): [FacilityConfig[], Record<number, ExtKey[]>, Record<number, string>] {
  if (profile.venues) return buildVenues(profile);
  const facs: FacilityConfig[] = [];
  for (let f = 0; f < profile.facilities; f++) {
    const c = new FacilityConfig();
    c.size = Math.min(profile.mcomSize, 96);
    for (const p of profile.portList.slice(f * profile.slice, (f + 1) * profile.slice)) {
      const b = p.local;
      let mn: string;
      if (p.kind === 'panel') mn = b <= ROLES.length ? ROLES[b - 1] : `P${pad3(b)}`;
      else if (p.kind === 'ifb') mn = `IF${pad2(b - 24)}`;
      else if (p.kind === 'remote') mn = `R${pad2(b - 32)}`;
      else if (p.kind === 'util') mn = `U${pad2(b - 48)}`;
      else mn = `$${pad3(b)}`;
      c.mnemonic[b] = ljust4(mn);
      c.attr[b] = TL | (p.kind === 'ifb' ? 0x02 : 0);
      c.desc[b] = `${p.label} ${p.kind}`;
      c.term[b] = '0';
    }
    // Panels: one of each 7800-series station across the production.
    const types: Record<number, string> = { 1: '6', 2: '4', 3: '2', 4: '8', 13: '3', 14: '9', 15: '7', 16: '5' };
    for (let b = 1; b <= 24; b++) {
      c.term[b] = types[b] ?? '1';
      const keys = Array.from({ length: 40 }, () => [0, 0]);
      let plan: [number, number][];
      if (b === 1) {                 // Director: cameras, TD, audio, groups, call array, IFB.
        plan = [[5, TL], [6, TL], [7, TL], [8, TL], [3, TL], [4, TL], [2, TL], [25, TL],
          [1, 0xc1], [2, 0xc1], [1, 0xc4], [1, 0xc3], [1, 0xc5], [1, 0xc6], [1, 0xcb], [33, TL]];
      } else if (b === 2) {          // Producer: director, audio, each talent IFB (talk + listen).
        plan = [[1, TL], [4, TL], ...range(25, 33).map(t => [t, TL] as [number, number]), [1, 0xc1], [1, 0xc5], [34, TL]];
      } else if (b === 3) {
        plan = [[1, TL], [4, TL], [26, TL], [1, 0xc1], [1, 0xc5], [34, TL]];
      } else if (b >= 5 && b <= 12) { // Cameras talk to the director and the TD.
        plan = [[1, TL], [3, TL], [1, 0xc5]];
      } else {
        plan = [[1, TL], [2, TL], [b + 24 <= 48 ? b + 24 : 33, TL]];
      }
      const slots = KEY_LABELS[c.term[b]].map((l, i) => (l ? i : -1)).filter(i => i >= 0);
      const extra: [number, number][] = [...range(13, 25).filter(t => t !== b).map(t => [t, TL] as [number, number]),
        ...range(26, 33).map(t => [t, TL] as [number, number])];
      const all = [...plan, ...extra];
      for (let i = 0; i < Math.min(slots.length, all.length); i++) keys[slots[i]] = [all[i][0], all[i][1]];
      c.keys[b] = keys;
      c.groups[b] = [5, 6, 7, 8, 9, 10, 2, 3, 4, 0, 0, 0, ...Array(12).fill(0)];
    }
    c.call[0] = [5, 6, 7, 8, 9, 10, 11, 12, ...Array(16).fill(0)];
    c.call[1] = [33, 34, 35, 36, ...Array(20).fill(0)];
    c.cam.splice(0, 8, 5, 6, 7, 8, 9, 10, 11, 12);
    c.cam_flags = [0x81, 0, 0, 0, 0, 0, 0, 0];
    c.iso.splice(0, 8, 5, 6, 7, 8, 9, 10, 11, 12);
    for (let i = 0; i < 8; i++) {    // IFB n -> bus 25+n, program from remote 41+n.
      c.ifb_bus[i] = 25 + i;
      c.ifb_pgm[i] = 41 + i;
    }
    c.ifb_mode = 1;
    c.pgm_limit = 48;
    c.relay_out[0] = 49;             // Relay 1 follows a talk into UTL01 (for example, a cue light).
    c.relay_mask[0] = 'ff'.repeat(30);
    c.epc = [
      { in: 33, out: 4, type: 0x40, ext: 0xff, comment: 'R01 to AUD perm' },
      { in: 1, out: 49, type: 0xc4, ext: 1, comment: 'EV01 DIR<>UTL01' },
      { in: 34, out: 1, type: 0x42, ext: 1, comment: 'XT01 R02 to DIR' },
    ];
    c.keypad = ['$0..', '$1..', '$2..', ...Array(12).fill('    '), 'IF..', '    ', '    '];
    c.phantom.splice(0, 4, 'CAMS', 'PROD', '    ', '    ');
    facs.push(c);
  }
  // Cross-production extended keys: each director can talk to the director of the next production and to a
  // shared master control (last production, panel 1).
  const ext: Record<number, ExtKey[]> = {};
  const nf = profile.facilities, last = nf - 1;
  for (let f = 0; f < nf; f++) {
    const d = profile.gid(f, 1)!;
    const nxt = profile.gid((f + 1) % nf, 1)!;
    const mcr = profile.gid(last, 1)!;
    ext[d] = [{ label: `P${pad2(((f + 1) % nf) + 1)}`, targets: [nxt], talk: true, listen: true },
      { label: 'MCR', targets: [mcr], talk: true, listen: true }];
  }
  // Matrix panel models: each producer gets a 32-key M7832. The master control gets a 64-key M7864.
  const models: Record<number, string> = {};
  for (let f = 0; f < nf; f++) {
    const prd = profile.gid(f, 2)!;
    models[prd] = 'M7832';
    ext[prd] = range(1, 17).map(i => ({ label: `D${pad2(((f + i) % nf) + 1)}`,
      targets: [profile.gid((f + i) % nf, 1)!], talk: true, listen: true }));
  }
  models[profile.gid(0, 2)!] = 'M2026P';   // PROD01 producer: the MicroCOM 2026 producer panel.
  models[profile.gid(0, 4)!] = 'M2026';    // PROD01 audio: the MicroCOM 2026 station.
  const mcr = profile.gid(last, 1)!;
  models[mcr] = 'M7864';
  ext[mcr] = range(0, nf - 1).map(f => ({ label: `D${pad2(f + 1)}`, targets: [profile.gid(f, 1)!], talk: true, listen: true }));
  ext[mcr].push({ label: 'ALL', targets: range(0, nf - 1).map(f => profile.gid(f, 1)!), talk: true, listen: false });
  return [facs, ext, models];
}

/** Gives the numbers a … b-1. */
function range(a: number, b: number): number[] {
  return Array.from({ length: Math.max(0, b - a) }, (_, i) => a + i);
}

// ---- The venues' matrix (profile.venues; the same as build_venues in rust/src/demo.rs) ---------------------
/**
 * Gives the programming of the venues' matrix. Production n is venue n:
 * - Ports 1-24 are its panels and 25-32 its talent. The venue's intercom show names and keys them.
 * - 33 SUB MIC and 34 AUX are its two default inputs (routed nowhere).
 * - The spares after the last venue have names but no keys.
 * - Nothing carries audio by itself (no EPC routes, IFB program or relays).
 * - Panel 1 of MASTER CONTROL is a 64-key M7864. Its extended keys reach the venue that it controls.
 * Why (user, 2026-12-12): "no audio should be routed to any venue at this time".
 */
export function buildVenues(profile: Profile): [FacilityConfig[], Record<number, ExtKey[]>, Record<number, string>] {
  const types: Record<number, string> = { 1: '6', 2: '4', 3: '2', 4: '8', 13: '3', 14: '9', 15: '7', 16: '5' };
  const facs: FacilityConfig[] = [];
  for (let f = 0; f < profile.facilities; f++) {
    const v = VENUES[f];
    const c = new FacilityConfig();
    c.size = Math.min(profile.mcomSize, 96);
    const busOf = new Map<string, number>();
    for (const p of profile.portList.slice(f * profile.slice, (f + 1) * profile.slice)) {
      const b = p.local;
      let mn: string, desc: string;
      if (v && b <= 32) { const [m, role] = v.ports[b - 1]; mn = m; desc = `${v.name} ${role || m}`; }
      else if (v && b === SUB_MIC) { mn = 'SUBM'; desc = `${v.name} SUB MIC`; }
      else if (v && b === AUX) { mn = 'AUX'; desc = `${v.name} AUX`; }
      else {
        if (p.kind === 'panel') mn = `P${pad3(b)}`;
        else if (p.kind === 'ifb') mn = `IF${pad2(b - 24)}`;
        else if (p.kind === 'remote') mn = `R${pad2(b - 32)}`;
        else if (p.kind === 'util') mn = `U${pad2(b - 48)}`;
        else mn = `$${pad3(b)}`;
        desc = `${v ? v.name : `SPARE ${f + 1}`} ${p.kind}`;
      }
      if (!busOf.has(mn.trim())) busOf.set(mn.trim(), b);
      c.mnemonic[b] = ljust4(mn);
      c.attr[b] = TL | (p.kind === 'ifb' ? 0x02 : 0);
      c.desc[b] = desc;
      c.term[b] = '0';
    }
    if (!v) { facs.push(c); continue; }
    for (let b = 1; b <= 24; b++) {
      const t = types[b] ?? '1';
      c.term[b] = t;
      const targets = (v.keys[v.ports[b - 1][0]] ?? []).map(m => busOf.get(m)).filter((x): x is number => x !== undefined);
      const slots = KEY_LABELS[t].map((l, i) => (l ? i : -1)).filter(i => i >= 0);
      const keys = Array.from({ length: 40 }, () => [0, 0]);
      for (let i = 0; i < Math.min(slots.length, targets.length); i++) keys[slots[i]] = [targets[i], TL];
      c.keys[b] = keys;
    }
    const cams = range(1, 25).filter(b => v.ports[b - 1][0].startsWith('CAM')).slice(0, 8);
    cams.forEach((b, i) => { c.cam[i] = b; c.iso[i] = b; });
    for (let i = 0; i < 8; i++) c.ifb_bus[i] = 25 + i; // IFB n -> the bus of its talent. No program feed (no audio routed).
    c.ifb_mode = 1;
    c.pgm_limit = 48;
    c.keypad = ['$0..', '$1..', '$2..', ...Array(12).fill('    '), 'IF..', '    ', '    '];
    facs.push(c);
  }
  const ext: Record<number, ExtKey[]> = {};
  const models: Record<number, string> = {};
  const mc = masterControl();
  if (mc !== null && mc < profile.facilities) {
    const mcr = profile.gid(mc, 1)!;
    models[mcr] = 'M7864';
    ext[mcr] = mcrKeys(profile, facs, 0);
  }
  return [facs, ext, models];
}

/** Gives the extended keys of MASTER CONTROL onto production `f`: one key for each port 1-32, named by mnemonic.
 * Why: MASTER CONTROL picks a venue, and the engine gives it these keys. */
export function mcrKeys(profile: Profile, facs: FacilityConfig[], f: number): ExtKey[] {
  return range(1, 33).map(b => {
    const mn = (facs[f]?.mnemonic[b] ?? '').trim();
    return { label: mn || `P${pad2(b)}`, targets: [profile.gid(f, b)!], talk: true, listen: true };
  });
}
