/**
 * The editor of the extended keys (matrix-level, cross-production) of the selected station.
 *
 * Why a separate file: the editor is one view of the matrix page (`main.ts`).
 */
import { button, element } from './dom';
import { PortPicker } from './portPicker';
import type { Store } from './store';
import type { ExtendedKey } from './types';
import type { MatrixClient } from './ws';

/** The extended-key editor. Why: the operator gives a panel keys to ports in other productions. */
export class ExtendedKeysView {
  readonly root: HTMLElement;
  private list: HTMLElement;
  private status: HTMLElement;
  private draft: ExtendedKey[] = [];
  private globalPortId: number | null = null;
  private dirty = false;

  /** Makes the tool bar (+ Key, Save, Revert) and the list. */
  constructor(private store: Store, private client: MatrixClient) {
    this.list = element('div', { class: 'ek-list' });
    this.status = element('span', { class: 'muted small' });
    const bar = element('div', { class: 'row gap' },
      button('+ Key', () => {
        this.draft.push({ label: `X${this.draft.length + 1}`, targets: [], talk: true, listen: false });
        this.markDirty(); this.render();
      }, { class: 'btn sm' }),
      button('Save', () => this.save(), { class: 'btn sm primary' }),
      button('Revert', () => { this.dirty = false; this.load(); }, { class: 'btn sm' }),
      this.status);
    this.root = element('div', { class: 'extkeys' }, bar, this.list);
  }

  /** Edits the keys of station `globalPortId` (null = none). */
  setStation(globalPortId: number | null) {
    if (globalPortId === this.globalPortId) return;
    this.globalPortId = globalPortId;
    this.dirty = false;
    this.load();
  }

  /** Reads the keys from the store again after a snapshot, unless the user edits them. */
  refresh() { if (!this.dirty) this.load(); }

  /** Copies the keys of the station from the store into the draft. */
  private load() {
    const keys = this.globalPortId ? this.store.externalKeys.get(this.globalPortId) ?? [] : [];
    this.draft = keys.map(extendedKey => ({ label: extendedKey.label, targets: [...extendedKey.targets], talk: extendedKey.talk !== false, listen: !!extendedKey.listen }));
    this.render();
  }

  /** Marks the draft as changed. */
  private markDirty() {
    this.dirty = true;
    this.status.textContent = 'unsaved changes';
  }

  /** Sends the draft keys that have targets (`extkeys`). */
  private save() {
    if (!this.globalPortId) return;
    const keys = this.draft.filter(extendedKey => extendedKey.targets.length).map(extendedKey => ({ ...extendedKey, label: extendedKey.label.trim().slice(0, 8) || 'EXT' }));
    if (this.client.send({ t: 'extkeys', gid: this.globalPortId, keys })) {
      this.dirty = false;
      this.status.textContent = `saved ${keys.length} key(s)`;
    } else {
      this.status.textContent = 'not connected';
    }
  }

  /** Draws the list of draft keys. */
  private render() {
    if (!this.globalPortId) {
      this.status.textContent = '';
      this.list.replaceChildren(element('div', { class: 'muted' }, 'Select a station to edit its extended keys.'));
      return;
    }
    if (!this.dirty) this.status.textContent = `${this.draft.length} key(s) on ${this.store.portName(this.globalPortId)}`;
    this.list.replaceChildren(...this.draft.map((extendedKey, keyIndex) => this.row(extendedKey, keyIndex)));
    if (!this.draft.length) this.list.append(element('div', { class: 'muted small' }, 'No extended keys. Extended keys can reach any of the 2048 ports.'));
  }

  /** Makes the editor row of one key: label, talk, listen, targets, target picker. */
  private row(extendedKey: ExtendedKey, keyIndex: number): HTMLElement {
    const labelInput = element('input', { class: 'inp lbl', value: extendedKey.label, maxlength: '8', 'aria-label': 'Key label' });
    labelInput.addEventListener('input', () => { extendedKey.label = labelInput.value; this.markDirty(); });
    const checkbox = (name: string, on: boolean, set: (checked: boolean) => void) => {
      const box = element('input', { type: 'checkbox', checked: on });
      box.addEventListener('change', () => { set(box.checked); this.markDirty(); });
      return element('label', { class: 'chk' }, box, name);
    };
    const chips = element('div', { class: 'chips' }, ...extendedKey.targets.map((target, targetIndex) => {
      const box = element('span', { class: 'chip rm', title: 'remove' }, this.store.portName(target), ' ×');
      box.addEventListener('click', () => { extendedKey.targets.splice(targetIndex, 1); this.markDirty(); this.render(); });
      return box;
    }));
    const picker = new PortPicker(this.store, target => {
      if (!extendedKey.targets.includes(target) && target !== this.globalPortId) extendedKey.targets.push(target);
      this.markDirty(); this.render();
    }, 'add target…');
    return element('div', { class: 'ek-row' },
      element('div', { class: 'row gap' },
        element('span', { class: 'k-lbl' }, `X${keyIndex + 1}`), labelInput,
        checkbox('talk', extendedKey.talk, checked => { extendedKey.talk = checked; }), checkbox('listen', extendedKey.listen, checked => { extendedKey.listen = checked; }),
        button('Remove', () => { this.draft.splice(keyIndex, 1); this.markDirty(); this.render(); }, { class: 'btn sm danger' })),
      chips, picker.root);
  }
}
