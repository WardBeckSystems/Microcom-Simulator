/**
 * The entry of the matrix page (matrix.html): it connects the WebSocket client and the store to the views.
 *
 * Why a separate file: it is the entry of the page. The views are in their own files.
 */
import './style.css';
import { button, element, formatFacility, panel } from './dom';
import { ExtendedKeysView } from './extkeys';
import { FacilityView } from './facility';
import { GridView } from './grid';
import { KeypanelView } from './keypanel';
import { TurretView } from './turret';
import { LogView } from './log';
import { MonitorView } from './monitor';
import { PortsView } from './ports';
import { Store } from './store';
import { panelHref, resolveEngine } from '../local/mode';
import { MatrixClient } from './ws';

const store = new Store();
const client = new MatrixClient(store);

/**
 * The UI (User Interface) state that the page keeps in localStorage: the production filter and the selected station.
 */
const ui = { facility: -1, selected: null as number | null };
try {
  const saved = JSON.parse(localStorage.getItem('mcom-matrix-ui') ?? '{}');
  if (typeof saved.facility === 'number') ui.facility = saved.facility;
  if (typeof saved.selected === 'number') ui.selected = saved.selected;
} catch { /* No storage. */ }
/** Saves the UI state. */
const persist = () => {
  try { localStorage.setItem('mcom-matrix-ui', JSON.stringify(ui)); } catch { /* Ignore the error. */ }
};

// ---- Header ------------------------------------------------------------------------------
const connectionPill = element('span', { class: 'pill off' }, 'connecting…');
const title = element('span', { class: 'brand-sub' }, '');
const counts = element('div', { class: 'counts' });
const facilitySelect = element('select', { class: 'inp', 'aria-label': 'Facility' }, element('option', { value: '-1' }, 'All facilities'));
const errorBox = element('span', { class: 'err small' });
facilitySelect.addEventListener('change', () => setFacility(Number(facilitySelect.value)));
const header = element('header', { class: 'top' },
  element('div', { class: 'brand' }, element('span', { class: 'brand-mark' }, 'MicroCOM II'), element('span', { class: 'brand-x' }, 'Matrix'), title),
  connectionPill, counts,
  element('div', { class: 'spacer' }), errorBox,
  element('label', { class: 'small muted' }, 'Facility '), facilitySelect,
  button('Clear all keys', () => {
    if (confirm('Release every latched key and external trigger on the whole matrix?')) client.send({ t: 'clear' });
  }, { class: 'btn danger' }));

/**
 * Draws the counts: routes, keys on, relays closed, MCOM (MicroCOM (the Ward-Beck intercom matrix and its assignment
 * software)) links.
 */
function renderCounts() {
  const count = (value: number | string, label: string, className = '') => element('span', { class: `count ${className}` }, element('b', {}, String(value)), ` ${label}`);
  counts.replaceChildren(
    count(store.activeRouteCount(), 'routes'),
    count(store.active.size, 'keys on'),
    count(store.closedRelayCount(), 'relays closed', store.closedRelayCount() ? 'warn' : ''),
    count(`${store.connectedLinkCount()}/${store.links.size}`, 'MCOM links', store.connectedLinkCount() ? 'ok' : ''));
}

/** Draws the connection pill. */
function renderConnection() {
  connectionPill.className = `pill ${store.connected ? 'on' : 'off'}`;
  connectionPill.textContent = store.connected ? 'live' : 'reconnecting…';
}

// ---- Views ---------------------------------------------------------------------------------
const grid = new GridView(store);
const ports = new PortsView(store);
const keypanel = new KeypanelView(store, client);
const turret = new TurretView(store, client);
const extkeys = new ExtendedKeysView(store, client);
const facility = new FacilityView(store, client);
const log = new LogView(store);
const monitor = new MonitorView(store);

grid.onSelect = globalPortId => select(globalPortId);
ports.onSelect = globalPortId => select(globalPortId);

const gridPanel = panel('Crosspoints', grid.root);
const portsPanel = panel('Ports', ports.root);
const keysPanel = panel('Keypanel', keypanel.root, turret.root);
/** Gives true when the port is a talent (IFB (Interruptible Foldback)) port. */
const isTalent = (globalPortId: number | null) => !!globalPortId && store.port(globalPortId)?.kind === 'ifb';
/** Shows the turret for a talent port, else the key panel. */
function showStationView() {
  const talent = isTalent(ui.selected);
  keypanel.root.hidden = talent;
  turret.root.hidden = !talent;
  if (talent && ui.selected) turret.render(ui.selected);
}
const extendedKeysPanel = panel('Extended keys', extkeys.root);
const facilityPanel = panel('Facility', facility.root);
const logPanel = panel('Event log', log.root);
const monitorPanel = panel('Monitor', monitor.root);
gridPanel.root.classList.add('a-grid');
portsPanel.root.classList.add('a-ports');
keysPanel.root.classList.add('a-kp');
extendedKeysPanel.root.classList.add('a-ext');
facilityPanel.root.classList.add('a-fac');
logPanel.root.classList.add('a-log');
monitorPanel.root.classList.add('a-mon');
const openPanel = element('a', { class: 'btn small open-panel', target: '_blank', rel: 'noopener', title: 'Open this station on its own page (shareable link)' }, 'Open panel ↗');
const shareButton = button('Share link', () => { if (ui.selected) client.requestPanelLink(ui.selected); }, { class: 'btn small', title: 'Get a link that opens only this panel (for email)' });
const shareBox = element('div', { class: 'share-box', hidden: '' });
keysPanel.head.append(element('span', { class: 'muted small' }, 'click = latch · hold = momentary · keys 1–9 0 A–D'), element('span', { class: 'spacer' }), shareButton, openPanel);
keysPanel.body.prepend(shareBox);

