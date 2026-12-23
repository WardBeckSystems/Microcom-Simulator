/**
 * The client of the matrix engine's WebSocket (mcom-tui/mcommatrix/server.py). It does not depend on the platform:
 * the front end gives a WebSocket factory (the browser WebSocket or the global WebSocket of Node 24).
 *
 * Why a separate file: MicroCOM III, the browser engine (src/local/) and the tests use the same client.
 */
import type { EpcEntry, ExtendedKey, PortTuple, ProfileInformation } from '../../matrix/types';

export type { EpcEntry, ExtendedKey as ExtKey, PortTuple, ProfileInformation as ProfileInfo };

/**
 * The FacilityConfig as JSON (JavaScript Object Notation) from the engine's get_config. The map keys are bus numbers
 * as strings. The field names are the engine's wire format and keep their spelling (`attr` attributes, `desc`
 * descriptions, `ifb_pgm` interruptible foldback programs, `pgm_limit` program limit). Why: the editor screens edit it.
 */
export interface FacilityConfiguration {
  size: number;
  mnemonic: Record<string, string>;
  attr: Record<string, number>;
  term: Record<string, string>;
  desc: Record<string, string>;
  overlay: Record<string, string>;
  keypad: string[];
  phantom: string[];
  relay_out: number[];
  relay_mask: string[];
  ifb_bus: number[];
  ifb_pgm: number[];
  ifb_mode: number;
  pgm_limit: number;
  cam: number[];
  cam_flags: number[];
  iso: number[];
  call: number[][];
  epc: EpcEntry[];
  keys: Record<string, number[][]>;
  groups: Record<string, number[]>;
}

/**
 * Where a person is (the fields can be text or numbers, as typed). The field names are the stored format (`x`, `y`
 * the position on the floor plan, `lat`, `lon` latitude and longitude). Why: People & Places edits it.
 */
export interface Location {
  site?: string; building?: string; floor?: string | number; room?: string; row?: string | number;
  seat?: string | number; x?: number | string; y?: number | string; lat?: number | string; lon?: number | string;
}
/** The data of a person at a port. Why: People & Places edits it. */
export interface Meta { name?: string; role?: string; emoji?: string; location?: Location }
/** The data of a production's place. Why: Production Setup edits it, and the status panel shows its name and site. */
export interface FacilityMetadata {
  name?: string; site?: string; building?: string; lat?: number | string; lon?: number | string;
  /** MASTER CONTROL only: the production (0-based) that its panel's extended keys reach (engine `mcrvenue`). */
  controls?: number;
}

/**
 * The part of a WebSocket that the client uses. Why: the browser WebSocket and the Node 24 global WebSocket both fit
 * it.
 */
export interface WebSocketLike {
  readyState: number;
  send(data: string): void;
  close(): void;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: unknown) => void) | null;
  onerror: ((event: unknown) => void) | null;
}
/** Makes a socket for a URL (Uniform Resource Locator). Why: each front end gives its own socket. */
export type WebSocketFactory = (url: string) => WebSocketLike;

/** A getcfg request that waits for its reply. Why: replies come back in order on one socket. */
interface Pending { facility: number; resolve: (configuration: FacilityConfiguration) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }

/**
 * The connection of MicroCOM III to the engine: the snapshot data, and getcfg requests with replies.
 *
 * Why: the screens read the ports and the configuration of a production and send changes. The client connects again
 * after a loss (300 milliseconds … 5 seconds).
 */
export class EngineClient {
  readonly url: string;
  private factory: WebSocketFactory;
  private socket: WebSocketLike | null = null;
  private retry = 0;
  private closed = false;
  private pending: Pending[] = [];
  private listeners = new Set<(what: string) => void>();

  connected = false;
  admin = false;
  profile: ProfileInformation | null = null;
  ports: PortTuple[] = [];
  extendedKeys: Record<string, ExtendedKey[]> = {};
  panelModels: Record<string, string> = {};
  meta: Record<string, Meta> = {};
  facilityMetadata: Record<string, FacilityMetadata> = {};
  configured: boolean[] = [];
  /**
   * The productions whose people (meta) this client has, or null when the snapshot had them all. Why: the Tap's
   * snapshot leaves them out (metaOnDemand); `getConfig` asks for the people of a production first (Microcom-Simulator#1).
   */
  private metadataLoaded: Set<number> | null = null;
  lastError = '';

