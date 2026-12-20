/**
 * The page of the emulated PC (emu.html): it runs the visitor's own copy of MCOM.EXE (never hosted here) on the
 * TypeScript 8086. Drive C: stays in this browser. COM1 goes to a simulated frame or to the frame of the engine in
 * the browser.
 *
 * Why a separate file: it is the entry of emu.html. It builds the page and connects the parts of src/emu/.
 */
import './emu.css';
import { VRAM } from './bios';
import { CP437, typedCodePage437 } from '../mc3/core/cp437';
import { Drive, type FileNode } from './drive';
import { browserKey, KEY_TOKENS, SCAN } from './keys';
import { hasEngineLink, type LinkChoice, openBackend } from './link';
import { realClock } from './machine';
import { Pc } from './pc';
import { Screen } from './screen';
import { autosave, loadDrive, saveDrive } from './store';

/** The size of MCOM.EXE v3.20, in bytes. Why: the status names the version, or gives the size of another file. */
const KNOWN_SIZE = 198_167;
/** The path of MCOM.EXE on drive C:. */
const EXECUTABLE_PATH = 'MICROCOM\\MCOM.EXE';
/** The maximum lines kept in the serial log. */
const SERIAL_KEEP = 4000;

// ---- Small DOM (Document Object Model) helper -------------------------------------------------------------------------
/** A child for `element`: a node, text, or nothing. */
type Child = Node | string | null | undefined | false;
/** Makes an element with attributes and children. */
function element<TagName extends keyof HTMLElementTagNameMap>(tag: TagName, attributes: Record<string, string> = {}, ...children: Child[]): HTMLElementTagNameMap[TagName] {
  const created = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) created.setAttribute(name, value);
  for (const child of children) if (child) created.append(child);
  return created;
}
/** Makes a button that calls `onClick`. */
const button = (label: string, onClick: () => void, className = '') => {
  const created = element('button', { type: 'button', class: className }, label);
  created.addEventListener('click', onClick);
  return created;
};
/** Downloads bytes or text as a file. */
function download(name: string, data: Uint8Array | string, type = 'application/octet-stream') {
  const blob = new Blob([typeof data === 'string' ? data : data.slice()], { type });
  const anchor = element('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(anchor);
  anchor.click();
  setTimeout(() => { URL.revokeObjectURL(anchor.href); anchor.remove(); }, 1000);
}
/** Gives CP437 bytes as text (keeps tabs and line ends). */
const codePage437Text = (data: Uint8Array) => Array.from(data, code => (code === 10 || code === 13 || code === 9 ? String.fromCharCode(code) : CP437[code])).join('');

// ---- State -----------------------------------------------------------------------------------
let drive = new Drive();
let pc: Pc | null = null;
let runToken = 0;
const serialLines: string[] = [];
let printed: number[] = [];
const params = new URLSearchParams(location.search);

/** Gives the COM1 choice from ?com1= (prodNN, none, sim[:options]); else the engine, or the simulator. */
function initialLink(): LinkChoice {
  const choice = (params.get('com1') ?? '').toLowerCase();
  const production = /^prod(\d\d)$/.exec(choice);
  if (production && hasEngineLink) return { kind: 'engine', facility: Number(production[1]) - 1 };
  if (choice === 'none') return { kind: 'none' };
  if (choice.startsWith('sim')) return { kind: 'sim', options: choice.slice(4) };
  return hasEngineLink ? { kind: 'engine', facility: 0 } : { kind: 'sim' };
}
let link = initialLink();

// ---- Layout ------------------------------------------------------------------------------------
const app = document.getElementById('app')!;
app.textContent = '';
const status = element('span', { class: 'pill' }, 'no program');
const header = element('header', { class: 'top' },
  element('div', { class: 'brand' }, 'MicroCOM II ', element('span', {}, 'Assignment Software')),
  element('div', { class: 'sub' }, 'the original DOS program on an emulated 8086 PC, in your browser'),
  element('div', { class: 'spacer' }), status);

const canvas = element('canvas', { tabindex: '0', 'aria-label': 'Emulated PC screen. Click, then type.' });
const screen = new Screen(canvas);
const overlay = element('div', { class: 'overlay', hidden: '' });
const typein = element('textarea', { class: 'typein', 'aria-label': 'Type into the PC', autocapitalize: 'off', autocomplete: 'off', spellcheck: 'false' });
const monitor = element('div', { class: 'monitor' }, canvas, element('div', { class: 'focus-hint' }, 'click the screen to type'), overlay, typein);

const keyBar = element('div', { class: 'keys', role: 'toolbar', 'aria-label': 'PC keys' });
const BAR: [string, number][] = [
  ['F1', KEY_TOKENS.F1], ['F2', KEY_TOKENS.F2], ['F3', KEY_TOKENS.F3], ['F4', KEY_TOKENS.F4], ['F5', KEY_TOKENS.F5],
  ['F6', KEY_TOKENS.F6], ['F7', KEY_TOKENS.F7], ['F8', KEY_TOKENS.F8], ['F9', KEY_TOKENS.F9], ['F10', KEY_TOKENS.F10],
  ['⇧F6', KEY_TOKENS.SF6], ['⇧F7', KEY_TOKENS.SF7], ['Esc', KEY_TOKENS.ESC], ['Enter', KEY_TOKENS.ENTER],
  ['Tab', KEY_TOKENS.TAB], ['⇧Tab', KEY_TOKENS.STAB], ['←', KEY_TOKENS.LEFT], ['↑', KEY_TOKENS.UP], ['↓', KEY_TOKENS.DOWN],
  ['→', KEY_TOKENS.RIGHT], ['Home', KEY_TOKENS.HOME], ['End', KEY_TOKENS.END], ['PgUp', KEY_TOKENS.PGUP],
  ['PgDn', KEY_TOKENS.PGDN], ['Ins', KEY_TOKENS.INS], ['Del', KEY_TOKENS.DEL], ['Bksp', KEY_TOKENS.BKSP],
];
for (const [label, code] of BAR) {
  const keyButton = element('button', { type: 'button', title: `Send ${label}` }, label);
  keyButton.addEventListener('pointerdown', pointerEvent => { pointerEvent.preventDefault(); sendKey(code, label.startsWith('⇧') ? 0x02 : 0); });
  keyButton.addEventListener('keydown', keyEvent => { if (keyEvent.key === 'Enter' || keyEvent.key === ' ') { keyEvent.preventDefault(); sendKey(code); } });
  keyBar.append(keyButton);
}
const keyboardButton = element('button', { type: 'button', title: 'Show the on-screen keyboard (phones and tablets)' }, '⌨ Type');
keyboardButton.addEventListener('click', () => typein.focus());
keyBar.append(keyboardButton);

// The COM1 panel.
const linkSelect = element('select', { 'aria-label': 'COM1' });
linkSelect.append(element('option', { value: 'none' }, 'Not connected (OFF-LINE)'));
linkSelect.append(element('option', { value: 'sim' }, 'Simulated frame (accepts every block)'));
linkSelect.append(element('option', { value: 'sim:nak=3' }, 'Simulated frame, rejects every 3rd block'));
if (hasEngineLink) {
  for (let facility = 0; facility < 32; facility++) {
    const productionNumber = String(facility + 1).padStart(2, '0');
    linkSelect.append(element('option', { value: `prod${productionNumber}` }, `In-browser matrix: frame PROD${productionNumber}`));
  }
}
/** Gives the value of a COM1 choice in the select box. */
const linkValue = (choice: LinkChoice) => choice.kind === 'engine' ? `prod${String(choice.facility + 1).padStart(2, '0')}` : choice.kind === 'sim' ? (choice.options ? `sim:${choice.options}` : 'sim') : 'none';
linkSelect.value = linkValue(link);
linkSelect.addEventListener('change', async () => {
  const value = linkSelect.value;
  link = value === 'none' ? { kind: 'none' } : value.startsWith('sim') ? { kind: 'sim', options: value.slice(4) } : { kind: 'engine', facility: Number(value.slice(4)) - 1 };
  showLinkNotes();
  if (pc) {
    const previous = pc.uarts[0].backend;
    pc.uarts[0].backend = await openBackend(link, realClock, matrixLog);
    previous.close?.();
    pc.traffic.note(`COM1 now: ${pc.uarts[0].backend.name}`);
  }
});
const serialLogElement = element('pre', { class: 'log', 'aria-label': 'Serial traffic' });
const matrixLogElement = element('pre', { class: 'log', 'aria-label': 'Frame log' });
const matrixBox = element('div', {}, element('p', { class: 'small muted' }, 'What the frame did with each block:'), matrixLogElement);
const engineNote = element('p', { class: 'small' }, 'What the frame did with the blocks: see facility ',
  element('a', { href: './matrix.html', target: '_blank' }, 'on the Matrix page'), '.');
/** Shows the frame log or the engine note for the COM1 choice. */
const showLinkNotes = () => { matrixBox.hidden = link.kind !== 'sim'; engineNote.hidden = link.kind !== 'engine'; };
const comPanel = element('section', { class: 'panel' },
  element('h2', {}, 'COM1: the cable to the frame', element('span', { class: 'spacer' }),
    button('Save log', () => download('serial.log', serialLines.join('\n') + '\n', 'text/plain'))),
  element('div', { class: 'row' }, linkSelect),
  element('p', { class: 'small muted' }, '1200 baud, 8N1, through BIOS INT 14h. The frame sends ENQ while idle; each block is 35 bytes with one handshake. ',
    hasEngineLink ? 'The in-browser matrix is the same engine the Matrix and Panel pages show.' : ''),
  serialLogElement, matrixBox, engineNote);
showLinkNotes();

// The drive panel.
const fileTable = element('table', { class: 'files' });
const fileInput = element('input', { type: 'file', multiple: '', hidden: '' }) as HTMLInputElement;
fileInput.addEventListener('change', () => { void addFiles(fileInput.files); fileInput.value = ''; });
const drivePanel = element('section', { class: 'panel' },
  element('h2', {}, 'Drive C:\\MICROCOM', element('span', { class: 'spacer' }),
    button('Add files…', () => fileInput.click()),
    button('Reset drive', () => void resetDrive())),
  element('p', { class: 'small muted' }, 'Kept only in this browser (IndexedDB). Setup files the program saves appear here; download them to keep them.'),
  fileTable, fileInput);

// The printer panel.
const printLogElement = element('pre', { class: 'log', 'aria-label': 'Printer output' });
const printPanel = element('section', { class: 'panel' },
  element('h2', {}, 'LPT1: printer', element('span', { class: 'spacer' }),
    button('Save', () => download('printer.txt', codePage437Text(Uint8Array.from(printed)), 'text/plain')),
    button('Clear', () => { printed = []; printLogElement.textContent = ''; })),
  element('p', { class: 'small muted' }, 'Reports printed from the program land here.'),
  printLogElement);

const controls = element('div', { class: 'row' },
  button('Restart PC', () => void boot()),
  element('span', { class: 'small muted' }, 'Keys: F1 help, F10 save, Esc back. If the browser keeps an F key, use Alt+1 … Alt+0 or the buttons.'));

const mainView = element('div', {}, monitor, keyBar, element('div', { class: 'grid' }, comPanel, drivePanel, printPanel), controls);

// The loader (no MCOM.EXE yet).
const drop = element('div', { class: 'drop' },
  element('p', {}, element('strong', {}, 'Drop MCOM.EXE here'), ' (and MCOM.HLP, MCOMFILE.* if you have them)'),
  button('Choose files…', () => fileInput.click(), 'primary'));
const loaderMessage = element('p', { class: 'err' });
const loader = element('section', { class: 'panel loader' },
  element('h1', {}, 'Run the MicroCOM II Assignment Software'),
  element('p', {}, 'This page is an 8086 PC with just enough DOS and BIOS to run MCOM.EXE v3.20, the 1993 program that ',
    'programmed Ward-Beck MicroCOM II intercom matrices. It runs the original machine code, unmodified.'),
  element('p', {}, 'The program is © 1991–93 Ward-Beck Systems (developed by Weitech Computer Solutions) and is ',
    element('strong', {}, 'not hosted here'), '. Load your own copy: it stays in this browser and is never uploaded.'),
  drop, loaderMessage,
  element('p', { class: 'small muted' }, 'Without MCOMFILE.* the program starts with New Configuration: press Enter four times to make a 48 x 48 setup.'));
for (const eventName of ['dragenter', 'dragover'] as const) {
  document.addEventListener(eventName, dragEvent => { dragEvent.preventDefault(); drop.classList.add('over'); });
}
document.addEventListener('dragleave', dragEvent => { if (dragEvent.target === document.documentElement || !dragEvent.relatedTarget) drop.classList.remove('over'); });
document.addEventListener('drop', dragEvent => { dragEvent.preventDefault(); drop.classList.remove('over'); void addFiles(dragEvent.dataTransfer?.files ?? null); });

app.append(element('div', { class: 'wrap' }, header, loader, mainView));

// ---- Files ---------------------------------------------------------------------------------------
/** Gives a valid 8.3 DOS name in upper case, or null. */
function dosName(name: string): string | null {
  const upperName = name.toUpperCase().replace(/^.*[\\/]/, '');
  return /^[A-Z0-9_$~!#%&'(){}@^`-]{1,8}(\.[A-Z0-9_$~!#%&'(){}@^`-]{1,3})?$/.test(upperName) ? upperName : null;
}

/** Adds files that the visitor dropped or picked to C:\MICROCOM, then boots when MCOM.EXE is there. */
async function addFiles(list: FileList | null) {
  if (!list || !list.length) return;
  const skipped: string[] = [];
  let gotExecutable = false;
  for (const file of Array.from(list)) {
    const name = dosName(file.name);
    if (!name) { skipped.push(file.name); continue; }
    const data = new Uint8Array(await file.arrayBuffer());
    if (name === 'MCOM.EXE') {
      if (data[0] !== 0x4D || data[1] !== 0x5A) { loaderMessage.textContent = 'That MCOM.EXE is not a DOS program (no MZ header).'; continue; }
      gotExecutable = true;
    }
    drive.writeFile(`MICROCOM\\${name}`, data, file.lastModified || Date.now());
  }
  renderFiles();
  await saveDrive(drive);
  if (skipped.length) loaderMessage.textContent = `Not an 8.3 DOS name, skipped: ${skipped.join(', ')}`;
  if (gotExecutable || (!pc && drive.readFile(EXECUTABLE_PATH))) await boot();
}

/** Draws the file table of drive C:. */
function renderFiles() {
  fileTable.textContent = '';
  const directory = drive.resolve(['MICROCOM']);
  const files = directory && directory.kind === 'dir' ? [...directory.entries].filter(([, node]) => node.kind === 'file') as [string, FileNode][] : [];
  files.sort((first, second) => (first[0] < second[0] ? -1 : 1));
  if (!files.length) fileTable.append(element('tr', {}, element('td', { class: 'muted' }, 'empty')));
  for (const [name, file] of files) {
    fileTable.append(element('tr', {},
      element('td', {}, name),
      element('td', { class: 'num' }, file.size.toLocaleString()),
      element('td', { class: 'num' }, new Date(file.modifiedTime).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })),
      element('td', { class: 'act' },
        button('Save', () => download(name, file.data.subarray(0, file.size))),
        ' ',
        button('Delete', () => { if (confirm(`Delete ${name} from drive C:?`)) { drive.remove(`MICROCOM\\${name}`); renderFiles(); } }))));
  }
}

