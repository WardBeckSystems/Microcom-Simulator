/**
 * The station page (panel.html): one emulated key panel for each URL (Uniform Resource Locator), for example
 * /panel/F01/PNL01,, and the /panels index.
 *
 * Why: the user asked for panels that a person can open in a browser and use as a real intercom station (README.md,
 * "Panels"). This file is the entry of the page.
 */
import '../matrix/style.css';
import { button, element, formatFacility } from '../matrix/dom';
import { KeypanelView } from '../matrix/keypanel';
import { TurretView } from '../matrix/turret';
import { MonitorView } from '../matrix/monitor';
import { Store } from '../matrix/store';
import type { Port } from '../matrix/types';
import { MatrixClient } from '../matrix/ws';
import { resolvePanel } from './route';
import { pageHref, panelHref, panelRoutePath, resolveEngine } from '../local/mode';
import { Voice } from './voice';
import { LISTEN_KINDS, TALK_KINDS } from '../matrix/types';
import { ProximityAgent } from '../m2026/proximity';
import { microcomEnvironment } from '../m2026/view';
import { isM2026 } from '../matrix/panelSvg';
import { askText } from '../ask-text';

/** The state of the page. Why: the views read it. */
const store = new Store();
/** The connection to the engine. Why: it writes into the store and sends the keys. */
const client = new MatrixClient(store);
/** The root element of the page. Why: the page draws into it. */
const app = document.getElementById('app')!;
/** The connection pill (live or reconnecting). Why: the user sees the state of the link. */
const connectionPill = element('span', { class: 'pill off' }, 'connecting…');
let shownGlobalPortId: number | null = null;
let keypanel: KeypanelView | null = null;
let turret: TurretView | null = null;
let monitor: MonitorView | null = null;
/** The intercom audio of the page. Why: the user can talk and listen through the panel. */
const voice = new Voice(store, client);
let renderVoice: () => void = () => {};
// MicroCOM 2026: the acoustic proximity test runs while this page has intercom audio on.
const proximity = new ProximityAgent(store, client, () => (voice.state === 'on' ? voice.globalPortId : null));
proximity.onChange = () => renderVoice();
microcomEnvironment.audioOn = globalPortId => voice.state === 'on' && voice.globalPortId === globalPortId;
/** The brand mark: MicroCOM II, or MicroCOM 2026 for an M2026 panel. Why: the header shows the panel family. */
const brandMark = element('span', { class: 'brand-mark' }, 'MicroCOM II');

/** Shows the connection state in the pill. Why: the store sends the connection topic on a change. */
function renderConnection() {
  connectionPill.className = `pill ${store.connected ? 'on' : 'off'}`;
  connectionPill.textContent = store.connected ? 'live' : 'reconnecting…';
}

/**
 * Gives the link of this panel: the engine's panel link, else the page URL. Why: Copy link and Email link send it.
 */
const shareUrl = () => (shownGlobalPortId && store.panelLinks.get(shownGlobalPortId)) || location.href;

/** Copies the panel link to the clipboard, or shows it in a prompt. Why: the operator sends a panel to a person. */
async function copyLink(control: HTMLButtonElement) {
  try {
    await navigator.clipboard.writeText(shareUrl());
    control.textContent = 'Link copied';
  } catch {
    await askText('Copy this panel link:', shareUrl());
  }
  setTimeout(() => { control.textContent = 'Copy link'; }, 2000);
}

/**
 * Gives a mailto: URL with the panel link and the instructions for the first use. Why: Email link opens the mail
 * program.
 */
function mailto(port: Port): string {
  const name = port.mnemonic.trim() || port.label;
  const body = `Your MicroCOM intercom panel: ${name} (${port.label})\n\n${shareUrl()}\n\n` +
    'Open it in Chrome, Edge or Firefox on the same network. The first time, the browser warns about the ' +
    "matrix's self-signed certificate: choose Advanced, then Proceed. Press 'Join intercom audio' and " +
    'allow the microphone; a headset avoids echo.\n';
  return `mailto:?subject=${encodeURIComponent(`Intercom panel ${name}`)}&body=${encodeURIComponent(body)}`;
}

