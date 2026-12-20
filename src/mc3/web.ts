/**
 * MicroCOM III in the browser (the entry of mc3.html): the canvas text-mode screen, the PC keyboard map, the
 * speaker, and the printer as a download.
 *
 * Why: the user asked for the assignment software in the MicroCOM II look, for the large virtual matrix (README.md,
 * "MicroCOM III"). This file connects the App to the page.
 */
import { CanvasRenderer } from './canvas';
import { App } from './core/app';
import { keyOf } from './webkeys';
import { openSocket, resolveEngine } from '../local/mode';

/** The canvas of the screen. Why: the renderer draws on it and it takes the keys. */
const canvas = document.getElementById('screen') as HTMLCanvasElement;
/** The hint line under the screen. Why: it tells the user to click the screen, or which keys replace F1 … F10. */
const hint = document.getElementById('hint') as HTMLElement;

/** The URL (Uniform Resource Locator) parameters (`?prod=`, `?ws=`). Why: a link can open a production or an engine. */
const params = new URLSearchParams(location.search);
/** The production of the last visit (localStorage 'mc3.prod'). Why: the page opens where the user stopped. */
const stored = (() => { try { return localStorage.getItem('mc3.prod'); } catch { return null; } })();
/** The first production (0-based): `?prod=`, else the last visit, else 1. Why: the App starts with it. */
const production = Number(params.get('prod') ?? stored ?? '1') - 1;
/** The URL of the engine: `?ws=`, else /ws on this host. Why: the App connects to it. */
const webSocketAddress = params.get('ws') ?? `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws`;

/** The audio context of the beep, made at the first beep. Why: browsers allow audio only after a user action. */
let audio: AudioContext | null = null;
/**
 * Plays the PC speaker beep: a square wave at 1193180/5000 hertz (about 239 hertz) for 110 milliseconds. Why: the Host beep of the
 * App.
 */
function beep() {
  try {
    audio ??= new AudioContext();
    const oscillator = audio.createOscillator();
    const gain = audio.createGain();
    oscillator.type = 'square';
    oscillator.frequency.value = 1193180 / 5000;
    gain.gain.value = 0.05;
    oscillator.connect(gain).connect(audio.destination);
    oscillator.start();
    oscillator.stop(audio.currentTime + 0.11);
  } catch { /* No audio. */ }
}

/**
 * Downloads a printout as a text file (one byte for each character) and gives its name. Why: the Host print of the
 * App.
 */
function download(name: string, text: string): string {
  const bytes = Uint8Array.from(text, character => character.charCodeAt(0) & 0xff);
  const url = URL.createObjectURL(new Blob([bytes], { type: 'text/plain' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  return `${name} (download)`;
}

/**
 * The App of this page. On quit, the screen shows a message, and a key loads the page again. Why: one session for
 * each page.
 */
const app = new App({
  url: webSocketAddress,
  factory: address => openSocket(address) as never,
  server: location.host || 'engine',
  production: Number.isFinite(production) ? production : 0,
  host: {
    beep,
    print: download,
    quit: () => {
      const screen = app.runtime.screen;
      screen.fill(0, 0, 24, 79, 0x07);
      screen.put(0, 0, 0x07, 'MicroCOM III terminated.');
      screen.put(2, 0, 0x07, 'Press any key to restart.');
      screen.setCursor(3, 0, true);
      addEventListener('keydown', () => location.reload(), { once: true });
    },
  },
});
(window as unknown as { mc3: App }).mc3 = app;

/** The renderer of the screen on the canvas. Why: it draws each change. */
const renderer = new CanvasRenderer(canvas, app.runtime.screen);
/** Fits the screen into the window. Why: the page calls it on a resize and when the fonts are ready. */
const fit = () => renderer.resize(window.innerWidth - 16, window.innerHeight - 40);
addEventListener('resize', fit);
fit();
// A real VGA (Video Graphics Array) font can arrive after the first draw.
void document.fonts?.ready.then(() => fit());

// Keep the active production for the next visit.
let lastProduction = app.workspace.current;
app.runtime.screen.onChange(() => {
  if (app.workspace.current !== lastProduction) {
    lastProduction = app.workspace.current;
    try { localStorage.setItem('mc3.prod', String(lastProduction + 1)); } catch { /* Private mode. */ }
  }
});

// ---- The keyboard --------------------------------------------------------------------------------
canvas.addEventListener('keydown', error => {
  const key = keyOf(error);
  if (key === null) return;
  error.preventDefault();
  error.stopPropagation();
  app.runtime.push(key);
});
canvas.addEventListener('paste', error => {
  const text = error.clipboardData?.getData('text') ?? '';
  error.preventDefault();
  const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });
  for (const grapheme of segmenter.segment(text.replace(/[\r\n]+/g, ''))) app.runtime.push(grapheme.segment);
});
// While the screen has the focus, stop the browser actions of F1 (help), F5 (reload) and the other function keys.
addEventListener('keydown', error => { if (document.activeElement === canvas && /^F\d+$/.test(error.key)) error.preventDefault(); });
addEventListener('help', error => error.preventDefault());

/** Shows the hint for the focus state. Why: the user must click the screen to type. */
const focusHint = () => { hint.textContent = document.activeElement === canvas ? 'Alt+1..Alt+0 = F1..F10   Shift+F6/F7   Ctrl+Enter' : 'Click the screen to type'; };
canvas.addEventListener('focus', focusHint);
canvas.addEventListener('blur', focusHint);
canvas.addEventListener('mousedown', () => canvas.focus());
canvas.focus();
focusHint();

app.runtime.start();
void resolveEngine().then(() => app.run());