/** Deletes drive C: from this browser after a confirm. */
async function resetDrive() {
  if (!confirm('Erase drive C: in this browser, including your MCOM.EXE and setups?')) return;
  stop();
  attachDrive(new Drive());
  await saveDrive(null);
  renderFiles();
  showLoader();
}

// ---- Running ---------------------------------------------------------------------------------------
/** Sets the status pill. */
function setStatus(text: string, className = '') { status.textContent = text; status.className = `pill ${className}`; }

/** Shows the loader in place of the PC. */
function showLoader() {
  loader.hidden = false;
  mainView.hidden = true;
  setStatus('no program');
}

/** Stops the PC and closes its back-ends. */
function stop() {
  runToken++;
  pc?.uarts.forEach(uart => uart.backend.close?.());
  pc = null;
}

/** Adds a line to the serial log. */
function addSerial(line: string) {
  serialLines.push(line);
  if (serialLines.length > SERIAL_KEEP) serialLines.splice(0, serialLines.length - SERIAL_KEEP);
  serialDirty = true;
}
const matrixLines: string[] = [];
/** Adds a line to the frame log. */
function matrixLog(line: string) {
  matrixLines.push(line);
  if (matrixLines.length > 500) matrixLines.shift();
  matrixDirty = true;
}
let serialDirty = false, matrixDirty = false, printDirty = false;

