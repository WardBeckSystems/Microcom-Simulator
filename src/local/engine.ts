/**
 * The matrix engine: production configurations, live key state, routes, relays, the event log, storage and
 * publish/subscribe. The port of mcommatrix/engine.py. It runs in the browser (SharedWorker), not on the Python server.
 *
 * Why a separate file: the state of the matrix and its changes are one job. `host.ts` calls it for each request.
 * The Rust copy is rust/src/engine.rs (with its views in rust/src/views.rs).
 */
import { masterControlKeys, nameCrew } from './demo';
import { masterControl } from './venues';
import { FacilityConfiguration, KEY_LABELS, TERMINALS, phantomName, type FacilityJson, type McomFiles, type Pending } from './config';
import { Profile } from './profile';
import { akey, compute, routeJson, unkey, type Active, type ExtensionKey, type Route } from './routing';

/**
 * The most productions whose configuration a tick sends as 'cfgdelta' messages; more send one whole snapshot.
 * Why: one delta is ~5 kilobytes, a snapshot of 150 productions 1.7 megabytes, but many deltas cost more than one snapshot
 * (DELTA_MAX in rust/src/engine.rs, Microcom-Simulator#1).
 */
export const DELTA_MAXIMUM = 16;

/** Matrix panel model -> number of keys. Why: `setPanelModel` and the station view need it. */
export const PANEL_MODELS: Record<string, number> = { M7832: 32, M7864: 64, M2026: 32, M2026P: 32 };

/** A message to the clients: JSON (JavaScript Object Notation) with a type `t`. */
export type EngineMessage = Record<string, unknown> & { t: string };
/** One entry of the event log. */
export interface LogEntry { id: number; t: number; kind: string; text: string; facility: number | null }
/** The state of a talent microphone: microphone on and COUGH. */
export interface Talent { mic: boolean; cough: boolean }
/** A frame link, as the snapshot sees it. Why: the engine shows the links without a dependency on `link.ts`. */
export interface LinkLike { status(): Record<string, unknown> }
/** The storage that the engine saves to. Why: the host gives IndexedDB, and the tests give nothing. */
export interface StateStore { save(state: unknown): void }

/** Gives the time in seconds since 1970. */
export const now = () => Date.now() / 1000;
/** Sorts pairs of numbers by the first, then the second number. */
const tupleSort = (first: number[], second: number[]) => first[0] - second[0] || first[1] - second[1];

/** The fields of a person that a client can set. */
const META_FIELDS = new Set(['name', 'role', 'emoji', 'location']);
/** The fields of a place that a client can set. */
const LOCATION_FIELDS = new Set(['site', 'building', 'floor', 'room', 'row', 'seat', 'x', 'y', 'lat', 'lon']);
/** The fields of a production's place that a client can set. */
const FACILITY_FIELDS = new Set(['name', 'site', 'building', 'lat', 'lon']);
/** The configuration fields that are maps {bus: value}. */
const CONFIGURATION_MAPS = new Set(['mnemonic', 'attr', 'term', 'desc', 'overlay', 'keys', 'groups']);
/** The configuration fields that are numbers. */
const CONFIGURATION_SCALARS = new Set(['size', 'ifb_mode', 'pgm_limit']);
/** The configuration fields that are lists. */
const CONFIGURATION_LISTS = new Set(['keypad', 'phantom', 'relay_out', 'relay_mask', 'ifb_bus', 'ifb_pgm', 'cam',
  'cam_flags', 'iso', 'call', 'epc']);

/** Gives a copy of a saved map (its keys stay strings, as in JavaScript). */
const integerKeys = <Value>(savedMap: Record<string, Value> | undefined): Record<number, Value> => ({ ...(savedMap ?? {}) });

