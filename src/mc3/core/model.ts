/**
 * The working data of MicroCOM III.
 *
 * MCOM (MicroCOM, the assignment software) II edited setup files on disk and sent them with Data Transfer.
 * MicroCOM III edits a working copy of the
 * engine configuration of one production (getcfg), with its matrix-level extras (extended keys, panel models). F10
 * in an editor saves into the working copy. Data Transfer ("Apply to Matrix") sends the changes with setcfg, extkeys
 * and panelmodel.
 *
 * Why a separate file: the screens edit the data, and this file holds it and computes the changes. It has no screen
 * code.
 */
import type { FacilityConfiguration, EngineClient, ExtKey } from './engine';

/** The model name of each terminal type 0 … 9. Why: the index table shows the model, not the type number. */
export const TERM_NAMES = ['', 'M7880', 'M7880/81', 'M7880B', 'M7880D', 'M7880/F', 'M7880D/F', 'M7882/83', 'M7884/85', 'M7840'];
/**
 * The panel models that MicroCOM III adds, with their key count. Why: a station can have a panel model in place of a
 * terminal type.
 */
export const PANEL_MODELS: Record<string, number> = { M7832: 32, M7864: 64, M2026: 32, M2026P: 32 };
/** The names of the panel models. Why: the model picker lists them. */
export const MODEL_NAMES = Object.keys(PANEL_MODELS);

/** The labels of the four letter keys. Why: most terminals have keys A … D. */
const AD = ['A', 'B', 'C', 'D'];
/** Gives the numbers a … b as text. Why: KEY_LABELS lists key numbers. */
const numberRange = (first: number, last: number) => Array.from({ length: last - first + 1 }, (_, offset) => String(first + offset));
/**
 * Gives the physical key label of each slot for each terminal type (specification 04 §2.2). '' = a slot that is not used. Why:
 * the assignment screen shows the labels.
 */
export const KEY_LABELS: Record<string, string[]> = {
  '1': [...numberRange(1, 6), ...AD], '7': [...numberRange(1, 6), ...AD],
  '2': [...numberRange(1, 6), ...AD, ...numberRange(7, 16)],
  '3': ['1', '2', ...AD], '9': ['#0', '#9', '#1', '#2', '#3', '#4'],
  '4': [...numberRange(1, 12), ...AD], '8': [...numberRange(1, 8), ...AD],
  '5': [...numberRange(1, 6), ...AD, ...new Array(10).fill(''), ...numberRange(1, 16).map(number => 'F' + number)],
  '6': [...numberRange(1, 12), ...AD, ...new Array(4).fill(''), ...numberRange(1, 16).map(number => 'F' + number)],
  '0': numberRange(1, 40),
};

/** The phantom code families: attribute byte → [prefix, digits, count]. Why: phantom keys show as GRP1, CA01 and so on. */
export const PHANTOMS: [number, string, number, number][] = [
  [0xc1, 'GRP', 1, 4], [0xc4, 'CA', 2, 12], [0xc3, 'CMA', 1, 8], [0xc5, 'CNF', 1, 8],
  [0xc6, 'EV', 2, 24], [0xcb, 'IS', 2, 24],
];
/**
 * The phantom overlay index base (DS:0x9363) of each family. IS has no overlay text. Why: `phantomOverlay` reads the
 * overlay.
 */
const PH_BASE: Record<number, number> = { 0xc1: 0, 0xc4: 4, 0xc3: 16, 0xc5: 24, 0xc6: 32 };

/**
 * Gives the name of a phantom code (for example GRP1), or null when it is not valid. Why: the key lists show
 * phantoms by name.
 */
export function phantomName(attribute: number, code: number): string | null {
  const family = PHANTOMS.find(candidate => candidate[0] === attribute);
  if (!family || code < 1 || code > family[3]) return null;
  return family[1] + String(code).padStart(family[2], '0');
}

