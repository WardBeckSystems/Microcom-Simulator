/**
 * The demo programming of each production (the port of mcommatrix/demo.py). A new matrix then has something to route.
 *
 * In each classic production:
 * - 1-24 panels (1 = director, 2 = producer, 3 = TD, 4 = audio, 5-12 cameras CAM1-8, 13-24 other crew)
 * - 25-32 IFB (Interruptible Foldback)/Microphone, 33-48 remotes, 49-64 utility
 *
 * In the venues' matrix, `buildVenues` programs each production from its venue. The MicroCOM 2026 people and places
 * are in `people.ts` (re-exported here as `buildMeta` and `Meta`).
 *
 * Why a separate file: the programming of the productions is one job. `host.ts` and `engine.ts` use it.
 * The Rust copy is rust/src/demo.rs.
 */
import { FacilityConfiguration, KEY_LABELS } from './config';
import type { Profile } from './profile';
import type { ExtensionKey } from './routing';
import { pad2, pad3 } from './profile';
import { AUXILIARY, CREW, CREW_PORT, FRONT_ROW, SUB_MICROPHONE, VENUES, masterControl } from './venues';

export { buildMeta, type Meta } from './people';

/** The mnemonics of panels 1-24 in a classic production. */
const ROLES = ['DIR', 'PRD', 'TD', 'AUD', 'CAM1', 'CAM2', 'CAM3', 'CAM4', 'CAM5', 'CAM6', 'CAM7', 'CAM8',
  'FM1', 'FM2', 'GFX', 'VTR', 'LD', 'EVS', 'SHD', 'TX', 'ENG', 'RF', 'CAP', 'STG'];
/** The attribute byte of a talk/listen key. */
const TL = 0xc0;
/** Gives the text padded or cut to 4 characters (a MicroCOM mnemonic). */
const padMnemonic = (text: string) => text.padEnd(4).slice(0, 4);

/** Gives the demo programming: [configurations, extended keys by port, panel models by port].
 * The venues' profile goes to `buildVenues`. Why: a new matrix needs programming to route. */
