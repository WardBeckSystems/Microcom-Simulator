/**
 * The matrix engine: production configurations, live key state, routes, relays, the event log, storage and
 * publish/subscribe. The port of mcommatrix/engine.py. It runs in the browser (SharedWorker), not on the Python server.
 *
 * Why a separate file: the state of the matrix and its changes are one job. `host.ts` calls it for each request.
 * The Rust copy is rust/src/engine.rs (with its views in rust/src/views.rs).
 */
import { mcrKeys } from './demo';
import { masterControl } from './venues';
import { FacilityConfig, KEY_LABELS, TERMINALS, phantomName, type FacilityJson, type McomFiles, type Pending } from './config';
import { Profile } from './profile';
import { akey, compute, routeJson, unkey, type Active, type ExtKey, type Route } from './routing';

/**
 * The most productions whose configuration a tick sends as 'cfgdelta' messages; more send one whole snapshot.
 * Why: one delta is ~5 kB, a snapshot of 150 productions 1.7 MB, but many deltas cost more than one snapshot
 * (DELTA_MAX in rust/src/engine.rs, Microcom-Simulator#1).
 */
export const DELTA_MAX = 16;

/** Matrix panel model -> number of keys. Why: `setPanelModel` and the station view need it. */
export const PANEL_MODELS: Record<string, number> = { M7832: 32, M7864: 64, M2026: 32, M2026P: 32 };

/** A message to the clients: JSON with a type `t`. */
export type Msg = Record<string, unknown> & { t: string };
/** One entry of the event log. */
export interface LogEntry { id: number; t: number; kind: string; text: string; facility: number | null }
/** The state of a talent microphone: MIC on and COUGH. */
export interface Talent { mic: boolean; cough: boolean }
/** A frame link, as the snapshot sees it. Why: the engine shows the links without a dependency on `link.ts`. */
export interface LinkLike { status(): Record<string, unknown> }
/** The storage that the engine saves to. Why: the host gives IndexedDB, and the tests give nothing. */
export interface StateStore { save(state: unknown): void }

/** Gives the time in seconds since 1970. */
export const now = () => Date.now() / 1000;
/** Sorts pairs of numbers by the first, then the second number. */
const tupleSort = (a: number[], b: number[]) => a[0] - b[0] || a[1] - b[1];

/** The fields of a person that a client can set. */
const META_FIELDS = new Set(['name', 'role', 'emoji', 'location']);
/** The fields of a place that a client can set. */
const LOCATION_FIELDS = new Set(['site', 'building', 'floor', 'room', 'row', 'seat', 'x', 'y', 'lat', 'lon']);
/** The fields of a production's place that a client can set. */
const FAC_FIELDS = new Set(['name', 'site', 'building', 'lat', 'lon']);
/** The configuration fields that are maps {bus: value}. */
const CFG_MAPS = new Set(['mnemonic', 'attr', 'term', 'desc', 'overlay', 'keys', 'groups']);
/** The configuration fields that are numbers. */
const CFG_SCALARS = new Set(['size', 'ifb_mode', 'pgm_limit']);
/** The configuration fields that are lists. */
const CFG_LISTS = new Set(['keypad', 'phantom', 'relay_out', 'relay_mask', 'ifb_bus', 'ifb_pgm', 'cam',
  'cam_flags', 'iso', 'call', 'epc']);

/** Gives a copy of a saved map (its keys stay strings, as in JavaScript). */
const intKeys = <T>(o: Record<string, T> | undefined): Record<number, T> => ({ ...(o ?? {}) });

/** The matrix engine. Why: one value holds the whole state of the matrix. */
export class Engine {
  facilities: FacilityConfig[];
  active: Active = new Map();
  xt = new Set<string>();                         // The external triggers that are on: "f,n".
  extKeys: Record<number, ExtKey[]> = {};
  panelModels: Record<number, string> = {};
  talent: Record<number, Talent> = {};
  meta: Record<number, Record<string, unknown>> = {};
  facMeta: Record<number, Record<string, unknown>> = {};
  routes = new Map<string, Route>();
  relays = new Map<string, boolean>();
  events: LogEntry[] = [];
  seq = 0;
  subscribers = new Set<(m: Msg) => void>();
  links = new Map<number, LinkLike>();
  private dirty = new Set<string>();
  /** The productions whose configuration changed since the last broadcast. Why: `flush` sends a delta of each. */
  private cfgChanged = new Set<number>();
  private saveDue = 0;

