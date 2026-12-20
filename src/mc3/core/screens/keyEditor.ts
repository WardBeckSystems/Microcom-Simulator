/**
 * The key editor of Terminal Assignments (seg 19b2, spec 04): the key values, the layout of the key banks, the panel
 * art and the editor loop, and the printout of a terminal's keys.
 *
 * Why a separate file: the key editor is one screen with its own model of key cells. assign.ts opens it from the bus
 * list.
 */
import { padTwo, padThree, type ScreenContext } from '../ctx';
import type { ExtKey } from '../engine';
import { KEY, type Key } from '../keys';
import { KEY_LABELS, PANEL_MODELS, parsePhantom, phantomName, phantomOverlay, type Production } from '../model';
import { runPrint } from '../printer';
import { ASCII, clearMessage, editField, message, messageWait, pickList, openWindow, type TextWindow } from '../tcxl';
import { codePicker, mnemonicOf, pickProduction } from './pickers';
import { applyStations } from './transfer';

// ---------------------------------------------------------------------------------------------
// Key values.

/**
 * What a key does: nothing, talk or listen to a port (of each production), a phantom code, or a matrix key with
 * many targets (it stays as it is until the user types a new code).
 *
 * Why: one type for the MCOM key slots, the extended keys and the panel keys.
 */
export type Val =
  | { t: 'empty' }
  | { t: 'bus'; f: number; bus: number; attr: number; label?: string }
  | { t: 'ph'; attr: number; code: number }
  | { t: 'multi'; label: string; targets: number[]; talk: boolean; listen: boolean };

/**
 * Where a cell is kept: an MCOM key slot, an extended key, or a key of a matrix panel. Why: `storeLayout` writes each
 * kind to its place.
 */
export type CellKind = 'slot' | 'ext' | 'pm';
/**
 * One key cell of the editor: its kind, its slot, its label and its value. Why: the editor moves over cells, not
 * slots.
 */
export interface Cell { kind: CellKind; slot: number; label: string; val: Val }
/**
 * A bank of max. 12 key cells, with its title and the double lines between groups. Why: the panel art draws one bank
 * in each box.
 */
interface Bank { title: string; cells: number[]; breaks: Set<number> }

/** The value of an empty key. Why: a shared constant. */
const EMPTY: Val = { t: 'empty' };

/** Gives the value of an MCOM key slot from its code and attr. Why: the slots are kept as [code, attr] pairs. */
export function slotVal(p: Production, code: number, attr: number): Val {
  if (!code || code === 0xff) return EMPTY;
  if (attr & 0x05) {
    return phantomName(attr, code) ? { t: 'ph', attr, code } : EMPTY;
  }
  return code <= p.busCount ? { t: 'bus', f: p.facility, bus: code, attr } : EMPTY;
}

/**
 * Gives the value of an extended key. One target is a bus key; more targets give a multi key. Why: the extended keys
 * are kept as ExtKey objects.
 */
export function extVal(p: Production, k: ExtKey): Val {
  const attr = (k.talk !== false ? 0x40 : 0) | (k.listen ? 0x80 : 0);
  if (k.targets.length === 1) {
    const [f, bus] = p.engine.local(k.targets[0]);
    return { t: 'bus', f, bus, attr, label: k.label };
  }
  return { t: 'multi', label: k.label, targets: [...k.targets], talk: k.talk !== false, listen: !!k.listen };
}

