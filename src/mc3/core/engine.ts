/**
 * The client of the matrix engine's WebSocket (mcom-tui/mcommatrix/server.py). It does not depend on the platform:
 * the front end gives a WebSocket factory (the browser WebSocket or the global WebSocket of Node 24).
 *
 * Why a separate file: MicroCOM III, the browser engine (src/local/) and the tests use the same client.
 */
import type { EpcEntry, ExtKey, PortTuple, ProfileInfo } from '../../matrix/types';

export type { EpcEntry, ExtKey, PortTuple, ProfileInfo };

/**
 * The FacilityConfig as JSON (engine get_config). The map keys are bus numbers as strings. Why: the editor screens
 * edit it.
 */
export interface Cfg {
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

/** Where a person is (the fields can be text or numbers, as typed). Why: People & Places edits it. */
export interface Location {
  site?: string; building?: string; floor?: string | number; room?: string; row?: string | number;
  seat?: string | number; x?: number | string; y?: number | string; lat?: number | string; lon?: number | string;
}
/** The data of a person at a port. Why: People & Places edits it. */
export interface Meta { name?: string; role?: string; emoji?: string; location?: Location }
/** The data of a production's place. Why: Production Setup edits it, and the status panel shows its name and site. */
export interface FacMeta {
  name?: string; site?: string; building?: string; lat?: number | string; lon?: number | string;
  /** MASTER CONTROL only: the production (0-based) that its panel's extended keys reach (engine `mcrvenue`). */
  controls?: number;
}

/**
 * The part of a WebSocket that the client uses. Why: the browser WebSocket and the Node 24 global WebSocket both fit
 * it.
 */
export interface WsLike {
  readyState: number;
  send(data: string): void;
  close(): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}
/** Makes a socket for a URL. Why: each front end gives its own socket. */
export type WsFactory = (url: string) => WsLike;

/** A getcfg request that waits for its reply. Why: replies come back in order on one socket. */
interface Pending { facility: number; resolve: (c: Cfg) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }

/**
 * The connection of MicroCOM III to the engine: the snapshot data, and getcfg requests with replies.
 *
 * Why: the screens read the ports and the configuration of a production and send changes. The client connects again
 * after a loss (300 ms … 5 s).
 */
export class EngineClient {
  readonly url: string;
  private factory: WsFactory;
  private ws: WsLike | null = null;
  private retry = 0;
  private closed = false;
  private pending: Pending[] = [];
  private listeners = new Set<(what: string) => void>();

  connected = false;
  admin = false;
  profile: ProfileInfo | null = null;
  ports: PortTuple[] = [];
  extKeys: Record<string, ExtKey[]> = {};
  panelModels: Record<string, string> = {};
  meta: Record<string, Meta> = {};
  facMeta: Record<string, FacMeta> = {};
  configured: boolean[] = [];
  /**
   * The productions whose people (meta) this client has, or null when the snapshot had them all. Why: the Tap's
   * snapshot leaves them out (metaOnDemand); `getConfig` asks for the people of a production first (Microcom-Simulator#1).
   */
  private metaHave: Set<number> | null = null;
  lastError = '';

  /** Keeps the URL and the factory. Why: `connect` opens the socket later. */
  constructor(url: string, factory: WsFactory) {
    this.url = url;
    this.factory = factory;
  }