/** Gives [attribute, code] of a phantom name, or null. Why: the user types phantoms by name. */
export function parsePhantom(text: string): [number, number] | null {
  for (const [attribute, prefix, dig, count] of PHANTOMS) {
    if (text.length === prefix.length + dig && text.startsWith(prefix)) {
      const code = Number(text.slice(prefix.length));
      if (Number.isInteger(code) && code >= 1 && code <= count && /^\d+$/.test(text.slice(prefix.length))) return [attribute, code];
    }
  }
  return null;
}

/** Gives the 4-character overlay text of a phantom. Why: the key lists show the overlay beside the name. */
export function phantomOverlay(configuration: FacilityConfiguration, attribute: number, code: number): string {
  const base = PH_BASE[attribute];
  return base === undefined ? '    ' : (configuration.phantom[base + code - 1] ?? '').padEnd(4).slice(0, 4);
}

/** The configuration fields of each Data Transfer item. Why: a transfer of one item sends only its fields. */
export const GROUPS: Record<string, string[]> = {
  index: ['size', 'mnemonic', 'attr', 'term', 'desc', 'keypad', 'panelmodel'],
  overlay: ['overlay'],
  phantom: ['phantom'],
  ifb: ['ifb_bus', 'ifb_pgm', 'ifb_mode', 'pgm_limit'],
  camera: ['cam', 'cam_flags', 'iso'],
  epc: ['epc'],
  call: ['call'],
  relay: ['relay_out', 'relay_mask'],
  terminal: ['keys', 'groups', 'extkeys'],
};

/** The fields that are maps by bus. Why: `messages` sends only the changed entries of a map. */
const MAPS = new Set(['mnemonic', 'attr', 'term', 'desc', 'overlay', 'keys', 'groups']);
/** Gives a deep copy through JSON (JavaScript Object Notation). Why: the working copy must not share objects with the engine copy. */
const clone = <Value>(value: Value): Value => JSON.parse(JSON.stringify(value)) as Value;
/** Tells if two values have the same JSON. Why: the change test compares fields. */
const same = (first: unknown, second: unknown) => JSON.stringify(first) === JSON.stringify(second);

/**
 * Gives an empty configuration with each array at its full size. Why: a production that is not programmed has no
 * configuration.
 */
export function emptyConfiguration(): FacilityConfiguration {
  return {
    size: 0, mnemonic: {}, attr: {}, term: {}, desc: {}, overlay: {}, keypad: new Array(18).fill('....'),
    phantom: new Array(60).fill(''), relay_out: new Array(12).fill(0), relay_mask: new Array(12).fill('ff'.repeat(30)),
    ifb_bus: new Array(48).fill(0), ifb_pgm: new Array(48).fill(0), ifb_mode: 0, pgm_limit: 0,
    cam: new Array(96).fill(0), cam_flags: new Array(8).fill(0), iso: new Array(24).fill(0),
    call: Array.from({ length: 12 }, () => new Array(24).fill(0)), epc: [], keys: {}, groups: {},
  };
}

/**
 * The working copy of one production: the engine copy (`base`), the edited copy (`cfg`) and the extras.
 *
 * Why: an editor saves with F10 into this copy. Data Transfer sends only the differences from the engine copy.
 */
export class Production {
  readonly facility: number;
  readonly engine: EngineClient;
  base: FacilityConfiguration;
  configuration: FacilityConfiguration;
  baseExtendedKeys: Record<string, ExtKey[]> = {};
  extendedKeys: Record<string, ExtKey[]> = {};
  baseModels: Record<string, string> = {};
  models: Record<string, string> = {};
  dirty = new Set<string>();

  /** Makes the copy from the engine's configuration. Why: `Workspace.load` calls it. */
  constructor(engine: EngineClient, facility: number, configuration: FacilityConfiguration) {
    this.engine = engine;
    this.facility = facility;
    this.base = configuration;
    this.configuration = clone(configuration);
    this.loadExtras();
  }

  /** Takes the engine copy again. Why: `Workspace.load` calls it only when no change waits. */
  reset(configuration: FacilityConfiguration) {
    this.base = configuration;
    this.configuration = clone(configuration);
    this.dirty.clear();
    this.loadExtras();
  }