/** Gives the CODE, OVLY and ATTR texts of a key value. Why: the panel art and the printout show them. */
export function cellText(p: Production, v: Val): [string, string, string] {
  switch (v.t) {
    case 'empty': return ['....', '    ', '../.'];
    case 'ph': {
      const t = `${v.attr & 0x40 ? 'T' : ' '}${v.attr & 0x80 ? 'L' : ' '}/${v.attr & 0x20 ? 'M' : ' '}`;
      return [phantomName(v.attr, v.code) ?? '????', phantomOverlay(p.configuration, v.attr, v.code), t];
    }
    case 'bus': {
      const code = (v.label && v.label.trim() !== mnemonicOf(p, v.f, v.bus).trim() ? v.label : mnemonicOf(p, v.f, v.bus))
        .padEnd(4).slice(0, 4);
      const ovl = v.f === p.facility ? p.overlay(v.bus) : `P${padTwo(v.f + 1)} `;
      return [code, ovl, `${v.attr & 0x40 ? 'T' : ' '}${v.attr & 0x80 ? 'L' : ' '}/${v.attr & 0x20 ? 'M' : ' '}`];
    }
    case 'multi':
      return [v.label.padEnd(4).slice(0, 4), `+${padTwo(v.targets.length)} `.slice(0, 4), `${v.talk ? 'T' : ' '}${v.listen ? 'L' : ' '}/ `];
  }
}

/**
 * Gives the value of a typed code for a cell. undefined = not a valid code (the field refuses it). Why: the user
 * types mnemonics and phantom names.
 */
export function resolve(p: Production, cell: Cell, text: string, tp: number, thisBus: number): Val | undefined {
  const t = text.trimEnd();
  if (!t) return EMPTY;
  const [cur] = cellText(p, cell.val);
  if (t === cur.trimEnd()) return cell.val;
  const own = tp === p.facility;
  if (own && cell.kind !== 'ext') {
    const ph = parsePhantom(t);
    if (ph) return { t: 'ph', attr: ph[0], code: ph[1] };
  }
  if (own) {
    const b = p.findBus(t);
    if (b) return { t: 'bus', f: p.facility, bus: b, attr: p.attribute(b) | (p.attribute(thisBus) & 0x18) };
    return undefined;
  }
  if (cell.kind === 'slot') return undefined;
  const want = t.padEnd(4).slice(0, 4);
  let hit = 0;
  for (let b = 1; b <= p.engine.slice; b++) if (mnemonicOf(p, tp, b) === want) hit = b;
  return hit ? { t: 'bus', f: tp, bus: hit, attr: 0xc0 } : undefined;
}

// ---------------------------------------------------------------------------------------------
// Layout: banks of max. 12 keys, two banks on each page.

/** The number of matrix keys (X1 … X24) that a classic terminal gets. Why: two MTRX banks of 12. */
const EXT_CLASSIC = 24;

/**
 * The cells and banks of one station, the extended keys that do not fit (`extra`) and the panel model. Why: the
 * editor edits it and `storeLayout` writes it back.
 */
export interface Layout { cells: Cell[]; banks: Bank[]; extra: ExtKey[]; model: string }

/** Makes a bank. Why: a short form for the layout tables. */
function bank(title: string, cells: number[], breaks: number[] = []): Bank {
  return { title, cells, breaks: new Set(breaks) };
}

/**
 * Makes the layout of a station: the panel's keys for a matrix panel model, else the MCOM slots of the terminal type
 * and two MTRX banks.
 *
 * Why: each terminal type has its own physical keys (spec 04 §2.2).
 */
