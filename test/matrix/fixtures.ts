/**
 * The test data of the matrix tests.
 *
 * Why a separate file: many matrix tests use the same snapshot.
 */
import type { PortTuple, RouteTuple, Snapshot } from '../../src/matrix/types';

/** Gives a small snapshot: 2 facilities × 64 ports (128 ports). Why: the store and the views need a full snapshot. */
export function snapshot(routes: RouteTuple[] = []): Snapshot {
  const ports: PortTuple[] = [];
  for (let globalPortId = 1; globalPortId <= 128; globalPortId++) {
    const facilityIndex = Math.floor((globalPortId - 1) / 64), local = ((globalPortId - 1) % 64) + 1;
    ports.push([globalPortId, local <= 24 ? 'panel' : 'util', `F0${facilityIndex + 1} P${String(local).padStart(2, '0')}`,
      local === 1 ? 'DIR ' : '', '', local <= 24 ? '1' : '', local <= 24 ? 1 : 0]);
  }
  return {
    profile: { name: 'test', ports: 128, slice: 64, facilities: 2, sections: [], mcomSize: 96, tcpBase: 7000 },
    ports, facilities: [], routes,
    links: [{ facility: 0, port: 7000, connected: true, faults: { offline: false, nak_every: 0, busy: false }, blocks: 3, lastRx: 1 },
      { facility: 1, port: 7001, connected: false, faults: { offline: false, nak_every: 0, busy: false }, blocks: 0, lastRx: 0 }],
    relays: [[0, 1, false], [1, 1, true]], active: [[1, 0, 'latch']], xt: [[0, 1]],
    events: [{ id: 1, t: 1, kind: 'config', text: 'hello', facility: null }],
    extKeys: { '1': [{ label: 'F02', targets: [65], talk: true, listen: true }] },
  };
}