  /**
   * Copies the extended keys and the panel models of the production's ports from the engine. Why: they are not in
   * getcfg.
   */
  private loadExtras() {
    this.baseExtendedKeys = {};
    this.baseModels = {};
    for (let bus = 1; bus <= this.busCount; bus++) {
      const globalPort = String(this.globalPortId(bus));
      if (this.engine.extendedKeys[globalPort]) this.baseExtendedKeys[globalPort] = clone(this.engine.extendedKeys[globalPort]);
      if (this.engine.panelModels[globalPort]) this.baseModels[globalPort] = this.engine.panelModels[globalPort];
    }
    this.extendedKeys = clone(this.baseExtendedKeys);
    this.models = { ...this.baseModels };
  }

  /** The number of ports in this production (bus numbers 1 … N). Why: the loops over buses use it. */
  get busCount(): number { return this.engine.slice; }
  /** Gives the global port number of a bus. Why: the extras are kept by global port number. */
  globalPortId(bus: number): number { return this.engine.globalPortId(this.facility, bus); }
  /** Gives the kind of a bus. Why: the screens act by kind. */
  kind(bus: number): string { return this.engine.kind(this.facility, bus); }

  /** Gives the 4-character mnemonic of a bus. Why: the screens show bus names in 4 characters. */
  mnemonic(bus: number): string { return (this.configuration.mnemonic[bus] ?? '').padEnd(4).slice(0, 4); }
  /** Gives the 4-character overlay of a bus. Why: the overlay screen shows it. */
  overlay(bus: number): string { return (this.configuration.overlay[bus] ?? '').padEnd(4).slice(0, 4); }
  /** Gives the attribute byte of a bus (0xC0 when not set). Why: the attribute tells if a bus is a phantom. */
  attribute(bus: number): number { return this.configuration.attr[bus] ?? 0xc0; }
  /** Gives the terminal type of a bus ('0' = none). Why: the key labels depend on it. */
  term(bus: number): string { return this.configuration.term[bus] ?? '0'; }
  /** Gives the 22-character description of a bus. Why: the index table shows it. */
  description(bus: number): string { return (this.configuration.desc[bus] ?? '').padEnd(22).slice(0, 22); }
  /** Gives the panel model of a bus ('' = none). Why: a model replaces the terminal type. */
  model(bus: number): string { return this.models[String(this.globalPortId(bus))] ?? ''; }

  /** Gives the terminal type text of a bus (8 characters). Why: the index table and the bus lists show it. */
  typeName(bus: number): string {
    const model = this.model(bus);
    if (model) return model.padEnd(8);
    const terminalName = TERM_NAMES[Number(this.term(bus)) & 0x0f] ?? '';
    if (!terminalName && this.kind(bus) === 'ifb') return 'Talent  ';
    return terminalName.padEnd(8).slice(0, 8);
  }

  /** Tells if a bus has a terminal type or a panel model. Why: only a terminal has keys to assign. */
  hasTerminal(bus: number): boolean { return this.term(bus) !== '0' || !!this.model(bus); }

  /**
   * Gives the bus whose mnemonic is `text` (4 characters, exact), or 0. The last match wins, as in MCOM. Why: the
   * user types buses by name.
   */
  findBus(text: string): number {
    const padded = text.padEnd(4).slice(0, 4);
    let hit = 0;
    for (let bus = 1; bus <= this.busCount; bus++) if (this.mnemonic(bus) === padded && padded.trim()) hit = bus;
    return hit;
  }

  /** Gives the 40 key slots [attribute, code] of a bus. Why: the assignment screen edits them. */
  keys(bus: number): number[][] {
    const busKeys = this.configuration.keys[bus];
    return busKeys ? busKeys : Array.from({ length: 40 }, () => [0, 0]);
  }

  /** Sets the key slots of a bus and marks 'keys' as changed. Why: the assignment screen saves with F10. */
  setKeys(bus: number, keys: number[][]) {
    this.configuration.keys[bus] = keys;
    this.touch('keys');
  }

  /** Gives the extended keys of a bus. Why: the assignment screen edits them. */
  extendedKeysOf(bus: number): ExtKey[] { return this.extendedKeys[String(this.globalPortId(bus))] ?? []; }