  /**
   * Adds a listener for 'status', 'snapshot', 'meta' and 'error', and gives the function that removes it. Why: the
   * app draws the status again.
   */
  on(fn: (what: string) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Sends a change to each listener. Why: `handle` and the socket handlers use it. */
  private emit(what: string) { for (const fn of this.listeners) fn(what); }

  /**
   * Opens the socket and sets its handlers. A lost connection rejects each pending request. Why: the app calls it
   * once; `schedule` calls it again.
   */
  connect() {
    this.closed = false;
    let ws: WsLike;
    try {
      ws = this.factory(this.url);
    } catch (e) {
      this.lastError = String(e);
      this.schedule();
      return;
    }
    this.ws = ws;
    ws.onopen = () => { this.retry = 0; };
    ws.onmessage = ev => {
      if (typeof ev.data !== 'string') return;
      let m: Record<string, unknown>;
      try { m = JSON.parse(ev.data); } catch { return; }
      this.handle(m);
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (this.connected) { this.connected = false; this.emit('status'); }
      for (const p of this.pending.splice(0)) { clearTimeout(p.timer); p.reject(new Error('connection lost')); }
      if (!this.closed) this.schedule();
    };
    ws.onerror = () => { try { ws.close(); } catch { /* ignore */ } };
  }

  /**
   * Connects again after a delay that doubles each time (300 ms … 5 s). Why: an engine that is down must not get a
   * flood of tries.
   */
  private schedule() {
    const delay = Math.min(5000, 300 * 2 ** this.retry++);
    setTimeout(() => { if (!this.closed) this.connect(); }, delay);
  }

  /** Closes the socket and stops the tries. Why: the app calls it when the user quits. */
  close() {
    this.closed = true;
    this.ws?.close();
  }

  /** Applies one message of the engine. Why: the socket calls it, and the tests call it directly. */
  handle(m: Record<string, unknown>) {
    switch (m.t) {
      case 'hello':
        this.admin = !!m.admin;
        break;
      case 'snapshot': {
        const st = m.state as Record<string, unknown>;
        this.profile = st.profile as ProfileInfo;
        this.ports = st.ports as PortTuple[];
        this.extKeys = (st.extKeys ?? {}) as Record<string, ExtKey[]>;
        this.panelModels = (st.panelModels ?? {}) as Record<string, string>;
        this.meta = (st.meta ?? {}) as Record<string, Meta>;
        this.facMeta = (st.facMeta ?? {}) as Record<string, FacMeta>;
        this.configured = ((st.facilities ?? []) as { configured: boolean }[]).map(f => f.configured);
        this.metaHave = st.metaOnDemand ? new Set() : null;
        const was = this.connected;
        this.connected = true;
        this.emit(was ? 'snapshot' : 'status');
        break;
      }
      case 'cfgdelta': {
        // One production's ports, extended keys and panel models (Microcom-Simulator#1). A part not sent stays.
        const f = m.facility as number, lo = f * this.slice + 1, hi = lo + this.slice;
        for (const p of m.ports as PortTuple[]) this.ports[p[0] - 1] = p;
        const replace = <T>(cur: Record<string, T>, next: unknown) => {
          if (!next) return;
          for (const k of Object.keys(cur)) if (Number(k) >= lo && Number(k) < hi) delete cur[k];
          Object.assign(cur, next as Record<string, T>);
        };
        replace(this.extKeys, m.extKeys);
        replace(this.panelModels, m.panelModels);
        const fac = m.fac as { configured: boolean } | undefined;
        if (fac) this.configured[f] = fac.configured;
        if (this.connected) this.emit('snapshot');
        break;
      }
      case 'meta':
        this.meta[String(m.gid)] = m.meta as Meta;
        this.emit('meta');
        break;
      case 'facmeta':
        this.facMeta[String(m.facility)] = m.meta as FacMeta;
        this.emit('meta');
        break;
      case 'metas':
        Object.assign(this.meta, m.meta as Record<string, Meta>);
        this.metaHave?.add(m.facility as number);
        this.emit('meta');
        break;
      case 'cfg': {
        const i = this.pending.findIndex(p => p.facility === m.facility);
        if (i >= 0) {
          const [p] = this.pending.splice(i, 1);
          clearTimeout(p.timer);
          p.resolve(m.cfg as Cfg);
        }
        break;
      }
      case 'error': {
        this.lastError = String(m.message);
        const p = this.pending.shift();
        if (p) { clearTimeout(p.timer); p.reject(new Error(this.lastError)); }
        this.emit('error');
        break;
      }
      default:
        break;
    }
  }

  /** Sends a message when the socket is open. Gives false when it is not. Why: the screens send their changes. */
  send(msg: object): boolean {
    if (!this.ws || this.ws.readyState !== 1) return false;
    this.ws.send(JSON.stringify(msg));
    return true;
  }

  /**
   * Asks for the configuration of a production (getcfg). Rejects after `timeoutMs`.
   *
   * Why: the screens need the configuration. It is also a barrier: an 'error' for an earlier request rejects it.
   */
  getConfig(facility: number, timeoutMs = 8000): Promise<Cfg> {
    return new Promise((resolve, reject) => {
      // The people of the production first, when the snapshot left them out: the screens show them with the ports.
      if (this.metaHave && !this.metaHave.has(facility) && this.send({ t: 'getmeta', facility })) this.metaHave.add(facility);
      if (!this.send({ t: 'getcfg', facility })) { reject(new Error('Matrix engine not ON-LINE')); return; }
      const timer = setTimeout(() => {
        const i = this.pending.findIndex(p => p.timer === timer);
        if (i >= 0) this.pending.splice(i, 1);
        reject(new Error('Matrix engine did not answer'));
      }, timeoutMs);
      this.pending.push({ facility, resolve, reject, timer });
    });
  }

  /**
   * Sends requests that have no reply, then a getcfg barrier. Resolves with the new configuration. Why: a save must
   * know that the engine took each change.
   */
  async transact(facility: number, msgs: object[]): Promise<Cfg> {
    for (const m of msgs) {
      if (!this.send(m)) throw new Error('Matrix engine not ON-LINE');
    }
    return this.getConfig(facility);
  }

  /** The number of ports in each production (64 when there is no profile yet). Why: the gid arithmetic needs it. */
  get slice(): number { return this.profile?.slice ?? 64; }
  /** The number of productions (32 when there is no profile yet). Why: the production lists use it. */
  get facilities(): number { return this.profile?.facilities ?? 32; }
  /** The prefix of the production names ('PROD' when there is no profile). Why: `fname` uses it. */
  get prefix(): string { return this.profile?.facilityPrefix ?? 'PROD'; }

  /**
   * Gives the name of production `f` (0-based), for example PROD01. Why: the screens and the status panel show it.
   */
  fname(f: number): string { return `${this.prefix}${String(f + 1).padStart(2, '0')}`; }
  /** Gives the place name of a production ('' when not known). Why: the production lists show it. */
  prodName(f: number): string { return this.facMeta[String(f)]?.name ?? ''; }
  /** Gives the global port number of a bus in a production. Why: the engine knows ports by gid. */
  gid(f: number, bus: number): number { return f * this.slice + bus; }
  /** Gives the port tuple of a gid. Why: the screens read the kind and the label. */
  port(gid: number): PortTuple | undefined { return this.ports[gid - 1]; }
  /** Gives [facility, bus] of a global port. Why: the reverse of `gid`. */
  local(gid: number): [number, number] { return [Math.floor((gid - 1) / this.slice), ((gid - 1) % this.slice) + 1]; }
  /**
   * Gives the kind of a bus in a production ('' when not known). Why: the screens allow some actions only on some
   * kinds.
   */
  kind(f: number, bus: number): string { return this.port(this.gid(f, bus))?.[1] ?? ''; }
}
