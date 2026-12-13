/**
 * The working data of MicroCOM III.
 *
 * MCOM II edited setup files on disk and sent them with Data Transfer. MicroCOM III edits a working copy of the
 * engine configuration of one production (getcfg), with its matrix-level extras (extended keys, panel models). F10
 * in an editor saves into the working copy. Data Transfer ("Apply to Matrix") sends the changes with setcfg, extkeys
 * and panelmodel.
 *
 * Why a separate file: the screens edit the data, and this file holds it and computes the changes. It has no screen
 * code.
 */
import type { Cfg, EngineClient, ExtKey } from './engine';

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
const nums = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => String(a + i));
/**
 * Gives the physical key label of each slot for each terminal type (spec 04 §2.2). '' = a slot that is not used. Why:
 * the assignment screen shows the labels.
 */
export const KEY_LABELS: Record<string, string[]> = {
  '1': [...nums(1, 6), ...AD], '7': [...nums(1, 6), ...AD],
  '2': [...nums(1, 6), ...AD, ...nums(7, 16)],
  '3': ['1', '2', ...AD], '9': ['#0', '#9', '#1', '#2', '#3', '#4'],
  '4': [...nums(1, 12), ...AD], '8': [...nums(1, 8), ...AD],
  '5': [...nums(1, 6), ...AD, ...new Array(10).fill(''), ...nums(1, 16).map(n => 'F' + n)],
  '6': [...nums(1, 12), ...AD, ...new Array(4).fill(''), ...nums(1, 16).map(n => 'F' + n)],
  '0': nums(1, 40),
};

/** The phantom code families: attr byte → [prefix, digits, count]. Why: phantom keys show as GRP1, CA01 and so on. */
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
export function phantomName(attr: number, code: number): string | null {
  const f = PHANTOMS.find(p => p[0] === attr);
  if (!f || code < 1 || code > f[3]) return null;
  return f[1] + String(code).padStart(f[2], '0');
}

/** Gives [attr, code] of a phantom name, or null. Why: the user types phantoms by name. */
export function parsePhantom(text: string): [number, number] | null {
  for (const [attr, pre, dig, count] of PHANTOMS) {
    if (text.length === pre.length + dig && text.startsWith(pre)) {
      const n = Number(text.slice(pre.length));
      if (Number.isInteger(n) && n >= 1 && n <= count && /^\d+$/.test(text.slice(pre.length))) return [attr, n];
    }
  }
  return null;
}

