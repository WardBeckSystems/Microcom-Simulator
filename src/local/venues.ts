// The venues the productions are (rust/src/venues.rs; user, 2026-12-12: "all the panels for all the events and the
// turrets always defined in the space … call it a nice 150 places"): data/venues.json (tools/venues.mjs, from the
// placements), production n = venue n, past the last venue the productions are spare.
import DATA from '../../data/venues.json';

export interface Venue { key: string; name: string; rack: string; ports: [string, string][]; keys: Record<string, string[]> }

export const VENUES = DATA as unknown as Venue[];
/** every venue's two default inputs, routed nowhere, their source the Bit Spitter's descending sweep */
export const SUB_MIC = 33;
export const AUX = 34;
export const INPUT_SOURCE = 'SWEEP DN';
/** the venue whose panel 1 is MASTER CONTROL: it picks the venue it controls */
export const MASTER_CONTROL = 'mastercontrol';

export function masterControl(): number | null {
  const i = VENUES.findIndex(v => v.key === MASTER_CONTROL);
  return i < 0 ? null : i;
}
