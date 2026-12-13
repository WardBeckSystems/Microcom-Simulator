/**
 * A search box with a drop-down list of all ports of the matrix (2048 on the default profile).
 *
 * The search finds a port by its label, mnemonic, overlay or gid.
 *
 * Why a separate file: the same picker is used in two places. monitor.ts and extkeys.ts use it to pick a port.
 */
import { el } from './dom';
import type { Store } from './store';

/**
 * A search box that lists the matching ports and gives the gid of the port that the user picks.
 *
 * Why: an operator must find one port in 2048 by name. The arrow keys and Enter let the operator pick without the
 * mouse.
 */
export class PortPicker {
  readonly root: HTMLElement;
  readonly input: HTMLInputElement;
  private list: HTMLElement;
  private items: number[] = [];
  private cursor = 0;

  /** Makes the input and the hidden list. Why: `onPick` gets the gid of each pick. */
  constructor(private store: Store, private onPick: (gid: number) => void, placeholder = 'Find port…') {
    this.input = el('input', { type: 'search', class: 'inp', placeholder, autocomplete: 'off', spellcheck: 'false',
      'aria-label': placeholder });
    this.list = el('div', { class: 'picker-list', role: 'listbox', hidden: '' });
    this.root = el('div', { class: 'picker' }, this.input, this.list);
    this.input.addEventListener('input', () => this.refresh());
    this.input.addEventListener('focus', () => this.refresh());
    this.input.addEventListener('blur', () => setTimeout(() => { this.list.hidden = true; }, 150));
    this.input.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown') { this.move(1); e.preventDefault(); }
      else if (e.key === 'ArrowUp') { this.move(-1); e.preventDefault(); }
      else if (e.key === 'Enter') { const g = this.items[this.cursor]; if (g) this.pick(g); e.preventDefault(); }
      else if (e.key === 'Escape') { this.list.hidden = true; }
    });
  }

  /** Moves the cursor in the list by `d` rows and wraps at the ends. Why: ArrowUp and ArrowDown use it. */
  private move(d: number) {
    if (!this.items.length) return;
    this.cursor = (this.cursor + d + this.items.length) % this.items.length;
    this.paint();
    this.list.children[this.cursor]?.scrollIntoView({ block: 'nearest' });
  }

  /**
   * Finds the first 60 ports that match the text and shows them. Why: the list follows each key that the user types.
   */
  private refresh() {
    this.items = this.store.searchPorts(this.input.value, 60).map(p => p.gid);
    this.cursor = 0;
    this.paint();
    this.list.hidden = this.items.length === 0;
  }

  /**
   * Draws the rows of the list and marks the cursor row. Why: a mouse-down on a row picks it before the input loses
   * focus.
   */
  private paint() {
    this.list.replaceChildren(...this.items.map((g, i) => {
      const p = this.store.port(g)!;
      const row = el('div', { class: `picker-item${i === this.cursor ? ' cur' : ''}`, role: 'option' },
        el('span', { class: 'mono' }, p.label), ' ',
        el('b', {}, p.mnemonic), ' ',
        el('span', { class: 'muted' }, `${p.kind} #${g}`));
      row.addEventListener('mousedown', e => { e.preventDefault(); this.pick(g); });
      return row;
    }));
  }

  /** Closes the list, clears the text and sends the gid to `onPick`. Why: the picker is ready for the next search. */
  private pick(gid: number) {
    this.list.hidden = true;
    this.input.value = '';
    this.onPick(gid);
  }
}