/** Gives the 4-character overlay text of a phantom. Why: the key lists show the overlay beside the name. */
export function phantomOverlay(cfg: Cfg, attr: number, code: number): string {
  const b = PH_BASE[attr];
  return b === undefined ? '    ' : (cfg.phantom[b + code - 1] ?? '').padEnd(4).slice(0, 4);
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
/** Gives a deep copy through JSON. Why: the working copy must not share objects with the engine copy. */
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
/** Tells if two values have the same JSON. Why: the change test compares fields. */
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Gives an empty configuration with each array at its full size. Why: a production that is not programmed has no
 * configuration.
 */
export function emptyCfg(): Cfg {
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
  readonly f: number;
  readonly eng: EngineClient;
  base: Cfg;
  cfg: Cfg;
  baseExt: Record<string, ExtKey[]> = {};
  ext: Record<string, ExtKey[]> = {};
  baseModels: Record<string, string> = {};
  models: Record<string, string> = {};
  dirty = new Set<string>();

  /** Makes the copy from the engine's configuration. Why: `Workspace.load` calls it. */
  constructor(eng: EngineClient, f: number, cfg: Cfg) {
    this.eng = eng;
    this.f = f;
    this.base = cfg;
    this.cfg = clone(cfg);
    this.loadExtras();
  }

  /** Takes the engine copy again. Why: `Workspace.load` calls it only when no change waits. */
  reset(cfg: Cfg) {
    this.base = cfg;
    this.cfg = clone(cfg);
    this.dirty.clear();
    this.loadExtras();
  }

  /**
   * Copies the extended keys and the panel models of the production's ports from the engine. Why: they are not in
   * getcfg.
   */
  private loadExtras() {
    this.baseExt = {};
    this.baseModels = {};
    for (let b = 1; b <= this.N; b++) {
      const g = String(this.gid(b));
      if (this.eng.extKeys[g]) this.baseExt[g] = clone(this.eng.extKeys[g]);
      if (this.eng.panelModels[g]) this.baseModels[g] = this.eng.panelModels[g];
    }
    this.ext = clone(this.baseExt);
    this.models = { ...this.baseModels };
  }

  /** The number of ports in this production (bus numbers 1 … N). Why: the loops over buses use it. */
  get N(): number { return this.eng.slice; }
  /** Gives the gid of a bus. Why: the extras are kept by gid. */
  gid(bus: number): number { return this.eng.gid(this.f, bus); }
  /** Gives the kind of a bus. Why: the screens act by kind. */
  kind(bus: number): string { return this.eng.kind(this.f, bus); }

  /** Gives the 4-character mnemonic of a bus. Why: the screens show bus names in 4 characters. */
  mn(bus: number): string { return (this.cfg.mnemonic[bus] ?? '').padEnd(4).slice(0, 4); }
  /** Gives the 4-character overlay of a bus. Why: the overlay screen shows it. */
  ovl(bus: number): string { return (this.cfg.overlay[bus] ?? '').padEnd(4).slice(0, 4); }
  /** Gives the attribute byte of a bus (0xC0 when not set). Why: the attribute tells if a bus is a phantom. */
  attr(bus: number): number { return this.cfg.attr[bus] ?? 0xc0; }
  /** Gives the terminal type of a bus ('0' = none). Why: the key labels depend on it. */
  term(bus: number): string { return this.cfg.term[bus] ?? '0'; }
  /** Gives the 22-character description of a bus. Why: the index table shows it. */
  desc(bus: number): string { return (this.cfg.desc[bus] ?? '').padEnd(22).slice(0, 22); }
  /** Gives the panel model of a bus ('' = none). Why: a model replaces the terminal type. */
  model(bus: number): string { return this.models[String(this.gid(bus))] ?? ''; }

  /** Gives the terminal type text of a bus (8 characters). Why: the index table and the bus lists show it. */
  typeName(bus: number): string {
    const m = this.model(bus);
    if (m) return m.padEnd(8);
    const t = TERM_NAMES[Number(this.term(bus)) & 0x0f] ?? '';
    if (!t && this.kind(bus) === 'ifb') return 'Talent  ';
    return t.padEnd(8).slice(0, 8);
  }

  /** Tells if a bus has a terminal type or a panel model. Why: only a terminal has keys to assign. */
  hasTerminal(bus: number): boolean { return this.term(bus) !== '0' || !!this.model(bus); }

  /**
   * Gives the bus whose mnemonic is `text` (4 characters, exact), or 0. The last match wins, as in MCOM. Why: the
   * user types buses by name.
   */
  findBus(text: string): number {
    const t = text.padEnd(4).slice(0, 4);
    let hit = 0;
    for (let b = 1; b <= this.N; b++) if (this.mn(b) === t && t.trim()) hit = b;
    return hit;
  }

  /** Gives the 40 key slots [attr, code] of a bus. Why: the assignment screen edits them. */
  keys(bus: number): number[][] {
    const k = this.cfg.keys[bus];
    return k ? k : Array.from({ length: 40 }, () => [0, 0]);
  }

  /** Sets the key slots of a bus and marks 'keys' as changed. Why: the assignment screen saves with F10. */
  setKeys(bus: number, keys: number[][]) {
    this.cfg.keys[bus] = keys;
    this.touch('keys');
  }

  /** Gives the extended keys of a bus. Why: the assignment screen edits them. */
  extKeys(bus: number): ExtKey[] { return this.ext[String(this.gid(bus))] ?? []; }

  /** Sets the extended keys of a bus and marks 'extkeys' as changed. Why: the assignment screen saves with F10. */
  setExtKeys(bus: number, keys: ExtKey[]) {
    const g = String(this.gid(bus));
    if (keys.length) this.ext[g] = keys; else delete this.ext[g];
    this.touch('extkeys');
  }

  /** Sets the panel model of a bus and marks 'panelmodel' as changed. Why: the index table edits it. */
  setModel(bus: number, model: string | null) {
    const g = String(this.gid(bus));
    if (model) this.models[g] = model; else delete this.models[g];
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
    const all = fields ?? [...Object.keys(this.cfg), 'extkeys', 'panelmodel'];
    return all.filter(f => {
      if (f === 'extkeys') return !same(this.ext, this.baseExt);
      if (f === 'panelmodel') return !same(this.models, this.baseModels);
      return !same((this.cfg as unknown as Record<string, unknown>)[f], (this.base as unknown as Record<string, unknown>)[f]);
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
    const ch = this.changed(fields);
    const out: object[] = [];
    const changes: Record<string, unknown> = {};
    for (const f of ch) {
      if (f === 'extkeys' || f === 'panelmodel') continue;
      const cur = (this.cfg as unknown as Record<string, unknown>)[f];
      const old = (this.base as unknown as Record<string, unknown>)[f];
      if (MAPS.has(f)) {
        const c = cur as Record<string, unknown>;
        const o = old as Record<string, unknown>;
        const d: Record<string, unknown> = {};
        for (const k of Object.keys(c)) if (!same(c[k], o[k])) d[k] = c[k];
        for (const k of Object.keys(o)) if (!(k in c)) d[k] = null;
        changes[f] = d;
      } else changes[f] = cur;
    }
    if (Object.keys(changes).length && this.cfg.size === 0 && !('size' in changes)) {
      changes.size = this.eng.profile?.mcomSize ?? 96;       // The first programming of an empty production.
      this.cfg.size = changes.size as number;
    }
    if (Object.keys(changes).length) out.push({ t: 'setcfg', facility: this.f, changes });
    if (ch.includes('extkeys')) {
      const gids = new Set([...Object.keys(this.ext), ...Object.keys(this.baseExt)]);
      for (const g of gids) {
        if (!same(this.ext[g] ?? [], this.baseExt[g] ?? [])) out.push({ t: 'extkeys', gid: Number(g), keys: this.ext[g] ?? [] });
      }
    }
    if (ch.includes('panelmodel')) {
      const gids = new Set([...Object.keys(this.models), ...Object.keys(this.baseModels)]);
      for (const g of gids) {
        if ((this.models[g] ?? null) !== (this.baseModels[g] ?? null)) out.push({ t: 'panelmodel', gid: Number(g), model: this.models[g] ?? null });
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
    const k = String(bus);
    const cur = (this.cfg[what] as Record<string, unknown>)[k];
    const old = (this.base[what] as Record<string, unknown>)[k];
    if (!same(cur, old)) out.push({ t: 'setcfg', facility: this.f, changes: { [what]: { [k]: cur ?? null } } });
    if (what === 'keys') {
      const g = String(this.gid(bus));
      if (!same(this.ext[g] ?? [], this.baseExt[g] ?? [])) out.push({ t: 'extkeys', gid: Number(g), keys: this.ext[g] ?? [] });
    }
    return out;
  }

  /**
   * Puts the applied keys or groups of one station into the engine copy. Why: after Transfer Assignment, they are no
   * longer pending.
   */
  stationApplied(bus: number, what: 'keys' | 'groups') {
    const k = String(bus);
    const cur = (this.cfg[what] as Record<string, unknown>)[k];
    const base = this.base[what] as Record<string, unknown>;
    if (cur === undefined) delete base[k]; else base[k] = clone(cur);
    if (what === 'keys') {
      const g = String(this.gid(bus));
      if (this.ext[g]) this.baseExt[g] = clone(this.ext[g]); else delete this.baseExt[g];
    }
  }

  /**
   * Takes the new engine copy after an apply of `fields`, and keeps the other edits. Why: a partial transfer must not
   * lose the other changes.
   */
  applied(fresh: Cfg, fields?: string[]) {
    const ch = new Set(this.changed(fields));
    const keep = clone(this.cfg) as unknown as Record<string, unknown>;
    const pending = this.changed().filter(f => !ch.has(f));
    this.base = fresh;
    const next = clone(fresh) as unknown as Record<string, unknown>;
    for (const f of pending) if (f in keep) next[f] = keep[f];
    this.cfg = next as unknown as Cfg;
    if (ch.has('extkeys')) this.baseExt = clone(this.ext);
    if (ch.has('panelmodel')) this.baseModels = { ...this.models };
    this.dirty = new Set(this.changed());
  }
}

/**
 * All working copies of this session (one for each production that the user opened) and the active production. Why:
 * the user can edit many productions before a transfer.
 */
export class Workspace {
  readonly eng: EngineClient;
  current = 0;
  private prods = new Map<number, Production>();

  /** Keeps the engine client. Why: `load` asks it for configurations. */
  constructor(eng: EngineClient) {
    this.eng = eng;
  }

  /** Gives the working copy of production `f`, if it is loaded. Why: some screens read it without a load. */
  get(f: number): Production | undefined { return this.prods.get(f); }

  /**
   * Gives the working copy of production f. It loads it again from the engine when it has no pending edits. Why: each
   * editor starts with it.
   */
  async load(f = this.current): Promise<Production> {
    const p = this.prods.get(f);
    if (p && p.isDirty) return p;
    const cfg = await this.eng.getConfig(f);
    if (p) { p.reset(cfg); return p; }
    const np = new Production(this.eng, f, cfg);
    this.prods.set(f, np);
    return np;
  }

  /** Gives the productions that have pending edits. Why: the status panel and Quit warn about them. */
  dirtyProductions(): number[] {
    return [...this.prods.values()].filter(p => p.isDirty).map(p => p.f);
  }

  /**
   * Applies the changes (all, or of `fields`) of production f to the matrix. Gives the number of requests sent. Why:
   * Data Transfer calls it.
   */
  async apply(f: number, fields?: string[]): Promise<number> {
    const p = this.prods.get(f);
    if (!p) return 0;
    const msgs = p.messages(fields);
    if (!msgs.length) return 0;
    const fresh = await this.eng.transact(f, msgs);
    // The snapshot (extKeys, panelModels) comes later. Use our copy for those fields.
    p.applied(fresh, fields);
    return msgs.length;
  }
}
