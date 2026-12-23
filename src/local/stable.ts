/**
 * The saved state keyed by venue, not by production number (the same as rust/src/stable.rs).
 *
 * - A production has the key of its venue, "<rack>.<key>" (data/venues.json). A spare production has "spare.<n>"
 *   (n = 1-based production number, as its name SPARE n).
 * - A port has "<production key>/<local port>".
 * - `keyed` changes `facilities` (a list) and `facMeta` to production keys, and `extKeys`, `panelModels`, `talent`
 *   and `meta` to port keys. `listed` changes them back for a given venue list.
 *
 * Why (Microcom-Simulator#2): a new placement in the middle of the venues moved every later production, and a patch
 * keyed by production number then went to the wrong venue. Why a separate file: the keys are one job. `host.ts` uses it.
 *
 * Limit: values that hold a port or production number (extended key targets, facMeta `controls`) keep their numbers.
 */
import { VENUES } from './venues';

/** The `layout` of the saved state when the patch is keyed by venue. Why: an older one without it is keyed by number. */
export const LAYOUT = 'venue';
/** The state fields keyed by global port. Why: a port belongs to a production, so its key follows the venue. */
const BY_PORT = ['extKeys', 'panelModels', 'talent', 'meta'];
/** A JSON (JavaScript Object Notation) object. */
type JsonObject = Record<string, unknown>;
/** Gives true for a plain object. Why: only objects are renamed. */
const isPlainObject = (value: unknown): value is JsonObject => !!value && typeof value === 'object' && !Array.isArray(value);

/** Gives the key of each of `count` productions: the venue key, then "spare.<n>". Why: `keyed` and `listed` use one list. */
export function productionKeys(count: number, venues: string[]): string[] {
  return Array.from({ length: count }, (_, index) => venues[index] ?? `spare.${index + 1}`);
}

/** Gives the venue keys ("<rack>.<key>") of data/venues.json, in production order. Why: the host keys its state with them. */
export const venueKeys = (): string[] => VENUES.map(value => `${value.rack}.${value.key}`);

/** Renames the keys of the object at `field` with `renameKey`; a key that `renameKey` drops is left out. Why: one loop for all fields. */
function rename(state: JsonObject, field: string, renameKey: (key: string) => string | undefined) {
  const object = state[field];
  if (!isPlainObject(object)) return;
  state[field] = Object.fromEntries(Object.entries(object).flatMap(([key, value]) => { const renamed = renameKey(key); return renamed === undefined ? [] : [[renamed, value]]; }));
}

/** Gives the state keyed by venue. Why: `host.ts` saves the patch of this form. */
export function keyed(state: JsonObject, venues: string[], slice: number): JsonObject {
  const result: JsonObject = { ...state };
  const facilities = result.facilities;
  const keys = productionKeys(Array.isArray(facilities) ? facilities.length : 0, venues);
  if (Array.isArray(facilities)) result.facilities = Object.fromEntries(facilities.map((facility, index) => [keys[index], facility]));
  rename(result, 'facMeta', key => (/^\d+$/.test(key) ? keys[Number(key)] : undefined));
  for (const field of BY_PORT) {
    rename(result, field, key => {
      const globalPortId = /^\d+$/.test(key) ? Number(key) : 0;
      const productionKey = globalPortId >= 1 ? keys[Math.floor((globalPortId - 1) / slice)] : undefined;
      return productionKey === undefined ? undefined : `${productionKey}/${((globalPortId - 1) % slice) + 1}`;
    });
  }
  return result;
}

/**
 * Gives the state with `count` productions for the venue list `venues` again. A key with no production here is left out.
 * Why: it undoes `keyed` after the patch is applied, also when the venue list changed in between.
 */
export function listed(state: JsonObject, venues: string[], slice: number, count: number): JsonObject {
  const result: JsonObject = { ...state };
  const keys = productionKeys(count, venues);
  const indexOfKey = new Map(keys.map((key, index) => [key, index]));
  const facilities = result.facilities;
  if (isPlainObject(facilities)) result.facilities = keys.map(key => facilities[key] ?? null);
  rename(result, 'facMeta', key => { const productionIndex = indexOfKey.get(key); return productionIndex === undefined ? undefined : String(productionIndex); });
  for (const field of BY_PORT) {
    rename(result, field, key => {
      const at = key.lastIndexOf('/');
      const index = at > 0 ? indexOfKey.get(key.slice(0, at)) : undefined;
      const local = Number(key.slice(at + 1));
      return index === undefined || !Number.isInteger(local) || local < 1 || local > slice ? undefined : String(index * slice + local);
    });
  }
  return result;
}
