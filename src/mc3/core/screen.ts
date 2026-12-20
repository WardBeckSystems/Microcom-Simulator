/**
 * The 80 × 25 text-mode cell buffer. Each cell has one Unicode grapheme and one PC text attribute (high nibble
 * background, low nibble foreground). The buffer also has the hardware cursor. The front ends draw it; the app only
 * writes into it.
 *
 * Why a separate file: the core, the renderers (canvas.ts, ansi.ts), the emulator and MicroCOM 2026 share the
 * buffer.
 */

/** The number of columns. Why: the text mode has 80 columns. */
export const COLUMNS = 80;
/** The number of rows. Why: the text mode has 25 rows. */
export const ROWS = 25;

/** The grapheme segmenter, when the platform has one. Why: `cells` splits emoji and accents correctly with it. */
const segmenter = typeof Intl !== 'undefined' && 'Segmenter' in Intl
  ? new Intl.Segmenter('en', { granularity: 'grapheme' }) : null;

/**
 * Splits text into display cells (graphemes; an emoji with modifiers is one cell). Why: each cell holds one grapheme.
 */
export function cells(text: string): string[] {
  // eslint-disable-next-line no-control-regex
  if (/^[\x00-\x7f]*$/.test(text)) return text.split('');
  if (segmenter) return Array.from(segmenter.segment(text), segment => segment.segment);
  return Array.from(text);
}

/** Gives the width of a text in cells. Why: the layout counts cells, not UTF-16 units. */
export const cellLength = (text: string) => cells(text).length;

/** Pads or cuts a text to exactly `width` cells (TCXL (the text window library of MicroCOM) strsetsz). Why: fields have a fixed width. */
export function fit(text: string, width: number): string {
  const textCells = cells(text);
  if (textCells.length >= width) return textCells.slice(0, width).join('');
  return text + ' '.repeat(width - textCells.length);
}

/** The hardware cursor: position, shown or not, insert shape. Why: the renderers draw it. */
export interface Cursor { row: number; column: number; visible: boolean; insert: boolean }

/** A saved rectangle of cells. Why: a window saves what it covers and puts it back when it closes. */
export interface Saved { firstRow: number; firstColumn: number; lastRow: number; lastColumn: number; characters: string[]; attributes: number[] }

/** The cell buffer with change listeners. Why: the app writes into it, and a front end draws it after a change. */
export class Screen {
  readonly columns = COLUMNS;
  readonly rows = ROWS;
  readonly characters: string[] = new Array(COLUMNS * ROWS).fill(' ');
  readonly attributes = new Uint8Array(COLUMNS * ROWS).fill(0x07);
  readonly cursor: Cursor = { row: 0, column: 0, visible: false, insert: false };
  /** Increases at each change. The front ends compare it to know when to draw again. */
  version = 0;
  private listeners = new Set<() => void>();
  private pending = false;

  /** Adds a change listener and gives the function that removes it. Why: the renderers draw on a change. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Records a change and calls the listeners once in the next microtask. Why: many writes in one task give one draw.
   */
  touch() {
    this.version++;
    if (this.pending || !this.listeners.size) return;
    this.pending = true;
    queueMicrotask(() => {
      this.pending = false;
      for (const listener of this.listeners) listener();
    });
  }

  /** Writes text at a position. The screen edge cuts it. Why: all drawing goes through it. */
  put(row: number, column: number, attribute: number, text: string) {
    if (row < 0 || row >= ROWS) return;
    let currentColumn = column;
    for (const grapheme of cells(text)) {
      if (currentColumn >= COLUMNS) break;
      if (currentColumn >= 0) {
        const cellIndex = row * COLUMNS + currentColumn;
        this.characters[cellIndex] = grapheme;
        this.attributes[cellIndex] = attribute;
      }
      currentColumn++;
    }
    this.touch();
  }

  /** Writes one cell. Why: lines and marks write single characters. */
  putCharacter(row: number, column: number, attribute: number, character: string) {
    if (row < 0 || row >= ROWS || column < 0 || column >= COLUMNS) return;
    const cellIndex = row * COLUMNS + column;
    this.characters[cellIndex] = character;
    this.attributes[cellIndex] = attribute;
    this.touch();
  }