  /** Makes the engine with empty productions, then loads `state` when there is one. */
  constructor(readonly profile: Profile, private store: StateStore | null = null, state: unknown = null) {
    this.facilities = Array.from({ length: profile.facilities }, () => new FacilityConfig());
    if (state) this.load(state as Record<string, never>);
    this.recompute(false);
  }

  // ---- Storage -------------------------------------------------------------------
  /** Loads a saved state. Why: the host applies the saved state at start. */
  load(d: Record<string, unknown>) {
    ((d.facilities as (Partial<FacilityJson> | null)[]) ?? []).slice(0, this.facilities.length).forEach((fc, i) => {
      if (fc) this.facilities[i] = FacilityConfig.fromJson(fc);
    });
    this.extKeys = intKeys(d.extKeys as Record<string, ExtKey[]>);
    this.panelModels = intKeys(d.panelModels as Record<string, string>);
    this.meta = intKeys(d.meta as Record<string, Record<string, unknown>>);
    this.facMeta = intKeys(d.facMeta as Record<string, Record<string, unknown>>);
  }

  /** Gives the state to save. */
  state() {
    return JSON.parse(JSON.stringify({
      facilities: this.facilities.map((fc, i) => (this.configured(i) ? fc.toJson() : null)),
      extKeys: this.extKeys, panelModels: this.panelModels, talent: this.talentJson(),
      meta: this.meta, facMeta: this.facMeta }));
  }

  save() { this.store?.save(this.state()); }

  /** Gives true when production `f` has a configuration. */
  configured(f: number): boolean {
    const c = this.facilities[f];
    return !!(c.size || Object.keys(c.keys).length || c.epc.length);
  }

  // ---- Events and publish/subscribe ----------------------------------------------------------------
  /** Adds an entry to the event log (max. 1000) and publishes it. Why: the operators see each change. */
  log(kind: string, text: string, facility: number | null = null) {
    this.seq += 1;
    const e: LogEntry = { id: this.seq, t: now(), kind, text, facility };
    this.events.push(e);
    if (this.events.length > 1000) this.events.shift();
    this.publish({ t: 'event', e });
  }

  /** Sends a message to each subscriber. */
  publish(msg: Msg) { for (const s of [...this.subscribers]) s(msg); }

  /** Marks a part of the state as changed. Why: the next tick sends one broadcast for many changes. */
  changed(what: string) { this.dirty.add(what); }

  /** Marks the configuration of production `f` as changed. Why: the next tick sends one delta of it. */
  changedConfig(f: number) {
    this.cfgChanged.add(f);
    this.changed('config');
  }

  /**
   * Sends the collected configuration broadcast: it recomputes the routes, then sends a 'cfgdelta' of each changed
   * production, or one whole snapshot when more than DELTA_MAX changed. Gives true when there was a change.
   * Why: one key edit must not send all 150 productions (Microcom-Simulator#1); `Engine::flush` in Rust does the same.
   */
  flush(): boolean {
    if (!this.dirty.has('config')) return false;
    this.dirty.delete('config');
    this.recompute();
    const changed = [...this.cfgChanged].sort((a, b) => a - b);
    this.cfgChanged.clear();
    if (changed.length > DELTA_MAX) this.publish({ t: 'snapshot', state: this.snapshot() });
    else for (const f of changed) this.publish(this.cfgDelta(f));
    return true;
  }

  /** Runs one ticker step (each 0.15 s). It collects the state broadcasts and saves. Why: the host calls it. */
  tick() {
    if (this.dirty.size) {
      if (this.flush()) this.saveDue = now() + 1.0;
      // A delta carries no links (a snapshot did): the links go on their own.
      if (this.dirty.has('links')) this.publish({ t: 'links', links: this.linkStatus() });
      this.dirty.clear();
    }
    if (this.saveDue && now() > this.saveDue) {
      this.saveDue = 0;
      this.save();
    }
  }

  // ---- Configuration input ----------------------------------------------------------------
  /** Applies one serial upload block to production `f`. Why: `link.ts` passes each valid block. */
  applyBlock(f: number, typ: number, blk: number, data: Uint8Array, pending: Pending) {
    const desc = this.facilities[f].applyBlock(typ, blk, data, pending);
    if (desc) this.changedConfig(f);
  }