/**
 * Makes the live intercom card: join or leave, microphone mute, meters, and who this station talks to and hears. Why:
 * the user controls the audio of the panel.
 */
function voiceCard(globalPortId: number): HTMLElement {
  const control = button('Join intercom audio', () => (voice.state === 'on' ? voice.leave() : void voice.join(globalPortId)), { class: 'btn primary' });
  const mute = button('Mute mic', () => voice.setMuted(!voice.muted), { class: 'btn' });
  const microphoneBar = element('i', { class: 'vbar-fill' }), outBar = element('i', { class: 'vbar-fill' });
  const status = element('span', { class: 'small' });
  const talk = element('div', { class: 'small' }), hear = element('div', { class: 'small' });
  const proximityLine = element('div', { class: 'small muted prox-line' });
  const names = (globalPortIds: number[]) => globalPortIds.length ? globalPortIds.map(globalPortId => store.portName(globalPortId)).join(', ') : '—';
  renderVoice = () => {
    control.textContent = voice.state === 'on' ? 'Leave audio' : voice.state === 'starting' ? 'Starting…' : 'Join intercom audio';
    mute.textContent = voice.muted ? 'Unmute mic' : 'Mute mic';
    mute.toggleAttribute('disabled', voice.state !== 'on');
    const out = store.routesBySource.get(globalPortId) ?? [], incoming = store.routesByDestination.get(globalPortId) ?? [];
    const talking = out.filter(route => TALK_KINDS.has(route.kind) && route.gain > 0).map(route => route.destination);
    const hearing = incoming.filter(route => (TALK_KINDS.has(route.kind) || LISTEN_KINDS.has(route.kind) || route.kind === 'pgm') && route.gain > 0).map(route => route.source);
    const talentState = store.talentOf(globalPortId);
    const live = voice.state === 'on' && !voice.muted && (store.port(globalPortId)?.kind === 'ifb'
      ? talentState.mic && !talentState.cough && out.some(route => route.gain > 0) : talking.length > 0);
    status.className = `small vstatus ${live ? 'live' : ''}`;
    status.textContent = voice.state === 'error' ? voice.error
      : voice.state !== 'on' ? 'Audio is off.' : voice.muted ? 'Mic muted.' : live ? 'MIC LIVE' : 'Mic open — no talk key on.';
    const talentPosition = store.port(globalPortId)?.kind === 'ifb';
    const listeners = out.filter(route => route.gain > 0).map(route => route.destination);
    talk.replaceChildren(element('b', {}, talentPosition ? 'Listening to you: ' : 'Talking to: '), names(talentPosition ? listeners : talking));
    hear.replaceChildren(element('b', {}, 'Hearing: '), names(hearing));
    if (voice.state === 'on' && !proximity.running && proximity.status.state === 'off') void proximity.start();
    if (voice.state !== 'on' && proximity.status.state !== 'off') proximity.stop();
    const proximityStatus = proximity.status;
    const nearMe = store.near.filter(pair => pair[0] === globalPortId || pair[1] === globalPortId).map(pair => store.personOf(pair[0] === globalPortId ? pair[1] : pair[0]).name ?? `#${pair[0] === globalPortId ? pair[1] : pair[0]}`);
    proximityLine.textContent = proximityStatus.state === 'off' ? 'Proximity: starts with audio.'
      : proximityStatus.state === 'on' ? `Proximity: listening at ${proximityStatus.rate} Hz · blips played ${proximityStatus.emitted}, measured ${proximityStatus.measured}` +
        `${proximityStatus.lastSnr !== null ? ` (last ${proximityStatus.lastSnr} dB from ${store.portName(proximityStatus.lastEmitter ?? 0)})` : ''}` +
        ` · near: ${nearMe.length ? nearMe.join(', ') : 'none learned yet'}`
      : `Proximity: ${proximityStatus.state}${proximityStatus.note ? ` — ${proximityStatus.note}` : ''}`;
    microphoneBar.style.width = `${Math.min(100, voice.microphoneLevel * 400)}%`;
    outBar.style.width = `${Math.min(100, voice.outputLevel * 400)}%`;
  };
  voice.onChange = renderVoice;
  const why = Voice.supported();
  renderVoice();
  return element('section', { class: 'card voice' }, element('h2', { class: 'card-h' }, 'Intercom audio'),
    element('div', { class: 'vrow' }, control, mute, status),
    why ? element('p', { class: 'err small' }, why) : null,
    element('div', { class: 'vmeters' },
      element('label', { class: 'small' }, 'Mic', element('span', { class: 'vbar' }, microphoneBar)),
      element('label', { class: 'small' }, 'Speaker', element('span', { class: 'vbar' }, outBar))),
    talk, hear, proximityLine,
    element('p', { class: 'muted small' }, 'Your microphone feeds this station; you hear what the matrix routes to it. Use a headset to avoid echo.'));
}