export function buildLayout(p: Production, bus: number): Layout {
  const term = p.term(bus);
  const model = p.model(bus);
  const keys = p.keys(bus);
  const ext = p.extendedKeysOf(bus);
  const labels = KEY_LABELS[term] ?? KEY_LABELS['0'];
  const cells: Cell[] = [];
  const banks: Bank[] = [];
  if (model) {
    const cap = PANEL_MODELS[model] ?? 32;
    for (let s = 0; s < 40; s++) {
      if (!labels[s]) continue;
      const v = slotVal(p, keys[s]?.[0] ?? 0, keys[s]?.[1] ?? 0);
      if (v.t !== 'empty' && cells.length < cap) cells.push({ kind: 'pm', slot: s, label: '', val: v });
    }
    let used = 0;
    for (const k of ext) {
      if (cells.length >= cap) break;
      cells.push({ kind: 'pm', slot: -1, label: '', val: extVal(p, k) });
      used++;
    }
    while (cells.length < cap) cells.push({ kind: 'pm', slot: -1, label: '', val: EMPTY });
    cells.forEach((c, i) => { c.label = String(i + 1); });
    for (let i = 0; i < cap; i += 12) banks.push(bank('KEYS', range(i, Math.min(cap, i + 12))));
    return { cells, banks, extra: ext.slice(used), model };
  }
  const add = (title: string, slots: number[], breaks: number[] = []) => {
    const idx: number[] = [];
    for (const s of slots) {
      idx.push(cells.length);
      cells.push({ kind: 'slot', slot: s, label: labels[s], val: slotVal(p, keys[s]?.[0] ?? 0, keys[s]?.[1] ?? 0) });
    }
    banks.push(bank(title, idx, breaks));
  };
  switch (term) {
    case '2': add('KEYS', range(0, 10), [6]); add('KEYS', range(10, 20)); break;
    case '3': add('KEY ', range(0, 6), [2]); break;
    case '9': add('KEYS', range(0, 6), [2]); break;
    case '4': add('KEY ', range(0, 12), [8]); add('KEY ', range(12, 16)); break;
    case '8': add('KEY ', range(0, 12), [8]); break;
    case '5': add('KEYS', range(0, 10), [6]); add('KEY ', range(20, 32)); add('KEY ', range(32, 36)); break;
    case '6': add('KEY ', range(0, 12), [8]); add('KEY ', range(12, 16)); add('KEY ', range(20, 32)); add('KEY ', range(32, 36)); break;
    default: add('KEYS', range(0, 10), [6]); break;
  }
  // The banks of one physical panel stay on one page: add an empty bank to get an even count before the matrix keys.
  if (banks.length % 2) banks.push(bank('', []));
  const first = cells.length;
  for (let i = 0; i < EXT_CLASSIC; i++) {
    cells.push({ kind: 'ext', slot: -1, label: `X${i + 1}`, val: i < ext.length ? extVal(p, ext[i]) : EMPTY });
  }
  banks.push(bank('MTRX', range(first, first + 12)));
  banks.push(bank('MTRX', range(first + 12, first + 24)));
  return { cells, banks, extra: ext.slice(EXT_CLASSIC), model };
}

/** Gives the numbers a … b − 1. Why: the layout tables list slot ranges. */
const range = (a: number, b: number) => Array.from({ length: b - a }, (_, i) => a + i);

/**
 * Changes a key value into an extended key, or null for an empty key or a phantom. Why: matrix keys are kept as
 * extended keys.
 */
function toExt(p: Production, v: Val): ExtKey | null {
  if (v.t === 'multi') return { label: v.label, targets: v.targets, talk: v.talk, listen: v.listen };
  if (v.t !== 'bus') return null;
  const label = (v.label ?? mnemonicOf(p, v.f, v.bus)).trim() || 'EXT';
  return { label: label.slice(0, 8), targets: [p.engine.globalPortId(v.f, v.bus)], talk: !!(v.attr & 0x40), listen: !!(v.attr & 0x80) };
}

/**
 * Writes the layout back into the working copy. Gives a warning or ''.
 *
 * Why: F9 and F10 save the edit. On a matrix panel, the own-production keys and the phantoms go into the MCOM slots
 * first, and the other keys become extended keys.
 */
export function storeLayout(p: Production, bus: number, lay: Layout): string {
  const keys = p.keys(bus).map(k => [...k]);
  while (keys.length < 40) keys.push([0, 0]);
  const ext: ExtKey[] = [];
  let warn = '';
  if (lay.model) {
    const labels = KEY_LABELS[p.term(bus)] ?? KEY_LABELS['0'];
    const usable = range(0, 40).filter(s => labels[s]);
    let li = 0;
    let sawExt = false;
    for (const c of lay.cells) {
      const v = c.val;
      if (v.t === 'empty') continue;
      const local = v.t === 'ph' || (v.t === 'bus' && v.f === p.facility && !sawExt && !v.label);
      if (local && li < usable.length) {
        keys[usable[li++]] = v.t === 'ph' ? [v.code, v.attr] : [(v as { bus: number }).bus, (v as { attr: number }).attr];
        if (sawExt && v.t === 'ph') warn = 'Phantom keys come first on matrix panels - keys reordered.';
        continue;
      }
      if (v.t === 'ph') { warn = 'Too many phantom keys for this panel - extra ones dropped!'; continue; }
      const e = toExt(p, v);
      if (e) { ext.push(e); sawExt = true; }
    }
    for (; li < usable.length; li++) keys[usable[li]] = [0, 0];
  } else {
    for (const c of lay.cells) {
      const v = c.val;
      if (c.kind === 'slot') {
        keys[c.slot] = v.t === 'empty' ? [0, 0] : v.t === 'ph' ? [v.code, v.attr] : v.t === 'bus' ? [v.bus, v.attr] : [0, 0];
      } else {
        const e = toExt(p, v);
        if (e) ext.push(e);
      }
    }
  }
  p.setKeys(bus, keys);
  p.setExtendedKeys(bus, [...ext, ...lay.extra]);
  return warn;
}