  /** Replaces the configuration of production `f` with MCOM setup files. Why: the `import` request. */
  importSetup(f: number, files: McomFiles, setup = 'MCOMFILE', from = 'uploaded files') {
    this.facilities[f] = FacilityConfig.fromMcomFiles(files);
    this.log('upload', `imported setup ${setup} from ${from}`, f);
    this.changedConfig(f);
  }

  // ---- Live control ------------------------------------------------------------------------
  /** Presses, latches or releases key `slot` of panel `gid`. Why: the `key` request. */
  key(gid: number, slot: number, action: string) {
    const k = akey(gid, slot);
    const before = this.active.has(k);
    if (action === 'press') {
      if (!before) this.active.set(k, 'press');
    } else if (action === 'release') {
      if (this.active.get(k) === 'press') this.active.delete(k);
    } else if (action === 'toggle') {
      if (before) this.active.delete(k); else this.active.set(k, 'latch');
    }
    if (this.active.has(k) !== before) {
      const lbl = this.keyLabel(gid, slot);
      const p = this.profile.port(gid);
      this.log('key', `${p.label} ${lbl} ${this.active.has(k) ? 'ON' : 'off'}`, p.facility);
      this.recompute();
    }
  }

  /** Sets external trigger `n` of production `f` on or off. Why: EPC external routes follow the triggers. */
  setXt(f: number, n: number, on: boolean) {
    const k = `${f},${n}`;
    if (this.xt.has(k) !== on) {
      if (on) this.xt.add(k); else this.xt.delete(k);
      this.log('xt', `external trigger XT${String(n).padStart(2, '0')} ${on ? 'ON' : 'off'}`, f);
      this.recompute();
    }
  }

  /** Releases all the keys and triggers. Why: the `clear` request. */
  clear() {
    this.active.clear();
    this.xt.clear();
    this.log('key', 'all keys and triggers cleared');
    this.recompute();
  }

  /** Sets the extended keys of panel `gid`. Why: the `extkeys` request. */
  setExtKeys(gid: number, keys: ExtKey[]) {
    this.extKeys[gid] = keys;
    for (const k of [...this.active.keys()]) {
      const [g, s] = unkey(k);
      if (g === gid && s >= 100) this.active.delete(k);
    }
    this.log('config', `${this.profile.port(gid).label}: ${keys.length} extended keys`, null);
    this.changedConfig(this.profile.port(gid).facility);
    this.saveDue = now() + 1.0;
  }

  /** Sets or removes the matrix panel model of port `gid`. Why: the `panelmodel` request. */
  setPanelModel(gid: number, model: string | null) {
    if (model && !(model in PANEL_MODELS)) throw new Error(`unknown panel model '${model}'`);
    if (model) this.panelModels[gid] = model; else delete this.panelModels[gid];
    const p = this.profile.port(gid);
    this.log('config', `${p.label}: panel ${model || 'from MCOM terminal type'}`, p.facility);
    this.changedConfig(p.facility);
    this.saveDue = now() + 1.0;
  }

  /** Sets the talent MIC and COUGH from a saved state. Why: the venues' patch carries them. */
  setTalentState(t: unknown) {
    this.talent = {};
    for (const [g, v] of Object.entries((t as Record<string, Partial<Talent>>) ?? {})) {
      this.talent[Number(g)] = { mic: v?.mic ?? true, cough: v?.cough ?? false };
    }
  }

  /** Points the panel of MASTER CONTROL at production `f` (the venues' matrix): new extended keys and
   *  facMeta.controls. Why (user, 2026-12-12): "the operator should be able to change venues for control". */
  setMcrVenue(f: number) {
    const mc = masterControl();
    if (mc === null || mc >= this.facilities.length) throw new Error('no MASTER CONTROL production');
    if (!(f >= 0 && f < this.facilities.length)) throw new Error(`production ${f} out of range 0..${this.facilities.length - 1}`);
    const mcr = this.profile.gid(mc, 1)!;
    this.setExtKeys(mcr, mcrKeys(this.profile, this.facilities, f));
    const cur = { ...(this.facMeta[mc] ?? {}), controls: f };
    this.facMeta[mc] = cur;
    this.publish({ t: 'facmeta', facility: mc, meta: cur });
    this.log('config', `MASTER CONTROL controls ${(this.facMeta[f]?.name as string) ?? '?'}`, mc);
    this.saveDue = now() + 1.0;
  }

