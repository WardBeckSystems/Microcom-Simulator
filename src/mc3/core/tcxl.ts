/**
 * A small TCXL (the text window library the MicroCOM software was written with) 5.5 work-alike: windows with borders and shadows, line drawing that joins lines, the message line on
 * row 24, pick lists, input forms with one or more fields, the menu bar with pull-down menus, and the help window.
 * The behaviour follows mcom-web/specs/01-core-files.md §4 and §8.
 *
 * Why a separate file: MCOM (MicroCOM, the Ward-Beck assignment software) was written with the TCXL library. Each screen of MicroCOM III uses these functions as
 * MCOM used TCXL. This is one job: the user interface library.
 */
import { BOX, lineWeight, merge } from './boxes';
import { isCharacter, KEY, type Key } from './keys';
import type { Runtime } from './runtime';
import { cellLength, cells, fit, type Saved } from './screen';

// ---------------------------------------------------------------------------------------------
// Windows.

/**
 * One TCXL window: its frame, its colours and the cells that it covers. Why: the screens open windows and write into
 * them with window-relative positions.
 */
export class TextWindow {
  readonly runtime: Runtime;
  readonly startRow: number; readonly startColumn: number; readonly endRow: number; readonly endColumn: number;
  readonly borderType: number; readonly borderAttribute: number; readonly windowAttribute: number;
  private saved: Saved;
  closed = false;

  /**
   * Saves the cells under the window and its shadow, then draws the window, the border (border type 5 = none) and the
   * shadow. Why: `close` puts the saved cells back.
   */
  constructor(runtime: Runtime, startRow: number, startColumn: number, endRow: number, endColumn: number,
    borderType: number, borderAttribute: number, windowAttribute: number, shadow: boolean) {
    this.runtime = runtime;
    this.startRow = startRow; this.startColumn = startColumn; this.endRow = endRow; this.endColumn = endColumn;
    this.borderType = borderType; this.borderAttribute = borderAttribute; this.windowAttribute = windowAttribute;
    const screen = runtime.screen;
    this.saved = screen.save(startRow, startColumn, endRow + (shadow ? 1 : 0), endColumn + (shadow ? 2 : 0));
    screen.fill(startRow, startColumn, endRow, endColumn, windowAttribute);
    if (borderType !== 5) {
      const boxCharacters = BOX[borderType] ?? BOX[0];
      screen.putCharacter(startRow, startColumn, borderAttribute, boxCharacters[0]);
      screen.putCharacter(startRow, endColumn, borderAttribute, boxCharacters[2]);
      screen.putCharacter(endRow, startColumn, borderAttribute, boxCharacters[5]);
      screen.putCharacter(endRow, endColumn, borderAttribute, boxCharacters[7]);
      for (let column = startColumn + 1; column < endColumn; column++) { screen.putCharacter(startRow, column, borderAttribute, boxCharacters[1]); screen.putCharacter(endRow, column, borderAttribute, boxCharacters[6]); }
      for (let row = startRow + 1; row < endRow; row++) { screen.putCharacter(row, startColumn, borderAttribute, boxCharacters[3]); screen.putCharacter(row, endColumn, borderAttribute, boxCharacters[4]); }
    }
    if (shadow) {
      for (let row = startRow + 1; row <= endRow + 1; row++) {
        screen.setAttribute(row, endColumn + 1, 0x08);
        screen.setAttribute(row, endColumn + 2, 0x08);
      }
      for (let column = startColumn + 2; column <= endColumn + 2; column++) screen.setAttribute(endRow + 1, column, 0x08);
    }
  }

  /** The first row of the interior. */
  get top() { return this.borderType === 5 ? this.startRow : this.startRow + 1; }
  /** The first column of the interior. */
  get left() { return this.borderType === 5 ? this.startColumn : this.startColumn + 1; }
  /** The number of rows of the interior. */
  get height() { return this.borderType === 5 ? this.endRow - this.startRow + 1 : this.endRow - this.startRow - 1; }
  /** The number of columns of the interior. */
  get width() { return this.borderType === 5 ? this.endColumn - this.startColumn + 1 : this.endColumn - this.startColumn - 1; }

