/**
 * The key strip (strip.html): the keys of one station in a single row, small enough for a taskbar (the APK.audio OS
 * footer frames it).
 *
 * It uses the same engine, the same client and the same keys as the full panel page. A click latches a key; a hold
 * is momentary. The lamps follow the engine's `active` set. A key whose target talks to you glows amber. 🎧 joins the
 * intercom audio. ⤢ asks the frame to open the full panel.
 *
 *   strip.html?p=PROD01/PNL02&keys=12     the station and the number of keys (default: the remembered station, 12)
 *
 * In a frame, it tells its parent what it needs: { source: 'microcom-strip', width, station, calling, open? }. A
 * frame with less room tells it, { source: 'apkos-footer', room }. The strip then shows fewer keys and is not cut at
 * the end, where 🎧 and ⤢ are.
 *
 * Why: the strip lets a person keep the intercom keys on screen beside other work (README.md, `strip.html`). This
 * file is the entry of the page.
 */
import './style.css';
import { el } from '../matrix/dom';
import { HOLD_MS } from '../matrix/keypanel';
import { Store } from '../matrix/store';
import { TALK_KINDS } from '../matrix/types';
import { MatrixClient } from '../matrix/ws';
import { panelHref, resolveEngine } from '../local/mode';
import { Voice } from '../panel/voice';
import { chooseStation, DEFAULT_KEYS, keysThatFit, panelPorts, STATION_KEY, stationName, stripKeys, type StripKey } from './model';
import { isFrameToStrip, parentOrigin, stripMessage, type StripToFrame } from './wire';

/** The URL parameters (?p=, ?keys=). Why: a link picks the station and the key count. */
const params = new URLSearchParams(location.search);
/** The maximum number of keys (1 … 64, default DEFAULT_KEYS). Why: the strip shows max. this many. */
const maxKeys = Math.max(1, Math.min(64, Number(params.get('keys')) || DEFAULT_KEYS));

/** The state of the page. Why: the strip reads the station and the routes. */
const store = new Store();
/** The connection to the engine. Why: it sends the keys. */
const client = new MatrixClient(store);
/** The intercom audio. Why: the 🎧 button. */
const voice = new Voice(store, client);
/** The root element. Why: the strip draws into it and measures its width. */
const app = document.getElementById('app')!;

/** The gid of the station of the strip. Why: the keys act on it. */
let gid: number | null = null;
/** The room that the frame gives, in px (null = no limit). Why: `renderKeys` fits the keys into it. */
let room: number | null = null;
/** The keys that the strip shows. Why: the lamps and the calling count use them. */
let keys: StripKey[] = [];
/** The button of each key slot. Why: `updateLamps` sets their classes. */
const keyEls = new Map<number, HTMLButtonElement>();
/** The slots that are held (momentary). Why: their lamps show 'press' before the engine answers. */
const held = new Set<number>();

/** Gives the remembered station label, or null. Why: `chooseStation` uses it. */
const remembered = () => { try { return localStorage.getItem(STATION_KEY); } catch { return null; } };
/** Remembers the station label. Why: the strip opens on it next time. */
const remember = (label: string) => { try { localStorage.setItem(STATION_KEY, label); } catch { /* Private window. */ } };

/** The station picker. Why: the user picks the panel of the keys. */
const picker = el('select', { class: 'st-pick', title: 'Your station — the panel these keys are on' }) as HTMLSelectElement;
picker.addEventListener('change', () => {
  const g = Number(picker.value);
  const p = store.port(g);
  if (!p) return;
  remember(p.label);
  setStation(g);
});
/** The row of the keys. Why: `renderKeys` fills it. */
const row = el('div', { class: 'st-keys' });
/** The 🎧 button: join or leave the intercom audio. Why: the user talks and listens through the strip. */
const audio = el('button', { type: 'button', class: 'st-btn', title: 'Join the intercom audio: your microphone into this station, what the matrix routes to it out of your speakers' }, '🎧') as HTMLButtonElement;
audio.addEventListener('click', () => (voice.state === 'on' ? voice.leave() : gid !== null && void voice.join(gid)));
/** The ⤢ button: open the full panel. Why: the strip shows only some keys. */
const open = el('button', { type: 'button', class: 'st-btn', title: 'Open the full panel' }, '⤢') as HTMLButtonElement;
open.addEventListener('click', () => {
  const p = gid !== null ? store.port(gid) : null;
  if (!p) return;
  // In a frame, the frame decides where the panel opens. Alone, the strip opens the panel page.
  if (window.parent !== window) tell({ open: 'panel', p: p.label.replace(' ', '/') });
  else location.href = panelHref(p.label);
});
/** The connection lamp. Why: the user sees the state of the link. */
const conn = el('span', { class: 'st-conn off', title: 'connecting to the matrix…' });
app.replaceChildren(el('div', { class: 'strip' }, conn, picker, row, audio, open));

/** The origin of the framing page. Why: `tell` posts only to it. */
const PARENT = parentOrigin((location as Location & { ancestorOrigins?: ArrayLike<string> }).ancestorOrigins, document.referrer);

/**
 * Tells the frame the width, the station and the calling keys of the strip. Why: the footer sizes the strip and
 * shows calls.
 */
