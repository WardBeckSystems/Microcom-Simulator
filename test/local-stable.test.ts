/**
 * Tests the state keyed by venue (src/local/stable.ts; rust/src/stable.rs tests the same): it round-trips, and a new
 * venue at the front keeps each saved change on its own venue.
 *
 * Why (Microcom-Simulator#2): a new placement moved every later production, and a patch keyed by number moved with it.
 */
import { describe, expect, it } from 'vitest';
import { apply, diff } from '../src/local/diff';
import { keyed, listed } from '../src/local/stable';

describe('the state keyed by venue', () => {
  it('round-trips', () => {
    const v = ['sports.a', 'places.b'];
    const st = {
      facilities: [{ x: 1 }, null, { x: 3 }], facMeta: { 0: { name: 'A' }, 2: { name: 'SPARE 3' } },
      meta: { 1: { n: 1 }, 8: { n: 8 } }, talent: { 5: { mic: true } }, extKeys: {}, panelModels: {},
    };
    const k = keyed(st, v, 4) as { facilities: Record<string, unknown>; meta: Record<string, unknown> };
    expect(k.facilities['spare.3']).toEqual({ x: 3 });
    expect(k.meta['places.b/4']).toEqual({ n: 8 });
    expect(listed(k, v, 4, 3)).toEqual(st);
  });

  it('keeps a change on its venue when a new venue comes in at the front', () => {
    const old = ['sports.a', 'places.b'];
    const now = { facilities: [{ x: 0 }, { x: 7 }, null], facMeta: { 1: { name: 'B!' } }, meta: { 5: { who: 'me' } } };
    const baseOld = { facilities: [{ x: 0 }, { x: 0 }, null], facMeta: {}, meta: {} };
    const patch = diff(keyed(now, old, 4), keyed(baseOld, old, 4));
    const neu = ['venue.new', 'sports.a', 'places.b'];
    const baseNew = { facilities: [{ x: 0 }, { x: 0 }, { x: 0 }], facMeta: {}, meta: {} };
    const got = listed(apply(keyed(baseNew, neu, 4), patch) as Record<string, unknown>, neu, 4, 3);
    expect(got.facilities).toEqual([{ x: 0 }, { x: 0 }, { x: 7 }]);
    expect(got.facMeta).toEqual({ 2: { name: 'B!' } });
    expect(got.meta).toEqual({ 9: { who: 'me' } });
  });
});