/**
 * Shows the panel of port `globalPortId`: a key panel, or a turret for a talent position, with the voice card and the
 * operator's monitor. Why: the route found one port.
 */
function showPanel(globalPortId: number) {
  shownGlobalPortId = globalPortId;
  const port = store.port(globalPortId)!;
  document.title = `${port.mnemonic.trim() || port.label} · ${port.label} · MicroCOM panel`;
  const keep = new URLSearchParams(location.search);
  keep.delete('p');
  const url = panelHref(port.label, keep);
  if (location.pathname + location.search !== new URL(url, location.href).pathname + new URL(url, location.href).search) history.replaceState(null, '', url);
  const talent = port.kind === 'ifb';
  keypanel = talent ? null : new KeypanelView(store, client);
  turret = talent ? new TurretView(store, client) : null;
  if (turret) turret.onHeadset = level => voice.setOutputGain(level);
  const admin = store.role.admin;
  monitor = admin ? new MonitorView(store) : null;
  const copy = button('Copy link', () => copyLink(copy), { class: 'btn' }) as HTMLButtonElement;
  const mail = element('a', { class: 'btn', href: '#' }, 'Email link');
  mail.addEventListener('click', clickEvent => { clickEvent.preventDefault(); location.href = mailto(port); });
  const header = element('header', { class: 'top' },
    element('div', { class: 'brand' }, brandMark, element('span', { class: 'brand-x' }, 'Panel'),
      element('span', { class: 'brand-sub' }, `${port.label} · ${formatFacility(port.facility)} bus ${port.local}`)),
    connectionPill, element('div', { class: 'spacer' }), copy, mail,
    admin ? element('a', { class: 'btn', href: pageHref('panels') }, 'All panels') : null,
    admin ? element('a', { class: 'btn', href: pageHref('matrix') }, 'Matrix') : null);
  const help = element('p', { class: 'muted small panel-help' }, talent
    ? 'Talent position: your mic can be listened to by the production; hold COUGH (or Space) to mute it. Your earpiece carries program and anyone talking to your IFB.'
    : 'Click a key to latch it, hold it for momentary talk. With the panel focused, keys 1–9, 0 and A–D work too. ' +
      'On a MicroCOM 2026 panel: arrows / Enter / + − move the map, PgUp / PgDn step through what was said, P replays, K acknowledges, [ ] change production.');
  const view = (keypanel?.root ?? turret!.root);
  app.replaceChildren(header, element('main', { class: `panel-main${talent ? ' talent' : ''}` }, view, help, voiceCard(globalPortId),
    monitor ? element('section', { class: 'card panel-mon' }, element('h2', { class: 'card-h' }, 'Simulated monitor (operator)'), monitor.root) : null));
  if (!admin) keypanel?.root.querySelector('.kp-model')?.setAttribute('disabled', '');
  client.requestStation(globalPortId);
  client.requestPanelLink(globalPortId);
  monitor?.setSelected(globalPortId);
  monitor?.update(true);
  view.focus({ preventScroll: true });
}