// ---------------------------------------------------------------------------------------------
// Panel art.

/** Gives the lines of the panel art of one bank. Why: the editor draws each bank as a picture of the panel. */
export function bankArt(b: Bank, labels: string[]): string[] {
  const n = b.cells.length;
  const w = 8 + 5 * n;
  const join = (cell: string, sep: string, dsep: string) =>
    Array.from({ length: n }, (_, k) => (k > 0 ? (b.breaks.has(k) ? dsep : sep) : '') + cell).join('');
  const ruler = labels.map(l => (' ' + l).padEnd(4).slice(0, 4)).join(' ');
  return [
    '▄'.repeat(w),
    `█ ${b.title.padEnd(4)} ║${ruler}█`,
    `█══════╬${join('════', '╤', '╦')}█`,
    `█ CODE ║${join('....', '│', '║')}█`,
    `█ OVLY ║${join('    ', '│', '║')}█`,
    `█──────╫${join('────', '┼', '╫')}█`,
    `█ ATTR ║${join('../.', '│', '║')}█`,
    '▀'.repeat(w),
  ];
}

/**
 * The window and the layout of the key editor. Why: the editor loop moves over cells and pages; this class draws
 * them.
 */
class KeyEditor {
  readonly ctx: ScreenContext;
  readonly p: Production;
  readonly bus: number;
  lay: Layout;
  w: TextWindow | null = null;
  page = -1;
  tp = new Map<number, number>();      // Cell → the target production of the typed code.

  /** Makes the layout of the station. Why: `show` draws it. */
  constructor(ctx: ScreenContext, p: Production, bus: number) {
    this.ctx = ctx;
    this.p = p;
    this.bus = bus;
    this.lay = buildLayout(p, bus);
  }

  /** The number of pages (two banks on each page). Why: PgUp and PgDn loop over them. */
  get pages() { return Math.ceil(this.lay.banks.length / 2); }
  /** Gives the page of a cell. Why: the editor shows the page of the cursor. */
  pageOf(cell: number) { return Math.floor(this.lay.banks.findIndex(b => b.cells.includes(cell)) / 2); }
  /** Gives the bank of a cell. Why: Up and Down move between banks. */
  bankOf(cell: number) { return this.lay.banks.findIndex(b => b.cells.includes(cell)); }

  /** Gives the window geometry of a page, at positions as in MCOM. Why: `show` opens the window. */
  private geom(page: number) {
    const banks = this.lay.banks.slice(page * 2, page * 2 + 2).filter(b => b.cells.length);
    const width = Math.max(38, ...banks.map(b => 8 + 5 * b.cells.length));
    const height = 3 + 8 * Math.max(1, banks.length);
    const scol = width >= 75 ? 2 : Math.floor((80 - width) / 2) - 1;
    const srow = banks.length > 1 ? 2 : 10;
    return { banks, width, height, scol, srow };
  }