  /**
   * Writes text at a window-relative position, cut at the interior (wprints). A row outside it writes nothing. Why:
   * the screens write into windows.
   */
  prints(row: number, column: number, attribute: number, text: string) {
    if (row < 0 || row >= this.height || column >= this.width) return;
    const textCells = cells(text);
    const room = this.width - column;
    this.runtime.screen.put(this.top + row, this.left + column, attribute, textCells.slice(0, Math.max(0, room)).join(''));
  }

  /** Writes one character at a window-relative position (wprintc). Why: marks and progress cells. */
  printCharacter(row: number, column: number, attribute: number, character: string) {
    if (row < 0 || row >= this.height || column < 0 || column >= this.width) return;
    this.runtime.screen.putCharacter(this.top + row, this.left + column, attribute, character);
  }

  /** Writes text in the centre of a row (wcenters: column = innerWidth/2 − strlen/2). Why: titles in windows. */
  centers(row: number, attribute: number, text: string) {
    this.prints(row, Math.max(0, Math.floor(this.width / 2) - Math.floor(cellLength(text) / 2)), attribute, text);
  }

  /** Clears the interior. Why: a window shows new content. */
  clear(attribute = this.windowAttribute) {
    this.runtime.screen.fill(this.top, this.left, this.top + this.height - 1, this.left + this.width - 1, attribute);
  }

  /** Clears one row of the interior. Why: a list row shows new content. */
  clearRow(row: number, attribute = this.windowAttribute) {
    this.prints(row, 0, attribute, ' '.repeat(this.width));
  }

  /** Changes the attribute of a run of cells and keeps the characters. Why: a selection bar moves over text. */
  paint(row: number, column: number, count: number, attribute: number) {
    for (let offset = 0; offset < count; offset++) {
      if (column + offset >= 0 && column + offset < this.width && row >= 0 && row < this.height) {
        this.runtime.screen.setAttribute(this.top + row, this.left + column + offset, attribute);
      }
    }
  }

  /** Draws a horizontal line that joins the lines it crosses and the border (whline). Why: tables in windows. */
  horizontalLine(row: number, column: number, count: number, borderType: number, attribute: number) {
    const weight = lineWeight(borderType).horizontal;
    const screen = this.runtime.screen;
    const screenRow = this.top + row;
    for (let offset = 0; offset < count; offset++) {
      const screenColumn = this.left + column + offset;
      if (column + offset < 0 || column + offset >= this.width) continue;
      screen.putCharacter(screenRow, screenColumn, attribute, merge(screen.characterAt(screenRow, screenColumn), [0, 0, weight, weight]));
    }
    if (this.borderType !== 5) {
      if (column <= 0) screen.putCharacter(screenRow, this.startColumn, this.borderAttribute, merge(screen.characterAt(screenRow, this.startColumn), [0, 0, 0, weight]));
      if (column + count >= this.width) screen.putCharacter(screenRow, this.endColumn, this.borderAttribute, merge(screen.characterAt(screenRow, this.endColumn), [0, 0, weight, 0]));
    }
  }

  /** Draws a vertical line that joins the lines it crosses and the border (wvline). Why: tables in windows. */
  verticalLine(row: number, column: number, count: number, borderType: number, attribute: number) {
    const weight = lineWeight(borderType).vertical;
    const screen = this.runtime.screen;
    const screenColumn = this.left + column;
    for (let offset = 0; offset < count; offset++) {
      const screenRow = this.top + row + offset;
      if (row + offset < 0 || row + offset >= this.height) continue;
      screen.putCharacter(screenRow, screenColumn, attribute, merge(screen.characterAt(screenRow, screenColumn), [weight, weight, 0, 0]));
    }
    if (this.borderType !== 5) {
      if (row <= 0) screen.putCharacter(this.startRow, screenColumn, this.borderAttribute, merge(screen.characterAt(this.startRow, screenColumn), [0, weight, 0, 0]));
      if (row + count >= this.height) screen.putCharacter(this.endRow, screenColumn, this.borderAttribute, merge(screen.characterAt(this.endRow, screenColumn), [weight, 0, 0, 0]));
    }
  }

  /** Writes a title on the top border (wtitle): position 1 = left, 2 = centre, else right. Why: windows show their name. */
  title(text: string, position: number, attribute: number) {
    const frameWidth = this.endColumn - this.startColumn + 1;
    const textWidth = cellLength(text);
    const column = position === 1 ? this.startColumn + 1 : position === 2 ? this.startColumn + Math.floor((frameWidth - textWidth) / 2) : this.endColumn - textWidth;
    this.runtime.screen.put(this.startRow, column, attribute, text);
  }

