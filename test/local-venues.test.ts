/**
 * Tests the matrix of the venues (src/local/venues.ts, buildVenues in demo.ts; rust/src/host.rs tests the same): 150
 * productions, production n is venue n, SUB MIC and AUX in each are routed nowhere, MASTER CONTROL picks its venue,
 * and only changes are saved, keyed by venue.
 *
 * Why a separate file: the venues profile is not the classic profile of the other tests.
 */
import { describe, expect, it } from 'vitest';
import { Access } from '../src/local/access';
import { BASE, Host } from '../src/local/host';
import { Profile } from '../src/local/profile';
import { VENUES, masterControl } from '../src/local/venues';

/**
 * Makes a host with the venues profile, a saved state and a list that gets each save. Why: each test starts with a
 * new engine.
 */
const make = async (state: unknown = null, saves: unknown[] = []) => {
  const profile = new Profile();
  return new Host(await Access.create(new Uint8Array(32).fill(1), profile.ports), profile, { save: s => { saves.push(s); } }, state, false);
};

describe('the venues matrix', () => {
  it('is 150 productions, each a venue, named and keyed from its intercom show', async () => {
    const h = await make();
    const e = h.engine;
    expect(e.profile.ports).toBe(9600);
    expect(e.facilities.length).toBe(150);
    expect(VENUES.length).toBeGreaterThan(100);
    expect(e.facilityMetadata[0].name).toBe(VENUES[0].name);
    expect(e.facilities[0].mnemonic[1].trim()).toBe(VENUES[0].ports[0][0]);
    expect(e.facilityMetadata[149].name).toBe('SPARE 150');
    for (let f = 0; f < VENUES.length; f++) {
      expect(e.facilities[f].mnemonic[33].trim()).toBe('SUBM');
      expect(e.facilities[f].mnemonic[34].trim()).toBe('AUX');
      expect(e.meta[f * 64 + 33].source).toBe('SWEEP DN');
    }
    expect(e.snapshot().routes).toEqual([]);
    expect(h.saved()).toEqual({ base: BASE, layout: 'venue', patch: {} });
  });

  it('lets MASTER CONTROL pick the venue it controls, and saves only that', async () => {
    const saves: unknown[] = [];
    const h = await make(null, saves);
    const mc = masterControl()!;
    const mcr = mc * 64 + 1;
    expect(h.engine.extendedKeys[mcr][0].targets).toEqual([1]);
    expect(h.handle({ admin: true, globalPortId: null }, { t: 'mcrvenue', facility: 3 })).toBeNull();
    expect(h.engine.extendedKeys[mcr][0].targets).toEqual([3 * 64 + 1]);
    expect(h.engine.facilityMetadata[mc].controls).toBe(3);
    const saved = h.saved();
    expect(JSON.stringify(saved).length).toBeLessThan(4000);
    const again = await make(saved);
    expect(again.engine.extendedKeys[mcr][0].targets).toEqual([3 * 64 + 1]);
    expect(again.engine.facilityMetadata[mc].controls).toBe(3);
  });

  it('saves keyed by venue, and saves an older patch keyed by number again keyed by venue', async () => {
    const h = await make();
    h.handle({ admin: true, globalPortId: null }, { t: 'meta', gid: 7, meta: { name: 'Pat Q' } });
    const k = `${VENUES[0].rack}.${VENUES[0].key}/7`;
    expect((h.saved().patch as { meta: Record<string, { name: string }> }).meta[k].name).toBe('Pat Q');
    const saves: unknown[] = [];
    const old = await make({ base: BASE, patch: { meta: { 7: { who: 'old' } } } }, saves);
    expect(old.engine.meta[7].who).toBe('old');
    const last = saves.at(-1) as { layout: string; patch: { meta: Record<string, { who: string }> } };
    expect(last.layout).toBe('venue');
    expect(last.patch.meta[k].who).toBe('old');
  });
});