/** The matrix engine. Why: one value holds the whole state of the matrix. */
export class Engine {
  facilities: FacilityConfiguration[];
  active: Active = new Map();
  externalTriggers = new Set<string>();                         // The external triggers that are on: "f,n".
  extendedKeys: Record<number, ExtensionKey[]> = {};
  panelModels: Record<number, string> = {};
  talent: Record<number, Talent> = {};
  meta: Record<number, Record<string, unknown>> = {};
  facilityMetadata: Record<number, Record<string, unknown>> = {};
  routes = new Map<string, Route>();
  relays = new Map<string, boolean>();
  events: LogEntry[] = [];
  sequenceNumber = 0;
  subscribers = new Set<(message: EngineMessage) => void>();
  links = new Map<number, LinkLike>();
  private dirty = new Set<string>();
  /** The productions whose configuration changed since the last broadcast. Why: `flush` sends a delta of each. */
  private configurationChanged = new Set<number>();
  private saveDue = 0;

  /** Makes the engine with empty productions, then loads `state` when there is one. */
  constructor(readonly profile: Profile, private store: StateStore | null = null, state: unknown = null) {
    this.facilities = Array.from({ length: profile.facilities }, () => new FacilityConfiguration());
    if (state) this.load(state as Record<string, never>);
    this.recompute(false);
  }

  // ---- Storage -------------------------------------------------------------------
  /** Loads a saved state. Why: the host applies the saved state at start. */
  load(savedState: Record<string, unknown>) {
    ((savedState.facilities as (Partial<FacilityJson> | null)[]) ?? []).slice(0, this.facilities.length).forEach((facilityJson, facilityIndex) => {
      if (facilityJson) this.facilities[facilityIndex] = FacilityConfiguration.fromJson(facilityJson);
    });
    this.extendedKeys = integerKeys(savedState.extKeys as Record<string, ExtensionKey[]>);
    this.panelModels = integerKeys(savedState.panelModels as Record<string, string>);
    this.meta = integerKeys(savedState.meta as Record<string, Record<string, unknown>>);
    this.facilityMetadata = integerKeys(savedState.facMeta as Record<string, Record<string, unknown>>);
  }

  /** Gives the state to save. */
  state() {
    return JSON.parse(JSON.stringify({
      facilities: this.facilities.map((facility, facilityIndex) => (this.configured(facilityIndex) ? facility.toJson() : null)),
      extKeys: this.extendedKeys, panelModels: this.panelModels, talent: this.talentJson(),
      meta: this.meta, facMeta: this.facilityMetadata }));
  }

  save() { this.store?.save(this.state()); }

  /** Gives true when production `facilityIndex` has a configuration. */
  configured(facilityIndex: number): boolean {
    const configuration = this.facilities[facilityIndex];
    return !!(configuration.size || Object.keys(configuration.keys).length || configuration.epc.length);
  }

  // ---- Events and publish/subscribe ----------------------------------------------------------------
  /** Adds an entry to the event log (at most 1000) and publishes it. Why: the operators see each change. */
  log(kind: string, text: string, facility: number | null = null) {
    this.sequenceNumber += 1;
    const entry: LogEntry = { id: this.sequenceNumber, t: now(), kind, text, facility };
    this.events.push(entry);
    if (this.events.length > 1000) this.events.shift();
    this.publish({ t: 'event', e: entry });
  }

  /** Sends a message to each subscriber. */
  publish(message: EngineMessage) { for (const subscriber of [...this.subscribers]) subscriber(message); }

  /** Marks a part of the state as changed. Why: the next tick sends one broadcast for many changes. */
  changed(what: string) { this.dirty.add(what); }