  /** Writes text on the bottom border at a border-relative column. Why: windows show key hints there. */
  footer(text: string, column: number, attribute: number) {
    this.runtime.screen.put(this.endRow, this.startColumn + column, attribute, text);
  }

  /** Puts the hardware cursor at a window-relative position. Why: input fields show the cursor. */
  cursor(row: number, column: number, visible = true) {
    this.runtime.screen.setCursor(this.top + row, this.left + column, visible);
  }

  /** Puts back the cells under the window, once. Why: a closed window shows what was under it. */
  close() {
    if (this.closed) return;
    this.closed = true;
    this.runtime.screen.restore(this.saved);
  }
}

/**
 * Opens a window with a shadow (wopen and wshadow 0x08, the standard open function of the app). Why: each screen
 * opens its windows with it.
 */
export function openWindow(runtime: Runtime, startRow: number, startColumn: number, endRow: number, endColumn: number,
  borderType: number, borderAttribute: number, windowAttribute: number, shadow = true): TextWindow {
  return new TextWindow(runtime, startRow, startColumn, endRow, endColumn, borderType, borderAttribute, windowAttribute, shadow);
}

// ---------------------------------------------------------------------------------------------
// The message line on row 24 (specification 01 §8.5).

/** The row of the message line. Why: all messages go there. */
export const MESSAGE_ROW = 24;

/** Clears the message line. Why: a screen removes its hint when it closes. */
export function clearMessage(runtime: Runtime) {
  runtime.screen.fill(MESSAGE_ROW, 0, MESSAGE_ROW, 79, 0x4f);
}

/** Writes a message on the message line at a column. Why: each screen shows its key hints there. */
export function message(runtime: Runtime, column: number, text: string, attribute = 0x4f) {
  clearMessage(runtime);
  runtime.screen.put(MESSAGE_ROW, column, attribute, text);
}

/** Writes a centred message. Why: MicroCOM III messages that have no column in the original. */
export function messageCentred(runtime: Runtime, text: string, attribute = 0x4f) {
  message(runtime, Math.max(0, Math.floor((80 - cellLength(text)) / 2)), text, attribute);
}

/**
 * Shows a message, beeps, waits about 1 second or for a key, then clears it. Why: the standard error and information
 * message of the app.
 */
export async function messageWait(runtime: Runtime, column: number | null, text: string, beep = true, waitMilliseconds = 1000) {
  if (column === null) messageCentred(runtime, text);
  else message(runtime, column, text);
  if (beep) runtime.beep();
  await runtime.waitKey(waitMilliseconds);
  clearMessage(runtime);
}

// ---------------------------------------------------------------------------------------------
// The pick list (wpickstr, specification 01 §8.2).

/**
 * Shows a pick list in a window and gives the index that the user picks, or −1 for Escape (wpickstr). Why: the screens
 * let the user pick from lists.
 */