  /**
   * Opens the window of a page and draws the header, the banks and the cells. Why: the editor shows the page of the
   * cursor.
   */
  show(page: number) {
    if (page === this.page && this.w) return;
    this.w?.close();
    this.page = page;
    const g = this.geom(page);
    const w = openWindow(this.ctx.runtime, g.srow, g.scol, g.srow + g.height - 1, g.scol + g.width - 1, 5, 0x30, 0x30);
    this.w = w;
    const p = this.p;
    const narrow = g.width < 50;
    const vc = narrow ? 29 : 35;
    const lc = narrow ? 17 : 23;
    const hdr = (r: number, a: string, b: string) => {
      w.prints(r, 0, 0x1f, (' ' + a).padEnd(lc) + b.padEnd(g.width - lc));
    };
    hdr(0, 'Station:', 'Overlay:');
    hdr(1, 'Bus No.:', 'Priority:');
    hdr(2, 'Type:', 'Production:');
    const pr = p.attribute(this.bus) & 0x18;
    w.prints(0, 10, 0x1c, p.mnemonic(this.bus));
    w.prints(0, vc, 0x1c, p.overlay(this.bus));
    w.prints(1, 10, 0x1c, padThree(this.bus));
    w.prints(1, vc, 0x1c, pr === 0x08 ? '1' : pr === 0x10 ? '2' : '3');
    w.prints(2, narrow ? 8 : 10, 0x1c, p.typeName(this.bus).trim());
    w.prints(2, narrow ? vc + 2 : vc + 2, 0x1c, p.engine.facilityName(p.facility));
    if (!narrow) {
      const meta = p.engine.meta[String(p.globalPortId(this.bus))];
      if (meta?.name) w.prints(0, 45, 0x1c, `${meta.emoji ? meta.emoji + ' ' : ''}${meta.name}`.slice(0, g.width - 46));
      if (this.pages > 1) w.prints(1, g.width - 12, 0x1f, `Page ${page + 1} of ${this.pages}`);
      if (g.banks.some(b => b.title === 'MTRX')) w.prints(2, 45, 0x1e, 'Matrix Keys (X1..)'.slice(0, g.width - 46));
    }
    g.banks.forEach((b, i) => {
      const art = bankArt(b, b.cells.map(c => this.lay.cells[c].label));
      art.forEach((line, r) => w.prints(3 + 8 * i + r, 0, r === 0 && i === 0 ? 0x10 : 0x30, line.padEnd(g.width)));
      b.cells.forEach(c => this.drawCell(c, false));
    });
  }

  /** Gives the position of the CODE line of a cell in the window. Why: the edit field opens there. */
  pos(cell: number): [number, number] {
    const bi = this.bankOf(cell);
    const b = this.lay.banks[bi];
    const k = b.cells.indexOf(cell);
    return [3 + 8 * (bi % 2) + 3, 8 + 5 * k];
  }

  /** Draws the CODE, OVLY and ATTR texts of a cell. Why: the cursor and each edit change one cell. */
  drawCell(cell: number, cursor: boolean) {
    if (!this.w || this.pageOf(cell) !== this.page) return;
    const [r, c] = this.pos(cell);
    const [code, ovl, at] = cellText(this.p, this.lay.cells[cell].val);
    this.w.prints(r, c, cursor ? 0x1f : 0x31, code);
    this.w.prints(r + 1, c, 0x34, ovl);
    this.w.prints(r + 3, c, 0x31, at);
  }

  /** Closes the window. Why: Esc and F10 leave the editor. */
  close() { this.w?.close(); this.w = null; }
}

/**
 * Runs the key editor of one station until Esc or F10.
 *
 * Why: the operator assigns the keys of a terminal. F2 picks a code, F3 sets the attribute, F5 picks a target
 * production, F9 sends, F10 saves.
 */