/** Shows the panel link of station `globalPortId` in the share box, with Copy and Email. */
function showShare(globalPortId: number, url: string) {
  const port = store.port(globalPortId);
  if (!port || globalPortId !== ui.selected) return;
  const name = port.mnemonic.trim() || port.label;
  const input = element('input', { class: 'inp mono', readonly: '', value: url }) as HTMLInputElement;
  const body = `Your MicroCOM intercom panel: ${name} (${port.label})\n\n${url}\n\nOpen it on the same network. ` +
    "The first time, accept the matrix's self-signed certificate (Advanced → Proceed), then press " +
    "'Join intercom audio' and allow the microphone. A headset avoids echo.\n";
  const copy = button('Copy', async () => {
    try { await navigator.clipboard.writeText(url); copy.textContent = 'Copied'; } catch { input.select(); }
  }, { class: 'btn small' });
  shareBox.replaceChildren(element('b', { class: 'small' }, `Link for ${name} — opens only this panel:`), input, copy,
    element('a', { class: 'btn small', href: `mailto:?subject=${encodeURIComponent(`Intercom panel ${name}`)}&body=${encodeURIComponent(body)}` }, 'Email'),
    button('×', () => { shareBox.hidden = true; }, { class: 'btn small', title: 'Close' }));
  shareBox.hidden = false;
  input.select();
}
gridPanel.head.append(element('span', { class: 'muted small' }, 'rows = sources (inputs) · columns = destinations (outputs) · wheel zoom · drag pan · click selects source'));

const app = element('main', { class: 'layout' }, gridPanel.root, keysPanel.root, monitorPanel.root, portsPanel.root, facilityPanel.root, extendedKeysPanel.root, logPanel.root);
document.getElementById('app')!.replaceChildren(header, app);

// ---- Selection --------------------------------------------------------------------------------
/** Gives the production of the production panel: the filter, else the production of the selection. */
function facilityForPanel() {
  return ui.facility >= 0 ? ui.facility : ui.selected ? store.facilityOf(ui.selected) : 0;
}

/** Selects station `globalPortId` in each view and asks the engine for its station view. */
function select(globalPortId: number) {
  if (!store.port(globalPortId)) return;
  ui.selected = globalPortId;
  persist();
  openPanel.setAttribute('href', panelHref(store.port(globalPortId)!.label));
  shareBox.hidden = true;
  client.requestStation(globalPortId);
  grid.setSelected(globalPortId);
  ports.setSelected(globalPortId);
  monitor.setSelected(globalPortId);
  extkeys.setStation(globalPortId);
  if (facility.facility !== facilityForPanel()) facility.setFacility(facilityForPanel());
}

/** Sets the production filter (-1 = all) in each view. */
function setFacility(facilityIndex: number) {
  ui.facility = facilityIndex;
  persist();
  facilitySelect.value = String(facilityIndex);
  grid.setFacility(facilityIndex);
  ports.setFacility(facilityIndex);
  facility.setFacility(facilityForPanel());
  if (facilityIndex >= 0 && (!ui.selected || store.facilityOf(ui.selected) !== facilityIndex)) select(store.globalPortId(facilityIndex, 1));
}

// ---- Store wiring ------------------------------------------------------------------------------
/** True until the first snapshot. */
let first = true;
store.subscribe(topic => {
  switch (topic) {
    case 'snapshot':
      title.textContent = store.profile ? `${store.profile.name} · ${store.profile.ports} ports · ${store.profile.facilities}×${store.profile.slice}` : '';
      if (facilitySelect.options.length !== store.facilityCount + 1) {
        facilitySelect.replaceChildren(element('option', { value: '-1' }, 'All facilities'),
          ...Array.from({ length: store.facilityCount }, (_, facilityIndex) => element('option', { value: facilityIndex }, formatFacility(facilityIndex))));
      }
      if (ui.facility >= store.facilityCount) ui.facility = -1;
      facilitySelect.value = String(ui.facility);
      renderCounts();
      log.reset();
      if (first) {
        first = false;
        grid.facility = ui.facility;
        grid.fit();
        ports.facility = ui.facility;
        select(ui.selected && store.port(ui.selected) ? ui.selected : 1);
      }
      grid.draw();
      ports.render();
      facility.setFacility(facilityForPanel());
      extkeys.refresh();
      monitor.update(true);
      break;
    case 'routes':
      renderCounts();
      grid.draw();
      ports.updateTally();
      facility.renderLive();
      keypanel.updateLamps();
      turret.updateLive();
      monitor.update();
      break;
    case 'event': {
      const event = store.events[store.events.length - 1];
      if (event) log.add(event);
      break;
    }
    case 'links':
      renderCounts();
      facility.renderLink();
      break;
    case 'station':
      if (!store.station || store.station.gid === ui.selected) { keypanel.render(); showStationView(); }
      break;
    case 'levels':
      if (isTalent(ui.selected)) turret.updateLive();
      break;
    case 'error':
      errorBox.textContent = store.lastError;
      setTimeout(() => { if (errorBox.textContent === store.lastError) errorBox.textContent = ''; }, 6000);
      break;
    case 'conn':
      renderConnection();
      break;
    case 'panellink': {
      const links = store.panelLinks;
      if (ui.selected && links.has(ui.selected)) showShare(ui.selected, links.get(ui.selected)!);
      break;
    }
  }
});

renderConnection();
void resolveEngine().then(() => client.connect());

// A hook for debugging and automation.
(window as unknown as { mcom: unknown }).mcom = { store, client, select, setFacility, grid, monitor };