export async function pickList(runtime: Runtime, startRow: number, startColumn: number, endRow: number, endColumn: number,
  borderType: number, borderAttribute: number, windowAttribute: number, barAttribute: number, items: string[], initialIndex = 0,
  options: { title?: string; onMove?: (index: number) => void } = {}): Promise<number> {
  const window = openWindow(runtime, startRow, startColumn, endRow, endColumn, borderType, borderAttribute, windowAttribute);
  if (options.title) window.title(options.title, 2, borderAttribute);
  const innerWidth = window.width;
  const innerHeight = window.height;
  const itemWidth = Math.max(1, ...items.map(cellLength));
  const columnCount = Math.max(1, Math.floor((innerWidth - 2) / (itemWidth + 2)));
  const gap = Math.max(0, Math.floor((innerWidth - columnCount * itemWidth) / (columnCount + 1)));
  const margin = Math.max(0, Math.floor(((innerWidth - columnCount * itemWidth) % (columnCount + 1)) / 2));
  const rowCount = Math.ceil(items.length / columnCount);
  let current = Math.min(Math.max(0, initialIndex), items.length - 1);
  let topRow = 0;
  const columnOf = (itemIndex: number) => margin + gap * ((itemIndex % columnCount) + 1) + (itemIndex % columnCount) * itemWidth;
  const draw = () => {
    const cr = Math.floor(current / columnCount);
    if (cr < topRow) topRow = cr;
    if (cr >= topRow + innerHeight) topRow = cr - innerHeight + 1;
    window.clear();
    for (let itemIndex = topRow * columnCount; itemIndex < Math.min(items.length, (topRow + innerHeight) * columnCount); itemIndex++) {
      const listRow = Math.floor(itemIndex / columnCount) - topRow;
      window.prints(listRow, columnOf(itemIndex), itemIndex === current ? barAttribute : windowAttribute, fit(items[itemIndex], itemWidth));
    }
    if (rowCount > innerHeight && borderType !== 5) {
      runtime.screen.putCharacter(startRow + 1, endColumn, borderAttribute, topRow > 0 ? '↑' : BOX[borderType][4]);
      runtime.screen.putCharacter(endRow - 1, endColumn, borderAttribute, topRow + innerHeight < rowCount ? '↓' : BOX[borderType][4]);
    }
    options.onMove?.(current);
  };
  runtime.screen.hideCursor();
  draw();
  for (;;) {
    const key = await runtime.getKey();
    const itemCount = items.length;
    if (key === KEY.ENTER) { window.close(); return current; }
    if (key === KEY.ESCAPE) { window.close(); return -1; }
    if (key === KEY.UP) current = Math.max(current % columnCount, current - columnCount);
    else if (key === KEY.DOWN) { if (current + columnCount < itemCount) current += columnCount; }
    else if (key === KEY.LEFT) current = Math.max(0, current - 1);
    else if (key === KEY.RIGHT) current = Math.min(itemCount - 1, current + 1);
    else if (key === KEY.HOME) current = 0;
    else if (key === KEY.END) current = itemCount - 1;
    else if (key === KEY.PAGE_UP) current = Math.max(current % columnCount, current - columnCount * innerHeight);
    else if (key === KEY.PAGE_DOWN) current = Math.min(itemCount - 1, current + columnCount * innerHeight);
    else if (isCharacter(key) && key !== ' ') {
      const upperKey = key.toUpperCase();
      for (let step = 1; step <= itemCount; step++) {
        const candidate = (current + step) % itemCount;
        if (items[candidate].trimStart().charAt(0).toUpperCase() === upperKey) { current = candidate; break; }
      }
    } else continue;
    draw();
  }
}

// ---------------------------------------------------------------------------------------------
// Input fields (winpdef, winpread, specification 01 §8.4).

/** One input field. Why: `editField` and `form` edit fields. */
export interface Field {
  row: number; column: number;           // The absolute screen position.
  width: number;
  value: string;
  upper?: boolean;                    // Flags 2: make upper case.
  charOk?: (character: string) => boolean;   // The format filter (default: each printable character).
  validate?: (value: string) => boolean;  // When false, the field does not let the cursor go (the cursor goes to column 0).
}

/** The value of a field and the key that ended the edit. Why: the screens act on the key. */
export interface FieldResult { value: string; key: Key }

/** Accepts printable ASCII (American Standard Code for Information Interchange) 0x20 … 0x7E (TCXL format '*'). Why: the mnemonic fields. */
export const ASCII = (character: string) => character.length === 1 && character >= ' ' && character <= '~';
/** Accepts digits and the space. Why: the bus number fields. */
export const DIGITS = (character: string) => /^[0-9 ]$/.test(character);
/** Accepts digits, space, point, plus and minus. Why: the coordinate fields. */
export const NUMERIC = (character: string) => /^[0-9 .+-]$/.test(character);

/**
 * Edits one field. The edit ends on ENTER (accept), Escape (the original value comes back), or a key for which `exit(key)`
 * is true (accept, and give that key). These are the winpkeyfn filters of the app.
 *
 * Why: each input of each screen uses it. The value comes back without trailing blanks (the app always calls
 * strrtrim()).
 */
