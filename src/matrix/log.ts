/**
 * The event log view: the newest event at the top, with a filter by kind and by production.
 *
 * Why a separate file: the log is one view of the matrix page (`main.ts`).
 */
import { element, formatFacility, formatTime } from './dom';
import type { Store } from './store';
import type { LogEvent } from './types';

/** The maximum rows shown. */
const MAXIMUM_ROWS_SHOWN = 400;

/** Gives the newest events (maximum `maximum`) of a kind and a production ("" and -1 = all). */
export function filterEvents(events: LogEvent[], kind: string, facility: number, maximum = MAXIMUM_ROWS_SHOWN): LogEvent[] {
  const out: LogEvent[] = [];
  for (let index = events.length - 1; index >= 0 && out.length < maximum; index--) {
    const event = events[index];
    if (kind && event.kind !== kind) continue;
    if (facility >= 0 && event.facility !== facility) continue;
    out.push(event);
  }
  return out;
}

/** The event log of the matrix page. */
export class LogView {
  readonly root: HTMLElement;
  private kindSelect: HTMLSelectElement;
  private facilitySelect: HTMLSelectElement;
  private list: HTMLElement;
  private kinds = new Set<string>();

  /** Makes the filter selectors and the list. */
  constructor(private store: Store) {
    this.kindSelect = element('select', { class: 'inp', 'aria-label': 'Filter by kind' }, element('option', { value: '' }, 'all kinds'));
    this.facilitySelect = element('select', { class: 'inp', 'aria-label': 'Filter by facility' }, element('option', { value: '-1' }, 'all facilities'));
    this.kindSelect.addEventListener('change', () => this.render());
    this.facilitySelect.addEventListener('change', () => this.render());
    this.list = element('div', { class: 'log-list scroll', role: 'log' });
    this.root = element('div', { class: 'log' }, element('div', { class: 'row gap' }, this.kindSelect, this.facilitySelect), this.list);
  }

  /** Builds the selectors and the list again (after a snapshot). */
  reset() {
    const facilityCount = this.store.facilityCount;
    if (this.facilitySelect.options.length !== facilityCount + 1) {
      this.facilitySelect.replaceChildren(element('option', { value: '-1' }, 'all facilities'),
        ...Array.from({ length: facilityCount }, (_, facilityIndex) => element('option', { value: facilityIndex }, formatFacility(facilityIndex))));
    }
    for (const event of this.store.events) this.addKind(event.kind);
    this.render();
  }

  /** Adds a kind to the kind filter. */
  private addKind(kind: string) {
    if (this.kinds.has(kind)) return;
    this.kinds.add(kind);
    const options = [...this.kinds].sort();
    const current = this.kindSelect.value;
    this.kindSelect.replaceChildren(element('option', { value: '' }, 'all kinds'), ...options.map(option => element('option', { value: option }, option)));
    this.kindSelect.value = current;
  }

  /** Makes the row of one event. */
  private row(event: LogEvent): HTMLElement {
    return element('div', { class: `log-row k-${event.kind}` },
      element('span', { class: 'ts mono' }, formatTime(event.t)),
      element('span', { class: 'lk' }, event.kind),
      element('span', { class: 'lf mono' }, event.facility === null || event.facility === undefined ? '' : formatFacility(event.facility)),
      element('span', { class: 'lt' }, event.text));
  }

  /** Draws the filtered list. */
  render() {
    const shown = filterEvents(this.store.events, this.kindSelect.value, Number(this.facilitySelect.value));
    this.list.replaceChildren(...shown.map(event => this.row(event)));
  }

  /** Adds a new event at the top when it passes the filter. */
  add(event: LogEvent) {
    this.addKind(event.kind);
    const kind = this.kindSelect.value, facilityIndex = Number(this.facilitySelect.value);
    if ((kind && event.kind !== kind) || (facilityIndex >= 0 && event.facility !== facilityIndex)) return;
    this.list.prepend(this.row(event));
    while (this.list.childElementCount > MAXIMUM_ROWS_SHOWN) this.list.lastElementChild!.remove();
  }
}