function tell(extra: Pick<StripToFrame, 'open' | 'p'> = {}) {
  if (window.parent === window) return;
  const p = gid !== null ? store.port(gid) : null;
  const calling = keys.filter(k => isCalling(k)).length;
  window.parent.postMessage(stripMessage(Math.ceil(app.scrollWidth), p?.label ?? null, calling, extra), PARENT);
}

/** Fills the station picker with the panels. Why: a snapshot can change the ports. */
function fillPicker() {
  const panels = panelPorts(store.ports.filter(Boolean));
  picker.replaceChildren(...panels.map(p => el('option', { value: p.gid }, stationName(p))));
  if (gid !== null) picker.value = String(gid);
}

/**
 * Changes the station of the strip and asks the engine for its keys. Why: the picker and the first snapshot set it.
 */
function setStation(g: number) {
  if (voice.state === 'on' && voice.gid !== g) voice.leave();
  gid = g;
  picker.value = String(g);
  row.replaceChildren(el('span', { class: 'st-wait' }, '…'));
  client.requestStation(g);
}

/**
 * Draws the keys of the station that fit into the room. Why: a new station, a new room or a station message changes
 * the keys.
 */
function renderKeys() {
  const st = store.station;
  if (!st || st.gid !== gid) return;
  // The width of all but the keys: the width of the strip minus the width of the key row.
  const chrome = Math.ceil(app.scrollWidth - row.scrollWidth) + 8;
  keys = stripKeys(st, keysThatFit(room, chrome, maxKeys), x => store.portName(x));
  keyEls.clear();
  row.replaceChildren(...keys.map(k => {
    const b = el('button', { type: 'button', class: 'st-key', title: k.title }, el('span', { class: 'led' }), el('span', { class: 'lg' }, k.legend)) as HTMLButtonElement;
    bindKey(b, k.slot);
    keyEls.set(k.slot, b);
    return b;
  }));
  if (!keys.length) row.replaceChildren(el('span', { class: 'st-wait' }, 'no keys'));
  updateLamps();
}

/**
 * Connects a key button: a click latches; a hold longer than HOLD_MS is momentary and releases when let go (as on the
 * panel page). Why: the same key action as the panel page.
 */
function bindKey(b: HTMLButtonElement, slot: number) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pressed = false;
  let down = false;
  b.addEventListener('pointerdown', ev => {
    if (ev.button !== 0 || gid === null) return;
    ev.preventDefault();
    b.setPointerCapture(ev.pointerId);
    down = true;
    pressed = false;
    const g = gid;
    timer = setTimeout(() => {
      pressed = true;
      held.add(slot);
      client.key(g, slot, 'press');
      updateLamps();
    }, HOLD_MS);
  });
  const end = (cancel: boolean) => {
    if (!down || gid === null) return;
    down = false;
    if (timer) clearTimeout(timer);
    timer = null;
    if (pressed) {
      held.delete(slot);
      client.key(gid, slot, 'release');
    } else if (!cancel) client.key(gid, slot, 'toggle');
    pressed = false;
    updateLamps();
  };
  b.addEventListener('pointerup', () => end(false));
  b.addEventListener('pointercancel', () => end(true));
}

/** Tells if the target of a key talks to this station now. Why: a calling key glows amber. */
function isCalling(k: StripKey): boolean {
  if (gid === null || k.target === null) return false;
  const r = store.route(k.target, gid);
  return !!r && r.gain > 0 && TALK_KINDS.has(r.kind);
}

/** Sets the lamp classes of the keys and tells the frame. Why: the routes change the lamps. */
function updateLamps() {
  if (gid === null) return;
  for (const k of keys) {
    const b = keyEls.get(k.slot);
    if (!b) continue;
    const on = held.has(k.slot) ? 'press' : store.isActive(gid, k.slot);
    b.classList.toggle('latch', on === 'latch');
    b.classList.toggle('press', on === 'press');
    b.classList.toggle('calling', isCalling(k));
  }
  tell();
}

/** Shows the audio state on the 🎧 button. Why: the voice tells each change. */
function renderAudio() {
  audio.classList.toggle('on', voice.state === 'on');
  audio.classList.toggle('muted', voice.state === 'on' && voice.muted);
  audio.title = voice.state === 'on' ? 'Intercom audio is on — click to leave' : voice.state === 'error' ? voice.error : 'Join the intercom audio';
}
voice.onChange = renderAudio;

store.subscribe(topic => {
  switch (topic) {
    case 'snapshot': {
      fillPicker();
      if (gid === null) {
        const p = chooseStation(store.ports.filter(Boolean), params.get('p'), remembered());
        if (p) setStation(p.gid);
        else row.replaceChildren(el('span', { class: 'st-wait' }, 'no panels'));
      } else client.requestStation(gid);
      break;
    }
    case 'station': renderKeys(); break;
    case 'routes': updateLamps(); break;
    case 'conn':
      conn.className = `st-conn ${store.connected ? 'on' : 'off'}`;
      conn.title = store.connected ? 'live' : 'reconnecting…';
      break;
  }
});
addEventListener('resize', () => tell());
addEventListener('message', ev => {
  if (ev.source !== window.parent || !isFrameToStrip(ev.data)) return;
  if (room === ev.data.room) return;
  room = ev.data.room;
  renderKeys();
});
void resolveEngine().then(() => client.connect());