export async function editField(runtime: Runtime, field: Field, attribute: number, exit: (key: Key) => boolean = () => false,
  doneAttribute = attribute): Promise<FieldResult> {
  const screen = runtime.screen;
  const original = fit(field.value, field.width);
  let characters = cells(original);
  const textLength = () => { let length = characters.length; while (length > 0 && characters[length - 1] === ' ') length--; return length; };
  let position = Math.min(textLength(), field.width - 1);
  let first = true;
  const ok = field.charOk ?? ((character: string) => character >= ' ' && !/[\u0000-\u001f\u007f]/.test(character));
  const draw = () => {
    screen.put(field.row, field.column, attribute, characters.join(''));
    screen.setCursor(field.row, field.column + Math.min(position, field.width - 1), true);
  };
  const finish = (key: Key, value: string): FieldResult => {
    screen.put(field.row, field.column, doneAttribute, fit(value, field.width));
    screen.cursor.insert = false;
    screen.hideCursor();
    return { value: value.replace(/\s+$/, ''), key };
  };
  draw();
  for (;;) {
    const key = await runtime.getKey();
    if (key === KEY.ESCAPE) return finish(KEY.ESCAPE, original);
    const accepting = key === KEY.ENTER || key === KEY.CONTROL_ENTER || exit(key);
    if (accepting) {
      const value = characters.join('').replace(/\s+$/, '');
      if (field.validate && !field.validate(value)) {
        runtime.beep();
        position = 0;
        first = false;
        draw();
        continue;
      }
      return finish(key, characters.join(''));
    }
    if (isCharacter(key)) {
      let character = key;
      if (field.upper && /^[a-z]$/.test(character)) character = character.toUpperCase();
      if (!ok(character)) { runtime.beep(); continue; }
      if (first) { characters = new Array(field.width).fill(' '); position = 0; }
      first = false;
      if (position >= field.width) { runtime.beep(); continue; }
      if (screen.cursor.insert) { characters.splice(position, 0, character); characters.length = field.width; } else characters[position] = character;
      position++;
      draw();
      continue;
    }
    first = false;
    switch (key) {
      case KEY.LEFT: position = Math.max(0, Math.min(position, field.width - 1) - 1); break;
      case KEY.RIGHT: position = Math.min(field.width - 1, position + 1); break;
      case KEY.HOME: position = 0; break;
      case KEY.END: position = Math.min(textLength(), field.width - 1); break;
      case KEY.BACKSPACE:
        if (position > 0) { position--; characters.splice(position, 1); characters.push(' '); }
        break;
      case KEY.DELETE: characters.splice(Math.min(position, field.width - 1), 1); characters.push(' '); break;
      case KEY.INSERT: screen.cursor.insert = !screen.cursor.insert; break;
      case '{CTRL-U}': characters = new Array(field.width).fill(' '); position = 0; break;
      case '{CTRL-Y}': for (let cellIndex = position; cellIndex < field.width; cellIndex++) characters[cellIndex] = ' '; break;
      case '{CTRL-R}': characters = cells(original); position = Math.min(textLength(), field.width - 1); break;
      default: continue;
    }
    draw();
  }
}

/** The values of a form, the key that ended it and the field that had the cursor. Why: the screens act on the key. */
export interface FormResult { values: string[]; key: Key; index: number }

/**
 * Edits a form of many fields (winpread with many winpdef).
 *
 * - ENTER, TAB and DOWN go to the next field (ENTER on the last field accepts).
 * - SHIFT-TAB and UP go to the previous field. Both wrap.
 * - F10 and Ctrl-ENTER accept. Escape cancels (the original values come back).
 * - An `exit(key)` key accepts and ends the form with that key.
 *
 * Why: People & Places and Production Setup edit many fields in one window.
 */