  /** Fills a rectangle with one character and attribute. Why: windows and panels clear their area. */
  fill(firstRow: number, firstColumn: number, lastRow: number, lastColumn: number, attribute: number, character = ' ') {
    for (let row = Math.max(0, firstRow); row <= Math.min(ROWS - 1, lastRow); row++) {
      for (let column = Math.max(0, firstColumn); column <= Math.min(COLUMNS - 1, lastColumn); column++) {
        const cellIndex = row * COLUMNS + column;
        this.characters[cellIndex] = character;
        this.attributes[cellIndex] = attribute;
      }
    }
    this.touch();
  }

  /** Changes only the attribute of a cell. Why: window shadows darken the cells under them. */
  setAttribute(row: number, column: number, attribute: number) {
    if (row < 0 || row >= ROWS || column < 0 || column >= COLUMNS) return;
    this.attributes[row * COLUMNS + column] = attribute;
    this.touch();
  }

  /** Gives the character of a cell. Why: the tests and the line joining read cells. */
  characterAt(row: number, column: number): string { return this.characters[row * COLUMNS + column]; }
  /** Gives the attribute of a cell. Why: the tests read colours. */
  attributeAt(row: number, column: number): number { return this.attributes[row * COLUMNS + column]; }

  /** Saves a rectangle of cells. Why: a window saves what it covers. */
  save(firstRow = 0, firstColumn = 0, lastRow = ROWS - 1, lastColumn = COLUMNS - 1): Saved {
    firstRow = Math.max(0, firstRow); firstColumn = Math.max(0, firstColumn); lastRow = Math.min(ROWS - 1, lastRow); lastColumn = Math.min(COLUMNS - 1, lastColumn);
    const characters: string[] = [];
    const attributes: number[] = [];
    for (let row = firstRow; row <= lastRow; row++) {
      for (let column = firstColumn; column <= lastColumn; column++) {
        characters.push(this.characters[row * COLUMNS + column]);
        attributes.push(this.attributes[row * COLUMNS + column]);
      }
    }
    return { firstRow, firstColumn, lastRow, lastColumn, characters, attributes };
  }

  /** Puts a saved rectangle back. Why: a closed window shows what was under it. */
  restore(saved: Saved) {
    let cellIndex = 0;
    for (let row = saved.firstRow; row <= saved.lastRow; row++) {
      for (let column = saved.firstColumn; column <= saved.lastColumn; column++) {
        this.characters[row * COLUMNS + column] = saved.characters[cellIndex];
        this.attributes[row * COLUMNS + column] = saved.attributes[cellIndex];
        cellIndex++;
      }
    }
    this.touch();
  }

  /** Moves the cursor and shows or hides it. Why: the input fields show the cursor. */
  setCursor(row: number, column: number, visible = true) {
    this.cursor.row = row;
    this.cursor.column = column;
    this.cursor.visible = visible;
    this.touch();
  }

  /** Hides the cursor. Why: menus and lists show no cursor. */
  hideCursor() {
    if (!this.cursor.visible) return;
    this.cursor.visible = false;
    this.touch();
  }

  /** Gives the text of one row. Why: the tests and `find` read rows. */
  rowText(row: number): string {
    return this.characters.slice(row * COLUMNS, (row + 1) * COLUMNS).join('');
  }

  /**
   * Gives the whole screen as 25 lines of text (trailing blanks removed when `trim`). Why: the tests and the logs
   * read it.
   */
  text(trim = true): string {
    const lines: string[] = [];
    for (let row = 0; row < ROWS; row++) {
      const line = this.rowText(row).replace(/ /g, ' ');
      lines.push(trim ? line.replace(/\s+$/, '') : line);
    }
    return lines.join('\n');
  }

  /** Gives the text of a rectangle, for example one window. Why: the tests read one window. */
  region(firstRow: number, firstColumn: number, lastRow: number, lastColumn: number): string {
    const lines: string[] = [];
    for (let row = firstRow; row <= lastRow; row++) lines.push(this.characters.slice(row * COLUMNS + firstColumn, row * COLUMNS + lastColumn + 1).join(''));
    return lines.join('\n');
  }

  /** Finds text on the screen. Gives [row, column] or null. Why: the tests find fields by their labels. */
  find(text: string): [number, number] | null {
    for (let row = 0; row < ROWS; row++) {
      const cellIndex = this.rowText(row).indexOf(text);
      if (cellIndex >= 0) return [row, cellIndex];
    }
    return null;
  }
}
