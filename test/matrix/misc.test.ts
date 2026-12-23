/**
 * Tests small pure helpers of the matrix page: the facility view, the key panel, the event log filter.
 *
 * Why a separate file: each helper has few tests, so they share one file.
 */
import { describe, expect, it } from 'vitest';
import { epcTypeName, ifbState } from '../../src/matrix/facility';
import { labelForKeyboard } from '../../src/matrix/keypanel';
import { filterEvents } from '../../src/matrix/log';
import { Store } from '../../src/matrix/store';
import { snapshot } from './fixtures';

describe('misc pure helpers', () => {
  it('maps keyboard keys to panel key labels', () => {
    expect(['1', '9', '0', 'a', 'D', 'e', 'x'].map(labelForKeyboard)).toEqual(['1', '9', '10', 'A', 'D', null, null]);
  });

  it('decodes EPC types', () => {
    const entry = (type: number, external = 1) => epcTypeName({ in: 1, out: 2, type, ext: external, comment: '' });
    expect([entry(0x40), entry(0x41), entry(0x42, 3), entry(0xc4), entry(0x44), entry(0xa4, 12)]).toEqual(['PERM', 'INHIBIT', 'XT03', 'EV01 TL', 'EV01 T', 'EV12 LM']);
  });

  it('derives live IFB state from the program route gain', () => {
    const store = new Store();
    store.apply({ t: 'snapshot', state: snapshot([[41, 25, 'pgm', 1, ''], [42, 26, 'pgm', 0.1, '']]) });
    expect([ifbState(store, 41, 25), ifbState(store, 42, 26), ifbState(store, 43, 27)]).toEqual(['normal', 'interrupted', 'off']);
  });

  it('filters events newest first', () => {
    const events = [1, 2, 3, 4].map(index => ({ id: index, t: index, kind: index % 2 ? 'key' : 'xt', text: '', facility: index < 3 ? 0 : 1 }));
    expect(filterEvents(events, '', -1).map(entry => entry.id)).toEqual([4, 3, 2, 1]);
    expect(filterEvents(events, 'key', -1).map(entry => entry.id)).toEqual([3, 1]);
    expect(filterEvents(events, '', 1).map(entry => entry.id)).toEqual([4, 3]);
  });
});
