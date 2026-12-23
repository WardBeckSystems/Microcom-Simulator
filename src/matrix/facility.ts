/**
 * The production (facility) panel: relays, external triggers, the IFB (Interruptible Foldback) table, the EPC
 * (Electronic Pegboard (the MicroCOM event and crosspoint list)) list, and the serial link status with fault injection.
 *
 * Why a separate file: the panel is one view of the matrix page (`main.ts`).
 */
import { element, formatFacility, formatTime } from './dom';
import type { Store } from './store';
import type { EpcEntry } from './types';
import type { MatrixClient } from './ws';

/** Gives true for a bus number (not 0 and not 0xff). */
const isBus = (bus: number) => !!bus && bus !== 0xff;

/** Gives the name of an EPC type: PERM, INHIBIT, XTnn, EVnn with its mode, or the hexadecimal type. */
export function epcTypeName(entry: EpcEntry): string {
  const type = entry.type;
  if (type === 0x40) return 'PERM';
  if (type === 0x41) return 'INHIBIT';
  if (type === 0x42) return `XT${String(entry.ext).padStart(2, '0')}`;
  if ((type & 0x06) === 0x04) {
    const mode = (type & 0x40 ? 'T' : '') + (type & 0x80 ? 'L' : '') + (type & 0x20 ? 'M' : '');
    return `EV${String(entry.ext).padStart(2, '0')} ${mode}`;
  }
  return `type ${type.toString(16).toUpperCase().padStart(2, '0')}`;
}

/** The live state of an IFB. */
export type IfbState = 'normal' | 'interrupted' | 'off';

/** Gives the live IFB state from the program-feed route (gain 1 = normal, dimmed = interrupted). */
export function ifbState(store: Store, programmeGlobalPortId: number, busGlobalPortId: number): IfbState {
  const route = store.route(programmeGlobalPortId, busGlobalPortId);
  if (!route || route.kind !== 'pgm') return 'off';
  return route.gain >= 1 ? 'normal' : 'interrupted';
}

/** The production panel of the matrix page. */
export class FacilityView {
  readonly root: HTMLElement;
  private title: HTMLElement;
  private relays: HTMLElement;
  private externalTriggers: HTMLElement;
  private ifb: HTMLElement;
  private epc: HTMLElement;
  private link: HTMLElement;
  private faultOffline: HTMLInputElement;
  private faultBusy: HTMLInputElement;
  private faultNegativeAcknowledge: HTMLInputElement;
  facility = 0;

  /** Makes the sections and the fault controls. */
  constructor(private store: Store, private client: MatrixClient) {
    this.title = element('div', { class: 'fac-title' });
    this.relays = element('div', { class: 'relays' });
    this.externalTriggers = element('div', { class: 'xts' });
    this.ifb = element('div', { class: 'scroll short' });
    this.epc = element('div', { class: 'scroll short' });
    this.link = element('div', { class: 'link-status' });
    this.faultOffline = element('input', { type: 'checkbox' });
    this.faultBusy = element('input', { type: 'checkbox' });
    this.faultNegativeAcknowledge = element('input', { type: 'number', min: '0', max: '99', class: 'inp num', value: '0', 'aria-label': 'NAK every n blocks' });
    const sendFaults = () => this.client.send({ t: 'fault', facility: this.facility, faults: {
      offline: this.faultOffline.checked, busy: this.faultBusy.checked,
      nak_every: Math.max(0, Math.min(99, Number(this.faultNegativeAcknowledge.value) || 0)) } });
    this.faultOffline.addEventListener('change', sendFaults);
    this.faultBusy.addEventListener('change', sendFaults);
    this.faultNegativeAcknowledge.addEventListener('change', sendFaults);
    this.externalTriggers.addEventListener('click', clickEvent => {
      const clicked = (clickEvent.target as HTMLElement).closest('button');
      if (!clicked?.dataset.n) return;
      const triggerNumber = Number(clicked.dataset.n);
      this.client.send({ t: 'xt', facility: this.facility, n: triggerNumber, on: !this.store.externalTriggerOn(this.facility, triggerNumber) });
    });
    const sub = (heading: string, ...children: HTMLElement[]) => element('div', { class: 'fac-sec' }, element('h3', {}, heading), ...children);
    this.root = element('div', { class: 'facility' },
      this.title,
      element('div', { class: 'fac-grid' },
        sub('Relays', this.relays),
        sub('Serial link', this.link,
          element('div', { class: 'row gap faults' },
            element('label', { class: 'chk' }, this.faultOffline, 'offline'),
            element('label', { class: 'chk' }, this.faultBusy, 'busy (DC1)'),
            element('label', { class: 'chk' }, 'NAK every', this.faultNegativeAcknowledge)))),
      sub('External triggers', this.externalTriggers),
      sub('IFB', this.ifb),
      sub('EPC', this.epc));
  }

  /** Shows production `facilityIndex`. */
  setFacility(facilityIndex: number) {
    this.facility = facilityIndex;
    this.render();
  }

