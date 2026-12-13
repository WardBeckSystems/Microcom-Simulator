/**
 * The MicroCOM 2026 demo: people and places for each port and each production.
 *
 * - Each production gets a show name, a city, a building and a map position.
 * - Each port gets a person, a role, an emoji and a place (room, row, seat).
 * - In the venues' matrix, only the ports of a venue get people: its panels, talent, SUB MIC and AUX.
 *
 * Why a separate file: the people and places are one job, apart from the matrix programming (`demo.ts`).
 * `host.ts` calls `buildMeta` through `demo.buildMeta`. The Rust copy is rust/src/people.rs.
 */
import type { FacilityConfig } from './config';
import type { Profile } from './profile';
import { AUX, INPUT_SOURCE, SUB_MIC, VENUES, masterControl } from './venues';

/** The demo sites: [city, building, latitude, longitude]. Why: each group of 4 productions gets one site. */
const SITES: [string, string, number, number][] = [
  ['Toronto', 'Broadcast Centre', 43.6426, -79.3871], ['Vancouver', 'Pacific Studios', 49.2827, -123.1207],
  ['Montreal', 'Maison Radio', 45.5163, -73.5536], ['New York', 'West 57th Studios', 40.7655, -73.9800],
  ['London', 'White City', 51.5094, -0.2264], ['Sydney', 'Harbour Studios', -33.8688, 151.2093],
  ['Tokyo', 'Shibuya Broadcast', 35.6580, 139.7016], ['Calgary', 'Foothills Centre', 51.0447, -114.0719]];
/** The demo show names. Why: each classic production gets a show name. */
const SHOWS = ['Hockey Night', 'Morning Live', 'Evening News', 'Studio 4 Talk', 'The Big Game', 'Market Watch',
  'Late Show', 'Weather Centre', 'Drive Home', 'Kids Club', 'Election Desk', 'Cooking Live',
  'Concert Hall', 'Sports Desk', 'Breakfast Show', 'Arts Hour', 'Global Report', 'Soccer Sunday',
  'Tech Today', 'Quiz Night', 'Nature Live', 'Courtside', 'Health Matters', 'Racing Live',
  'Comedy Hour', 'World Cup', 'News at Noon', 'Music Awards', 'Travel Show', 'Science Now',
  'Gala Night', 'Master Control'];
/** The first names of the demo people. */
const FIRST = ['Ava', 'Ben', 'Chloe', 'Dev', 'Elena', 'Femi', 'Grace', 'Hiro', 'Isla', 'Jamal', 'Kira', 'Liam',
  'Maya', 'Noah', 'Olu', 'Priya', 'Quinn', 'Rosa', 'Sam', 'Tara', 'Uma', 'Victor', 'Wen', 'Yara', 'Zane'];
/** The last names of the demo people. */
const LAST = ['Adams', 'Brooks', 'Chen', 'Dubois', 'Evans', 'Fischer', 'Gupta', 'Haddad', 'Ito', 'Jensen', 'Kowalski',
  'Lopez', 'Moreau', 'Nakamura', 'Okafor', 'Patel', 'Quinn', 'Rossi', 'Singh', 'Tremblay', 'Ueda', 'Vargas',
  'Walsh', 'Xu', 'Young', 'Zimmer'];
/** Panel mnemonic -> [role, emoji]. Why: the people get their roles from it. */
const ROLE: Record<string, [string, string]> = {
  DIR: ['Director', '🎬'], PRD: ['Producer', '📋'], TD: ['Technical Director', '🎛️'],
  AUD: ['Audio', '🎚️'], FM1: ['Floor Manager', '🧭'], FM2: ['Floor Manager 2', '🧭'],
  GFX: ['Graphics', '🖼️'], VTR: ['Replay', '⏪'], LD: ['Lighting', '💡'], EVS: ['Slo-mo', '🐢'],
  SHD: ['Shader', '🎨'], TX: ['Transmission', '📡'], ENG: ['Engineer', '🔧'], RF: ['RF', '📶'],
  CAP: ['Captions', '💬'], STG: ['Stage', '🎭'] };

/** The JSON object of one person or one place. */
export type Meta = Record<string, unknown>;

/** Gives the people of each port and the places of each production.
 * Why: the MicroCOM 2026 panels and the map show who is on each port and where. `host.ts` calls it at start. */
