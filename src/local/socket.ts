/**
 * The page side of the local engine: a WebSocket look-alike (openEngineSocket) and the byte stream of the frame
 * link (openFrameLink). Both share one MessagePort to the SharedWorker of the engine.
 *
 * Without SharedWorker support, the engine runs in this page (the other tabs then have their own engine).
 *
 * Why a separate file: the page side of the transport is one job. `mode.ts`, `frameLink.ts` and the COMS face use it.
 */
import type { FrameLink } from './frameLink';
import type { FromEngine, ToEngine } from './wire';

/** The port to the engine, opened on first use. */
let port: MessagePort | null = null;
/** The next connection id on the port. */
let nextId = 1;
/** The message handler of each connection id. */
const handlers = new Map<number, (message: FromEngine) => void>();

/** Gives 'shared' when the browser has SharedWorker, else 'inpage'. */
function engineKind(): 'shared' | 'inpage' {
  return typeof SharedWorker !== 'undefined' ? 'shared' : 'inpage';
}

/** Gives the port to the engine. The first call starts the worker (or the engine in this page) and the keep-alive ping. */
function getPort(): MessagePort {
  if (port) return port;
  if (engineKind() === 'shared') {
    const worker = new SharedWorker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'mcom-engine' });
    port = worker.port;
  } else {
    const channel = new MessageChannel();
    port = channel.port1;
    void import('./serve').then(({ servePorts, startHost }) => servePorts(startHost())(channel.port2));
  }
  port.onmessage = event => {
    const message = event.data as FromEngine;
    handlers.get(message.id)?.(message);
  };
  port.start();
  setInterval(() => post({ k: 'ping' }), 3000);
  addEventListener('pagehide', () => post({ k: 'bye' }));
  // the crew now, and again when this tab or another edits it
  queueMicrotask(sendCrew);
  addEventListener('xtm-crew', sendCrew);
  addEventListener('storage', event => { if (event.key === CREW_ROWS_KEY) sendCrew(); });
  return port;
}

/** Where the XTM (Ward-Beck XTM console) keeps the edited crew rows: a worker cannot read it, so the page sends them. */
const CREW_ROWS_KEY = 'xtm.crew.groups.v1';

/** Gives the edited crew as [mnemonic, title] in port order, or null when nothing is edited. */
function keptCrew(): [string, string][] | null {
  try {
    const rows = JSON.parse(localStorage.getItem(CREW_ROWS_KEY) ?? 'null') as { positions: { mnemonic: string; title: string }[] }[] | null;
    return rows ? rows.flatMap(row => row.positions).filter(position => position.title).map((position): [string, string] => [position.mnemonic, position.title]) : null;
  } catch { return null; }
}

/** Sends the crew to the engine. */
const sendCrew = () => post({ k: 'crew', crew: keptCrew() });

/** Sends a message to the engine. */
function post(message: ToEngine, transfer: Transferable[] = []) { getPort().postMessage(message, transfer); }

/** Gives how the local engine runs: one SharedWorker for all tabs, or in this page. Why: the pages show it. */
export const localEngineKind = engineKind;

/** The readyState values of a WebSocket. */
const CONNECTING = 0, OPEN = 1, CLOSING = 2, CLOSED = 3;

/**
 * A WebSocket-compatible connection to the local engine (as /ws of server.py is to a real engine).
 * The ?k= panel token of the URL (if there is one) selects the role, as on the Python server.
 * Why: the pages use one WebSocket API (Application Programming Interface) for both engines.
 */
export class LocalSocket {
  static readonly CONNECTING = CONNECTING;
  static readonly OPEN = OPEN;
  static readonly CLOSING = CLOSING;
  static readonly CLOSED = CLOSED;
  readonly url: string;
  readyState = CONNECTING;
  binaryType: BinaryType = 'arraybuffer';
  bufferedAmount = 0;
  protocol = '';
  extensions = '';
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent | Event) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  private id = nextId++;

  constructor(url: string) {
    this.url = url;
    let token: string | null = null;
    try { token = new URL(url, location.href).searchParams.get('k'); } catch { /* No token. */ }
    handlers.set(this.id, message => this.onEngine(message));
    post({ k: 'open', id: this.id, token, page: location.href });
  }

  /** Handles a message from the engine for this connection. */
  private onEngine(message: FromEngine) {
    if (message.k === 'open') {
      if (this.readyState !== CONNECTING) return;
      this.readyState = OPEN;
      this.onopen?.(new Event('open'));
    } else if (message.k === 'msg') {
      if (this.readyState !== OPEN) return;
      this.onmessage?.(new MessageEvent('message', { data: message.data }));
    } else if (message.k === 'closed') {
      if (message.reason) console.error(message.reason);
      this.finish();
    }
  }

  /** Sends text or binary data to the engine, as WebSocket.send. */
  send(data: string | ArrayBuffer | ArrayBufferView) {
    if (this.readyState !== OPEN) throw new DOMException('LocalSocket is not open', 'InvalidStateError');
    if (typeof data === 'string') { post({ k: 'msg', id: this.id, data }); return; }
    const bytes = data instanceof ArrayBuffer ? data.slice(0)
      : (data.buffer as ArrayBuffer).slice(data.byteOffset, data.byteOffset + data.byteLength);
    post({ k: 'msg', id: this.id, data: bytes }, [bytes]);
  }

  /** Closes the connection, as WebSocket.close. */
  close() {
    if (this.readyState >= CLOSING) return;
    post({ k: 'close', id: this.id });
    this.finish();
  }

  /** Marks the connection closed and calls onclose. */
  private finish() {
    if (this.readyState === CLOSED) return;
    this.readyState = CLOSED;
    handlers.delete(this.id);
    queueMicrotask(() => this.onclose?.(new Event('close')));
  }

  /** Adds a listener, as WebSocket.addEventListener (it chains the on<type> handler). */
  addEventListener(type: string, listener: (event: Event) => void) {
    const key = `on${type}` as 'onopen';
    const previous = this[key];
    this[key] = event => { previous?.(event as never); listener(event); };
  }
}

/** Opens a LocalSocket typed as a WebSocket. Why: `mode.ts` and the COMS face open sockets with it. */
export function openEngineSocket(url: string): WebSocket {
  return new LocalSocket(url) as unknown as WebSocket;
}

/** Gives a recorded talk segment from the local engine (server.py /api/clip/<id>.wav) as a blob: URL (Uniform Resource Locator). */
export function localClipUrl(clip: number, token: string | null): Promise<string> {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    handlers.set(id, message => {
      if (message.k !== 'clip') return;
      handlers.delete(id);
      if (!message.wav) { reject(new Error('clip unavailable')); return; }
      resolve(URL.createObjectURL(new Blob([message.wav], { type: 'audio/wav' })));
    });
    post({ k: 'clip', id, token, clip });
  });
}

/** Opens the byte stream to the emulated frame of production f (the TCP (Transmission Control Protocol) 7000+f link of the Python engine). */
export function openFrameLinkImplementation(facility: number): FrameLink {
  const id = nextId++;
  const cbs: ((bytes: Uint8Array) => void)[] = [];
  let open = true;
  handlers.set(id, message => {
    if (message.k === 'lrx') for (const callback of cbs) callback(message.bytes);
    else if (message.k === 'closed') { open = false; handlers.delete(id); }
  });
  post({ k: 'link', id, facility });
  return {
    send(bytes) { if (open) post({ k: 'ltx', id, bytes: Uint8Array.from(bytes) }); },
    onData(callback) { cbs.push(callback); },
    close() { if (!open) return; open = false; post({ k: 'lclose', id }); handlers.delete(id); },
  };
}