export async function form(runtime: Runtime, fields: Field[], attribute: number, idleAttribute: number,
  exit: (key: Key) => boolean = () => false, start = 0, navigationKeys = true): Promise<FormResult> {
  const values = fields.map(field => field.value);
  for (const field of fields) runtime.screen.put(field.row, field.column, idleAttribute, fit(field.value, field.width));
  let fieldIndex = start;
  if (!navigationKeys) {
    // Only ENTER moves between the fields. Each exit() key ends the form (app key filters such as 16b8:1a82).
    for (;;) {
      const result = await editField(runtime, { ...fields[fieldIndex], value: values[fieldIndex] }, attribute, exit, idleAttribute);
      if (result.key === KEY.ESCAPE) {
        fields.forEach(field => runtime.screen.put(field.row, field.column, idleAttribute, fit(field.value, field.width)));
        return { values: fields.map(field => field.value.replace(/\s+$/, '')), key: KEY.ESCAPE, index: fieldIndex };
      }
      values[fieldIndex] = result.value;
      if (result.key === KEY.ENTER && fieldIndex < fields.length - 1) { fieldIndex++; continue; }
      return { values, key: result.key, index: fieldIndex };
    }
  }
  const navigates = (key: Key) => key === KEY.TAB || key === KEY.SHIFT_TAB || key === KEY.UP || key === KEY.DOWN || key === KEY.F10 || exit(key);
  for (;;) {
    const result = await editField(runtime, { ...fields[fieldIndex], value: values[fieldIndex] }, attribute, navigates, idleAttribute);
    if (result.key === KEY.ESCAPE) {
      fields.forEach(field => runtime.screen.put(field.row, field.column, idleAttribute, fit(field.value, field.width)));
      return { values: fields.map(field => field.value.replace(/\s+$/, '')), key: KEY.ESCAPE, index: fieldIndex };
    }
    values[fieldIndex] = result.value;
    if (result.key === KEY.F10 || result.key === KEY.CONTROL_ENTER || (exit(result.key) && result.key !== KEY.TAB && result.key !== KEY.SHIFT_TAB
      && result.key !== KEY.UP && result.key !== KEY.DOWN)) {
      return { values, key: result.key, index: fieldIndex };
    }
    if (result.key === KEY.ENTER) {
      if (fieldIndex === fields.length - 1) return { values, key: KEY.ENTER, index: fieldIndex };
      fieldIndex++;
    } else if (result.key === KEY.TAB || result.key === KEY.DOWN) fieldIndex = (fieldIndex + 1) % fields.length;
    else if (result.key === KEY.SHIFT_TAB || result.key === KEY.UP) fieldIndex = (fieldIndex + fields.length - 1) % fields.length;
  }
}

// ---------------------------------------------------------------------------------------------
// The confirmation prompt on the message line.

/**
 * Shows a prompt on row 24 and beeps. Gives true when the next key is ENTER. Why: Quit and other risky actions ask
 * first.
 */
export async function confirm(runtime: Runtime, column: number | null, text: string): Promise<boolean> {
  if (column === null) messageCentred(runtime, text); else message(runtime, column, text);
  runtime.beep();
  const key = await runtime.getKey();
  clearMessage(runtime);
  return key === KEY.ENTER;
}

/**
 * Shows a small message box in the MCOM style (white on red or green). A key closes it. Why: information that needs
 * more than one line.
 */
export async function messageBox(runtime: Runtime, lines: string[], attribute = 0x2f, titleAttribute = 0x24,
  wait = -1): Promise<void> {
  const width = Math.max(...lines.map(cellLength)) + 4;
  const startColumn = Math.floor((80 - width) / 2);
  const startRow = Math.max(2, Math.floor((19 - lines.length) / 2));
  const window = openWindow(runtime, startRow, startColumn, startRow + lines.length + 1, startColumn + width - 1, 0, attribute, attribute);
  lines.forEach((line, lineIndex) => window.centers(lineIndex, lineIndex === 0 ? titleAttribute : attribute, line));
  runtime.screen.hideCursor();
  if (wait >= 0) await runtime.waitKey(wait);
  else await runtime.getKey();
  window.close();
}

// ---------------------------------------------------------------------------------------------
// The menu bar and the pull-down menus (wmenubeg, wmenuitm, wmenuend, wmenuget, specification 01 §4).

/** One item of a pull-down menu. Why: app.ts lists the menu items. */
export interface MenuItem {
  text: string;
  hot: number;                           // The index of the highlighted hot character.
  help?: number;
  /** Gives 'close' to close the whole menu after the item (fmask 4). */
  run?: () => Promise<void | 'close'>;
  close?: boolean;
}

/** A pull-down menu: its window, its bar width, its items and its first item. Why: each bar item opens one. */
export interface PullDownMenu {
  startRow: number; startColumn: number; endRow: number; endColumn: number;
  barWidth: number;
  items: MenuItem[];
  initialIndex: number;
}

/** One item of the menu bar with its pull-down menu. Why: app.ts lists the bar. */
export interface BarItem { text: string; column: number; hot: number; help?: number; pull: PullDownMenu }

