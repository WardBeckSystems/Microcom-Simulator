// What the operator changed, and only that (rust/src/diff.rs, the same): a JSON merge patch against the venues'
// programming; an object or null put in whole is {"$": value}; a key gone is null; facilities patched one by one.
type J = unknown;
const isObj = (v: J): v is Record<string, J> => !!v && typeof v === 'object' && !Array.isArray(v);
const same = (a: J, b: J) => JSON.stringify(a) === JSON.stringify(b);
const whole = (v: J): J => (isObj(v) || v === null ? { $: v } : v);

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

export function apply(base: J, patch: J): J {
  if (isObj(patch) && Object.keys(patch).length === 1 && '$' in patch) return patch.$;
  if (!isObj(patch)) return patch;
  const out: Record<string, J> = isObj(base) ? { ...base } : {};
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete out[k]; else out[k] = apply(out[k] ?? null, v);
  }
  return out;
}

export function facilitiesKeyed(state: Record<string, J>): Record<string, J> {
  const fs = state.facilities;
  return Array.isArray(fs) ? { ...state, facilities: Object.fromEntries(fs.map((f, i) => [String(i), f])) } : state;
}

export function facilitiesListed(state: Record<string, J>, n: number): Record<string, J> {
  const fs = state.facilities;
  return isObj(fs) ? { ...state, facilities: Array.from({ length: n }, (_, i) => fs[String(i)] ?? null) } : state;
}
