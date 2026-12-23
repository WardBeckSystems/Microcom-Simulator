/**
 * The venues of the productions, read from data/venues.json (the same as rust/src/venues.rs).
 *
 * - `tools/venues.mjs` makes data/venues.json from the placements.
 * - Production n is venue n. The productions after the last venue are spare.
 *
 * Why (user, 2026-12-12): "all the panels for all the events and the turrets always defined in the space … call it
 * a nice 150 places". Why a separate file: the venue data is one job. `demo.ts`, `engine.ts` and the COMS face use it.
 */
import DATA from '../../data/venues.json';

/** One venue: key, name, rack, ports 1-32 as [mnemonic, role], and the targets of each panel's keys. */
export interface Venue { key: string; name: string; rack: string; ports: [string, string][]; keys: Record<string, string[]> }

/** All the venues, in production order. Why: production n is venue n. */
export const VENUES = DATA as unknown as Venue[];
/** The sub microphone: the first default input of each venue, routed nowhere. Why: the user asked for a sub microphone in each place. */
export const SUB_MICROPHONE = 33;
/** The auxiliary input: the second default input of each venue, routed nowhere. Why: the user asked for an auxiliary input in each place. */
export const AUXILIARY = 34;
/** The source of the sub microphone and the auxiliary input: the descending sweep of the Bit Spitter. Why: the inputs need a test source. */
export const INPUT_SOURCE = 'SWEEP DN';
/** The key of the venue with MASTER CONTROL on panel 1. Why: MASTER CONTROL picks the venue that it controls. */
export const MASTER_CONTROL = 'mastercontrol';

/** Gives the production (0-based) of MASTER CONTROL, or null. Why: the engine and the COMS face find it. */
export function masterControl(): number | null {
  const index = VENUES.findIndex(venue => venue.key === MASTER_CONTROL);
  return index < 0 ? null : index;
}