/** Shows a message over the screen. */
function showOverlay(...content: Child[]) {
  overlay.textContent = '';
  overlay.append(...content.filter(Boolean) as (Node | string)[]);
  overlay.hidden = false;
}

/** Makes a new PC with MCOM.EXE and the COM1 back-end, and starts it. */
async function boot() {
  stop();
  const executable = drive.readFile(EXECUTABLE_PATH);
  if (!executable) { showLoader(); return; }
  loader.hidden = true;
  mainView.hidden = false;
  overlay.hidden = true;
  serialLines.length = 0;
  const token = runToken;
  const com1 = await openBackend(link, realClock, matrixLog);
  if (token !== runToken) { com1.close?.(); return; }
  pc = new Pc({
    drive, executable, clock: realClock, com1,
    log: message => { if (/unhandled|unimplemented|fault/i.test(message)) console.warn('[pc]', message); },
    serialLog: addSerial,
    printer: data => { printed.push(...data); printDirty = true; },
    shell: () => setStatus('DOS Shell is not available here', 'err'),
  });
  setStatus(executable.length === KNOWN_SIZE ? 'running MCOM.EXE v3.20' : `running MCOM.EXE (${executable.length.toLocaleString()} bytes; v3.20 is ${KNOWN_SIZE.toLocaleString()})`, 'on');
  canvas.focus();
  run(token);
}

