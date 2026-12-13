/**
 * The WebSocket client of a page. It connects again after a loss, writes each message into the store and asks again
 * for the watched station.
 *
 * Why a separate file: each page (matrix, panels, strip, MicroCOM 2026) uses the same client.
 */
import type { Store } from './store';
import type { ClientMsg, ServerMsg } from './types';
import { openSocket } from '../local/mode';

/**
 * Gives the URL of the engine's /ws for this page.
 *
 * Why: `?ws=` picks a real engine. Else the page uses /ws on its own host, with the panel-link token `k` when there
 * is one.
 */
export function defaultWsUrl(loc: Location = location): string {
  const forced = new URLSearchParams(loc.search).get('ws');  // ?ws= picks a real engine.
  if (forced) return forced;
  const proto = loc.protocol === 'https:' ? 'wss:' : 'ws:';
  const k = new URLSearchParams(loc.search).get('k');      // The panel-link token goes to the engine.
  return `${proto}//${loc.host}/ws${k ? `?k=${encodeURIComponent(k)}` : ''}`;
}

/**
 * The connection to the matrix engine: JSON messages and binary audio frames.
 *
 * Why: a page must keep its connection after an engine restart. The client tries again after 300 ms, then waits
 * longer each time (max. 5 s).
 */
export class MatrixClient {
  private ws: WebSocket | null = null;
  private retry = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  /**
   * The gid of the station that the page watches. The client asks for it again after each routes or snapshot message.
   */
  watchGid: number | null = null;
  /** Receives the binary frames from the engine (intercom audio). */
  onBinary: ((data: ArrayBuffer) => void) | null = null;

  /** Keeps the store and the URL. Why: `connect` opens the socket later. */
  constructor(private store: Store, private url: string = defaultWsUrl()) {}

  /** Opens the socket and sets its handlers. Why: the page calls it once; `schedule` calls it again after a loss. */
  connect() {
    this.closed = false;
    const ws = openSocket(this.url);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      this.store.setConnected(true);
    };
    ws.onmessage = ev => {
      if (ev.data instanceof ArrayBuffer) { this.onBinary?.(ev.data); return; }
      let msg: ServerMsg;
      try { msg = JSON.parse(ev.data as string) as ServerMsg; } catch { return; }
      this.store.apply(msg);
      if ((msg.t === 'routes' || msg.t === 'snapshot' || msg.t === 'cfgdelta') && this.watchGid) this.requestStation(this.watchGid);
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.store.setConnected(false);
      if (!this.closed) this.schedule();
    };
    ws.onerror = () => ws.close();
  }

  /**
   * Connects again after a delay that doubles each time (300 ms … 5 s). Why: an engine that is down must not get a
   * flood of tries.
   */
  private schedule() {
    const delay = Math.min(5000, 300 * 2 ** this.retry++);
    this.timer = setTimeout(() => this.connect(), delay);
  }

  /** Closes the socket and stops the tries. Why: a page that closes its view stops the connection. */
  close() {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.ws?.close();
  }

  /** Sends a message when the socket is open. Gives false when it is not. Why: the views send keys and requests. */
  send(msg: ClientMsg): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(msg));
    return true;
  }

  /**
   * Sends a binary frame (mic audio). It drops the frame when more than 64000 bytes wait. Why: late audio is worse
   * than lost audio.
   */
  sendBinary(data: ArrayBuffer): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || this.ws.bufferedAmount > 64000) return false;
    this.ws.send(data);
    return true;
  }

  /** Asks the engine for a panel link of a port. Why: the operator shares a panel with a person. */
  requestPanelLink(gid: number) { this.send({ t: 'panellink', gid }); }

  /** Asks for the station of a port and watches it. Why: the panel views show the keys of one station. */
  requestStation(gid: number) {
    this.watchGid = gid;
    this.send({ t: 'station', gid });
  }

  /** Sends a key press, release or toggle. Why: the panel keys make and break routes. */
  key(gid: number, slot: number, action: 'press' | 'release' | 'toggle') {
    this.send({ t: 'key', gid, slot, action });
  }

  /** Sets the panel model of a station. Why: the panel view lets the operator pick a model. */
  panelModel(gid: number, model: string | null) {
    this.send({ t: 'panelmodel', gid, model });
  }
}