/** Shows the index of all ports that have keys, by facility, with a filter. Why: the operator picks a panel. */
function showIndex() {
  document.title = 'MicroCOM panels';
  const byFacility = new Map<number, Port[]>();
  for (const port of store.ports) {
    if (!(port.hasKeys || (port.termType && port.termType !== '0'))) continue;
    (byFacility.get(port.facility) ?? byFacility.set(port.facility, []).get(port.facility)!).push(port);
  }
  const filter = element('input', { class: 'inp', type: 'search', placeholder: 'Filter panels (facility, port, mnemonic)…' }) as HTMLInputElement;
  const list = element('div', { class: 'panel-index' });
  const render = () => {
    const query = filter.value.trim().toUpperCase();
    list.replaceChildren(...[...byFacility.entries()].map(([facilityIndex, facilityPorts]) => {
      const hits = facilityPorts.filter(port => !query || `${port.label} ${port.mnemonic}`.toUpperCase().includes(query));
      return hits.length ? element('section', { class: 'card' }, element('h2', { class: 'card-h' }, formatFacility(facilityIndex)),
        element('div', { class: 'panel-links' }, ...hits.map(port => element('a', { href: panelHref(port.label), class: 'panel-link' },
          element('b', {}, port.mnemonic.trim() || '—'), element('span', { class: 'mono small' }, port.label.split(' ')[1]))))) : null;
    }).filter((entry): entry is HTMLElement => !!entry));
  };
  filter.addEventListener('input', render);
  app.replaceChildren(element('header', { class: 'top' },
    element('div', { class: 'brand' }, element('span', { class: 'brand-mark' }, 'MicroCOM II'), element('span', { class: 'brand-x' }, 'Panels')),
    connectionPill, element('div', { class: 'spacer' }), element('a', { class: 'btn', href: pageHref('matrix') }, 'Matrix')),
  element('main', { class: 'panel-main' }, filter, list));
  render();
}

/** Shows the page of the URL: a panel, the index, or "No such panel". Why: the first snapshot routes the page. */
function route() {
  const resolved = resolvePanel(panelRoutePath(), store.ports);
  if (resolved.kind === 'panel') { if (shownGlobalPortId !== resolved.globalPortId) showPanel(resolved.globalPortId); return; }
  if (resolved.kind === 'index') { showIndex(); return; }
  app.replaceChildren(element('main', { class: 'panel-main' }, element('h1', {}, 'No such panel'),
    element('p', {}, `Nothing matches “${resolved.what}”. `, element('a', { href: pageHref('panels') }, 'See all panels.'))));
}

/** True after the first route. Why: later snapshots do not route the page again. */
let routed = false;
store.subscribe(topic => {
  switch (topic) {
    case 'snapshot':
      if (!routed) {
        routed = true;
        // A panel link unlocks one station only. Always show that station.
        if (!store.role.admin && store.role.gid) showPanel(store.role.gid); else route();
      }
      if (shownGlobalPortId) { client.requestStation(shownGlobalPortId); monitor?.update(true); }
      break;
    case 'routes': keypanel?.updateLamps(); turret?.updateLive(); monitor?.update(); renderVoice(); break;
    case 'station':
      if (store.station?.gid === shownGlobalPortId) {
        keypanel?.render();
        if (turret && shownGlobalPortId) turret.render(shownGlobalPortId);
        brandMark.textContent = isM2026(store.station.panelModel) ? 'MicroCOM 2026' : 'MicroCOM II';
      }
      break;
    case 'near': renderVoice(); break;
    case 'levels': turret?.updateLive(); break;
    case 'conn': renderConnection(); break;
  }
});
renderConnection();
void resolveEngine().then(() => client.connect());