  talentState(gid: number): Talent { return this.talent[gid] ?? { mic: true, cough: false }; }

  /** Sets MIC and COUGH of a talent port. Why: the `talent` request. */
  setTalent(gid: number, mic?: boolean | null, cough?: boolean | null) {
    const p = this.profile.port(gid);
    if (p.kind !== 'ifb') throw new Error(`${p.label} is not a talent (IFB/Mic) position`);
    const before = { ...this.talentState(gid) };
    const st = { ...before };
    if (mic !== undefined && mic !== null) st.mic = !!mic;
    if (cough !== undefined && cough !== null) st.cough = !!cough;
    if (st.mic === before.mic && st.cough === before.cough) return;
    this.talent[gid] = st;
    if (st.mic !== before.mic) this.log('talent', `${p.label} mic ${st.mic ? 'ON' : 'OFF'}`, p.facility);
    if (st.cough !== before.cough) this.log('talent', `${p.label} cough ${st.cough ? 'down' : 'up'}`, p.facility);
    this.recompute();
  }

  // ---- People and places (MicroCOM 2026) ---------------------------------------------------
  /** Sets the person and place of port `gid`. Why: the `meta` request of the MicroCOM 2026 panels. */
  setMeta(gid: number, meta: Record<string, unknown>) {
    this.profile.port(gid);
    const cur: Record<string, unknown> = { ...(this.meta[gid] ?? {}) };
    for (const [k, v] of Object.entries(meta)) {
      if (!META_FIELDS.has(k)) throw new Error(`unknown field '${k}'`);
      if (k === 'location') {
        const loc: Record<string, unknown> = { ...((cur.location as object) ?? {}) };
        for (const [lk, lv] of Object.entries((v as object) ?? {})) {
          if (!LOCATION_FIELDS.has(lk)) throw new Error(`unknown location field '${lk}'`);
          loc[lk] = lv;
        }
        cur.location = loc;
      } else if (v === null || v === undefined || v === '') {
        delete cur[k];
      } else {
        cur[k] = [...pyStr(v)].slice(0, 64).join('');
      }
    }
    this.meta[gid] = cur;
    this.publish({ t: 'meta', gid, meta: cur });
    this.saveDue = now() + 1.0;
  }

  /** Sets the place of production `f`. Why: the `facmeta` request of the MicroCOM 2026 map. */
  setFacMeta(f: number, meta: Record<string, unknown>) {
    if (!(f >= 0 && f < this.profile.facilities)) throw new Error('no such production');
    const cur: Record<string, unknown> = { ...(this.facMeta[f] ?? {}) };
    for (const [k, v] of Object.entries(meta)) {
      if (!FAC_FIELDS.has(k)) throw new Error(`unknown field '${k}'`);
      cur[k] = v;
    }
    this.facMeta[f] = cur;
    this.publish({ t: 'facmeta', facility: f, meta: cur });
    this.saveDue = now() + 1.0;
  }

  // ---- Configuration API (MicroCOM III) ------------------------------------------------------
  /** Gives the configuration of production `f` as JSON. Why: the `getcfg` request. */
  getConfig(f: number): FacilityJson { return this.facilities[f].toJson(); }

  /** Merges changes into the configuration of a production. Maps take {bus: value} (null deletes);
   * lists and numbers are replaced whole. Why: the `setcfg` request of MicroCOM III. */
  setConfig(f: number, changes: Record<string, unknown>) {
    const cfg = this.facilities[f] as unknown as Record<string, unknown>;
    if (!cfg) throw new Error('list index out of range');
    for (const [field, val] of Object.entries(changes)) {
      if (CFG_MAPS.has(field)) {
        const m = cfg[field] as Record<number, unknown>;
        for (const [k, v] of Object.entries(val as object)) {
          const ik = pyIntKey(k);
          if (v === null) delete m[ik]; else m[ik] = v;
        }
      } else if (CFG_LISTS.has(field)) {
        const old = cfg[field] as unknown[];
        if (!Array.isArray(val) || (field !== 'epc' && val.length !== old.length)) {
          throw new Error(`${field} must be a list of ${old.length}`);
        }
        cfg[field] = val;
      } else if (CFG_SCALARS.has(field)) {
        cfg[field] = pyIntKey(val);
      } else {
        throw new Error(`unknown configuration field '${field}'`);
      }
    }
    this.log('config', `${this.profile.fname(f)} configuration changed: ${Object.keys(changes).join(', ')}`, f);
    this.changedConfig(f);
  }

