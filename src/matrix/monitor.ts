/**
 * The "Monitor" panel: it plays the output of a destination port (the mix of its routes), with a source selection for
 * each input port and a meter.
 *
 * Why a separate file: the panel is one view of the matrix page (`main.ts`). The audio graph is in `audio.ts`.
 */
import { AudioEngine } from './audio';
import { computeMix, SOURCE_KINDS, toDecibels, type MixEntry, type SourceKind } from './audioMix';
import { button, element } from './dom';
import { PortPicker } from './portPicker';
import type { Store } from './store';

/** The monitor panel. Why: the operator hears what a port receives. */
export class MonitorView {
  readonly root: HTMLElement;
  readonly engine = new AudioEngine();
  private enableButton: HTMLButtonElement;
  private target: HTMLElement;
  private follow: HTMLInputElement;
  private table: HTMLElement;
  private meterBar: HTMLElement;
  private meterPeak: HTMLElement;
  private meterText: HTMLElement;
  private muteButton: HTMLButtonElement;
  private message: HTMLElement;
  private destination: number | null = null;
  private selected: number | null = null;
  private mixSignature = '';
  private peakHold = 0;

  /** Makes the controls (enable, volume, default source) and the mix table. */
  constructor(private store: Store) {
    this.enableButton = button('Enable audio', () => this.enable(), { class: 'btn primary' });
    this.target = element('span', { class: 'mono b' }, '—');
    this.follow = element('input', { type: 'checkbox', checked: true });
    this.follow.addEventListener('change', () => { if (this.follow.checked) this.setDestination(this.selected); });
    const picker = new PortPicker(store, globalPortId => { this.follow.checked = false; this.setDestination(globalPortId); }, 'Monitor another port…');
    const volume = element('input', { type: 'range', min: '0', max: '1', step: '0.01', value: String(this.engine.volume), 'aria-label': 'Master volume' });
    volume.addEventListener('input', () => this.engine.setVolume(Number(volume.value)));
    this.muteButton = button('Mute', () => {
      this.engine.setMuted(!this.engine.muted);
      this.muteButton.classList.toggle('on', this.engine.muted);
      this.muteButton.textContent = this.engine.muted ? 'Muted' : 'Mute';
    }, { class: 'btn sm' });
    const defaultSource = element('select', { class: 'inp', 'aria-label': 'Default input source' },
      ...(['tone', 'speech', 'noise', 'off'] as SourceKind[]).map(kind => element('option', { value: kind }, kind)));
    defaultSource.addEventListener('change', () => { this.engine.setDefaultKind(defaultSource.value as SourceKind); this.update(true); });
    this.meterBar = element('div', { class: 'meter-bar' });
    this.meterPeak = element('div', { class: 'meter-peak' });
    this.meterText = element('span', { class: 'mono small meter-txt' }, '-∞ dB');
    this.table = element('div', { class: 'mon-sources scroll short' });
    this.message = element('div', { class: 'muted small' });
    const microphonePicker = new PortPicker(store, globalPortId => { void this.assign(globalPortId, 'mic'); }, 'Assign microphone to port…');
    this.root = element('div', { class: 'monitor' },
      element('div', { class: 'row gap wrap' }, this.enableButton, element('span', {}, 'Monitoring '), this.target,
        element('label', { class: 'chk' }, this.follow, 'follow selection')),
      picker.root,
      element('div', { class: 'row gap wrap' }, element('span', { class: 'small' }, 'Vol'), volume, this.muteButton,
        element('span', { class: 'small' }, 'Default input'), defaultSource),
      element('div', { class: 'meter' }, this.meterBar, this.meterPeak), this.meterText,
      element('div', { class: 'small muted' }, 'Inputs feeding this output (each × route gain):'),
      this.table, microphonePicker.root, this.message);
    this.renderTable([]);
  }

