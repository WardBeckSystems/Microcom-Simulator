/**
 * The patch of the changes that the operator made, and only those changes (the same as rust/src/diff.rs).
 *
 * - It is a JSON merge patch against the venues' programming.
 * - An object or null that goes in whole is {"$": value}.
 * - A key that is not there any more is null.
 * - The facilities get one patch for each production.
 *
 * Why a separate file: the patch is one job. `host.ts` uses it to load and save the state.
 */
/** A JSON value. */
type J = unknown;
/** Gives true for a plain object (not null, not a list). */
const isObj = (v: J): v is Record<string, J> => !!v && typeof v === 'object' && !Array.isArray(v);
/** Gives true when two values have the same JSON. */
const same = (a: J, b: J) => JSON.stringify(a) === JSON.stringify(b);
/** Wraps an object or null as {"$": value}. Why: `apply` must not read a whole value as a patch. */
const whole = (v: J): J => (isObj(v) || v === null ? { $: v } : v);

/** Gives the patch that changes `base` into `now`, or undefined when they are equal. Why: `host.ts` saves only the patch. */
export function diff(now: J, base: J): J | undefined {
  if (same(now, base)) return undefined;
  if (!isObj(now) || !isObj(base)) return whole(now);
  const p: Record<string, J> = {};
  for (const [k, v] of Object.entries(now)) {
    if (k in base) { const d = diff(v, base[k]); if (d !== undefined) p[k] = d; } else p[k] = whole(v);
  }
  for (const k of Object.keys(base)) if (!(k in now)) p[k] = null;
  return p;
}

/** Gives `base` with `patch` applied. Why: `host.ts` applies the saved patch at start. */
export function apply(base: J, patch: J): J {
  if (isObj(patch) && Object.keys(patch).length === 1 && '$' in patch) return patch.$;
  if (!isObj(patch)) return patch;
  const out: Record<string, J> = isObj(base) ? { ...base } : {};
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete out[k]; else out[k] = apply(out[k] ?? null, v);
  }
  return out;
}

/** Gives the state with `facilities` as {"<index>": facility}. Why: a change then patches one production only. */
export function facilitiesKeyed(state: Record<string, J>): Record<string, J> {
  const fs = state.facilities;
  return Array.isArray(fs) ? { ...state, facilities: Object.fromEntries(fs.map((f, i) => [String(i), f])) } : state;
}

/** Gives the state with `facilities` as a list of `n` again. Why: it undoes `facilitiesKeyed`. */
export function facilitiesListed(state: Record<string, J>, n: number): Record<string, J> {
  const fs = state.facilities;
  return isObj(fs) ? { ...state, facilities: Array.from({ length: n }, (_, i) => fs[String(i)] ?? null) } : state;
}