  /** Computes the routes and relays again and publishes them (and logs when `log`). */
  recompute(log = true) {
    const muted = new Set<number>();
    for (const [g, t] of Object.entries(this.talent)) if (!t.mic || t.cough) muted.add(Number(g));
    const [routes, relays] = compute(this.profile, this.facilities, this.active, this.xt, this.extKeys, muted);
    if (log) {
      for (const [k, closed] of relays) {
        if ((this.relays.get(k) ?? false) !== closed) {
          const [f, r] = k.split(',').map(Number);
          this.log('relay', `relay ${r} ${closed ? 'CLOSED' : 'open'}`, f);
        }
      }
    }
    this.routes = routes;
    this.relays = relays;
    this.publish({ t: 'routes', routes: [...routes.values()].map(routeJson), relays: this.relayJson(),
      active: this.activeJson(), xt: this.xtJson(), talent: this.talentJson() });
  }

  // ---- Views ----------------------------------------------------------------------------------
  /** Gives the label of key `slot` of panel `gid`. Why: the event log names the key. */
  keyLabel(gid: number, slot: number): string {
    if (slot >= 100) {
      const ek = this.extKeys[gid] ?? [];
      return slot - 100 < ek.length ? ek[slot - 100].label : `X${slot - 99}`;
    }
    return `key ${slot + 1}`;
  }

  /** Gives what a key code points at: empty, a phantom, or a bus with its mode (T/L/M). */
  describeKey(f: number, code: number, attr: number): Record<string, unknown> {
    const cfg = this.facilities[f];
    if (!code || code === 0xff) return { kind: 'empty', name: '' };
    const name = phantomName(attr, code);
    if (name) return { kind: 'phantom', name };
    const mode = ([['T', 0x40], ['L', 0x80], ['M', 0x20]] as [string, number][]).filter(([, b]) => attr & b).map(([c]) => c).join('');
    return { kind: 'bus', name: cfg.mnemonic[code] ?? String(code).padStart(3, '0'), bus: code,
      target: this.profile.gid(f, code), mode };
  }

  /** Gives the view of one station: its keys, model, talent state and groups. Why: the panels draw from it. */
  station(gid: number): Record<string, unknown> {
    const p = this.profile.port(gid);
    const cfg = this.facilities[p.facility];
    const ttype = cfg.term[p.local] ?? '0';
    const keys = cfg.keys[p.local];
    const out: Record<string, unknown>[] = [];
    if (keys && keys.length) {
      const nkeys = ttype !== '0' ? (TERMINALS[ttype] ?? TERMINALS['0'])[0] : 40;
      const labels = KEY_LABELS[ttype] ?? KEY_LABELS['0'];
      for (let s = 0; s < Math.min(40, Math.max(nkeys, labels.length)); s++) {
        const lbl = s < labels.length ? labels[s] : '';
        if (!lbl) continue;
        const [code, attr] = keys[s];
        out.push({ ...this.describeKey(p.facility, code, attr), slot: s, label: lbl, code, attr,
          on: this.active.get(akey(gid, s)) ?? null });
      }
    }
    (this.extKeys[gid] ?? []).forEach((k, i) => {
      out.push({ slot: 100 + i, label: `X${i + 1}`, kind: 'ext', name: k.label, targets: k.targets,
        on: this.active.get(akey(gid, 100 + i)) ?? null });
    });
    const model = this.panelModels[gid] ?? null;
    let talent: Record<string, unknown> | null = null;
    if (p.kind === 'ifb') {
      const n = cfg.ifbNumberOf(p.local);
      const pgm = n && cfg.ifb_pgm[n - 1] !== 0 && cfg.ifb_pgm[n - 1] !== 0xff ? this.profile.gid(p.facility, cfg.ifb_pgm[n - 1]) : null;
      talent = { ...this.talentState(gid), ifb: n, pgm };
    }
    return { talent, gid, label: p.label, kind: p.kind, facility: p.facility,
      panelModel: model, capacity: (model && PANEL_MODELS[model]) || 0,
      local: p.local, type: ttype, typeName: (TERMINALS[ttype] ?? ['', 0, 0, ''])[3],
      mnemonic: cfg.mnemonic[p.local] ?? '', overlay: cfg.overlay[p.local] ?? '',
      keys: out, groups: cfg.groups[p.local] ?? [] };
  }