/** Draws one bar item, selected or not, with its hot character. Why: the bar shows the selection. */
function drawBarItem(runtime: Runtime, it: BarItem, selected: boolean) {
  if (selected) runtime.screen.put(0, it.column, 0x1f, it.text);
  else {
    runtime.screen.put(0, it.column, 0x70, it.text);
    runtime.screen.putCharacter(0, it.column + it.hot, 0x74, it.text[it.hot]);
  }
}

/** Runs the horizontal menu bar until Escape on the bar, or until an item closes it. Why: the main menu of the app. */
export async function menuBar(runtime: Runtime, bar: BarItem[], initialIndex: number): Promise<void> {
  let selected = initialIndex;
  runtime.screen.fill(0, 0, 0, 79, 0x70);
  const drawBar = () => bar.forEach((barItem, barIndex) => drawBarItem(runtime, barItem, barIndex === selected));
  drawBar();
  let open = false;
  for (;;) {
    if (!open) {
      runtime.helpCategory = bar[selected].help || 1;
      runtime.screen.hideCursor();
      const key = await runtime.getKey();
      if (key === KEY.LEFT) selected = (selected + bar.length - 1) % bar.length;
      else if (key === KEY.RIGHT) selected = (selected + 1) % bar.length;
      else if (key === KEY.ENTER || key === KEY.DOWN) open = true;
      else if (key === KEY.ESCAPE) return;
      else if (isCharacter(key)) {
        const candidate = bar.findIndex(barItem => barItem.text[barItem.hot].toUpperCase() === key.toUpperCase());
        if (candidate < 0) continue;
        selected = candidate;
        open = true;
      } else continue;
      drawBar();
      continue;
    }
    const choice = await runPullDownMenu(runtime, bar[selected].pull);
    if (choice === 'close') return;
    if (choice === 'esc') open = false;
    else selected = (selected + (choice === 'left' ? bar.length - 1 : 1)) % bar.length;
    drawBar();
  }
}

/**
 * Runs one pull-down menu. Gives `left`, `right`, `esc` (escape) or `close`. Why: Left and Right move to the next pull-down
 * menu.
 */
async function runPullDownMenu(runtime: Runtime, pullDownMenu: PullDownMenu): Promise<'left' | 'right' | 'esc' | 'close'> {
  const window = openWindow(runtime, pullDownMenu.startRow, pullDownMenu.startColumn, pullDownMenu.endRow, pullDownMenu.endColumn, 0, 0x17, 0x17);
  const barWidth = Math.min(pullDownMenu.barWidth, window.width);
  let current = pullDownMenu.initialIndex;
  const drawItem = (itemIndex: number) => {
    const it = pullDownMenu.items[itemIndex];
    const itemText = fit(' ' + it.text, barWidth);
    if (itemIndex === current) window.prints(itemIndex, 0, 0x71, itemText);
    else {
      window.prints(itemIndex, 0, 0x17, itemText);
      window.printCharacter(itemIndex, 1 + it.hot, 0x1f, it.text[it.hot]);
    }
  };
  const drawAll = () => pullDownMenu.items.forEach((_, itemIndex) => drawItem(itemIndex));
  drawAll();
  const run = async (): Promise<boolean> => {
    const it = pullDownMenu.items[current];
    pullDownMenu.initialIndex = current;
    runtime.helpCategory = it.help || 1;
    const result = it.run ? await it.run() : undefined;
    if (it.close || result === 'close') { window.close(); return true; }
    drawAll();
    return false;
  };
  for (;;) {
    runtime.helpCategory = pullDownMenu.items[current].help || 1;
    runtime.screen.hideCursor();
    const key = await runtime.getKey();
    const itemCount = pullDownMenu.items.length;
    const previous = current;
    if (key === KEY.UP) current = (current + itemCount - 1) % itemCount;
    else if (key === KEY.DOWN) current = (current + 1) % itemCount;
    else if (key === KEY.HOME) current = 0;
    else if (key === KEY.END) current = itemCount - 1;
    else if (key === KEY.ENTER) { if (await run()) return 'close'; continue; }
    else if (key === KEY.LEFT || key === KEY.RIGHT || key === KEY.ESCAPE) {
      pullDownMenu.initialIndex = current;
      window.close();
      return key === KEY.LEFT ? 'left' : key === KEY.RIGHT ? 'right' : 'esc';
    } else if (isCharacter(key)) {
      const upperKey = key.toUpperCase();
      let found = -1;
      for (let step = 1; step <= itemCount; step++) {
        const candidate = (current + step) % itemCount;
        if (pullDownMenu.items[candidate].text[pullDownMenu.items[candidate].hot].toUpperCase() === upperKey) { found = candidate; break; }
      }
      if (found < 0) continue;
      current = found;
      drawItem(previous);
      drawItem(current);
      if (await run()) return 'close';
      continue;
    } else continue;
    drawItem(previous);
    drawItem(current);
  }
}