// A MessageChannel runs the next slice sooner than setTimeout(0) would.
const channel = new MessageChannel();
let pendingRun: (() => void) | null = null;
channel.port1.onmessage = () => { const next = pendingRun; pendingRun = null; next?.(); };
/** Runs `task` as the next task. */
const soon = (task: () => void) => { pendingRun = task; channel.port2.postMessage(0); };

/** Runs slices of the PC until it waits or exits; a new boot ends this run (token). */
function run(token: number) {
  if (token !== runToken || !pc) return;
  const runningPc = pc;
  const startTime = performance.now();
  try {
    while (performance.now() - startTime < 12) {
      if (!runningPc.step(100_000)) {
        setStatus(`MCOM.EXE exited (code ${runningPc.exitCode})`);
        showOverlay(element('p', {}, 'The program has quit.'), button('Start it again', () => void boot(), 'primary'));
        return;
      }
      if (runningPc.waiting) break;
    }
  } catch (error) {
    console.error(error);
    setStatus('emulation stopped', 'err');
    showOverlay(element('p', {}, `The emulated PC stopped: ${(error as Error).message}`), button('Restart PC', () => void boot(), 'primary'));
    return;
  }
  if (runningPc.waiting) setTimeout(() => run(token), 5);
  else soon(() => run(token));
}

