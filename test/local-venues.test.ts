/**
 * Tests the matrix of the venues (src/local/venues.ts, buildVenues in demo.ts; rust/src/host.rs tests the same): 150
 * productions, production n is venue n, the sub microphone and the auxiliary input in each are routed nowhere, MASTER CONTROL picks its venue,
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
  return new Host(await Access.create(new Uint8Array(32).fill(1), profile.ports), profile, { save: save => { saves.push(save); } }, state, false);
};

describe('the venues matrix', () => {
  it('is 150 productions, each a venue, named and keyed from its intercom show', async () => {
    const host = await make();
    const engine = host.engine;
    expect(engine.profile.ports).toBe(9600);
    expect(engine.facilities.length).toBe(150);
    expect(VENUES.length).toBeGreaterThan(100);
    expect(engine.facilityMetadata[0].name).toBe(VENUES[0].name);
    expect(engine.facilities[0].mnemonic[1].trim()).toBe(VENUES[0].ports[0][0]);
    expect(engine.facilityMetadata[149].name).toBe('SPARE 150');
    for (let facility = 0; facility < VENUES.length; facility++) {
      expect(engine.facilities[facility].mnemonic[33].trim()).toBe('SUBM');
      expect(engine.facilities[facility].mnemonic[34].trim()).toBe('AUX');
      expect(engine.meta[facility * 64 + 33].source).toBe('SWEEP DN');
    }
    expect(engine.snapshot().routes).toEqual([]);
    expect(host.saved()).toEqual({ base: BASE, layout: 'venue', patch: {} });
  });

  it('lets MASTER CONTROL pick the venue it controls, and saves only that', async () => {
    const saves: unknown[] = [];
    const host = await make(null, saves);
    const mc = masterControl()!;
    const masterControlPort = mc * 64 + 1;
    expect(host.engine.extendedKeys[masterControlPort][0].targets).toEqual([1]);
    expect(host.handle({ admin: true, globalPortId: null }, { t: 'mcrvenue', facility: 3 })).toBeNull();
    expect(host.engine.extendedKeys[masterControlPort][0].targets).toEqual([3 * 64 + 1]);
    expect(host.engine.facilityMetadata[mc].controls).toBe(3);
    const saved = host.saved();
    expect(JSON.stringify(saved).length).toBeLessThan(4000);
    const again = await make(saved);
    expect(again.engine.extendedKeys[masterControlPort][0].targets).toEqual([3 * 64 + 1]);
    expect(again.engine.facilityMetadata[mc].controls).toBe(3);
  });

  it('saves keyed by venue, and saves an older patch keyed by number again keyed by venue', async () => {
    const host = await make();
    host.handle({ admin: true, globalPortId: null }, { t: 'meta', gid: 7, meta: { name: 'Pat Q' } });
    const key = `${VENUES[0].rack}.${VENUES[0].key}/7`;
    expect((host.saved().patch as { meta: Record<string, { name: string }> }).meta[key].name).toBe('Pat Q');
    const saves: unknown[] = [];
    const old = await make({ base: BASE, patch: { meta: { 7: { who: 'old' } } } }, saves);
    expect(old.engine.meta[7].who).toBe('old');
    const last = saves.at(-1) as { layout: string; patch: { meta: Record<string, { who: string }> } };
    expect(last.layout).toBe('venue');
    expect(last.patch.meta[key].who).toBe('old');
  });
});

describe('the edited crew', () => {
  it('names the crew ports, frees the ports past its end, and comes back to the built-in crew', async () => {
    const host = await make();
    const at = (port: number) => host.engine.facilities[0].mnemonic[port].trim();
    host.engine.setCrew([['BOSS', 'DIRECTOR']]);
    expect([at(35), at(36)]).toEqual(['BOSS', 'R04']);
    host.engine.setCrew(null);
    expect([at(35), at(36)]).toEqual(['CDIR', 'SWIT']);
  });
});