/**
 * Runs a vertical menu that is not on the bar (for example, the Overlay Definition sub-menu) until Escape. Why:
 * sub-menus of screens.
 */
export async function verticalMenu(runtime: Runtime, startRow: number, startColumn: number, endRow: number, endColumn: number,
  attribute: number, hotAttribute: number, barAttribute: number, items: MenuItem[], initialIndex = 0) {
  const window = openWindow(runtime, startRow, startColumn, endRow, endColumn, 0, attribute, attribute);
  let current = initialIndex;
  const drawItem = (itemIndex: number) => {
    const it = items[itemIndex];
    window.prints(itemIndex, 0, itemIndex === current ? barAttribute : attribute, it.text);
    if (itemIndex !== current) window.printCharacter(itemIndex, it.hot, hotAttribute, it.text[it.hot]);
  };
  const all = () => items.forEach((_, itemIndex) => drawItem(itemIndex));
  all();
  for (;;) {
    runtime.helpCategory = items[current].help || 1;
    runtime.screen.hideCursor();
    const key = await runtime.getKey();
    const itemCount = items.length;
    let run = false;
    if (key === KEY.UP) current = (current + itemCount - 1) % itemCount;
    else if (key === KEY.DOWN) current = (current + 1) % itemCount;
    else if (key === KEY.HOME) current = 0;
    else if (key === KEY.END) current = itemCount - 1;
    else if (key === KEY.ENTER) run = true;
    else if (key === KEY.ESCAPE) { window.close(); return; }
    else if (isCharacter(key)) {
      const candidate = items.findIndex(it => it.text[it.hot].toUpperCase() === key.toUpperCase());
      if (candidate < 0) continue;
      current = candidate;
      run = true;
    } else continue;
    all();
    if (run && items[current].run) {
      runtime.helpCategory = items[current].help || 1;
      await items[current].run!();
      all();
    }
  }
}

// ---------------------------------------------------------------------------------------------
// The help window (specification 01 §9).

/** Shows the help pages of a category, page by page, until Escape. Why: F1 in each screen. */
export async function helpWindow(runtime: Runtime, lines: string[] | null, category: number) {
  const window = openWindow(runtime, 6, 16, 20, 62, 1, 0x4f, 0x4f);
  window.title('[ Help ]', 2, 0x4f);
  const savedCursor = { ...runtime.screen.cursor };
  runtime.screen.hideCursor();
  const body = lines ?? ['No help category defined.', '', `Help category not found:    ${category}`];
  const pages: string[][] = [[]];
  for (const line of body) {
    if (line === '*P' || pages[pages.length - 1].length >= window.height) {
      pages.push([]);
      if (line === '*P') continue;
    }
    pages[pages.length - 1].push(line);
  }
  let page = 0;
  const draw = () => {
    window.clear();
    pages[page].forEach((line, lineIndex) => window.prints(lineIndex, 0, 0x4f, line));
    if (pages.length > 1) {
      const ind = page === 0 ? '─────PgDn' : page === pages.length - 1 ? '─────PgUp' : 'PgUp/PgDn';
      window.footer(ind, window.endColumn - window.startColumn - 10, 0x4f);
    }
  };
  draw();
  for (;;) {
    const key = await runtime.getKey();
    if (key === KEY.ESCAPE || key === KEY.F1) break;
    if (key === KEY.PAGE_DOWN && page < pages.length - 1) { page++; draw(); }
    if (key === KEY.PAGE_UP && page > 0) { page--; draw(); }
  }
  window.close();
  Object.assign(runtime.screen.cursor, savedCursor);
  runtime.screen.touch();
}