  /** Draws the whole panel. */
  render() {
    const store = this.store, facilityIndex = this.facility;
    const configuration = store.facilities[facilityIndex];
    this.title.replaceChildren(element('b', {}, formatFacility(facilityIndex)),
      element('span', { class: 'muted' }, configuration ? ` ${configuration.configured ? 'configured' : 'unconfigured'} · size ${configuration.size} · IFB mode ${configuration.ifbMode} · PGM limit ${configuration.pgmLimit}` : ''));
    this.renderLive();
    this.renderLink();
  }

  /** Draws the parts that change with each routes broadcast. */
  renderLive() {
    const store = this.store, facilityIndex = this.facility;
    const configuration = store.facilities[facilityIndex];
    if (!configuration) return;
    this.relays.replaceChildren(...Array.from({ length: 12 }, (_, index) => {
      const out = configuration.relayOut[index];
      const closed = store.relayClosed(facilityIndex, index + 1);
      const className = !isBus(out) ? 'relay unused' : closed ? 'relay closed' : 'relay';
      return element('div', { class: className, title: isBus(out) ? `relay ${index + 1} follows talk into ${store.portName(store.globalPortId(facilityIndex, out))}` : 'not assigned' },
        element('i', { class: 'lamp' }), element('span', {}, `R${index + 1}`),
        element('span', { class: 'muted small' }, isBus(out) ? store.port(store.globalPortId(facilityIndex, out))?.mnemonic || String(out) : '—'));
    }));
    this.externalTriggers.replaceChildren(...Array.from({ length: 24 }, (_, index) => {
      const triggerNumber = index + 1;
      const used = configuration.epc.some(entry => entry.type === 0x42 && entry.ext === triggerNumber);
      return element('button', { type: 'button', class: `xt${store.externalTriggerOn(facilityIndex, triggerNumber) ? ' on' : ''}${used ? ' used' : ''}`,
        'data-n': triggerNumber, 'aria-pressed': String(store.externalTriggerOn(facilityIndex, triggerNumber)), title: used ? 'used by EPC' : 'not used by EPC' },
        `XT${String(triggerNumber).padStart(2, '0')}`);
    }));
    const ifbRows: HTMLElement[] = [];
    for (let index = 0; index < 48; index++) {
      const bus = configuration.ifbBus[index], programme = configuration.ifbPgm[index];
      if (!isBus(bus) && !isBus(programme)) continue;
      const busGlobalPortId = store.globalPortId(facilityIndex, bus), programmeGlobalPortId = store.globalPortId(facilityIndex, programme);
      const state = isBus(bus) && isBus(programme) ? ifbState(store, programmeGlobalPortId, busGlobalPortId) : 'off';
      ifbRows.push(element('tr', {},
        element('td', { class: 'mono' }, `IFB${String(index + 1).padStart(2, '0')}`),
        element('td', {}, isBus(bus) ? store.portName(busGlobalPortId) : '—'),
        element('td', {}, isBus(programme) ? store.portName(programmeGlobalPortId) : '—'),
        element('td', {}, element('span', { class: `state ${state}` }, state))));
    }
    this.ifb.replaceChildren(ifbRows.length
      ? element('table', { class: 'tbl' }, element('thead', {}, element('tr', {}, ...['IFB', 'Bus', 'Program', 'Live'].map(heading => element('th', {}, heading)))),
        element('tbody', {}, ...ifbRows))
      : element('div', { class: 'muted' }, 'No IFBs programmed.'));
    const epcRows = configuration.epc.map(entry => {
      const source = store.globalPortId(facilityIndex, entry.in), destination = store.globalPortId(facilityIndex, entry.out);
      const route = store.route(source, destination) ?? store.route(destination, source);
      const live = entry.type === 0x41 ? !store.route(source, destination) : !!route && route.via.includes('EPC');
      return element('tr', {},
        element('td', {}, store.portName(source)), element('td', {}, '→'), element('td', {}, store.portName(destination)),
        element('td', { class: 'mono' }, epcTypeName(entry)),
        element('td', {}, element('i', { class: `lamp${live ? ' on' : ''}` })),
        element('td', { class: 'muted' }, entry.comment));
    });
    this.epc.replaceChildren(epcRows.length
      ? element('table', { class: 'tbl' }, element('thead', {}, element('tr', {}, ...['In', '', 'Out', 'Type', 'Live', 'Comment'].map(heading => element('th', {}, heading)))),
        element('tbody', {}, ...epcRows))
      : element('div', { class: 'muted' }, 'No EPC entries.'));
  }

  /** Draws the serial link status and the fault controls. */
  renderLink() {
    const link = this.store.links.get(this.facility);
    if (!link) { this.link.replaceChildren(element('span', { class: 'muted' }, 'no link')); return; }
    this.link.replaceChildren(
      element('span', { class: `lamp${link.connected ? ' on' : ''}` }),
      element('span', {}, link.connected ? 'MCOM connected' : 'waiting for MCOM'),
      element('span', { class: 'muted' }, ` tcp ${link.port} · ${link.blocks} blocks${link.lastRx ? ` · last ${formatTime(link.lastRx)}` : ''}`));
    if (document.activeElement !== this.faultNegativeAcknowledge) this.faultNegativeAcknowledge.value = String(link.faults.nak_every ?? 0);
    this.faultOffline.checked = !!link.faults.offline;
    this.faultBusy.checked = !!link.faults.busy;
  }
}