  /** Sets the extended keys of a bus and marks 'extkeys' as changed. Why: the assignment screen saves with F10. */
  setExtendedKeys(bus: number, keys: ExtKey[]) {
    const globalPort = String(this.globalPortId(bus));
    if (keys.length) this.extendedKeys[globalPort] = keys; else delete this.extendedKeys[globalPort];
    this.touch('extkeys');
  }

  /** Sets the panel model of a bus and marks 'panelmodel' as changed. Why: the index table edits it. */
  setModel(bus: number, model: string | null) {
    const globalPort = String(this.globalPortId(bus));
    if (model) this.models[globalPort] = model; else delete this.models[globalPort];
    this.touch('panelmodel');
  }

  /** Marks a field as edited. Why: the editors call it after a save. */
  touch(field: string) {
    this.dirty.add(field);
  }

  /**
   * Gives the fields (of the list, or of all fields) that differ from the engine copy. Why: Data Transfer and the
   * Pending status use it.
   */
  changed(fields?: string[]): string[] {
    const all = fields ?? [...Object.keys(this.configuration), 'extkeys', 'panelmodel'];
    return all.filter(field => {
      if (field === 'extkeys') return !same(this.extendedKeys, this.baseExtendedKeys);
      if (field === 'panelmodel') return !same(this.models, this.baseModels);
      return !same((this.configuration as unknown as Record<string, unknown>)[field], (this.base as unknown as Record<string, unknown>)[field]);
    });
  }

  /** Tells if a field differs from the engine copy. Why: the status panel shows Pending. */
  get isDirty(): boolean { return this.changed().length > 0; }

  /**
   * Gives the WebSocket messages that apply the fields (default: each changed field).
   *
   * Why: Data Transfer sends them. A map sends only its changed entries (null = removed). The first change of an
   * empty production also sets its size.
   */
  messages(fields?: string[]): object[] {
    const changedFields = this.changed(fields);
    const out: object[] = [];
    const changes: Record<string, unknown> = {};
    for (const field of changedFields) {
      if (field === 'extkeys' || field === 'panelmodel') continue;
      const current = (this.configuration as unknown as Record<string, unknown>)[field];
      const old = (this.base as unknown as Record<string, unknown>)[field];
      if (MAPS.has(field)) {
        const currentMap = current as Record<string, unknown>;
        const oldMap = old as Record<string, unknown>;
        const delta: Record<string, unknown> = {};
        for (const key of Object.keys(currentMap)) if (!same(currentMap[key], oldMap[key])) delta[key] = currentMap[key];
        for (const key of Object.keys(oldMap)) if (!(key in currentMap)) delta[key] = null;
        changes[field] = delta;
      } else changes[field] = current;
    }
    if (Object.keys(changes).length && this.configuration.size === 0 && !('size' in changes)) {
      changes.size = this.engine.profile?.mcomSize ?? 96;       // The first programming of an empty production.
      this.configuration.size = changes.size as number;
    }
    if (Object.keys(changes).length) out.push({ t: 'setcfg', facility: this.facility, changes });
    if (changedFields.includes('extkeys')) {
      const globalPortIds = new Set([...Object.keys(this.extendedKeys), ...Object.keys(this.baseExtendedKeys)]);
      for (const globalPort of globalPortIds) {
        if (!same(this.extendedKeys[globalPort] ?? [], this.baseExtendedKeys[globalPort] ?? [])) out.push({ t: 'extkeys', gid: Number(globalPort), keys: this.extendedKeys[globalPort] ?? [] });
      }
    }
    if (changedFields.includes('panelmodel')) {
      const globalPortIds = new Set([...Object.keys(this.models), ...Object.keys(this.baseModels)]);
      for (const globalPort of globalPortIds) {
        if ((this.models[globalPort] ?? null) !== (this.baseModels[globalPort] ?? null)) out.push({ t: 'panelmodel', gid: Number(globalPort), model: this.models[globalPort] ?? null });
      }
    }
    return out;
  }

