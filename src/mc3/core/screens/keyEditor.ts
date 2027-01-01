/**
 * The key editor of Terminal Assignments (segment 19b2, specification 04): the key values, the layout of the key banks, the panel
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
 * Why: one type for the MCOM (MicroCOM) key slots, the extended keys and the panel keys.
 */
export type CellValue =
  | { tag: 'empty' }
  | { tag: 'bus'; facility: number; bus: number; attribute: number; label?: string }
  | { tag: 'ph'; attribute: number; code: number }
  | { tag: 'multi'; label: string; targets: number[]; talk: boolean; listen: boolean };

/**
 * Where a cell is kept: an MCOM key slot, an extended key, or a key of a matrix panel. Why: `storeLayout` writes each
 * kind to its place.
 */
export type CellKind = 'slot' | 'ext' | 'pm';
/**
 * One key cell of the editor: its kind, its slot, its label and its value. Why: the editor moves over cells, not
 * slots.
 */
export interface Cell { kind: CellKind; slot: number; label: string; value: CellValue }
/**
 * A bank of at most 12 key cells, with its title and the double lines between groups. Why: the panel art draws one bank
 * in each box.
 */
interface Bank { title: string; cells: number[]; breaks: Set<number> }

/** The value of an empty key. Why: a shared constant. */
const EMPTY: CellValue = { tag: 'empty' };

/** Gives the value of an MCOM key slot from its code and attribute. Why: the slots are kept as [code, attribute] pairs. */
export function slotValue(production: Production, code: number, attribute: number): CellValue {
  if (!code || code === 0xff) return EMPTY;
  if (attribute & 0x05) {
    return phantomName(attribute, code) ? { tag: 'ph', attribute, code } : EMPTY;
  }
  return code <= production.busCount ? { tag: 'bus', facility: production.facility, bus: code, attribute } : EMPTY;
}

/**
 * Gives the value of an extended key. One target is a bus key; more targets give a multi key. Why: the extended keys
 * are kept as ExtKey objects.
 */
export function extendedValue(production: Production, key: ExtKey): CellValue {
  const attribute = (key.talk !== false ? 0x40 : 0) | (key.listen ? 0x80 : 0);
  if (key.targets.length === 1) {
    const [targetFacility, bus] = production.engine.local(key.targets[0]);
    return { tag: 'bus', facility: targetFacility, bus, attribute, label: key.label };
  }
  return { tag: 'multi', label: key.label, targets: [...key.targets], talk: key.talk !== false, listen: !!key.listen };
}

/** Gives the CODE, OVLY and attribute texts of a key value. Why: the panel art and the printout show them. */
export function cellText(production: Production, value: CellValue): [string, string, string] {
  switch (value.tag) {
    case 'empty': return ['....', '    ', '../.'];
    case 'ph': {
      const talkListen = `${value.attribute & 0x40 ? 'T' : ' '}${value.attribute & 0x80 ? 'L' : ' '}/${value.attribute & 0x20 ? 'M' : ' '}`;
      return [phantomName(value.attribute, value.code) ?? '????', phantomOverlay(production.configuration, value.attribute, value.code), talkListen];
    }
    case 'bus': {
      const code = (value.label && value.label.trim() !== mnemonicOf(production, value.facility, value.bus).trim() ? value.label : mnemonicOf(production, value.facility, value.bus))
        .padEnd(4).slice(0, 4);
      const overlay = value.facility === production.facility ? production.overlay(value.bus) : `P${padTwo(value.facility + 1)} `;
      return [code, overlay, `${value.attribute & 0x40 ? 'T' : ' '}${value.attribute & 0x80 ? 'L' : ' '}/${value.attribute & 0x20 ? 'M' : ' '}`];
    }
    case 'multi':
      return [value.label.padEnd(4).slice(0, 4), `+${padTwo(value.targets.length)} `.slice(0, 4), `${value.talk ? 'T' : ' '}${value.listen ? 'L' : ' '}/ `];
  }
}

/**
 * Gives the value of a typed code for a cell. undefined = not a valid code (the field refuses it). Why: the user
 * types mnemonics and phantom names.
 */