  /** Gives one port in its wire form. Why: the snapshot and the 'cfgdelta' send ports so. */
  private portJson(p: { gid: number; facility: number; local: number; kind: string; label: string }): unknown[] {
    const cfg = this.facilities[p.facility];
    return [p.gid, p.kind, p.label, cfg.mnemonic[p.local] ?? '', cfg.overlay[p.local] ?? '', cfg.term[p.local] ?? '',
      (cfg.keys[p.local]?.length) || p.gid in this.extKeys ? 1 : 0];
  }

  /** Gives all the ports in their wire form. Why: the snapshot sends them. */
  portsJson(): unknown[] { return this.profile.portList.map(p => this.portJson(p)); }

  /** Gives the summary of production `f`. Why: the snapshot and the 'cfgdelta' send it. */
  private facilityJson(f: number): Record<string, unknown> {
    const cfg = this.facilities[f];
    return { id: f, configured: this.configured(f), size: cfg.size,
      ifbMode: cfg.ifb_mode, pgmLimit: cfg.pgm_limit, keypad: cfg.keypad, phantom: cfg.phantom,
      relayOut: cfg.relay_out, epc: cfg.epc, call: cfg.call, cam: cfg.cam, camFlags: cfg.cam_flags, iso: cfg.iso,
      ifbBus: cfg.ifb_bus, ifbPgm: cfg.ifb_pgm };
  }

  /** Gives the summary of each production. Why: the snapshot sends it. */
  facilitiesJson(): unknown[] { return this.facilities.map((_, f) => this.facilityJson(f)); }

  /**
   * Gives the configuration broadcast of production `f` alone: its ports, its summary, and the extended keys and
   * panel models of its ports (whole: a port not listed has none). Why: `flush` sends it (Rust `cfg_delta`).
   */
  cfgDelta(f: number): Msg {
    const n = this.profile.slice, lo = f * n + 1, hi = lo + n;
    const inF = <T>(o: Record<number, T>) => Object.fromEntries(Object.entries(o).filter(([g]) => Number(g) >= lo && Number(g) < hi));
    return { t: 'cfgdelta', facility: f, ports: this.profile.portList.slice(f * n, (f + 1) * n).map(p => this.portJson(p)),
      fac: this.facilityJson(f), extKeys: inF(this.extKeys), panelModels: inF(this.panelModels) };
  }

  /** Gives the relays as [f, relay, closed], sorted. */
  relayJson() {
    return [...this.relays].map(([k, closed]) => [...k.split(',').map(Number), closed] as [number, number, boolean])
      .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  }

  activeJson() { return [...this.active].map(([k, m]) => [...unkey(k), m]); }
  xtJson() { return [...this.xt].map(k => k.split(',').map(Number)).sort(tupleSort); }
  talentJson() { return Object.fromEntries(Object.entries(this.talent).map(([g, t]) => [String(g), t])); }
  linkStatus() { return [...this.links.values()].map(l => l.status()); }

  /** Gives the whole state as one snapshot. Why: a new client gets it after hello. */
  snapshot(): Record<string, unknown> {
    return { profile: this.profile.describe(), ports: this.portsJson(), facilities: this.facilitiesJson(),
      links: this.linkStatus(), routes: [...this.routes.values()].map(routeJson), relays: this.relayJson(),
      active: this.activeJson(), xt: this.xtJson(), events: this.events.slice(-300),
      extKeys: this.extKeys, panelModels: this.panelModels, talent: this.talentJson(),
      meta: this.meta, facMeta: this.facMeta };
  }
}

/** Gives Python str(v) for the JSON value types that a client can send. Why: the error texts equal the Python engine's. */
function pyStr(v: unknown): string {
  if (typeof v === 'string') return v;
  if (v === true) return 'True';
  if (v === false) return 'False';
  return String(v);
}

/** Gives Python int(x) for JSON keys and values (strings of digits, or numbers). */
function pyIntKey(x: unknown): number {
  if (typeof x === 'number') { if (!Number.isFinite(x)) throw new Error('cannot convert to int'); return Math.trunc(x); }
  if (typeof x === 'boolean') return x ? 1 : 0;
  const s = String(x).trim();
  if (!/^[+-]?\d+$/.test(s)) throw new Error(`invalid literal for int() with base 10: '${String(x)}'`);
  return parseInt(s, 10);
}
