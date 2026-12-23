/**
 * The patch of the changes that the operator made, and only those changes (the same as rust/src/difference.rs).
 *
 * - It is a JSON (JavaScript Object Notation) merge patch against the venues' programming.
 * - An object or null that goes in whole is {"$": value}.
 * - A key that is not there any more is null.
 * - The facilities get one patch for each production.
 *
 * Why a separate file: the patch is one job. `host.ts` uses it to load and save the state.
 */
/** A JSON value. */
type JsonValue = unknown;
/** Gives true for a plain object (not null, not a list). */
const isPlainObject = (value: JsonValue): value is Record<string, JsonValue> => !!value && typeof value === 'object' && !Array.isArray(value);
/** Gives true when two values have the same JSON. */
const same = (first: JsonValue, second: JsonValue) => JSON.stringify(first) === JSON.stringify(second);
/** Wraps an object or null as {"$": value}. Why: `apply` must not read a whole value as a patch. */
const whole = (value: JsonValue): JsonValue => (isPlainObject(value) || value === null ? { $: value } : value);

/** Gives the patch that changes `base` into `now`, or undefined when they are equal. Why: `host.ts` saves only the patch. */
export function difference(now: JsonValue, base: JsonValue): JsonValue | undefined {
  if (same(now, base)) return undefined;
  if (!isPlainObject(now) || !isPlainObject(base)) return whole(now);
  const patch: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(now)) {
    if (key in base) { const change = difference(value, base[key]); if (change !== undefined) patch[key] = change; } else patch[key] = whole(value);
  }
  for (const key of Object.keys(base)) if (!(key in now)) patch[key] = null;
  return patch;
}

/** Gives `base` with `patch` applied. Why: `host.ts` applies the saved patch at start. */
export function apply(base: JsonValue, patch: JsonValue): JsonValue {
  if (isPlainObject(patch) && Object.keys(patch).length === 1 && '$' in patch) return patch.$;
  if (!isPlainObject(patch)) return patch;
  const out: Record<string, JsonValue> = isPlainObject(base) ? { ...base } : {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete out[key]; else out[key] = apply(out[key] ?? null, value);
  }
  return out;
}

/** Gives the state with `facilities` as {"<index>": facility}. Why: a change then patches one production only. */
export function facilitiesKeyed(state: Record<string, JsonValue>): Record<string, JsonValue> {
  const facilities = state.facilities;
  return Array.isArray(facilities) ? { ...state, facilities: Object.fromEntries(facilities.map((facility, index) => [String(index), facility])) } : state;
}

/** Gives the state with `facilities` as a list of `count` again. Why: it undoes `facilitiesKeyed`. */
export function facilitiesListed(state: Record<string, JsonValue>, count: number): Record<string, JsonValue> {
  const facilities = state.facilities;
  return isPlainObject(facilities) ? { ...state, facilities: Array.from({ length: count }, (_, index) => facilities[String(index)] ?? null) } : state;
}