// ---- Drawing ---------------------------------------------------------------------------------------
/** Draws the screen and the changed logs, once each animation frame. */
function frame(time: number) {
  if (pc) {
    const machine = pc.machine;
    screen.draw({
      vram: machine.cpu.memory.subarray(VRAM, VRAM + 4000),
      cursor: pc.bios.cursor, cursorVisible: !pc.bios.cursorHidden, blink: pc.bios.blink,
    }, Math.floor(time / 267) % 2);
  }
  if (serialDirty) { serialDirty = false; pinBottom(serialLogElement, serialLines.slice(-400).join('\n')); }
  if (matrixDirty) { matrixDirty = false; pinBottom(matrixLogElement, matrixLines.slice(-200).join('\n')); }
  if (printDirty) { printDirty = false; pinBottom(printLogElement, codePage437Text(Uint8Array.from(printed.slice(-20000)))); }
  requestAnimationFrame(frame);
}
/** Sets the text of a log and keeps it at the bottom when it was at the bottom. */
function pinBottom(logElement: HTMLElement, text: string) {
  const atEnd = logElement.scrollTop + logElement.clientHeight >= logElement.scrollHeight - 4;
  logElement.textContent = text;
  if (atEnd) logElement.scrollTop = logElement.scrollHeight;
}
requestAnimationFrame(frame);