export function build(profile: Profile): [FacilityConfiguration[], Record<number, ExtensionKey[]>, Record<number, string>] {
  if (profile.venues) return buildVenues(profile);
  const configurations: FacilityConfiguration[] = [];
  for (let facility = 0; facility < profile.facilities; facility++) {
    const configuration = new FacilityConfiguration();
    configuration.size = Math.min(profile.mcomSize, 96);
    for (const port of profile.portList.slice(facility * profile.slice, (facility + 1) * profile.slice)) {
      const bus = port.local;
      let mnemonic: string;
      if (port.kind === 'panel') mnemonic = bus <= ROLES.length ? ROLES[bus - 1] : `P${pad3(bus)}`;
      else if (port.kind === 'ifb') mnemonic = `IF${pad2(bus - 24)}`;
      else if (port.kind === 'remote') mnemonic = `R${pad2(bus - 32)}`;
      else if (port.kind === 'util') mnemonic = `U${pad2(bus - 48)}`;
      else mnemonic = `$${pad3(bus)}`;
      configuration.mnemonic[bus] = padMnemonic(mnemonic);
      configuration.attr[bus] = TL | (port.kind === 'ifb' ? 0x02 : 0);
      configuration.desc[bus] = `${port.label} ${port.kind}`;
      configuration.term[bus] = '0';
    }
    // Panels: one of each 7800-series station across the production.
    const types: Record<number, string> = { 1: '6', 2: '4', 3: '2', 4: '8', 13: '3', 14: '9', 15: '7', 16: '5' };
    for (let bus = 1; bus <= 24; bus++) {
      configuration.term[bus] = types[bus] ?? '1';
      const keys = Array.from({ length: 40 }, () => [0, 0]);
      let plan: [number, number][];
      if (bus === 1) {                 // Director: cameras, TD, audio, groups, call array, IFB.
        plan = [[5, TL], [6, TL], [7, TL], [8, TL], [3, TL], [4, TL], [2, TL], [25, TL],
          [1, 0xc1], [2, 0xc1], [1, 0xc4], [1, 0xc3], [1, 0xc5], [1, 0xc6], [1, 0xcb], [33, TL]];
      } else if (bus === 2) {          // Producer: director, audio, each talent IFB (talk + listen).
        plan = [[1, TL], [4, TL], ...range(25, 33).map(target => [target, TL] as [number, number]), [1, 0xc1], [1, 0xc5], [34, TL]];
      } else if (bus === 3) {
        plan = [[1, TL], [4, TL], [26, TL], [1, 0xc1], [1, 0xc5], [34, TL]];
      } else if (bus >= 5 && bus <= 12) { // Cameras talk to the director and the TD.
        plan = [[1, TL], [3, TL], [1, 0xc5]];
      } else {
        plan = [[1, TL], [2, TL], [bus + 24 <= 48 ? bus + 24 : 33, TL]];
      }
      const slots = KEY_LABELS[configuration.term[bus]].map((label, slot) => (label ? slot : -1)).filter(slot => slot >= 0);
      const extra: [number, number][] = [...range(13, 25).filter(target => target !== bus).map(target => [target, TL] as [number, number]),
        ...range(26, 33).map(target => [target, TL] as [number, number])];
      const all = [...plan, ...extra];
      for (let entry = 0; entry < Math.min(slots.length, all.length); entry++) keys[slots[entry]] = [all[entry][0], all[entry][1]];
      configuration.keys[bus] = keys;
      configuration.groups[bus] = [5, 6, 7, 8, 9, 10, 2, 3, 4, 0, 0, 0, ...Array(12).fill(0)];
    }
    configuration.call[0] = [5, 6, 7, 8, 9, 10, 11, 12, ...Array(16).fill(0)];
    configuration.call[1] = [33, 34, 35, 36, ...Array(20).fill(0)];
    configuration.cam.splice(0, 8, 5, 6, 7, 8, 9, 10, 11, 12);
    configuration.cam_flags = [0x81, 0, 0, 0, 0, 0, 0, 0];
    configuration.iso.splice(0, 8, 5, 6, 7, 8, 9, 10, 11, 12);
    for (let ifbIndex = 0; ifbIndex < 8; ifbIndex++) {    // IFB n -> bus 25+n, program from remote 41+n.
      configuration.ifb_bus[ifbIndex] = 25 + ifbIndex;
      configuration.ifb_pgm[ifbIndex] = 41 + ifbIndex;
    }
    configuration.ifb_mode = 1;
    configuration.pgm_limit = 48;
    configuration.relay_out[0] = 49;             // Relay 1 follows a talk into UTL01 (for example, a cue light).
    configuration.relay_mask[0] = 'ff'.repeat(30);
    configuration.epc = [
      { in: 33, out: 4, type: 0x40, ext: 0xff, comment: 'R01 to AUD perm' },
      { in: 1, out: 49, type: 0xc4, ext: 1, comment: 'EV01 DIR<>UTL01' },
      { in: 34, out: 1, type: 0x42, ext: 1, comment: 'XT01 R02 to DIR' },
    ];
    configuration.keypad = ['$0..', '$1..', '$2..', ...Array(12).fill('    '), 'IF..', '    ', '    '];
    configuration.phantom.splice(0, 4, 'CAMS', 'PROD', '    ', '    ');
    configurations.push(configuration);
  }
  // Cross-production extended keys: each director can talk to the director of the next production and to a
  // shared master control (last production, panel 1).
  const extendedKeys: Record<number, ExtensionKey[]> = {};
  const facilityCount = profile.facilities, last = facilityCount - 1;
  for (let facility = 0; facility < facilityCount; facility++) {
    const director = profile.globalPortId(facility, 1)!;
    const nextDirector = profile.globalPortId((facility + 1) % facilityCount, 1)!;
    const masterControlPort = profile.globalPortId(last, 1)!;
    extendedKeys[director] = [{ label: `P${pad2(((facility + 1) % facilityCount) + 1)}`, targets: [nextDirector], talk: true, listen: true },
      { label: 'MCR', targets: [masterControlPort], talk: true, listen: true }];
  }
  // Matrix panel models: each producer gets a 32-key M7832. The master control gets a 64-key M7864.
  const models: Record<number, string> = {};
  for (let facility = 0; facility < facilityCount; facility++) {
    const producer = profile.globalPortId(facility, 2)!;
    models[producer] = 'M7832';
    extendedKeys[producer] = range(1, 17).map(step => ({ label: `D${pad2(((facility + step) % facilityCount) + 1)}`,
      targets: [profile.globalPortId((facility + step) % facilityCount, 1)!], talk: true, listen: true }));
  }
  models[profile.globalPortId(0, 2)!] = 'M2026P';   // PROD01 producer: the MicroCOM 2026 producer panel.
  models[profile.globalPortId(0, 4)!] = 'M2026';    // PROD01 audio: the MicroCOM 2026 station.
  const masterControlPort = profile.globalPortId(last, 1)!;
  models[masterControlPort] = 'M7864';
  extendedKeys[masterControlPort] = range(0, facilityCount - 1).map(facility => ({ label: `D${pad2(facility + 1)}`, targets: [profile.globalPortId(facility, 1)!], talk: true, listen: true }));
  extendedKeys[masterControlPort].push({ label: 'ALL', targets: range(0, facilityCount - 1).map(facility => profile.globalPortId(facility, 1)!), talk: true, listen: false });
  return [configurations, extendedKeys, models];
}

