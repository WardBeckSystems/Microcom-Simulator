/**
 * A search box with a drop-down list of all ports of the matrix (2048 on the default profile).
 *
 * The search finds a port by its label, mnemonic, overlay or global port id.
 *
 * Why a separate file: the same picker is used in two places. monitor.ts and extkeys.ts use it to pick a port.
 */
import { element } from './dom';
import type { Store } from './store';

/**
 * A search box that lists the matching ports and gives the global port id of the port that the user picks.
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

  /** Makes the input and the hidden list. Why: `onPick` gets the global port id of each pick. */
  constructor(private store: Store, private onPick: (globalPortId: number) => void, placeholder = 'Find port…') {
    this.input = element('input', { type: 'search', class: 'inp', placeholder, autocomplete: 'off', spellcheck: 'false',
      'aria-label': placeholder });
    this.list = element('div', { class: 'picker-list', role: 'listbox', hidden: '' });
    this.root = element('div', { class: 'picker' }, this.input, this.list);
    this.input.addEventListener('input', () => this.refresh());
    this.input.addEventListener('focus', () => this.refresh());
    this.input.addEventListener('blur', () => setTimeout(() => { this.list.hidden = true; }, 150));
    this.input.addEventListener('keydown', keyEvent => {
      if (keyEvent.key === 'ArrowDown') { this.move(1); keyEvent.preventDefault(); }
      else if (keyEvent.key === 'ArrowUp') { this.move(-1); keyEvent.preventDefault(); }
      else if (keyEvent.key === 'Enter') { const globalPortId = this.items[this.cursor]; if (globalPortId) this.pick(globalPortId); keyEvent.preventDefault(); }
      else if (keyEvent.key === 'Escape') { this.list.hidden = true; }
    });
  }

  /** Moves the cursor in the list by `delta` rows and wraps at the ends. Why: ArrowUp and ArrowDown use it. */
  private move(delta: number) {
    if (!this.items.length) return;
    this.cursor = (this.cursor + delta + this.items.length) % this.items.length;
    this.paint();
    this.list.children[this.cursor]?.scrollIntoView({ block: 'nearest' });
  }

  /**
   * Finds the first 60 ports that match the text and shows them. Why: the list follows each key that the user types.
   */
  private refresh() {
    this.items = this.store.searchPorts(this.input.value, 60).map(port => port.gid);
    this.cursor = 0;
    this.paint();
    this.list.hidden = this.items.length === 0;
  }

  /**
   * Draws the rows of the list and marks the cursor row. Why: a mouse-down on a row picks it before the input loses
   * focus.
   */
  private paint() {
    this.list.replaceChildren(...this.items.map((globalPortId, index) => {
      const port = this.store.port(globalPortId)!;
      const row = element('div', { class: `picker-item${index === this.cursor ? ' cur' : ''}`, role: 'option' },
        element('span', { class: 'mono' }, port.label), ' ',
        element('b', {}, port.mnemonic), ' ',
        element('span', { class: 'muted' }, `${port.kind} #${globalPortId}`));
      row.addEventListener('mousedown', mouseEvent => { mouseEvent.preventDefault(); this.pick(globalPortId); });
      return row;
    }));
  }

  /**
   * Closes the list, clears the text and sends the global port id to `onPick`. Why: the picker is ready for the next
   * search.
   */
  private pick(globalPortId: number) {
    this.list.hidden = true;
    this.input.value = '';
    this.onPick(globalPortId);
  }
}