  /** Marks the configuration of production `facilityIndex` as changed. Why: the next tick sends one delta of it. */
  changedConfiguration(facilityIndex: number) {
    this.configurationChanged.add(facilityIndex);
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
    const changed = [...this.configurationChanged].sort((first, second) => first - second);
    this.configurationChanged.clear();
    if (changed.length > DELTA_MAXIMUM) this.publish({ t: 'snapshot', state: this.snapshot() });
    else for (const facilityIndex of changed) this.publish(this.configurationDelta(facilityIndex));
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
  /** Applies one serial upload block to production `facilityIndex`. Why: `link.ts` passes each valid block. */
  applyBlock(facilityIndex: number, blockType: number, blockNumber: number, data: Uint8Array, pending: Pending) {
    const description = this.facilities[facilityIndex].applyBlock(blockType, blockNumber, data, pending);
    if (description) this.changedConfiguration(facilityIndex);
  }

  /** Replaces the configuration of production `facilityIndex` with MCOM (MicroCOM (the Ward-Beck intercom matrix and its assignment software)) setup files. Why: the `import` request. */
  importSetup(facilityIndex: number, files: McomFiles, setup = 'MCOMFILE', from = 'uploaded files') {
    this.facilities[facilityIndex] = FacilityConfiguration.fromMcomFiles(files);
    this.log('upload', `imported setup ${setup} from ${from}`, facilityIndex);
    this.changedConfiguration(facilityIndex);
  }

  /** Puts an edited crew on the crew ports of every venue. Why: the `crew` message of a page. */
  setCrew(crew: [string, string][] | null) {
    if (!this.profile.venues) return;
    for (const facility of nameCrew(this.profile, this.facilities, crew)) this.changedConfiguration(facility);
  }

  // ---- Live control ------------------------------------------------------------------------
  /** Presses, latches or releases key `slot` of panel `globalPortId`. Why: the `key` request. */
  key(globalPortId: number, slot: number, action: string) {
    const activeKey = akey(globalPortId, slot);
    const before = this.active.has(activeKey);
    if (action === 'press') {
      if (!before) this.active.set(activeKey, 'press');
    } else if (action === 'release') {
      if (this.active.get(activeKey) === 'press') this.active.delete(activeKey);
    } else if (action === 'toggle') {
      if (before) this.active.delete(activeKey); else this.active.set(activeKey, 'latch');
    }
    if (this.active.has(activeKey) !== before) {
      const label = this.keyLabel(globalPortId, slot);
      const port = this.profile.port(globalPortId);
      this.log('key', `${port.label} ${label} ${this.active.has(activeKey) ? 'ON' : 'off'}`, port.facility);
      this.recompute();
    }
  }

  /** Sets external trigger `triggerNumber` of production `facilityIndex` on or off. Why: EPC (Electronic Pegboard (the MicroCOM event and crosspoint list)) external routes follow the triggers. */
  setExternalTrigger(facilityIndex: number, triggerNumber: number, on: boolean) {
    const triggerKey = `${facilityIndex},${triggerNumber}`;
    if (this.externalTriggers.has(triggerKey) !== on) {
      if (on) this.externalTriggers.add(triggerKey); else this.externalTriggers.delete(triggerKey);
      this.log('xt', `external trigger XT${String(triggerNumber).padStart(2, '0')} ${on ? 'ON' : 'off'}`, facilityIndex);
      this.recompute();
    }
  }

  /** Releases all the keys and triggers. Why: the `clear` request. */
  clear() {
    this.active.clear();
    this.externalTriggers.clear();
    this.log('key', 'all keys and triggers cleared');
    this.recompute();
  }

  /** Sets the extended keys of panel `globalPortId`. Why: the `extkeys` request. */
  setExtendedKeys(globalPortId: number, keys: ExtensionKey[]) {
    this.extendedKeys[globalPortId] = keys;
    for (const activeKey of [...this.active.keys()]) {
      const [keyPort, keySlot] = unkey(activeKey);
      if (keyPort === globalPortId && keySlot >= 100) this.active.delete(activeKey);
    }
    this.log('config', `${this.profile.port(globalPortId).label}: ${keys.length} extended keys`, null);
    this.changedConfiguration(this.profile.port(globalPortId).facility);
    this.saveDue = now() + 1.0;
  }

  /** Sets or removes the matrix panel model of port `globalPortId`. Why: the `panelmodel` request. */
  setPanelModel(globalPortId: number, model: string | null) {
    if (model && !(model in PANEL_MODELS)) throw new Error(`unknown panel model '${model}'`);
    if (model) this.panelModels[globalPortId] = model; else delete this.panelModels[globalPortId];
    const port = this.profile.port(globalPortId);
    this.log('config', `${port.label}: panel ${model || 'from MCOM terminal type'}`, port.facility);
    this.changedConfiguration(port.facility);
    this.saveDue = now() + 1.0;
  }

  /** Sets the talent microphone and COUGH from a saved state. Why: the venues' patch carries them. */
  setTalentState(savedTalent: unknown) {
    this.talent = {};
    for (const [portText, state] of Object.entries((savedTalent as Record<string, Partial<Talent>>) ?? {})) {
      this.talent[Number(portText)] = { mic: state?.mic ?? true, cough: state?.cough ?? false };
    }
  }

  /** Points the panel of MASTER CONTROL at production `facilityIndex` (the venues' matrix): new extended keys and
   *  facMeta.controls. Why (user, 2026-12-12): "the operator should be able to change venues for control". */
  setMasterControlVenue(facilityIndex: number) {
    const masterControlProduction = masterControl();
    if (masterControlProduction === null || masterControlProduction >= this.facilities.length) throw new Error('no MASTER CONTROL production');
    if (!(facilityIndex >= 0 && facilityIndex < this.facilities.length)) throw new Error(`production ${facilityIndex} out of range 0..${this.facilities.length - 1}`);
    const masterControlPort = this.profile.globalPortId(masterControlProduction, 1)!;
    this.setExtendedKeys(masterControlPort, masterControlKeys(this.profile, this.facilities, facilityIndex));
    const currentMetadata = { ...(this.facilityMetadata[masterControlProduction] ?? {}), controls: facilityIndex };
    this.facilityMetadata[masterControlProduction] = currentMetadata;
    this.publish({ t: 'facmeta', facility: masterControlProduction, meta: currentMetadata });
    this.log('config', `MASTER CONTROL controls ${(this.facilityMetadata[facilityIndex]?.name as string) ?? '?'}`, masterControlProduction);
    this.saveDue = now() + 1.0;
  }

  talentState(globalPortId: number): Talent { return this.talent[globalPortId] ?? { mic: true, cough: false }; }

  /** Sets microphone and COUGH of a talent port. Why: the `talent` request. */
  setTalent(globalPortId: number, microphone?: boolean | null, cough?: boolean | null) {
    const port = this.profile.port(globalPortId);
    if (port.kind !== 'ifb') throw new Error(`${port.label} is not a talent (IFB/Mic) position`);
    const before = { ...this.talentState(globalPortId) };
    const station = { ...before };
    if (microphone !== undefined && microphone !== null) station.mic = !!microphone;
    if (cough !== undefined && cough !== null) station.cough = !!cough;
    if (station.mic === before.mic && station.cough === before.cough) return;
    this.talent[globalPortId] = station;
    if (station.mic !== before.mic) this.log('talent', `${port.label} mic ${station.mic ? 'ON' : 'OFF'}`, port.facility);
    if (station.cough !== before.cough) this.log('talent', `${port.label} cough ${station.cough ? 'down' : 'up'}`, port.facility);
    this.recompute();
  }

  // ---- People and places (MicroCOM 2026) ---------------------------------------------------
  /** Sets the person and place of port `globalPortId`. Why: the `meta` request of the MicroCOM 2026 panels. */
  setMeta(globalPortId: number, meta: Record<string, unknown>) {
    this.profile.port(globalPortId);
    const current: Record<string, unknown> = { ...(this.meta[globalPortId] ?? {}) };
    for (const [field, value] of Object.entries(meta)) {
      if (!META_FIELDS.has(field)) throw new Error(`unknown field '${field}'`);
      if (field === 'location') {
        const location: Record<string, unknown> = { ...((current.location as object) ?? {}) };
        for (const [locationField, locationValue] of Object.entries((value as object) ?? {})) {
          if (!LOCATION_FIELDS.has(locationField)) throw new Error(`unknown location field '${locationField}'`);
          location[locationField] = locationValue;
        }
        current.location = location;
      } else if (value === null || value === undefined || value === '') {
        delete current[field];
      } else {
        current[field] = [...pythonString(value)].slice(0, 64).join('');
      }
    }
    this.meta[globalPortId] = current;
    this.publish({ t: 'meta', gid: globalPortId, meta: current });
    this.saveDue = now() + 1.0;
  }

  /** Sets the place of production `facilityIndex`. Why: the `facmeta` request of the MicroCOM 2026 map. */
  setFacilityMetadata(facilityIndex: number, meta: Record<string, unknown>) {
    if (!(facilityIndex >= 0 && facilityIndex < this.profile.facilities)) throw new Error('no such production');
    const current: Record<string, unknown> = { ...(this.facilityMetadata[facilityIndex] ?? {}) };
    for (const [field, value] of Object.entries(meta)) {
      if (!FACILITY_FIELDS.has(field)) throw new Error(`unknown field '${field}'`);
      current[field] = value;
    }
    this.facilityMetadata[facilityIndex] = current;
    this.publish({ t: 'facmeta', facility: facilityIndex, meta: current });
    this.saveDue = now() + 1.0;
  }

  // ---- Configuration API (Application Programming Interface) (MicroCOM III) ------------------------------------------------------
  /** Gives the configuration of production `facilityIndex` as JSON. Why: the `getcfg` request. */
  getConfiguration(facilityIndex: number): FacilityJson { return this.facilities[facilityIndex].toJson(); }

  /** Merges changes into the configuration of a production. Maps take {bus: value} (null deletes);
   * lists and numbers are replaced whole. Why: the `setcfg` request of MicroCOM III. */
  setConfiguration(facilityIndex: number, changes: Record<string, unknown>) {
    const configuration = this.facilities[facilityIndex] as unknown as Record<string, unknown>;
    if (!configuration) throw new Error('list index out of range');
    for (const [field, fieldValue] of Object.entries(changes)) {
      if (CONFIGURATION_MAPS.has(field)) {
        const fieldMap = configuration[field] as Record<number, unknown>;
        for (const [mapKey, mapValue] of Object.entries(fieldValue as object)) {
          const integerKey = pythonIntegerKey(mapKey);
          if (mapValue === null) delete fieldMap[integerKey]; else fieldMap[integerKey] = mapValue;
        }
      } else if (CONFIGURATION_LISTS.has(field)) {
        const old = configuration[field] as unknown[];
        if (!Array.isArray(fieldValue) || (field !== 'epc' && fieldValue.length !== old.length)) {
          throw new Error(`${field} must be a list of ${old.length}`);
        }
        configuration[field] = fieldValue;
      } else if (CONFIGURATION_SCALARS.has(field)) {
        configuration[field] = pythonIntegerKey(fieldValue);
      } else {
        throw new Error(`unknown configuration field '${field}'`);
      }
    }
    this.log('config', `${this.profile.facilityName(facilityIndex)} configuration changed: ${Object.keys(changes).join(', ')}`, facilityIndex);
    this.changedConfiguration(facilityIndex);
  }

  /** Computes the routes and relays again and publishes them (and logs when `log`). */
  recompute(log = true) {
    const muted = new Set<number>();
    for (const [portText, state] of Object.entries(this.talent)) if (!state.mic || state.cough) muted.add(Number(portText));
    const [routes, relays] = compute(this.profile, this.facilities, this.active, this.externalTriggers, this.extendedKeys, muted);
    if (log) {
      for (const [relayKey, closed] of relays) {
        if ((this.relays.get(relayKey) ?? false) !== closed) {
          const [facilityIndex, relayNumber] = relayKey.split(',').map(Number);
          this.log('relay', `relay ${relayNumber} ${closed ? 'CLOSED' : 'open'}`, facilityIndex);
        }
      }
    }
    this.routes = routes;
    this.relays = relays;
    this.publish({ t: 'routes', routes: [...routes.values()].map(routeJson), relays: this.relayJson(),
      active: this.activeJson(), xt: this.externalTriggersJson(), talent: this.talentJson() });
  }

  // ---- Views ----------------------------------------------------------------------------------
  /** Gives the label of key `slot` of panel `globalPortId`. Why: the event log names the key. */
  keyLabel(globalPortId: number, slot: number): string {
    if (slot >= 100) {
      const extendedKeyList = this.extendedKeys[globalPortId] ?? [];
      return slot - 100 < extendedKeyList.length ? extendedKeyList[slot - 100].label : `X${slot - 99}`;
    }
    return `key ${slot + 1}`;
  }

  /** Gives what a key code points at: empty, a phantom, or a bus with its mode (T/L/M). */
  describeKey(facilityIndex: number, code: number, attribute: number): Record<string, unknown> {
    const configuration = this.facilities[facilityIndex];
    if (!code || code === 0xff) return { kind: 'empty', name: '' };
    const name = phantomName(attribute, code);
    if (name) return { kind: 'phantom', name };
    const mode = ([['T', 0x40], ['L', 0x80], ['M', 0x20]] as [string, number][]).filter(([, bit]) => attribute & bit).map(([letter]) => letter).join('');
    return { kind: 'bus', name: configuration.mnemonic[code] ?? String(code).padStart(3, '0'), bus: code,
      target: this.profile.globalPortId(facilityIndex, code), mode };
  }

  /** Gives the view of one station: its keys, model, talent state and groups. Why: the panels draw from it. */
  station(globalPortId: number): Record<string, unknown> {
    const port = this.profile.port(globalPortId);
    const configuration = this.facilities[port.facility];
    const terminalType = configuration.term[port.local] ?? '0';
    const keys = configuration.keys[port.local];
    const out: Record<string, unknown>[] = [];
    if (keys && keys.length) {
      const keyCount = terminalType !== '0' ? (TERMINALS[terminalType] ?? TERMINALS['0'])[0] : 40;
      const labels = KEY_LABELS[terminalType] ?? KEY_LABELS['0'];
      for (let slot = 0; slot < Math.min(40, Math.max(keyCount, labels.length)); slot++) {
        const label = slot < labels.length ? labels[slot] : '';
        if (!label) continue;
        const [code, attribute] = keys[slot];
        out.push({ ...this.describeKey(port.facility, code, attribute), slot: slot, label: label, code, attr: attribute,
          on: this.active.get(akey(globalPortId, slot)) ?? null });
      }
    }
    (this.extendedKeys[globalPortId] ?? []).forEach((extendedKey, extendedIndex) => {
      out.push({ slot: 100 + extendedIndex, label: `X${extendedIndex + 1}`, kind: 'ext', name: extendedKey.label, targets: extendedKey.targets,
        on: this.active.get(akey(globalPortId, 100 + extendedIndex)) ?? null });
    });
    const model = this.panelModels[globalPortId] ?? null;
    let talent: Record<string, unknown> | null = null;
    if (port.kind === 'ifb') {
      const ifbNumber = configuration.ifbNumberOf(port.local);
      const programPort = ifbNumber && configuration.ifb_pgm[ifbNumber - 1] !== 0 && configuration.ifb_pgm[ifbNumber - 1] !== 0xff ? this.profile.globalPortId(port.facility, configuration.ifb_pgm[ifbNumber - 1]) : null;
      talent = { ...this.talentState(globalPortId), ifb: ifbNumber, pgm: programPort };
    }
    return { talent, gid: globalPortId, label: port.label, kind: port.kind, facility: port.facility,
      panelModel: model, capacity: (model && PANEL_MODELS[model]) || 0,
      local: port.local, type: terminalType, typeName: (TERMINALS[terminalType] ?? ['', 0, 0, ''])[3],
      mnemonic: configuration.mnemonic[port.local] ?? '', overlay: configuration.overlay[port.local] ?? '',
      keys: out, groups: configuration.groups[port.local] ?? [] };
  }

  /** Gives one port in its wire form. Why: the snapshot and the 'cfgdelta' send ports so. */
  private portJson(port: { globalPortId: number; facility: number; local: number; kind: string; label: string }): unknown[] {
    const configuration = this.facilities[port.facility];
    return [port.globalPortId, port.kind, port.label, configuration.mnemonic[port.local] ?? '', configuration.overlay[port.local] ?? '', configuration.term[port.local] ?? '',
      (configuration.keys[port.local]?.length) || port.globalPortId in this.extendedKeys ? 1 : 0];
  }

  /** Gives all the ports in their wire form. Why: the snapshot sends them. */
  portsJson(): unknown[] { return this.profile.portList.map(port => this.portJson(port)); }

  /** Gives the summary of production `facilityIndex`. Why: the snapshot and the 'cfgdelta' send it. */
  private facilityJson(facilityIndex: number): Record<string, unknown> {
    const configuration = this.facilities[facilityIndex];
    return { id: facilityIndex, configured: this.configured(facilityIndex), size: configuration.size,
      ifbMode: configuration.ifb_mode, pgmLimit: configuration.pgm_limit, keypad: configuration.keypad, phantom: configuration.phantom,
      relayOut: configuration.relay_out, epc: configuration.epc, call: configuration.call, cam: configuration.cam, camFlags: configuration.cam_flags, iso: configuration.iso,
      ifbBus: configuration.ifb_bus, ifbPgm: configuration.ifb_pgm };
  }

  /** Gives the summary of each production. Why: the snapshot sends it. */
  facilitiesJson(): unknown[] { return this.facilities.map((_, facilityIndex) => this.facilityJson(facilityIndex)); }

  /**
   * Gives the configuration broadcast of production `facilityIndex` alone: its ports, its summary, and the extended keys and
   * panel models of its ports (whole: a port not listed has none). Why: `flush` sends it (Rust `cfg_delta`).
   */
  configurationDelta(facilityIndex: number): EngineMessage {
    const slice = this.profile.slice, firstPort = facilityIndex * slice + 1, endPort = firstPort + slice;
    const inFacility = <Value>(map: Record<number, Value>) => Object.fromEntries(Object.entries(map).filter(([portText]) => Number(portText) >= firstPort && Number(portText) < endPort));
    return { t: 'cfgdelta', facility: facilityIndex, ports: this.profile.portList.slice(facilityIndex * slice, (facilityIndex + 1) * slice).map(port => this.portJson(port)),
      fac: this.facilityJson(facilityIndex), extKeys: inFacility(this.extendedKeys), panelModels: inFacility(this.panelModels) };
  }

  /** Gives the relays as [f, relay, closed], sorted. */
  relayJson() {
    return [...this.relays].map(([relayKey, closed]) => [...relayKey.split(',').map(Number), closed] as [number, number, boolean])
      .sort((first, second) => first[0] - second[0] || first[1] - second[1]);
  }

  activeJson() { return [...this.active].map(([activeKey, mode]) => [...unkey(activeKey), mode]); }
  externalTriggersJson() { return [...this.externalTriggers].map(triggerKey => triggerKey.split(',').map(Number)).sort(tupleSort); }
  talentJson() { return Object.fromEntries(Object.entries(this.talent).map(([portText, state]) => [String(portText), state])); }
  linkStatus() { return [...this.links.values()].map(link => link.status()); }

  /** Gives the whole state as one snapshot. Why: a new client gets it after hello. */
  snapshot(): Record<string, unknown> {
    return { profile: this.profile.describe(), ports: this.portsJson(), facilities: this.facilitiesJson(),
      links: this.linkStatus(), routes: [...this.routes.values()].map(routeJson), relays: this.relayJson(),
      active: this.activeJson(), xt: this.externalTriggersJson(), events: this.events.slice(-300),
      extKeys: this.extendedKeys, panelModels: this.panelModels, talent: this.talentJson(),
      meta: this.meta, facMeta: this.facilityMetadata };
  }
}

/** Gives Python `str(value)` for the JSON value types that a client can send. Why: the error texts equal the Python engine's. */
function pythonString(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === true) return 'True';
  if (value === false) return 'False';
  return String(value);
}

/** Gives Python `int(value)` for JSON keys and values (strings of digits, or numbers). */
function pythonIntegerKey(value: unknown): number {
  if (typeof value === 'number') { if (!Number.isFinite(value)) throw new Error('cannot convert to int'); return Math.trunc(value); }
  if (typeof value === 'boolean') return value ? 1 : 0;
  const text = String(value).trim();
  if (!/^[+-]?\d+$/.test(text)) throw new Error(`invalid literal for int() with base 10: '${String(value)}'`);
  return parseInt(text, 10);
}