  /** Starts the audio (from the user's click). */
  private async enable() {
    try {
      await this.engine.enable();
      this.engine.slice = this.store.slice;
      this.enableButton.textContent = 'Audio on';
      this.enableButton.disabled = true;
      this.update(true);
      const tick = () => { this.meter(); requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
    } catch (error) {
      this.message.textContent = `audio failed: ${(error as Error).message}`;
    }
  }

  /** Follows the station selected in the grid. */
  setSelected(globalPortId: number | null) {
    this.selected = globalPortId;
    if (this.follow.checked) this.setDestination(globalPortId);
  }

  /** Sets the monitored port. */
  private setDestination(globalPortId: number | null) {
    this.destination = globalPortId;
    this.target.textContent = globalPortId ? this.store.portName(globalPortId) : '—';
    this.update(true);
  }

  /** Computes the mix again (after a change of routes or sources) and gives it to the audio graph. */
  update(force = false) {
    const mix: MixEntry[] = this.destination
      ? computeMix(this.store.routesByDestination.get(this.destination), this.destination, globalPortId => this.engine.sourceKind(globalPortId)) : [];
    this.engine.setMix(mix);
    const all = this.destination ? computeMix(this.store.routesByDestination.get(this.destination), this.destination) : [];
    const signature = all.map(entry => `${entry.source}:${entry.gain}:${entry.kind}:${this.engine.sourceKind(entry.source)}`).join(',');
    if (force || signature !== this.mixSignature) { this.mixSignature = signature; this.renderTable(all); }
  }

  /** Sets the source kind of an input port. */
  private async assign(globalPortId: number, kind: SourceKind | 'default') {
    try {
      await this.engine.setSource(globalPortId, kind);
      this.message.textContent = kind === 'mic' ? `microphone → ${this.store.portName(globalPortId)}` : '';
    } catch (error) {
      this.message.textContent = `microphone unavailable: ${(error as Error).message}`;
    }
    this.update(true);
  }

  /** Draws the mix table: each source with its gain, kind and file picker. */
  private renderTable(mix: MixEntry[]) {
    if (!this.destination) { this.table.replaceChildren(element('div', { class: 'muted small' }, 'Select a port to monitor.')); return; }
    if (!mix.length) { this.table.replaceChildren(element('div', { class: 'muted small' }, 'Nothing routed to this output (silence).')); return; }
    const rows = mix.map(entry => {
      const kind = this.engine.sourceKind(entry.source);
      const sourceSelect = element('select', { class: 'inp sm', 'aria-label': `Source of ${this.store.label(entry.source)}` },
        element('option', { value: 'default' }, `default (${this.engine.defaultKind})`),
        ...SOURCE_KINDS.map(kind => element('option', { value: kind }, kind)));
      sourceSelect.value = this.engine.hasOverride(entry.source) ? kind : 'default';
      const file = element('input', { type: 'file', accept: 'audio/*', class: 'file', hidden: kind !== 'file' && sourceSelect.value !== 'file' });
      sourceSelect.addEventListener('change', () => {
        if (sourceSelect.value === 'file') { file.hidden = false; if (!this.engine.fileName(entry.source)) { file.click(); return; } }
        void this.assign(entry.source, sourceSelect.value as SourceKind | 'default');
      });
      file.addEventListener('change', async () => {
        const chosenFile = file.files?.[0];
        if (!chosenFile) return;
        try { await this.engine.loadFile(entry.source, chosenFile); this.message.textContent = `${chosenFile.name} → ${this.store.portName(entry.source)}`; }
        catch (decodeError) { this.message.textContent = `cannot decode ${chosenFile.name}: ${(decodeError as Error).message}`; }
        this.update(true);
      });
      return element('tr', {},
        element('td', {}, this.store.portName(entry.source)),
        element('td', {}, element('i', { class: 'sw', style: `background:var(--rk-${entry.kind})` }), ` ${entry.kind}`),
        element('td', { class: 'num' }, entry.gain.toFixed(2)),
        element('td', {}, sourceSelect, file, this.engine.fileName(entry.source) && kind === 'file'
          ? element('span', { class: 'muted small' }, ` ${this.engine.fileName(entry.source)}`) : null));
    });
    this.table.replaceChildren(element('table', { class: 'tbl' },
      element('thead', {}, element('tr', {}, ...['Input', 'Route', 'Gain', 'Source'].map(heading => element('th', {}, heading)))),
      element('tbody', {}, ...rows)));
  }

  /** Updates the meter (peak with hold, RMS (Root Mean Square)), each animation frame. */
  private meter() {
    const { peak, rms } = this.engine.level();
    this.peakHold = Math.max(peak, this.peakHold * 0.97);
    const position = (level: number) => `${Math.max(0, Math.min(100, (toDecibels(level, -60) + 60) / 60 * 100))}%`;
    this.meterBar.parentElement!.style.setProperty('--fill', position(rms * Math.SQRT2));
    this.meterPeak.style.left = position(this.peakHold);
    this.meterText.textContent = `peak ${toDecibels(this.peakHold, -90).toFixed(1)} dBFS · rms ${toDecibels(rms, -90).toFixed(1)} dBFS`;
  }
}