  /** Keeps the URL and the factory. Why: `connect` opens the socket later. */
  constructor(url: string, factory: WebSocketFactory) {
    this.url = url;
    this.factory = factory;
  }

  /**
   * Adds a listener for 'status', 'snapshot', 'meta' and 'error', and gives the function that removes it. Why: the
   * app draws the status again.
   */
  on(listener: (what: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Sends a change to each listener. Why: `handle` and the socket handlers use it. */
  private emit(what: string) { for (const listener of this.listeners) listener(what); }

  /**
   * Opens the socket and sets its handlers. A lost connection rejects each pending request. Why: the app calls it
   * once; `schedule` calls it again.
   */
  connect() {
    this.closed = false;
    let socket: WebSocketLike;
    try {
      socket = this.factory(this.url);
    } catch (error) {
      this.lastError = String(error);
      this.schedule();
      return;
    }
    this.socket = socket;
    socket.onopen = () => { this.retry = 0; };
    socket.onmessage = event => {
      if (typeof event.data !== 'string') return;
      let message: Record<string, unknown>;
      try { message = JSON.parse(event.data); } catch { return; }
      this.handle(message);
    };
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      if (this.connected) { this.connected = false; this.emit('status'); }
      for (const request of this.pending.splice(0)) { clearTimeout(request.timer); request.reject(new Error('connection lost')); }
      if (!this.closed) this.schedule();
    };
    socket.onerror = () => { try { socket.close(); } catch { /* ignore */ } };
  }

  /**
   * Connects again after a delay that doubles each time (300 milliseconds … 5 seconds). Why: an engine that is down must not get a
   * flood of tries.
   */
  private schedule() {
    const delay = Math.min(5000, 300 * 2 ** this.retry++);
    setTimeout(() => { if (!this.closed) this.connect(); }, delay);
  }

  /** Closes the socket and stops the tries. Why: the app calls it when the user quits. */
  close() {
    this.closed = true;
    this.socket?.close();
  }

  /** Applies one message of the engine. Why: the socket calls it, and the tests call it directly. */
  handle(message: Record<string, unknown>) {
    switch (message.t) {
      case 'hello':
        this.admin = !!message.admin;
        break;
      case 'snapshot': {
        const state = message.state as Record<string, unknown>;
        this.profile = state.profile as ProfileInformation;
        this.ports = state.ports as PortTuple[];
        this.extendedKeys = (state.extKeys ?? {}) as Record<string, ExtendedKey[]>;
        this.panelModels = (state.panelModels ?? {}) as Record<string, string>;
        this.meta = (state.meta ?? {}) as Record<string, Meta>;
        this.facilityMetadata = (state.facMeta ?? {}) as Record<string, FacilityMetadata>;
        this.configured = ((state.facilities ?? []) as { configured: boolean }[]).map(facility => facility.configured);
        this.metadataLoaded = state.metaOnDemand ? new Set() : null;
        const was = this.connected;
        this.connected = true;
        this.emit(was ? 'snapshot' : 'status');
        break;
      }
      case 'cfgdelta': {
        // One production's ports, extended keys and panel models (Microcom-Simulator#1). A part not sent stays.
        const facility = message.facility as number, first = facility * this.slice + 1, end = first + this.slice;
        for (const port of message.ports as PortTuple[]) this.ports[port[0] - 1] = port;
        const replace = <Value>(current: Record<string, Value>, next: unknown) => {
          if (!next) return;
          for (const key of Object.keys(current)) if (Number(key) >= first && Number(key) < end) delete current[key];
          Object.assign(current, next as Record<string, Value>);
        };
        replace(this.extendedKeys, message.extKeys);
        replace(this.panelModels, message.panelModels);
        const facilityState = message.fac as { configured: boolean } | undefined;
        if (facilityState) this.configured[facility] = facilityState.configured;
        if (this.connected) this.emit('snapshot');
        break;
      }
      case 'meta':
        this.meta[String(message.gid)] = message.meta as Meta;
        this.emit('meta');
        break;
      case 'facmeta':
        this.facilityMetadata[String(message.facility)] = message.meta as FacilityMetadata;
        this.emit('meta');
        break;
      case 'metas':
        Object.assign(this.meta, message.meta as Record<string, Meta>);
        this.metadataLoaded?.add(message.facility as number);
        this.emit('meta');
        break;
      case 'cfg': {
        const requestIndex = this.pending.findIndex(request => request.facility === message.facility);
        if (requestIndex >= 0) {
          const [request] = this.pending.splice(requestIndex, 1);
          clearTimeout(request.timer);
          request.resolve(message.cfg as FacilityConfiguration);
        }
        break;
      }
      case 'error': {
        this.lastError = String(message.message);
        const request = this.pending.shift();
        if (request) { clearTimeout(request.timer); request.reject(new Error(this.lastError)); }
        this.emit('error');
        break;
      }
      default:
        break;
    }
  }

  /** Sends a message when the socket is open. Gives false when it is not. Why: the screens send their changes. */
  send(message: object): boolean {
    if (!this.socket || this.socket.readyState !== 1) return false;
    this.socket.send(JSON.stringify(message));
    return true;
  }

  /**
   * Asks for the configuration of a production (getcfg). Rejects after `timeoutMs`.
   *
   * Why: the screens need the configuration. It is also a barrier: an 'error' for an earlier request rejects it.
   */
  getConfiguration(facility: number, timeoutMilliseconds = 8000): Promise<FacilityConfiguration> {
    return new Promise((resolve, reject) => {
      // The people of the production first, when the snapshot left them out: the screens show them with the ports.
      if (this.metadataLoaded && !this.metadataLoaded.has(facility) && this.send({ t: 'getmeta', facility })) this.metadataLoaded.add(facility);
      if (!this.send({ t: 'getcfg', facility })) { reject(new Error('Matrix engine not ON-LINE')); return; }
      const timer = setTimeout(() => {
        const requestIndex = this.pending.findIndex(request => request.timer === timer);
        if (requestIndex >= 0) this.pending.splice(requestIndex, 1);
        reject(new Error('Matrix engine did not answer'));
      }, timeoutMilliseconds);
      this.pending.push({ facility, resolve, reject, timer });
    });
  }

  /**
   * Sends requests that have no reply, then a getcfg barrier. Resolves with the new configuration. Why: a save must
   * know that the engine took each change.
   */
  async transact(facility: number, messages: object[]): Promise<FacilityConfiguration> {
    for (const message of messages) {
      if (!this.send(message)) throw new Error('Matrix engine not ON-LINE');
    }
    return this.getConfiguration(facility);
  }

  /** The number of ports in each production (64 when there is no profile yet). Why: the global port number arithmetic needs it. */
  get slice(): number { return this.profile?.slice ?? 64; }
  /** The number of productions (32 when there is no profile yet). Why: the production lists use it. */
  get facilities(): number { return this.profile?.facilities ?? 32; }
  /** The prefix of the production names (`PROD` when there is no profile). Why: `facilityName` uses it. */
  get prefix(): string { return this.profile?.facilityPrefix ?? 'PROD'; }

  /**
   * Gives the name of production `facility` (0-based), for example `PROD01`. Why: the screens and the status panel show it.
   */
  facilityName(facility: number): string { return `${this.prefix}${String(facility + 1).padStart(2, '0')}`; }
  /** Gives the place name of a production ('' when not known). Why: the production lists show it. */
  productionName(facility: number): string { return this.facilityMetadata[String(facility)]?.name ?? ''; }
  /** Gives the global port number of a bus in a production. Why: the engine knows ports by global port number. */
  globalPortId(facility: number, bus: number): number { return facility * this.slice + bus; }
  /** Gives the port tuple of a global port number. Why: the screens read the kind and the label. */
  port(globalPortId: number): PortTuple | undefined { return this.ports[globalPortId - 1]; }
  /** Gives [facility, bus] of a global port. Why: the reverse of `globalPortId`. */
  local(globalPortId: number): [number, number] { return [Math.floor((globalPortId - 1) / this.slice), ((globalPortId - 1) % this.slice) + 1]; }
  /**
   * Gives the kind of a bus in a production ('' when not known). Why: the screens allow some actions only on some
   * kinds.
   */
  kind(facility: number, bus: number): string { return this.port(this.globalPortId(facility, bus))?.[1] ?? ''; }
}
