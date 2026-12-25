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

/** The first port of the crew: the positions of the control, replay and acquisitions rooms, one port each. */
export const CREW_PORT = 35;
/** The crew of each production: [mnemonic, title], in port order. The same as rust/src/venues.rs and XTM src/core/crew.ts. */
export const CREW: [string, string][] = [
  ['CDIR', 'DIRECTOR'], ['SWIT', 'SWITCHER'], ['CGFX', 'GRAPHICS'], ['SHAD', 'CAMERA SHADING'], ['CPRD', 'PRODUCER'], ['MGFX', 'GRAPHICS'],
  ['SPRD', 'PRODUCER'], ['EXEC', 'EXECUTIVE'], ['SDIR', 'DIRECTOR'], ['RPL1', 'REPLAY OPERATOR 1'], ['RPL2', 'REPLAY OPERATOR 2'],
  ['RPL3', 'REPLAY OPERATOR 3'], ['RPL4', 'REPLAY OPERATOR 4'], ['PLY1', 'PLAYOUT 1'], ['PLY2', 'PLAYOUT 2'], ['PLY3', 'PLAYOUT 3'],
  ['PLY4', 'PLAYOUT 4'], ['RPRD', 'PRODUCER'], ['RDIR', 'DIRECTOR'], ['ING1', 'INGEST 1'], ['ING2', 'INGEST 2'], ['ING3', 'INGEST 3'],
  ['ING4', 'INGEST 4'], ['FED1', 'REMOTE FEED 1'], ['FED2', 'REMOTE FEED 2'], ['SAT1', 'SATELLITE FEED 1'], ['SAT2', 'SATELLITE FEED 2'],
  ['APRD', 'PRODUCER'], ['AENG', 'ENGINEER'],
];
/** The control room's front row, as places in CREW: the only crew that panels and turrets have keys for. */
export const FRONT_ROW = [0, 1, 2, 3];