/** Gives the numbers a … b-1. */
function range(low: number, end: number): number[] {
  return Array.from({ length: Math.max(0, end - low) }, (_, index) => low + index);
}

// ---- The venues' matrix (profile.venues; the same as build_venues in rust/src/demo.rs) ---------------------
/**
 * Gives the programming of the venues' matrix. Production n is venue n:
 * - Ports 1-24 are its panels and 25-32 its talent. The venue's intercom show names and keys them.
 * - 33 the sub microphone and 34 the auxiliary input are its two default inputs (routed nowhere).
 * - The spares after the last venue have names but no keys.
 * - Nothing carries audio by itself (no EPC (Electronic Pegboard, the MicroCOM event and crosspoint list) routes, IFB program or relays).
 * - Panel 1 of MASTER CONTROL is a 64-key M7864. Its extended keys reach the venue that it controls.
 * Why (user, 2026-12-12): "no audio should be routed to any venue at this time".
 */
export function buildVenues(profile: Profile): [FacilityConfiguration[], Record<number, ExtensionKey[]>, Record<number, string>] {
  const types: Record<number, string> = { 1: '6', 2: '4', 3: '2', 4: '8', 13: '3', 14: '9', 15: '7', 16: '5' };
  const configurations: FacilityConfiguration[] = [];
  for (let facility = 0; facility < profile.facilities; facility++) {
    const venue = VENUES[facility];
    const configuration = new FacilityConfiguration();
    configuration.size = Math.min(profile.mcomSize, 96);
    const busOf = new Map<string, number>();
    for (const port of profile.portList.slice(facility * profile.slice, (facility + 1) * profile.slice)) {
      const bus = port.local;
      let mnemonic: string, description: string;
      if (venue && bus <= 32) { const [panelMnemonic, role] = venue.ports[bus - 1]; mnemonic = panelMnemonic; description = `${venue.name} ${role || panelMnemonic}`; }
      else if (venue && bus === SUB_MICROPHONE) { mnemonic = 'SUBM'; description = `${venue.name} SUB MIC`; }
      else if (venue && bus === AUXILIARY) { mnemonic = 'AUX'; description = `${venue.name} AUX`; }
      else if (venue && CREW[bus - CREW_PORT]) { const [crewMnemonic, title] = CREW[bus - CREW_PORT]; mnemonic = crewMnemonic; description = `${venue.name} ${title}`; }
      else {
        if (port.kind === 'panel') mnemonic = `P${pad3(bus)}`;
        else if (port.kind === 'ifb') mnemonic = `IF${pad2(bus - 24)}`;
        else if (port.kind === 'remote') mnemonic = `R${pad2(bus - 32)}`;
        else if (port.kind === 'util') mnemonic = `U${pad2(bus - 48)}`;
        else mnemonic = `$${pad3(bus)}`;
        description = `${venue ? venue.name : `SPARE ${facility + 1}`} ${port.kind}`;
      }
      if (!busOf.has(mnemonic.trim())) busOf.set(mnemonic.trim(), bus);
      configuration.mnemonic[bus] = padMnemonic(mnemonic);
      configuration.attr[bus] = TL | (port.kind === 'ifb' ? 0x02 : 0);
      configuration.desc[bus] = description;
      configuration.term[bus] = '0';
    }
    if (!venue) { configurations.push(configuration); continue; }
    for (let bus = 1; bus <= 24; bus++) {
      const terminalType = types[bus] ?? '1';
      configuration.term[bus] = terminalType;
      // Of the crew, a panel reaches the control room's front row only: those keys come first.
      const frontRow = FRONT_ROW.map(position => CREW_PORT + position);
      const targets = [...frontRow, ...(venue.keys[venue.ports[bus - 1][0]] ?? []).map(mnemonic => busOf.get(mnemonic)).filter((target): target is number => target !== undefined && !frontRow.includes(target))];
      configuration.groups[bus] = [...frontRow, ...Array(24 - frontRow.length).fill(0)];
      const slots = KEY_LABELS[terminalType].map((label, slot) => (label ? slot : -1)).filter(slot => slot >= 0);
      const keys = Array.from({ length: 40 }, () => [0, 0]);
      for (let entry = 0; entry < Math.min(slots.length, targets.length); entry++) keys[slots[entry]] = [targets[entry], TL];
      configuration.keys[bus] = keys;
    }
    const cams = range(1, 25).filter(bus => venue.ports[bus - 1][0].startsWith('CAM')).slice(0, 8);
    cams.forEach((bus, position) => { configuration.cam[position] = bus; configuration.iso[position] = bus; });
    for (let ifbIndex = 0; ifbIndex < 8; ifbIndex++) configuration.ifb_bus[ifbIndex] = 25 + ifbIndex; // IFB n -> the bus of its talent. No program feed (no audio routed).
    configuration.ifb_mode = 1;
    configuration.pgm_limit = 48;
    configuration.keypad = ['$0..', '$1..', '$2..', ...Array(12).fill('    '), 'IF..', '    ', '    '];
    configurations.push(configuration);
  }
  const extendedKeys: Record<number, ExtensionKey[]> = {};
  const models: Record<number, string> = {};
  const masterControlProduction = masterControl();
  if (masterControlProduction !== null && masterControlProduction < profile.facilities) {
    const masterControlPort = profile.globalPortId(masterControlProduction, 1)!;
    models[masterControlPort] = 'M7864';
    extendedKeys[masterControlPort] = masterControlKeys(profile, configurations, 0);
  }
  return [configurations, extendedKeys, models];
}