  /**
   * Gives the messages that apply the keys (with the extended keys) or the groups of one station. Why: Transfer
   * Assignment sends one station.
   */
  stationMessages(bus: number, what: 'keys' | 'groups'): object[] {
    const out: object[] = [];
    const key = String(bus);
    const current = (this.configuration[what] as Record<string, unknown>)[key];
    const old = (this.base[what] as Record<string, unknown>)[key];
    if (!same(current, old)) out.push({ t: 'setcfg', facility: this.facility, changes: { [what]: { [key]: current ?? null } } });
    if (what === 'keys') {
      const globalPort = String(this.globalPortId(bus));
      if (!same(this.extendedKeys[globalPort] ?? [], this.baseExtendedKeys[globalPort] ?? [])) out.push({ t: 'extkeys', gid: Number(globalPort), keys: this.extendedKeys[globalPort] ?? [] });
    }
    return out;
  }

  /**
   * Puts the applied keys or groups of one station into the engine copy. Why: after Transfer Assignment, they are no
   * longer pending.
   */
  stationApplied(bus: number, what: 'keys' | 'groups') {
    const key = String(bus);
    const current = (this.configuration[what] as Record<string, unknown>)[key];
    const base = this.base[what] as Record<string, unknown>;
    if (current === undefined) delete base[key]; else base[key] = clone(current);
    if (what === 'keys') {
      const globalPort = String(this.globalPortId(bus));
      if (this.extendedKeys[globalPort]) this.baseExtendedKeys[globalPort] = clone(this.extendedKeys[globalPort]); else delete this.baseExtendedKeys[globalPort];
    }
  }

  /**
   * Takes the new engine copy after an apply of `fields`, and keeps the other edits. Why: a partial transfer must not
   * lose the other changes.
   */
  applied(fresh: FacilityConfiguration, fields?: string[]) {
    const changedFields = new Set(this.changed(fields));
    const keep = clone(this.configuration) as unknown as Record<string, unknown>;
    const pending = this.changed().filter(field => !changedFields.has(field));
    this.base = fresh;
    const next = clone(fresh) as unknown as Record<string, unknown>;
    for (const field of pending) if (field in keep) next[field] = keep[field];
    this.configuration = next as unknown as FacilityConfiguration;
    if (changedFields.has('extkeys')) this.baseExtendedKeys = clone(this.extendedKeys);
    if (changedFields.has('panelmodel')) this.baseModels = { ...this.models };
    this.dirty = new Set(this.changed());
  }
}

/**
 * All working copies of this session (one for each production that the user opened) and the active production. Why:
 * the user can edit many productions before a transfer.
 */
export class Workspace {
  readonly engine: EngineClient;
  current = 0;
  private productions = new Map<number, Production>();

  /** Keeps the engine client. Why: `load` asks it for configurations. */
  constructor(engine: EngineClient) {
    this.engine = engine;
  }

  /** Gives the working copy of production `f`, if it is loaded. Why: some screens read it without a load. */
  get(facility: number): Production | undefined { return this.productions.get(facility); }

  /**
   * Gives the working copy of production f. It loads it again from the engine when it has no pending edits. Why: each
   * editor starts with it.
   */
  async load(facility = this.current): Promise<Production> {
    const production = this.productions.get(facility);
    if (production && production.isDirty) return production;
    const configuration = await this.engine.getConfiguration(facility);
    if (production) { production.reset(configuration); return production; }
    const np = new Production(this.engine, facility, configuration);
    this.productions.set(facility, np);
    return np;
  }

  /** Gives the productions that have pending edits. Why: the status panel and Quit warn about them. */
  dirtyProductions(): number[] {
    return [...this.productions.values()].filter(production => production.isDirty).map(production => production.facility);
  }

  /**
   * Applies the changes (all, or of `fields`) of production f to the matrix. Gives the number of requests sent. Why:
   * Data Transfer calls it.
   */
  async apply(facility: number, fields?: string[]): Promise<number> {
    const production = this.productions.get(facility);
    if (!production) return 0;
    const messages = production.messages(fields);
    if (!messages.length) return 0;
    const fresh = await this.engine.transact(facility, messages);
    // The snapshot (extKeys, panelModels) comes later. Use our copy for those fields.
    production.applied(fresh, fields);
    return messages.length;
  }
}
