/**
 * The WebSocket client of a page. It connects again after a loss, writes each message into the store and asks again
 * for the watched station.
 *
 * Why a separate file: each page (matrix, panels, strip, MicroCOM 2026) uses the same client.
 */
import type { Store } from './store';
import type { ClientMessage, ServerMessage } from './types';
import { openSocket } from '../local/mode';

/**
 * Gives the URL (Uniform Resource Locator) of the engine's /ws for this page.
 *
 * Why: the websocket query key picks a real engine. Else the page uses its own host, with the panel-link token when
 * there is one.
 */
export function defaultWebSocketUrl(pageLocation: Location = location): string {
  const forced = new URLSearchParams(pageLocation.search).get('ws');  // The websocket query key picks a real engine.
  if (forced) return forced;
  const socketProtocol = pageLocation.protocol === 'https:' ? 'wss:' : 'ws:';
  const token = new URLSearchParams(pageLocation.search).get('k');      // The panel-link token goes to the engine.
  return `${socketProtocol}//${pageLocation.host}/ws${token ? `?k=${encodeURIComponent(token)}` : ''}`;
}

/**
 * The connection to the matrix engine: JSON (JavaScript Object Notation) messages and binary audio frames.
 *
 * Why: a page must keep its connection after an engine restart. The client tries again after 300 milliseconds, then
 * waits longer each time (maximum 5 s).
 */
export class MatrixClient {
  private socket: WebSocket | null = null;
  private retry = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  /**
   * The global port id of the station that the page watches. The client asks for it again after each routes or snapshot
   * message.
   */
  watchGlobalPortId: number | null = null;
  /** Receives the binary frames from the engine (intercom audio). */
  onBinary: ((data: ArrayBuffer) => void) | null = null;

  /** Keeps the store and the URL. Why: `connect` opens the socket later. */
  constructor(private store: Store, private url: string = defaultWebSocketUrl()) {}

  /** Opens the socket and sets its handlers. Why: the page calls it once; `schedule` calls it again after a loss. */
  connect() {
    this.closed = false;
    const socket = openSocket(this.url);
    socket.binaryType = 'arraybuffer';
    this.socket = socket;
    socket.onopen = () => {
      this.retry = 0;
      this.store.setConnected(true);
    };
    socket.onmessage = messageEvent => {
      if (messageEvent.data instanceof ArrayBuffer) { this.onBinary?.(messageEvent.data); return; }
      let message: ServerMessage;
      try { message = JSON.parse(messageEvent.data as string) as ServerMessage; } catch { return; }
      this.store.apply(message);
      if ((message.t === 'routes' || message.t === 'snapshot' || message.t === 'cfgdelta') && this.watchGlobalPortId) this.requestStation(this.watchGlobalPortId);
    };
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.store.setConnected(false);
      if (!this.closed) this.schedule();
    };
    socket.onerror = () => socket.close();
  }

  /**
   * Connects again after a delay that doubles each time (300 milliseconds … 5 s). Why: an engine that is down must not
   * get a flood of tries.
   */
  private schedule() {
    const delay = Math.min(5000, 300 * 2 ** this.retry++);
    this.timer = setTimeout(() => this.connect(), delay);
  }

  /** Closes the socket and stops the tries. Why: a page that closes its view stops the connection. */
  close() {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.socket?.close();
  }

  /** Sends a message when the socket is open. Gives false when it is not. Why: the views send keys and requests. */
  send(message: ClientMessage): boolean {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return false;
    this.socket.send(JSON.stringify(message));
    return true;
  }

  /**
   * Sends a binary frame (microphone audio). It drops the frame when more than 64000 bytes wait. Why: late audio is
   * worse than lost audio.
   */
  sendBinary(data: ArrayBuffer): boolean {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN || this.socket.bufferedAmount > 64000) return false;
    this.socket.send(data);
    return true;
  }

  /** Asks the engine for a panel link of a port. Why: the operator shares a panel with a person. */
  requestPanelLink(globalPortId: number) { this.send({ t: 'panellink', gid: globalPortId }); }

  /** Asks for the station of a port and watches it. Why: the panel views show the keys of one station. */
  requestStation(globalPortId: number) {
    this.watchGlobalPortId = globalPortId;
    this.send({ t: 'station', gid: globalPortId });
  }

  /** Sends a key press, release or toggle. Why: the panel keys make and break routes. */
  key(globalPortId: number, slot: number, action: 'press' | 'release' | 'toggle') {
    this.send({ t: 'key', gid: globalPortId, slot, action });
  }

  /** Sets the panel model of a station. Why: the panel view lets the operator pick a model. */
  panelModel(globalPortId: number, model: string | null) {
    this.send({ t: 'panelmodel', gid: globalPortId, model });
  }
}
