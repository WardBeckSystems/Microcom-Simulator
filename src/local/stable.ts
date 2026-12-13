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
/** A JSON object. */
type Obj = Record<string, unknown>;
/** Gives true for a plain object. Why: only objects are renamed. */
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

/** Gives the key of each of `n` productions: the venue key, then "spare.<n>". Why: `keyed` and `listed` use one list. */
export function productionKeys(n: number, venues: string[]): string[] {
  return Array.from({ length: n }, (_, i) => venues[i] ?? `spare.${i + 1}`);
}

/** Gives the venue keys ("<rack>.<key>") of data/venues.json, in production order. Why: the host keys its state with them. */
export const venueKeys = (): string[] => VENUES.map(v => `${v.rack}.${v.key}`);

/** Renames the keys of the object at `field` with `f`; a key that `f` drops is left out. Why: one loop for all fields. */
function rename(s: Obj, field: string, f: (k: string) => string | undefined) {
  const o = s[field];
  if (!isObj(o)) return;
  s[field] = Object.fromEntries(Object.entries(o).flatMap(([k, v]) => { const n = f(k); return n === undefined ? [] : [[n, v]]; }));
}

/** Gives the state keyed by venue. Why: `host.ts` saves the patch of this form. */
export function keyed(state: Obj, venues: string[], slice: number): Obj {
  const s: Obj = { ...state };
  const fs = s.facilities;
  const keys = productionKeys(Array.isArray(fs) ? fs.length : 0, venues);
  if (Array.isArray(fs)) s.facilities = Object.fromEntries(fs.map((f, i) => [keys[i], f]));
  rename(s, 'facMeta', k => (/^\d+$/.test(k) ? keys[Number(k)] : undefined));
  for (const field of BY_PORT) {
    rename(s, field, k => {
      const g = /^\d+$/.test(k) ? Number(k) : 0;
      const p = g >= 1 ? keys[Math.floor((g - 1) / slice)] : undefined;
      return p === undefined ? undefined : `${p}/${((g - 1) % slice) + 1}`;
    });
  }
  return s;
}

/**
 * Gives the state with `n` productions for the venue list `venues` again. A key with no production here is left out.
 * Why: it undoes `keyed` after the patch is applied, also when the venue list changed in between.
 */
export function listed(state: Obj, venues: string[], slice: number, n: number): Obj {
  const s: Obj = { ...state };
  const keys = productionKeys(n, venues);
  const index = new Map(keys.map((k, i) => [k, i]));
  const fs = s.facilities;
  if (isObj(fs)) s.facilities = keys.map(k => fs[k] ?? null);
  rename(s, 'facMeta', k => { const i = index.get(k); return i === undefined ? undefined : String(i); });
  for (const field of BY_PORT) {
    rename(s, field, k => {
      const at = k.lastIndexOf('/');
      const i = at > 0 ? index.get(k.slice(0, at)) : undefined;
      const local = Number(k.slice(at + 1));
      return i === undefined || !Number.isInteger(local) || local < 1 || local > slice ? undefined : String(i * slice + local);
    });
  }
  return s;
}