export function resolve(production: Production, cell: Cell, text: string, targetProduction: number, thisBus: number): CellValue | undefined {
  const trimmed = text.trimEnd();
  if (!trimmed) return EMPTY;
  const [current] = cellText(production, cell.value);
  if (trimmed === current.trimEnd()) return cell.value;
  const own = targetProduction === production.facility;
  if (own && cell.kind !== 'ext') {
    const ph = parsePhantom(trimmed);
    if (ph) return { tag: 'ph', attribute: ph[0], code: ph[1] };
  }
  if (own) {
    const foundBus = production.findBus(trimmed);
    if (foundBus) return { tag: 'bus', facility: production.facility, bus: foundBus, attribute: production.attribute(foundBus) | (production.attribute(thisBus) & 0x18) };
    return undefined;
  }
  if (cell.kind === 'slot') return undefined;
  const want = trimmed.padEnd(4).slice(0, 4);
  let hit = 0;
  for (let candidateBus = 1; candidateBus <= production.engine.slice; candidateBus++) if (mnemonicOf(production, targetProduction, candidateBus) === want) hit = candidateBus;
  return hit ? { tag: 'bus', facility: targetProduction, bus: hit, attribute: 0xc0 } : undefined;
}

// ---------------------------------------------------------------------------------------------
// Layout: banks of at most 12 keys, two banks on each page.

/** The number of matrix keys (X1 … X24) that a classic terminal gets. Why: two MTRX banks of 12. */
const EXTENDED_CLASSIC = 24;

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
 * Why: each terminal type has its own physical keys (specification 04 §2.2).
 */