export async function keyEditor(ctx: ScreenContext, p: Production, bus: number) {
  const { runtime: rt } = ctx;
  const ed = new KeyEditor(ctx, p, bus);
  const n = ed.lay.cells.length;
  let cur = 0;
  const filter = (k: Key) => /^\{F([2-9]|10)\}$/.test(k) || k === KEY.SHIFT_F6 || k === KEY.SHIFT_F7 || k === KEY.UP || k === KEY.DOWN
    || k === KEY.PAGE_UP || k === KEY.PAGE_DOWN || k === KEY.HOME || k === KEY.END || k === KEY.TAB || k === KEY.SHIFT_TAB;
  const help = () => {
    clearMessage(rt);
    if (ed.lay.cells[cur].kind === 'slot') message(rt, 2, '<F2> Select Code, <F3> Set Attribute, <F9> Upload, <F10> Save, <ESC> abort');
    else message(rt, 0, '<F2>Code <F3>Attr <F5>Production <F9>Apply <F10>Save <ESC>Abort <PgDn>Page');
  };
  const save = () => {
    const warn = storeLayout(p, bus, ed.lay);
    ed.lay = buildLayout(p, bus);
    return warn;
  };
  for (;;) {
    ed.show(ed.pageOf(cur));
    help();
    ed.drawCell(cur, true);
    const cell = ed.lay.cells[cur];
    const tp = ed.tp.get(cur) ?? (cell.val.t === 'bus' ? cell.val.f : p.facility);
    if (tp !== p.facility) message(rt, 1, `Key targets ${ctx.engine.facilityName(tp)} ${ctx.engine.productionName(tp)} - type a Mnemonic of that Production, F5 changes`.slice(0, 78));
    const [r, c] = ed.pos(cur);
    const w = ed.w!;
    const [code] = cellText(p, cell.val);
    const res = await editField(rt, {
      row: w.top + r, column: w.left + c, width: 4, value: cell.val.t === 'empty' ? '' : code, upper: true, charOk: ASCII,
      validate: v => resolve(p, cell, v, tp, bus) !== undefined,
    }, 0x1f, filter, 0x31);
    if (res.key === KEY.ESCAPE) { ed.close(); return; }
    const v = resolve(p, cell, res.value, tp, bus);
    if (v) cell.val = v;
    ed.drawCell(cur, false);
    const bi = ed.bankOf(cur);
    switch (res.key) {
      case KEY.ENTER: case KEY.TAB: cur = (cur + 1) % n; break;
      case KEY.SHIFT_TAB: if (cur > 0) cur--; break;
      case KEY.UP: case KEY.DOWN: {
        const banks = ed.lay.banks;
        const k = banks[bi].cells.indexOf(cur);
        let nb = bi;
        do { nb = (nb + (res.key === KEY.DOWN ? 1 : banks.length - 1)) % banks.length; } while (!banks[nb].cells.length);
        cur = banks[nb].cells[Math.min(k, banks[nb].cells.length - 1)];
        break;
      }
      case KEY.PAGE_DOWN: case KEY.PAGE_UP: {
        const pg = (ed.pageOf(cur) + (res.key === KEY.PAGE_DOWN ? 1 : ed.pages - 1)) % ed.pages;
        cur = ed.lay.banks.slice(pg * 2).find(b => b.cells.length)!.cells[0];
        break;
      }
      case KEY.HOME: cur = 0; break;
      case KEY.END: cur = n - 1; break;
      case KEY.F2: {
        const pick = await codePicker(ctx, p, cell.kind === 'slot' ? null : tp);
        if (pick) {
          const [f, b] = pick;
          cell.val = { t: 'bus', f, bus: b, attr: f === p.facility ? p.attribute(b) | (p.attribute(bus) & 0x18) : 0xc0 };
          ed.tp.set(cur, f);
        }
        break;
      }
      case KEY.F3: await setAttribute(ctx, cell); break;
      case KEY.F5: {
        if (cell.kind === 'slot') {
          await messageWait(rt, 4, 'Other Productions only on the Matrix Keys page (PgDn) or matrix panels!');
          break;
        }
        const f = await pickProduction(ctx, tp, 'Target Production of Key');
        if (f >= 0) ed.tp.set(cur, f);
        break;
      }
      case KEY.SHIFT_F6: cell.val = EMPTY; ed.tp.delete(cur); cur = (cur + 1) % n; break;
      case KEY.SHIFT_F7: await printTerminal(ctx, p, bus, ed.lay); break;
      case KEY.F9: case KEY.CONTROL_ENTER: case KEY.F10: {
        message(rt, 12, 'Saving Terminal Assignment Table - please wait!');
        const warn = save();
        await rt.sleep(120);
        clearMessage(rt);
        if (warn) await messageWait(rt, null, warn);
        if (res.key === KEY.F9) await applyStations(ctx, p, [bus], 'keys');
        if (res.key === KEY.F10) { ed.close(); return; }
        ed.page = -1;
        break;
      }
      default: break;
    }
  }
}