export function buildMeta(profile: Profile, facs: FacilityConfig[]): [Record<number, Meta>, Record<number, Meta>] {
  const meta: Record<number, Meta> = {}, facMeta: Record<number, Meta> = {};
  let n = 0;
  const camNo = (mn: string) => (mn.slice(3) ? parseInt(mn.slice(3), 10) : 0);
  for (let f = 0; f < profile.facilities; f++) {
    const [city, building, lat, lon] = SITES[Math.floor(f / 4) % SITES.length];
    facMeta[f] = { name: SHOWS[f % SHOWS.length], site: city, building, lat, lon };
    const floor = (f % 4) + 1;
    for (const p of profile.portList.slice(f * profile.slice, (f + 1) * profile.slice)) {
      const b = p.local;
      const mn = (facs[f].mnemonic[b] ?? '').trim();
      let person = `${FIRST[n % FIRST.length]} ${LAST[(n * 7) % LAST.length]}`;
      n += 1;
      let loc: Meta = { site: city, building, floor, lat, lon };
      let role: string, emoji: string;
      if (p.kind === 'panel') {
        [role, emoji] = ROLE[mn] ?? (mn.startsWith('CAM') ? ['Camera ' + mn.slice(3), '🎥'] : ['Crew', '🎧']);
        if (mn.startsWith('CAM')) {
          loc = { ...loc, room: `Studio ${f + 1}`, row: 1, seat: camNo(mn), x: 2 + 3 * camNo(mn), y: 8 };
        } else {
          const i = b <= 4 ? b - 1 : b - 9;
          loc = { ...loc, room: `Control Room ${f + 1}`, row: Math.floor(i / 4) + 1, seat: (i % 4) + 1,
            x: 1.5 + 1.6 * (i % 4), y: 2 + 2 * Math.floor(i / 4) };
        }
      } else if (p.kind === 'ifb') {
        [role, emoji] = [`Talent ${b - 24}`, '🎤'];
        loc = { ...loc, room: `Studio ${f + 1}`, row: 2, seat: b - 24, x: 2 + 2.5 * (b - 24), y: 4 };
      } else if (p.kind === 'remote') {
        [role, emoji] = [`Remote ${b - 32}`, '🛰️'];
        person = `${['Arena', 'Stadium', 'Field', 'Bureau'][b % 4]} ${b - 32}`;
        loc = { site: 'Remote', lat: lat + 0.05 * ((b % 5) - 2), lon: lon + 0.07 * ((b % 3) - 1) };
      } else {
        [role, emoji] = [`Utility ${b - 48}`, '🔌'];
        person = `Utility ${b - 48}`;
        loc = { ...loc, room: 'Equipment Room', row: 1, seat: b - 48 };
      }
      meta[p.gid] = { name: person, role, emoji, location: loc };
    }
  }
  if (profile.venues) {
    const mc = masterControl();
    for (let f = 0; f < profile.facilities; f++) {
      const v = VENUES[f];
      facMeta[f] = v ? { ...facMeta[f], name: v.name, venue: v.key, rack: v.rack } : { ...facMeta[f], name: `SPARE ${f + 1}` };
      if (f === mc) facMeta[f].controls = 0;
      if (!v) continue;
      for (let b = 1; b <= Math.max(SUB_MIC, AUX); b++) {
        const g = profile.gid(f, b);
        if (g === null || !meta[g]) continue;
        const role = b <= 32 ? v.ports[b - 1][1] : b === SUB_MIC ? 'Sub Mic' : 'Aux';
        if (role) meta[g].role = role;
        if (b > 32) {
          meta[g].name = `${v.name} ${role.toUpperCase()}`;
          meta[g].source = INPUT_SOURCE;
          meta[g].emoji = b === SUB_MIC ? '\u{1f50a}' : '\u{1f50c}';
        }
      }
    }
    // Keep people and places only where a venue has them: its panels, talent, SUB MIC and AUX.
    const kept: Record<number, Meta> = {};
    for (const [g, m] of Object.entries(meta)) {
      const p = profile.port(Number(g));
      if (p.facility < VENUES.length && p.local <= AUX) kept[Number(g)] = m;
    }
    return [kept, facMeta];
  }
  return [meta, facMeta];
}
