/**
 * Tests the state store (source/matrix/store.ts).
 *
 * Why a separate file: one test file for each source file.
 */
import { describe, expect, it } from 'vitest';
import { MAXIMUM_EVENTS, Store } from '../../src/matrix/store';
import { snapshot } from './fixtures';

describe('Store', () => {
  it('applies a snapshot', () => {
    const store = new Store();
    let topics: string[] = [];
    store.subscribe(topic => topics.push(topic));
    store.apply({ t: 'snapshot', state: snapshot([[1, 5, 'talk', 1, 'k1'], [5, 1, 'listen', 1, 'k1']]) });
    expect(topics).toEqual(['snapshot']);
    expect(store.ports).toHaveLength(128);
    expect(store.port(65)).toMatchObject({ facility: 1, local: 1, mnemonic: 'DIR', hasKeys: true });
    expect(store.route(1, 5)?.kind).toBe('talk');
    expect(store.isActive(1, 0)).toBe('latch');
    expect(store.externalTriggerOn(0, 1)).toBe(true);
    expect(store.relayClosed(1, 1)).toBe(true);
    expect(store.closedRelayCount()).toBe(1);
    expect(store.connectedLinkCount()).toBe(1);
    expect(store.externalKeys.get(1)?.[0].targets).toEqual([65]);
    expect(store.facilityOf(65)).toBe(1);
    expect(store.globalPortId(1, 3)).toBe(67);
    topics = [];
  });

  it('applies a cfgdelta to its facility only (Microcom-Simulator#1)', () => {
    const store = new Store();
    store.apply({ t: 'snapshot', state: snapshot() });
    store.apply({ t: 'snapshot', state: { ...snapshot(), extKeys: { '1': [], '70': [] } } });
    const topics: string[] = [];
    store.subscribe(topic => topics.push(topic));
    const ports = snapshot().ports.slice(64).map(tuple => [...tuple] as typeof tuple);
    ports[2][3] = 'NEW1';
    store.apply({ t: 'cfgdelta', facility: 1, ports, extKeys: { '66': [{ label: 'X', targets: [1], talk: true, listen: false }] }, panelModels: {} });
    expect(topics).toEqual(['snapshot']);
    expect(store.port(67)).toMatchObject({ mnemonic: 'NEW1', facility: 1, local: 3 });
    expect(store.port(1)?.mnemonic).toBe('DIR');
    expect([...store.externalKeys.keys()]).toEqual([1, 66]);
    // A panel link gets the ports only: the other parts stay.
    store.apply({ t: 'cfgdelta', facility: 0, ports: snapshot().ports.slice(0, 64) });
    expect([...store.externalKeys.keys()]).toEqual([1, 66]);
  });

  it('applies routes broadcasts and recomputes indices + tallies', () => {
    const store = new Store();
    store.apply({ t: 'snapshot', state: snapshot([[1, 5, 'talk', 1, 'k1']]) });
    const version = store.routesVersion;
    store.apply({ t: 'routes', routes: [[2, 6, 'grp', 1, 'g'], [7, 2, 'listen-lm', 0, 'lm'], [8, 3, 'listen', 1, 'l'],
      [41, 25, 'pgm', 0.1, 'ifb']], relays: [[0, 1, true]], active: [[2, 3, 'press']], xt: [] });
    expect(store.routesVersion).toBe(version + 1);
    expect(store.route(1, 5)).toBeUndefined();
    expect(store.routesByDestination.get(6)?.map(route => route.source)).toEqual([2]);
    expect(store.routesBySource.get(7)?.[0].kind).toBe('listen-lm');
    expect(store.getTally(2)).toEqual({ talking: true, talkedTo: false, listening: false });
    expect(store.getTally(6).talkedTo).toBe(true);
    expect(store.getTally(3).listening).toBe(true);
    expect(store.getTally(2).listening).toBe(false);        // muted listen/mute does not count
    expect(store.activeRouteCount()).toBe(3);
    expect(store.isActive(1, 0)).toBeNull();
    expect(store.isActive(2, 3)).toBe('press');
    expect(store.externalTriggerOn(0, 1)).toBe(false);
    expect(store.closedRelayCount()).toBe(1);
  });

  it('caps the event log and keeps station/error/links', () => {
    const store = new Store();
    store.apply({ t: 'snapshot', state: snapshot() });
    for (let index = 0; index < MAXIMUM_EVENTS + 5; index++) store.apply({ t: 'event', e: { id: index + 2, t: index, kind: 'key', text: 'x', facility: 0 } });
    expect(store.events).toHaveLength(MAXIMUM_EVENTS);
    expect(store.events[store.events.length - 1].id).toBe(MAXIMUM_EVENTS + 6);
    store.apply({ t: 'links', links: [] });
    expect(store.connectedLinkCount()).toBe(0);
    store.apply({ t: 'error', message: 'boom' });
    expect(store.lastError).toBe('boom');
  });

  it('searches ports by label, mnemonic and gid', () => {
    const store = new Store();
    store.apply({ t: 'snapshot', state: snapshot() });
    expect(store.searchPorts('dir').map(port => port.gid)).toEqual([1, 65]);
    expect(store.searchPorts('77').map(port => port.gid)).toEqual([77]);
    expect(store.searchPorts('F02 P0', 5)).toHaveLength(5);
  });
});