/**
 * Lets the user pick the talk and listen attribute of a key (F3). Why: a phantom key has a fixed attribute; the
 * others can change.
 */
async function setAttribute(ctx: ScreenContext, cell: Cell) {
  const { runtime: rt } = ctx;
  const v = cell.val;
  if (v.t === 'empty') return;
  if (v.t === 'ph') { await messageWait(rt, 20, 'Cannot change Attribute for Phantom Codes!'); return; }
  const items = ['Talk only', 'Listen only', 'Talk & Listen', 'Talk & Listen/Mute'].map(s => s.padEnd(18));
  const cur = v.t === 'multi' ? (v.talk && v.listen ? 2 : v.listen ? 1 : 0)
    : [0x40, 0x80, 0xc0, 0xe0].indexOf(v.attr & 0xe0);
  const ch = await pickList(rt, 9, 3, 14, 24, 0, 0x1f, 0x17, 0x2f, items, Math.max(0, cur));
  if (ch < 0) return;
  const bits = [0x40, 0x80, 0xc0, 0xe0][ch];
  if (v.t === 'multi') { v.talk = !!(bits & 0x40); v.listen = !!(bits & 0x80); return; }
  v.attr = (v.attr & 0x1f) | (cell.kind === 'slot' || (cell.kind === 'pm' && v.f === ctx.workspace.current) ? bits : bits & 0xc0);
}

// ---------------------------------------------------------------------------------------------
// The printout (2379:2202).

/** Prints the key assignment of a station (Shift F7). Why: the key editor and the bus list both print it. */
export async function printTerminal(ctx: ScreenContext, p: Production, bus: number, lay: Layout) {
  await runPrint(ctx, 'Terminal Assignment Data', 'Printing Terminal Assignment Data of current Production!',
    `${ctx.engine.facilityName(p.facility)}-${p.mnemonic(bus).trim() || padThree(bus)}-keys.txt`, pr => {
      const pri = p.attribute(bus) & 0x18;
      pr.header(`Terminal Assignment Data for ${p.mnemonic(bus)}`);
      pr.write('\n');
      pr.write(`        Terminal Type: ${p.typeName(bus).padStart(8)}   Priority:  ${pri === 0x08 ? '1' : pri === 0x10 ? '2' : '3'}\n\r`);
      pr.write(`        Station Name:  ${p.mnemonic(bus)}       Bus No.: ${String(bus).padStart(3)}   Overlay: ${p.overlay(bus)}\r\n\n`);
      pr.write(`${pr.BOLD}                        Key Assignment\n\r`);
      pr.write('        Key #  Bus #  Mnemonic  Overlay  Talk Listen L/M\n\r');
      pr.write(`        ${pr.UNDERLINE}${' '.repeat(48)}\n\r${pr.UNDERLINE_OFF}${pr.BOLD_OFF}\n`);
      let lines = 0;
      for (const c of lay.cells) {
        const v = c.val;
        pr.write(`${pr.BOLD}        ${c.label.padStart(3).slice(0, 3)}${pr.BOLD_OFF}`);
        if (v.t !== 'empty') {
          const [code, ovl, at] = cellText(p, v);
          const busStr = v.t === 'bus' ? (v.f === p.facility ? padThree(v.bus) : `${padTwo(v.f + 1)}:${padThree(v.bus)}`.slice(-6)) : '   ';
          pr.write(`    ${busStr.padEnd(6)} ${code}      ${ovl}      ${at[0] === 'T' ? 'x' : ' '}    ${at[1] === 'L' ? 'x' : ' '}    ${at[3] === 'M' ? 'x' : ' '}`);
        }
        pr.write('\r\n');
        lines++;
      }
      pr.footer(lines + 12);
    });
}

