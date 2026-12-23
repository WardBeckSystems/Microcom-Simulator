/**
 * The emulated key panel of the selected station. Click = toggle latch; hold > 300 milliseconds = momentary.
 *
 * Why a separate file: the key panel is one view. The matrix page and the panel page (source/panel/) use it; it embeds
 * the MicroCOM 2026 panel (source/m2026/view.ts) for the models M2026 / M2026P.
 */
import { element, formatFacility } from './dom';
import type { Store } from './store';
import type { StationKey } from './types';
import { isM2026, PANEL_MODEL_NAMES, PANEL_MODELS, renderPanel, unitModels } from './panelSvg';
import type { MatrixClient } from './ws';
import { M2026View } from '../m2026/view';

/** A press longer than this (milliseconds) is momentary. */
export const HOLD_MILLISECONDS = 300;

/** Gives the physical key label of a keyboard key ('1'..'9', '0' = key 10, 'a'..'d' = A..D), or null. */
export function labelForKeyboard(key: string): string | null {
  if (/^[1-9]$/.test(key)) return key;
  if (key === '0') return '10';
  if (/^[a-dA-D]$/.test(key)) return key.toUpperCase();
  return null;
}

/** Phantom prefix -> short description, for key titles. */
const PHANTOM_DESCRIPTIONS: Record<string, string> = {
  GRP: 'group', CA: 'call', CMA: 'cams', CNF: 'conf', EV: 'event', IS: 'iso',
};

/** The key panel of one station. */
export class KeypanelView {
  readonly root: HTMLElement;
  private head: HTMLElement;
  private body: HTMLElement;
  private keyElements = new Map<number, Element>();
  private held = new Set<number>();
  private signature = '';
  /** The end handler of the key held down now (a window-level safety net when the element loses the capture). */
  private ending: ((cancel: boolean) => void) | null = null;
  /** The MicroCOM 2026 panel (models M2026 / M2026P): screens, map, rich key legends. */
  viewM2026: M2026View | null = null;

  /** Makes the panel area and the keyboard shortcuts. */
  constructor(private store: Store, private client: MatrixClient) {
    this.head = element('div', { class: 'kp-head' }, element('span', { class: 'muted' }, 'No station selected — click a port or crosspoint.'));
    this.body = element('div', { class: 'kp-body' });
    this.root = element('div', { class: 'keypanel', tabindex: '0', 'aria-label': 'Keypanel (keys 1-9, 0, A-D)' }, this.head, this.body);
    window.addEventListener('pointerup', () => this.ending?.(false));
    window.addEventListener('blur', () => this.ending?.(true));
    this.root.addEventListener('keydown', keyEvent => {
      if (keyEvent.repeat || keyEvent.ctrlKey || keyEvent.metaKey || keyEvent.altKey) return;
      if ((keyEvent.target as HTMLElement) !== this.root) return;
      if (this.viewM2026 && this.viewM2026.onKey(keyEvent)) { keyEvent.preventDefault(); return; }
      const label = labelForKeyboard(keyEvent.key);
      const station = this.store.station;
      if (!label || !station) return;
      const key = station.keys.find(candidate => candidate.label === label && candidate.slot < 100);
      if (key && key.kind !== 'empty') { this.client.key(station.gid, key.slot, 'toggle'); keyEvent.preventDefault(); }
    });
  }

  /** Builds the panel again only when the layout or programming of the station changed (the lamps update in place). */
  render() {
    const station = this.store.station;
    const signature = station ? JSON.stringify({ ...station, keys: station.keys.map(key => ({ ...key, on: null })) }) : '';
    if (signature === this.signature && station) { this.updateLamps(); return; }
    this.signature = signature;
    this.keyElements.clear();
    if (!station || !isM2026(station.panelModel) || this.viewM2026?.globalPortId !== station.gid
      || this.viewM2026.producer !== (station.panelModel === 'M2026P')) {
      this.viewM2026?.dispose();
      this.viewM2026 = null;
    }
    if (!station) {
      this.head.replaceChildren(element('span', { class: 'muted' }, 'No station selected — click a port or crosspoint.'));
      this.body.replaceChildren();
      return;
    }
    const store = this.store;
    const groups: HTMLElement[] = [];
    for (let groupIndex = 0; groupIndex < 4; groupIndex++) {
      const members = (station.groups ?? []).slice(groupIndex * 6, groupIndex * 6 + 6).filter(bus => bus && bus !== 255);
      if (members.length) groups.push(element('span', { class: 'grp' }, element('b', {}, `GRP${groupIndex + 1}`), ' ',
        members.map(bus => store.port(store.globalPortId(station.facility, bus))?.mnemonic || bus).join(' ')));
    }
    this.head.replaceChildren(
      element('div', { class: 'kp-title' },
        element('span', { class: 'kp-mn' }, station.mnemonic.trim() || '—'),
        element('span', { class: 'mono' }, station.label),
        station.overlay.trim() ? element('span', { class: 'chip' }, `ovl ${station.overlay.trim()}`) : null,
        this.modelPicker(station),
        element('span', { class: 'muted' }, `${formatFacility(station.facility)} bus ${station.local} · #${station.gid} · ${station.kind}`)),
      ...(groups.length ? [element('div', { class: 'kp-groups small' }, ...groups)] : []));

    let svg: SVGSVGElement, keys: Map<number, SVGGElement>;
    if (isM2026(station.panelModel)) {
      this.viewM2026 ??= new M2026View(this.store, this.client, station.gid, station.panelModel!);
      ({ svg, keys } = this.viewM2026.build(station));
    } else {
      ({ svg, keys } = renderPanel(station, key => this.keyTitle(key)));
    }
    for (const [slot, group] of keys) {
      this.keyElements.set(slot, group);
      const key = station.keys.find(candidate => candidate.slot === slot);
      if (key && key.kind !== 'empty') this.bindKey(group, slot);
    }
    this.body.replaceChildren(svg);
    if (!station.keys.length) this.body.append(element('div', { class: 'muted' }, 'This port has no keys.'));
    this.updateLamps();
  }