export function buildLayout(production: Production, bus: number): Layout {
  const term = production.term(bus);
  const model = production.model(bus);
  const keys = production.keys(bus);
  const busExtendedKeys = production.extendedKeysOf(bus);
  const labels = KEY_LABELS[term] ?? KEY_LABELS['0'];
  const cells: Cell[] = [];
  const banks: Bank[] = [];
  if (model) {
    const cap = PANEL_MODELS[model] ?? 32;
    for (let slot = 0; slot < 40; slot++) {
      if (!labels[slot]) continue;
      const value = slotValue(production, keys[slot]?.[0] ?? 0, keys[slot]?.[1] ?? 0);
      if (value.tag !== 'empty' && cells.length < cap) cells.push({ kind: 'pm', slot, label: '', value });
    }
    let used = 0;
    for (const extendedKey of busExtendedKeys) {
      if (cells.length >= cap) break;
      cells.push({ kind: 'pm', slot: -1, label: '', value: extendedValue(production, extendedKey) });
      used++;
    }
    while (cells.length < cap) cells.push({ kind: 'pm', slot: -1, label: '', value: EMPTY });
    cells.forEach((cell, index) => { cell.label = String(index + 1); });
    for (let index = 0; index < cap; index += 12) banks.push(bank('KEYS', range(index, Math.min(cap, index + 12))));
    return { cells, banks, extra: busExtendedKeys.slice(used), model };
  }
  const add = (title: string, slots: number[], breaks: number[] = []) => {
    const position: number[] = [];
    for (const slot of slots) {
      position.push(cells.length);
      cells.push({ kind: 'slot', slot, label: labels[slot], value: slotValue(production, keys[slot]?.[0] ?? 0, keys[slot]?.[1] ?? 0) });
    }
    banks.push(bank(title, position, breaks));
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
  for (let index = 0; index < EXTENDED_CLASSIC; index++) {
    cells.push({ kind: 'ext', slot: -1, label: `X${index + 1}`, value: index < busExtendedKeys.length ? extendedValue(production, busExtendedKeys[index]) : EMPTY });
  }
  banks.push(bank('MTRX', range(first, first + 12)));
  banks.push(bank('MTRX', range(first + 12, first + 24)));
  return { cells, banks, extra: busExtendedKeys.slice(EXTENDED_CLASSIC), model };
}

/** Gives the numbers a … b − 1. Why: the layout tables list slot ranges. */
const range = (start: number, end: number) => Array.from({ length: end - start }, (_, offset) => start + offset);

/**
 * Changes a key value into an extended key, or null for an empty key or a phantom. Why: matrix keys are kept as
 * extended keys.
 */
function toExtendedKey(production: Production, value: CellValue): ExtKey | null {
  if (value.tag === 'multi') return { label: value.label, targets: value.targets, talk: value.talk, listen: value.listen };
  if (value.tag !== 'bus') return null;
  const label = (value.label ?? mnemonicOf(production, value.facility, value.bus)).trim() || 'EXT';
  return { label: label.slice(0, 8), targets: [production.engine.globalPortId(value.facility, value.bus)], talk: !!(value.attribute & 0x40), listen: !!(value.attribute & 0x80) };
}

/**
 * Writes the layout back into the working copy. Gives a warning or ''.
 *
 * Why: F9 and F10 save the edit. On a matrix panel, the own-production keys and the phantoms go into the MCOM slots
 * first, and the other keys become extended keys.
 */
export function storeLayout(production: Production, bus: number, lay: Layout): string {
  const keys = production.keys(bus).map(key => [...key]);
  while (keys.length < 40) keys.push([0, 0]);
  const collected: ExtKey[] = [];
  let warn = '';
  if (lay.model) {
    const labels = KEY_LABELS[production.term(bus)] ?? KEY_LABELS['0'];
    const usable = range(0, 40).filter(slot => labels[slot]);
    let li = 0;
    let sawExtended = false;
    for (const cell of lay.cells) {
      const value = cell.value;
      if (value.tag === 'empty') continue;
      const local = value.tag === 'ph' || (value.tag === 'bus' && value.facility === production.facility && !sawExtended && !value.label);
      if (local && li < usable.length) {
        keys[usable[li++]] = value.tag === 'ph' ? [value.code, value.attribute] : [(value as { bus: number }).bus, (value as { attribute: number }).attribute];
        if (sawExtended && value.tag === 'ph') warn = 'Phantom keys come first on matrix panels - keys reordered.';
        continue;
      }
      if (value.tag === 'ph') { warn = 'Too many phantom keys for this panel - extra ones dropped!'; continue; }
      const extendedKey = toExtendedKey(production, value);
      if (extendedKey) { collected.push(extendedKey); sawExtended = true; }
    }
    for (; li < usable.length; li++) keys[usable[li]] = [0, 0];
  } else {
    for (const cell of lay.cells) {
      const value = cell.value;
      if (cell.kind === 'slot') {
        keys[cell.slot] = value.tag === 'empty' ? [0, 0] : value.tag === 'ph' ? [value.code, value.attribute] : value.tag === 'bus' ? [value.bus, value.attribute] : [0, 0];
      } else {
        const extendedKey = toExtendedKey(production, value);
        if (extendedKey) collected.push(extendedKey);
      }
    }
  }
  production.setKeys(bus, keys);
  production.setExtendedKeys(bus, [...collected, ...lay.extra]);
  return warn;
}

// ---------------------------------------------------------------------------------------------
// Panel art.

/** Gives the lines of the panel art of one bank. Why: the editor draws each bank as a picture of the panel. */
export function bankArt(bank: Bank, labels: string[]): string[] {
  const cellCount = bank.cells.length;
  const window = 8 + 5 * cellCount;
  const join = (cell: string, separator: string, digitSeparator: string) =>
    Array.from({ length: cellCount }, (_, cellIndex) => (cellIndex > 0 ? (bank.breaks.has(cellIndex) ? digitSeparator : separator) : '') + cell).join('');
  const ruler = labels.map(label => (' ' + label).padEnd(4).slice(0, 4)).join(' ');
  return [
    '▄'.repeat(window),
    `█ ${bank.title.padEnd(4)} ║${ruler}█`,
    `█══════╬${join('════', '╤', '╦')}█`,
    `█ CODE ║${join('....', '│', '║')}█`,
    `█ OVLY ║${join('    ', '│', '║')}█`,
    `█──────╫${join('────', '┼', '╫')}█`,
    `█ ATTR ║${join('../.', '│', '║')}█`,
    '▀'.repeat(window),
  ];
}

/**
 * The window and the layout of the key editor. Why: the editor loop moves over cells and pages; this class draws
 * them.
 */
class KeyEditor {
  readonly context: ScreenContext;
  readonly production: Production;
  readonly bus: number;
  lay: Layout;
  window: TextWindow | null = null;
  page = -1;
  targetProduction = new Map<number, number>();      // Cell → the target production of the typed code.

  /** Makes the layout of the station. Why: `show` draws it. */
  constructor(context: ScreenContext, production: Production, bus: number) {
    this.context = context;
    this.production = production;
    this.bus = bus;
    this.lay = buildLayout(production, bus);
  }

  /** The number of pages (two banks on each page). Why: PgUp and PgDn loop over them. */
  get pages() { return Math.ceil(this.lay.banks.length / 2); }
  /** Gives the page of a cell. Why: the editor shows the page of the cursor. */
  pageOf(cell: number) { return Math.floor(this.lay.banks.findIndex(bank => bank.cells.includes(cell)) / 2); }
  /** Gives the bank of a cell. Why: Up and Down move between banks. */
  bankOf(cell: number) { return this.lay.banks.findIndex(bank => bank.cells.includes(cell)); }

  /** Gives the window geometry of a page, at positions as in MCOM. Why: `show` opens the window. */
  private geometry(page: number) {
    const banks = this.lay.banks.slice(page * 2, page * 2 + 2).filter(bank => bank.cells.length);
    const width = Math.max(38, ...banks.map(bank => 8 + 5 * bank.cells.length));
    const height = 3 + 8 * Math.max(1, banks.length);
    const startColumn = width >= 75 ? 2 : Math.floor((80 - width) / 2) - 1;
    const startRow = banks.length > 1 ? 2 : 10;
    return { banks, width, height, scol: startColumn, srow: startRow };
  }

  /**
   * Opens the window of a page and draws the header, the banks and the cells. Why: the editor shows the page of the
   * cursor.
   */
  show(page: number) {
    if (page === this.page && this.window) return;
    this.window?.close();
    this.page = page;
    const layout = this.geometry(page);
    const window = openWindow(this.context.runtime, layout.srow, layout.scol, layout.srow + layout.height - 1, layout.scol + layout.width - 1, 5, 0x30, 0x30);
    this.window = window;
    const production = this.production;
    const narrow = layout.width < 50;
    const valueColumn = narrow ? 29 : 35;
    const labelColumn = narrow ? 17 : 23;
    const header = (headerRow: number, left: string, right: string) => {
      window.prints(headerRow, 0, 0x1f, (' ' + left).padEnd(labelColumn) + right.padEnd(layout.width - labelColumn));
    };
    header(0, 'Station:', 'Overlay:');
    header(1, 'Bus No.:', 'Priority:');
    header(2, 'Type:', 'Production:');
    const pr = production.attribute(this.bus) & 0x18;
    window.prints(0, 10, 0x1c, production.mnemonic(this.bus));
    window.prints(0, valueColumn, 0x1c, production.overlay(this.bus));
    window.prints(1, 10, 0x1c, padThree(this.bus));
    window.prints(1, valueColumn, 0x1c, pr === 0x08 ? '1' : pr === 0x10 ? '2' : '3');
    window.prints(2, narrow ? 8 : 10, 0x1c, production.typeName(this.bus).trim());
    window.prints(2, narrow ? valueColumn + 2 : valueColumn + 2, 0x1c, production.engine.facilityName(production.facility));
    if (!narrow) {
      const meta = production.engine.meta[String(production.globalPortId(this.bus))];
      if (meta?.name) window.prints(0, 45, 0x1c, `${meta.emoji ? meta.emoji + ' ' : ''}${meta.name}`.slice(0, layout.width - 46));
      if (this.pages > 1) window.prints(1, layout.width - 12, 0x1f, `Page ${page + 1} of ${this.pages}`);
      if (layout.banks.some(bank => bank.title === 'MTRX')) window.prints(2, 45, 0x1e, 'Matrix Keys (X1..)'.slice(0, layout.width - 46));
    }
    layout.banks.forEach((bank, bankIndex) => {
      const art = bankArt(bank, bank.cells.map(cellIndex => this.lay.cells[cellIndex].label));
      art.forEach((line, artRow) => window.prints(3 + 8 * bankIndex + artRow, 0, artRow === 0 && bankIndex === 0 ? 0x10 : 0x30, line.padEnd(layout.width)));
      bank.cells.forEach(cellIndex => this.drawCell(cellIndex, false));
    });
  }

  /** Gives the position of the CODE line of a cell in the window. Why: the edit field opens there. */
  position(cell: number): [number, number] {
    const bi = this.bankOf(cell);
    const bank = this.lay.banks[bi];
    const key = bank.cells.indexOf(cell);
    return [3 + 8 * (bi % 2) + 3, 8 + 5 * key];
  }

  /** Draws the CODE, OVLY and attribute texts of a cell. Why: the cursor and each edit change one cell. */
  drawCell(cell: number, cursor: boolean) {
    if (!this.window || this.pageOf(cell) !== this.page) return;
    const [cellRow, cellColumn] = this.position(cell);
    const [code, overlay, at] = cellText(this.production, this.lay.cells[cell].value);
    this.window.prints(cellRow, cellColumn, cursor ? 0x1f : 0x31, code);
    this.window.prints(cellRow + 1, cellColumn, 0x34, overlay);
    this.window.prints(cellRow + 3, cellColumn, 0x31, at);
  }

  /** Closes the window. Why: Escape and F10 leave the editor. */
  close() { this.window?.close(); this.window = null; }
}

/**
 * Runs the key editor of one station until Escape or F10.
 *
 * Why: the operator assigns the keys of a terminal. F2 picks a code, F3 sets the attribute, F5 picks a target
 * production, F9 sends, F10 saves.
 */
export async function keyEditor(context: ScreenContext, production: Production, bus: number) {
  const { runtime } = context;
  const ed = new KeyEditor(context, production, bus);
  const cellCount = ed.lay.cells.length;
  let current = 0;
  const filter = (key: Key) => /^\{F([2-9]|10)\}$/.test(key) || key === KEY.SHIFT_F6 || key === KEY.SHIFT_F7 || key === KEY.UP || key === KEY.DOWN
    || key === KEY.PAGE_UP || key === KEY.PAGE_DOWN || key === KEY.HOME || key === KEY.END || key === KEY.TAB || key === KEY.SHIFT_TAB;
  const help = () => {
    clearMessage(runtime);
    if (ed.lay.cells[current].kind === 'slot') message(runtime, 2, '<F2> Select Code, <F3> Set Attribute, <F9> Upload, <F10> Save, <ESC> abort');
    else message(runtime, 0, '<F2>Code <F3>Attr <F5>Production <F9>Apply <F10>Save <ESC>Abort <PgDn>Page');
  };
  const save = () => {
    const warn = storeLayout(production, bus, ed.lay);
    ed.lay = buildLayout(production, bus);
    return warn;
  };
  for (;;) {
    ed.show(ed.pageOf(current));
    help();
    ed.drawCell(current, true);
    const cell = ed.lay.cells[current];
    const targetProduction = ed.targetProduction.get(current) ?? (cell.value.tag === 'bus' ? cell.value.facility : production.facility);
    if (targetProduction !== production.facility) message(runtime, 1, `Key targets ${context.engine.facilityName(targetProduction)} ${context.engine.productionName(targetProduction)} - type a Mnemonic of that Production, F5 changes`.slice(0, 78));
    const [cellRow, cellColumn] = ed.position(current);
    const window = ed.window!;
    const [code] = cellText(production, cell.value);
    const result = await editField(runtime, {
      row: window.top + cellRow, column: window.left + cellColumn, width: 4, value: cell.value.tag === 'empty' ? '' : code, upper: true, charOk: ASCII,
      validate: typed => resolve(production, cell, typed, targetProduction, bus) !== undefined,
    }, 0x1f, filter, 0x31);
    if (result.key === KEY.ESCAPE) { ed.close(); return; }
    const value = resolve(production, cell, result.value, targetProduction, bus);
    if (value) cell.value = value;
    ed.drawCell(current, false);
    const bi = ed.bankOf(current);
    switch (result.key) {
      case KEY.ENTER: case KEY.TAB: current = (current + 1) % cellCount; break;
      case KEY.SHIFT_TAB: if (current > 0) current--; break;
      case KEY.UP: case KEY.DOWN: {
        const banks = ed.lay.banks;
        const key = banks[bi].cells.indexOf(current);
        let nextBank = bi;
        do { nextBank = (nextBank + (result.key === KEY.DOWN ? 1 : banks.length - 1)) % banks.length; } while (!banks[nextBank].cells.length);
        current = banks[nextBank].cells[Math.min(key, banks[nextBank].cells.length - 1)];
        break;
      }
      case KEY.PAGE_DOWN: case KEY.PAGE_UP: {
        const nextPage = (ed.pageOf(current) + (result.key === KEY.PAGE_DOWN ? 1 : ed.pages - 1)) % ed.pages;
        current = ed.lay.banks.slice(nextPage * 2).find(bank => bank.cells.length)!.cells[0];
        break;
      }
      case KEY.HOME: current = 0; break;
      case KEY.END: current = cellCount - 1; break;
      case KEY.F2: {
        const pick = await codePicker(context, production, cell.kind === 'slot' ? null : targetProduction);
        if (pick) {
          const [pickedFacility, pickedBus] = pick;
          cell.value = { tag: 'bus', facility: pickedFacility, bus: pickedBus, attribute: pickedFacility === production.facility ? production.attribute(pickedBus) | (production.attribute(bus) & 0x18) : 0xc0 };
          ed.targetProduction.set(current, pickedFacility);
        }
        break;
      }
      case KEY.F3: await setAttribute(context, cell); break;
      case KEY.F5: {
        if (cell.kind === 'slot') {
          await messageWait(runtime, 4, 'Other Productions only on the Matrix Keys page (PgDn) or matrix panels!');
          break;
        }
        const pickedFacility = await pickProduction(context, targetProduction, 'Target Production of Key');
        if (pickedFacility >= 0) ed.targetProduction.set(current, pickedFacility);
        break;
      }
      case KEY.SHIFT_F6: cell.value = EMPTY; ed.targetProduction.delete(current); current = (current + 1) % cellCount; break;
      case KEY.SHIFT_F7: await printTerminal(context, production, bus, ed.lay); break;
      case KEY.F9: case KEY.CONTROL_ENTER: case KEY.F10: {
        message(runtime, 12, 'Saving Terminal Assignment Table - please wait!');
        const warn = save();
        await runtime.sleep(120);
        clearMessage(runtime);
        if (warn) await messageWait(runtime, null, warn);
        if (result.key === KEY.F9) await applyStations(context, production, [bus], 'keys');
        if (result.key === KEY.F10) { ed.close(); return; }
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
async function setAttribute(context: ScreenContext, cell: Cell) {
  const { runtime } = context;
  const value = cell.value;
  if (value.tag === 'empty') return;
  if (value.tag === 'ph') { await messageWait(runtime, 20, 'Cannot change Attribute for Phantom Codes!'); return; }
  const items = ['Talk only', 'Listen only', 'Talk & Listen', 'Talk & Listen/Mute'].map(item => item.padEnd(18));
  const current = value.tag === 'multi' ? (value.talk && value.listen ? 2 : value.listen ? 1 : 0)
    : [0x40, 0x80, 0xc0, 0xe0].indexOf(value.attribute & 0xe0);
  const character = await pickList(runtime, 9, 3, 14, 24, 0, 0x1f, 0x17, 0x2f, items, Math.max(0, current));
  if (character < 0) return;
  const bits = [0x40, 0x80, 0xc0, 0xe0][character];
  if (value.tag === 'multi') { value.talk = !!(bits & 0x40); value.listen = !!(bits & 0x80); return; }
  value.attribute = (value.attribute & 0x1f) | (cell.kind === 'slot' || (cell.kind === 'pm' && value.facility === context.workspace.current) ? bits : bits & 0xc0);
}

// ---------------------------------------------------------------------------------------------
// The printout (2379:2202).

/** Prints the key assignment of a station (Shift F7). Why: the key editor and the bus list both print it. */
export async function printTerminal(context: ScreenContext, production: Production, bus: number, lay: Layout) {
  await runPrint(context, 'Terminal Assignment Data', 'Printing Terminal Assignment Data of current Production!',
    `${context.engine.facilityName(production.facility)}-${production.mnemonic(bus).trim() || padThree(bus)}-keys.txt`, pr => {
      const priority = production.attribute(bus) & 0x18;
      pr.header(`Terminal Assignment Data for ${production.mnemonic(bus)}`);
      pr.write('\n');
      pr.write(`        Terminal Type: ${production.typeName(bus).padStart(8)}   Priority:  ${priority === 0x08 ? '1' : priority === 0x10 ? '2' : '3'}\n\r`);
      pr.write(`        Station Name:  ${production.mnemonic(bus)}       Bus No.: ${String(bus).padStart(3)}   Overlay: ${production.overlay(bus)}\r\n\n`);
      pr.write(`${pr.BOLD}                        Key Assignment\n\r`);
      pr.write('        Key #  Bus #  Mnemonic  Overlay  Talk Listen L/M\n\r');
      pr.write(`        ${pr.UNDERLINE}${' '.repeat(48)}\n\r${pr.UNDERLINE_OFF}${pr.BOLD_OFF}\n`);
      let lines = 0;
      for (const cell of lay.cells) {
        const value = cell.value;
        pr.write(`${pr.BOLD}        ${cell.label.padStart(3).slice(0, 3)}${pr.BOLD_OFF}`);
        if (value.tag !== 'empty') {
          const [code, overlay, at] = cellText(production, value);
          const busText = value.tag === 'bus' ? (value.facility === production.facility ? padThree(value.bus) : `${padTwo(value.facility + 1)}:${padThree(value.bus)}`.slice(-6)) : '   ';
          pr.write(`    ${busText.padEnd(6)} ${code}      ${overlay}      ${at[0] === 'T' ? 'x' : ' '}    ${at[1] === 'L' ? 'x' : ' '}    ${at[3] === 'M' ? 'x' : ' '}`);
        }
        pr.write('\r\n');
        lines++;
      }
      pr.footer(lines + 12);
    });
}

