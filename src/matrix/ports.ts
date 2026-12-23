/**
 * The ports list of the matrix page: the ports of one facility, or the result of a search in all ports, with live
 * tallies.
 *
 * Why a separate file: the table is one view with its own state. main.ts makes it and sends it the selection.
 */
import { element, formatFacility } from './dom';
import type { Store } from './store';

/**
 * Gives the model name of each terminal type (the same list as config.TERMINALS in the engine). Why: the Term column
 * shows the model, not the type number.
 */
export const TERMINAL_NAMES: Record<string, string> = {
  '0': '', '1': 'M7880', '2': 'M7880/81', '3': 'M7880B', '4': 'M7880D', '5': 'M7880/F',
  '6': 'M7880D/F', '7': 'M7882/83', '8': 'M7884/85', '9': 'M7840',
};

/**
 * The table of ports: number, label, mnemonic, overlay, kind, terminal and tally lamps.
 *
 * Why: the operator selects a station in this table. The tally lamps show who talks, who is talked to and who
 * listens.
 */
export class PortsView {
  readonly root: HTMLElement;
  private search: HTMLInputElement;
  private tbody: HTMLTableSectionElement;
  private caption: HTMLElement;
  private rows = new Map<number, { rowElement: HTMLTableRowElement; tally: HTMLElement }>();
  facility = -1;
  selected: number | null = null;
  onSelect: (globalPortId: number) => void = () => {};

  /** Makes the search box and the table. Why: a click on a row sends its global port id to `onSelect`. */
  constructor(private store: Store) {
    this.search = element('input', { type: 'search', class: 'inp', placeholder: 'Search all ports (label, mnemonic, #)…',
      'aria-label': 'Search ports' });
    this.search.addEventListener('input', () => this.render());
    this.caption = element('div', { class: 'muted small' });
    this.tbody = element('tbody');
    const table = element('table', { class: 'tbl ports-tbl' },
      element('thead', {}, element('tr', {}, ...['#', 'Port', 'Mnem', 'Ovl', 'Kind', 'Term', 'Tally'].map(heading => element('th', {}, heading)))),
      this.tbody);
    this.tbody.addEventListener('click', clickEvent => {
      const rowElement = (clickEvent.target as HTMLElement).closest('tr');
      if (rowElement?.dataset.gid) this.onSelect(Number(rowElement.dataset.gid));
    });
    this.root = element('div', { class: 'ports-view' }, this.search, this.caption, element('div', { class: 'scroll' }, table));
  }

  /**
   * Shows the ports of facility `facilityIndex` (−1: the facility of the selected station). Why: the facility list
   * calls it.
   */
  setFacility(facilityIndex: number) { this.facility = facilityIndex; this.render(); }
  /**
   * Marks the selected row. Why: the selection can come from another view; the table draws again when the row is not
   * shown.
   */
  setSelected(globalPortId: number | null) {
    if (this.selected) this.rows.get(this.selected)?.rowElement.classList.remove('sel');
    this.selected = globalPortId;
    if (globalPortId) {
      if (this.facility < 0 && !this.search.value && !this.rows.has(globalPortId)) { this.render(); return; }
      this.rows.get(globalPortId)?.rowElement.classList.add('sel');
    }
  }

  /**
   * Draws the rows again: the search result (maximum 300 ports) or the ports of one facility. Why: a new search,
   * facility or snapshot changes the rows.
   */
  render() {
    const store = this.store;
    const query = this.search.value.trim();
    let ports;
    if (query) {
      ports = store.searchPorts(query, 300);
      this.caption.textContent = `${ports.length}${ports.length >= 300 ? '+' : ''} matches across all facilities`;
    } else {
      const facilityIndex = this.facility >= 0 ? this.facility : this.selected ? store.facilityOf(this.selected) : 0;
      ports = store.facilityPorts(facilityIndex);
      this.caption.textContent = `${formatFacility(facilityIndex)} — ${ports.length} ports${this.facility < 0 ? ' (facility of selected station)' : ''}`;
    }
    this.rows.clear();
    this.tbody.replaceChildren(...ports.map(port => {
      const tally = element('td', { class: 'tally' });
      const rowElement = element('tr', { 'data-gid': port.gid, class: port.gid === this.selected ? 'sel' : undefined },
        element('td', { class: 'num' }, port.gid),
        element('td', { class: 'mono' }, port.label),
        element('td', { class: 'mono b' }, port.mnemonic),
        element('td', { class: 'mono' }, port.overlay),
        element('td', {}, port.kind),
        element('td', {}, TERMINAL_NAMES[port.termType] ?? port.termType, port.hasKeys ? element('span', { class: 'kp', title: 'has keys' }, ' ⌨') : ''),
        tally);
      this.rows.set(port.gid, { rowElement, tally });
      return rowElement;
    }));
    this.updateTally();
  }

  /**
   * Updates the talk, receive and listen lamps of each row. Why: routes change often; only a row whose tally changed is
   * drawn again.
   */
  updateTally() {
    for (const [globalPortId, { tally }] of this.rows) {
      const portTally = this.store.getTally(globalPortId);
      const key = `${+portTally.talking}${+portTally.talkedTo}${+portTally.listening}`;
      if (tally.dataset.k === key) continue;
      tally.dataset.k = key;
      tally.replaceChildren(
        element('span', { class: `tl t${portTally.talking ? ' on' : ''}`, title: 'talking' }, 'TK'),
        element('span', { class: `tl r${portTally.talkedTo ? ' on' : ''}`, title: 'being talked to' }, 'RX'),
        element('span', { class: `tl l${portTally.listening ? ' on' : ''}`, title: 'listening' }, 'LS'));
    }
  }
}
