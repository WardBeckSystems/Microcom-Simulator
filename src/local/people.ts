/**
 * The MicroCOM 2026 demo: people and places for each port and each production.
 *
 * - Each production gets a show name, a city, a building and a map position.
 * - Each port gets a person, a role, an emoji and a place (room, row, seat).
 * - In the venues' matrix, only the ports of a venue get people: its panels, talent, the sub microphone and the auxiliary input.
 *
 * Why a separate file: the people and places are one job, apart from the matrix programming (`demo.ts`).
 * `host.ts` calls `buildMeta` through `demo.buildMeta`. The Rust copy is rust/src/people.rs.
 */
import type { FacilityConfiguration } from './config';
import type { Profile } from './profile';
import { AUXILIARY, INPUT_SOURCE, SUB_MICROPHONE, VENUES, masterControl } from './venues';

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

/** The JSON (JavaScript Object Notation) object of one person or one place. */
export type Meta = Record<string, unknown>;

/** Gives the people of each port and the places of each production.
 * Why: the MicroCOM 2026 panels and the map show who is on each port and where. `host.ts` calls it at start. */
export function buildMeta(profile: Profile, configurations: FacilityConfiguration[]): [Record<number, Meta>, Record<number, Meta>] {
  const meta: Record<number, Meta> = {}, facilityMetadata: Record<number, Meta> = {};
  let personNumber = 0;
  const camNo = (mnemonic: string) => (mnemonic.slice(3) ? parseInt(mnemonic.slice(3), 10) : 0);
  for (let facility = 0; facility < profile.facilities; facility++) {
    const [city, building, lat, lon] = SITES[Math.floor(facility / 4) % SITES.length];
    facilityMetadata[facility] = { name: SHOWS[facility % SHOWS.length], site: city, building, lat, lon };
    const floor = (facility % 4) + 1;
    for (const port of profile.portList.slice(facility * profile.slice, (facility + 1) * profile.slice)) {
      const bus = port.local;
      const mnemonic = (configurations[facility].mnemonic[bus] ?? '').trim();
      let person = `${FIRST[personNumber % FIRST.length]} ${LAST[(personNumber * 7) % LAST.length]}`;
      personNumber += 1;
      let place: Meta = { site: city, building, floor, lat, lon };
      let role: string, emoji: string;
      if (port.kind === 'panel') {
        [role, emoji] = ROLE[mnemonic] ?? (mnemonic.startsWith('CAM') ? ['Camera ' + mnemonic.slice(3), '🎥'] : ['Crew', '🎧']);
        if (mnemonic.startsWith('CAM')) {
          place = { ...place, room: `Studio ${facility + 1}`, row: 1, seat: camNo(mnemonic), x: 2 + 3 * camNo(mnemonic), y: 8 };
        } else {
          const index = bus <= 4 ? bus - 1 : bus - 9;
          place = { ...place, room: `Control Room ${facility + 1}`, row: Math.floor(index / 4) + 1, seat: (index % 4) + 1,
            x: 1.5 + 1.6 * (index % 4), y: 2 + 2 * Math.floor(index / 4) };
        }
      } else if (port.kind === 'ifb') {
        [role, emoji] = [`Talent ${bus - 24}`, '🎤'];
        place = { ...place, room: `Studio ${facility + 1}`, row: 2, seat: bus - 24, x: 2 + 2.5 * (bus - 24), y: 4 };
      } else if (port.kind === 'remote') {
        [role, emoji] = [`Remote ${bus - 32}`, '🛰️'];
        person = `${['Arena', 'Stadium', 'Field', 'Bureau'][bus % 4]} ${bus - 32}`;
        place = { site: 'Remote', lat: lat + 0.05 * ((bus % 5) - 2), lon: lon + 0.07 * ((bus % 3) - 1) };
      } else {
        [role, emoji] = [`Utility ${bus - 48}`, '🔌'];
        person = `Utility ${bus - 48}`;
        place = { ...place, room: 'Equipment Room', row: 1, seat: bus - 48 };
      }
      meta[port.globalPortId] = { name: person, role, emoji, location: place };
    }
  }
  if (profile.venues) {
    const masterControlProduction = masterControl();
    for (let facility = 0; facility < profile.facilities; facility++) {
      const venue = VENUES[facility];
      facilityMetadata[facility] = venue ? { ...facilityMetadata[facility], name: venue.name, venue: venue.key, rack: venue.rack } : { ...facilityMetadata[facility], name: `SPARE ${facility + 1}` };
      if (facility === masterControlProduction) facilityMetadata[facility].controls = 0;
      if (!venue) continue;
      for (let bus = 1; bus <= Math.max(SUB_MICROPHONE, AUXILIARY); bus++) {
        const globalPortId = profile.globalPortId(facility, bus);
        if (globalPortId === null || !meta[globalPortId]) continue;
        const role = bus <= 32 ? venue.ports[bus - 1][1] : bus === SUB_MICROPHONE ? 'Sub Mic' : 'Aux';
        if (role) meta[globalPortId].role = role;
        if (bus > 32) {
          meta[globalPortId].name = `${venue.name} ${role.toUpperCase()}`;
          meta[globalPortId].source = INPUT_SOURCE;
          meta[globalPortId].emoji = bus === SUB_MICROPHONE ? '\u{1f50a}' : '\u{1f50c}';
        }
      }
    }
    // Keep people and places only where a venue has them: its panels, talent, the sub microphone and the auxiliary input.
    const kept: Record<number, Meta> = {};
    for (const [globalPortId, person] of Object.entries(meta)) {
      const port = profile.port(Number(globalPortId));
      if (port.facility < VENUES.length && port.local <= AUXILIARY) kept[Number(globalPortId)] = person;
    }
    return [kept, facilityMetadata];
  }
  return [meta, facilityMetadata];
}