  /**
   * Makes the panel model chooser: the MCOM (MicroCOM (the Ward-Beck intercom matrix and its assignment software))
   * terminal type, or a matrix-only 32/64-key station.
   */
  private modelPicker(station: NonNullable<Store['station']>): HTMLElement {
    const mcom = station.type && station.type !== '0' ? unitModels(station.type, station.typeName)[0] : 'no terminal';
    const picker = element('select', { class: 'inp kp-model', 'aria-label': 'Panel model',
      title: 'Panel model: the MCOM terminal type, or a 32/64-key matrix station (extra keys are matrix keys)' },
      element('option', { value: '' }, `${mcom} (MCOM)`),
      ...Object.entries(PANEL_MODELS).map(([model, keyCount]) => element('option', { value: model }, PANEL_MODEL_NAMES[model] ?? `${model} — ${keyCount} keys`))) as HTMLSelectElement;
    picker.value = station.panelModel ?? '';
    if (!this.store.role.admin) picker.disabled = true;      // A panel link cannot change the model (the engine also refuses).
    picker.addEventListener('change', () => this.client.panelModel(station.gid, picker.value || null));
    return picker;
  }

  /** Gives the tooltip of a key: its label, kind, target and mode. */
  private keyTitle(key: StationKey): string {
    const store = this.store;
    if (key.kind === 'bus') return `${key.label}: ${key.name.trim()} ${key.mode} → ${key.target ? store.portName(key.target) : `bus ${key.bus}`}`;
    if (key.kind === 'phantom') {
      const family = key.name.replace(/\d+$/, '');
      return `${key.label}: ${key.name} (${PHANTOM_DESCRIPTIONS[family] ?? 'phantom'})`;
    }
    if (key.kind === 'ext') return `${key.label}: extended → ${(key.targets ?? []).map(target => store.portName(target)).join(', ')}`;
    return `${key.label}: unassigned`;
  }

  /** Binds the pointer events of a key element: click = latch, hold = momentary. */
  private bindKey(keyElement: Element, slot: number) {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let pressed = false;
    let down = false;
    let pressedGlobalPortId = 0;                       // The station on which the press started.
    const pressedOn = () => pressedGlobalPortId;
    keyElement.addEventListener('pointerdown', raw => {
      const pointerEvent = raw as PointerEvent;
      if (pointerEvent.button !== 0) return;
      pointerEvent.preventDefault();
      keyElement.setPointerCapture(pointerEvent.pointerId);
      this.root.focus({ preventScroll: true });
      down = true; pressed = false;
      pressedGlobalPortId = this.store.station?.gid ?? 0;
      this.ending = end;
      keyElement.classList.add('down');
      timer = setTimeout(() => {
        pressed = true;
        this.held.add(slot);
        this.client.key(pressedOn(), slot, 'press');
        this.updateLamps();
      }, HOLD_MILLISECONDS);
    });
    const end = (cancel: boolean) => {
      if (!down) return;
      down = false;
      if (this.ending === end) this.ending = null;
      keyElement.classList.remove('down');
      if (timer) clearTimeout(timer);
      timer = null;
      if (pressed) {
        this.held.delete(slot);
        this.client.key(pressedOn(), slot, 'release');
      } else if (!cancel) {
        this.client.key(pressedOn(), slot, 'toggle');
      }
      pressed = false;
      this.updateLamps();
    };
    keyElement.addEventListener('pointerup', () => end(false));
    keyElement.addEventListener('pointercancel', () => end(true));
  }

  /** Updates the lamps from the live `active` set of the routes broadcast (it is sent on each change). */
  updateLamps() {
    const station = this.store.station;
    if (!station) return;
    for (const key of station.keys) {
      const keyElement = this.keyElements.get(key.slot);
      if (!keyElement) continue;
      const on = this.store.isActive(station.gid, key.slot);
      const mode = this.held.has(key.slot) ? 'press' : on;
      keyElement.classList.toggle('latch', mode === 'latch');
      keyElement.classList.toggle('press', mode === 'press');
    }
  }
}