// ---- Keyboard ----------------------------------------------------------------------------------------
/** Puts a key into the PC's keyboard buffer. */
function sendKey(code: number, flags = 0) {
  if (!pc) return;
  pc.bios.pushKey(code, flags);
  if (document.activeElement !== typein) canvas.focus();
}

canvas.addEventListener('keydown', keyEvent => {
  if (keyEvent.isComposing) return;
  const biosKey = browserKey(keyEvent);
  if (!biosKey) return;
  keyEvent.preventDefault();
  sendKey(biosKey[0], biosKey[1]);
});
canvas.addEventListener('pointerdown', () => canvas.focus());

// Soft keyboards: the characters come as input events on the hidden textarea.
typein.addEventListener('input', () => {
  for (const character of typein.value) {
    const code = character === '\n' ? KEY_TOKENS.ENTER : (SCAN[character.toLowerCase()] ?? 0) << 8 | (typedCodePage437(character) ?? character.charCodeAt(0) & 0xFF);
    sendKey(code);
  }
  typein.value = '';
});
typein.addEventListener('keydown', keyEvent => {
  if (keyEvent.key === 'Backspace' || keyEvent.key === 'Enter' || keyEvent.key.startsWith('Arrow') || keyEvent.key === 'Escape' || keyEvent.key === 'Tab') {
    const biosKey = browserKey(keyEvent);
    if (biosKey) { keyEvent.preventDefault(); sendKey(biosKey[0], biosKey[1]); }
  }
});

// ---- Start --------------------------------------------------------------------------------------------
let filesDirty = false;
/** Uses drive `nextDrive`, saves it on each change, and marks the file table for a redraw. */
function attachDrive(nextDrive: Drive) {
  drive = nextDrive;
  autosave(drive);
  const save = drive.onChange;
  drive.onChange = () => { save(); filesDirty = true; };
}
setInterval(() => { if (filesDirty) { filesDirty = false; renderFiles(); } }, 1000);

(async () => {
  attachDrive((await loadDrive()) ?? new Drive());
  renderFiles();
  if (drive.readFile(EXECUTABLE_PATH)) await boot();
  else showLoader();
})();
