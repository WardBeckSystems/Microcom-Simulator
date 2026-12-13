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
const handlers = new Map<number, (m: FromEngine) => void>();

/** Gives 'shared' when the browser has SharedWorker, else 'inpage'. */
function engineKind(): 'shared' | 'inpage' {
  return typeof SharedWorker !== 'undefined' ? 'shared' : 'inpage';
}

/** Gives the port to the engine. The first call starts the worker (or the engine in this page) and the keep-alive ping. */
function getPort(): MessagePort {
  if (port) return port;
  if (engineKind() === 'shared') {
    const w = new SharedWorker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'mcom-engine' });
    port = w.port;
  } else {
    const ch = new MessageChannel();
    port = ch.port1;
    void import('./serve').then(({ servePorts, startHost }) => servePorts(startHost())(ch.port2));
  }
  port.onmessage = ev => {
    const m = ev.data as FromEngine;
    handlers.get(m.id)?.(m);
  };
  port.start();
  setInterval(() => post({ k: 'ping' }), 3000);
  addEventListener('pagehide', () => post({ k: 'bye' }));
  return port;
}

/** Sends a message to the engine. */
function post(m: ToEngine, transfer: Transferable[] = []) { getPort().postMessage(m, transfer); }

/** Gives how the local engine runs: one SharedWorker for all tabs, or in this page. Why: the pages show it. */
export const localEngineKind = engineKind;

/** The readyState values of a WebSocket. */
const CONNECTING = 0, OPEN = 1, CLOSING = 2, CLOSED = 3;

/**
 * A WebSocket-compatible connection to the local engine (as /ws of server.py is to a real engine).
 * The ?k= panel token of the URL (if there is one) selects the role, as on the Python server.
 * Why: the pages use one WebSocket API for both engines.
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
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onclose: ((ev: CloseEvent | Event) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  private id = nextId++;

  constructor(url: string) {
    this.url = url;
    let token: string | null = null;
    try { token = new URL(url, location.href).searchParams.get('k'); } catch { /* No token. */ }
    handlers.set(this.id, m => this.onEngine(m));
    post({ k: 'open', id: this.id, token, page: location.href });
  }

  /** Handles a message from the engine for this connection. */
  private onEngine(m: FromEngine) {
    if (m.k === 'open') {
      if (this.readyState !== CONNECTING) return;
      this.readyState = OPEN;
      this.onopen?.(new Event('open'));
    } else if (m.k === 'msg') {
      if (this.readyState !== OPEN) return;
      this.onmessage?.(new MessageEvent('message', { data: m.data }));
    } else if (m.k === 'closed') {
      if (m.reason) console.error(m.reason);
      this.finish();
    }
  }

  /** Sends text or binary data to the engine, as WebSocket.send. */
  send(data: string | ArrayBuffer | ArrayBufferView) {
    if (this.readyState !== OPEN) throw new DOMException('LocalSocket is not open', 'InvalidStateError');
    if (typeof data === 'string') { post({ k: 'msg', id: this.id, data }); return; }
    const buf = data instanceof ArrayBuffer ? data.slice(0)
      : (data.buffer as ArrayBuffer).slice(data.byteOffset, data.byteOffset + data.byteLength);
    post({ k: 'msg', id: this.id, data: buf }, [buf]);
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
  addEventListener(type: string, fn: (ev: Event) => void) {
    const key = `on${type}` as 'onopen';
    const prev = this[key];
    this[key] = ev => { prev?.(ev as never); fn(ev); };
  }
}

/** Opens a LocalSocket typed as a WebSocket. Why: `mode.ts` and the COMS face open sockets with it. */
export function openEngineSocket(url: string): WebSocket {
  return new LocalSocket(url) as unknown as WebSocket;
}

/** Gives a recorded talk segment from the local engine (server.py /api/clip/<id>.wav) as a blob: URL. */
export function localClipUrl(clip: number, token: string | null): Promise<string> {
  return new Promise((res, rej) => {
    const id = nextId++;
    handlers.set(id, m => {
      if (m.k !== 'clip') return;
      handlers.delete(id);
      if (!m.wav) { rej(new Error('clip unavailable')); return; }
      res(URL.createObjectURL(new Blob([m.wav], { type: 'audio/wav' })));
    });
    post({ k: 'clip', id, token, clip });
  });
}

/** Opens the byte stream to the emulated frame of production f (the TCP 7000+f link of the Python engine). */
export function openFrameLinkImpl(facility: number): FrameLink {
  const id = nextId++;
  const cbs: ((b: Uint8Array) => void)[] = [];
  let open = true;
  handlers.set(id, m => {
    if (m.k === 'lrx') for (const cb of cbs) cb(m.bytes);
    else if (m.k === 'closed') { open = false; handlers.delete(id); }
  });
  post({ k: 'link', id, facility });
  return {
    send(bytes) { if (open) post({ k: 'ltx', id, bytes: Uint8Array.from(bytes) }); },
    onData(cb) { cbs.push(cb); },
    close() { if (!open) return; open = false; post({ k: 'lclose', id }); handlers.delete(id); },
  };
}