/** Gives the extended keys of MASTER CONTROL onto production `facility`: one key for each port 1-32, named by mnemonic.
 * Why: MASTER CONTROL picks a venue, and the engine gives it these keys. */
export function masterControlKeys(profile: Profile, configurations: FacilityConfiguration[], facility: number): ExtensionKey[] {
  return range(1, 33).map(bus => {
    const mnemonic = (configurations[facility]?.mnemonic[bus] ?? '').trim();
    return { label: mnemonic || `P${pad2(bus)}`, targets: [profile.globalPortId(facility, bus)!], talk: true, listen: true };
  });
}

/**
 * Names the crew ports of every venue from a list of [mnemonic, title] (null: the built-in crew). A port past the end of
 * the list is a spare again. Gives the productions that changed. Why: the CREW EDITOR of the XTM (Ward-Beck XTM
 * console) sends its rows to the engine of the page.
 */
export function nameCrew(profile: Profile, facilities: FacilityConfiguration[], crew: [string, string][] | null): number[] {
  const changed: number[] = [];
  for (let facility = 0; facility < profile.facilities; facility++) {
    const venue = VENUES[facility], configuration = facilities[facility];
    if (!venue || !configuration) continue;
    let touched = false;
    for (const port of profile.portList.slice(facility * profile.slice + CREW_PORT - 1, (facility + 1) * profile.slice)) {
      const [crewMnemonic, title] = (crew ?? CREW)[port.local - CREW_PORT] ?? ['', ''];
      const mnemonic = padMnemonic(title ? crewMnemonic || '----' : port.kind === 'remote' ? `R${pad2(port.local - 32)}` : port.kind === 'util' ? `U${pad2(port.local - 48)}` : `$${pad3(port.local)}`);
      const description = `${venue.name} ${title || port.kind}`;
      if (configuration.mnemonic[port.local] === mnemonic && configuration.desc[port.local] === description) continue;
      configuration.mnemonic[port.local] = mnemonic;
      configuration.desc[port.local] = description;
      touched = true;
    }
    if (touched) changed.push(facility);
  }
  return changed;
}
