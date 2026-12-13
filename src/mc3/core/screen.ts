/**
 * The 80 × 25 text-mode cell buffer. Each cell has one Unicode grapheme and one PC text attribute (high nibble
 * background, low nibble foreground). The buffer also has the hardware cursor. The front ends draw it; the app only
 * writes into it.
 *
 * Why a separate file: the core, the renderers (canvas.ts, ansi.ts), the emulator and MicroCOM 2026 share the
 * buffer.
 */

/** The number of columns. Why: the text mode has 80 columns. */
export const COLS = 80;
/** The number of rows. Why: the text mode has 25 rows. */
export const ROWS = 25;

/** The grapheme segmenter, when the platform has one. Why: `cells` splits emoji and accents correctly with it. */
const seg = typeof Intl !== 'undefined' && 'Segmenter' in Intl
  ? new Intl.Segmenter('en', { granularity: 'grapheme' }) : null;

/**
 * Splits text into display cells (graphemes; an emoji with modifiers is one cell). Why: each cell holds one grapheme.
 */
export function cells(text: string): string[] {
  // eslint-disable-next-line no-control-regex
  if (/^[\x00-\x7f]*$/.test(text)) return text.split('');
  if (seg) return Array.from(seg.segment(text), s => s.segment);
  return Array.from(text);
}

/** Gives the width of a text in cells. Why: the layout counts cells, not UTF-16 units. */
export const cellLen = (text: string) => cells(text).length;

/** Pads or cuts a text to exactly n cells (TCXL strsetsz). Why: fields have a fixed width. */
export function fit(text: string, n: number): string {
  const c = cells(text);
  if (c.length >= n) return c.slice(0, n).join('');
  return text + ' '.repeat(n - c.length);
}

/** The hardware cursor: position, shown or not, insert shape. Why: the renderers draw it. */
export interface Cursor { row: number; col: number; visible: boolean; insert: boolean }

/** A saved rectangle of cells. Why: a window saves what it covers and puts it back when it closes. */
export interface Saved { r0: number; c0: number; r1: number; c1: number; ch: string[]; at: number[] }

/** The cell buffer with change listeners. Why: the app writes into it, and a front end draws it after a change. */
export class Screen {
  readonly cols = COLS;
  readonly rows = ROWS;
  readonly ch: string[] = new Array(COLS * ROWS).fill(' ');
  readonly at = new Uint8Array(COLS * ROWS).fill(0x07);
  readonly cursor: Cursor = { row: 0, col: 0, visible: false, insert: false };
  /** Increases at each change. The front ends compare it to know when to draw again. */
  version = 0;
  private listeners = new Set<() => void>();
  private pending = false;

  /** Adds a change listener and gives the function that removes it. Why: the renderers draw on a change. */
  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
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
      for (const fn of this.listeners) fn();
    });
  }

  /** Writes text at a position. The screen edge cuts it. Why: all drawing goes through it. */
  put(row: number, col: number, attr: number, text: string) {
    if (row < 0 || row >= ROWS) return;
    let c = col;
    for (const g of cells(text)) {
      if (c >= COLS) break;
      if (c >= 0) {
        const i = row * COLS + c;
        this.ch[i] = g;
        this.at[i] = attr;
      }
      c++;
    }
    this.touch();
  }

  /** Writes one cell. Why: lines and marks write single characters. */
  putc(row: number, col: number, attr: number, ch: string) {
    if (row < 0 || row >= ROWS || col < 0 || col >= COLS) return;
    const i = row * COLS + col;
    this.ch[i] = ch;
    this.at[i] = attr;
    this.touch();
  }

  /** Fills a rectangle with one character and attribute. Why: windows and panels clear their area. */
  fill(r0: number, c0: number, r1: number, c1: number, attr: number, ch = ' ') {
    for (let r = Math.max(0, r0); r <= Math.min(ROWS - 1, r1); r++) {
      for (let c = Math.max(0, c0); c <= Math.min(COLS - 1, c1); c++) {
        const i = r * COLS + c;
        this.ch[i] = ch;
        this.at[i] = attr;
      }
    }
    this.touch();
  }

  /** Changes only the attribute of a cell. Why: window shadows darken the cells under them. */
  setAttr(row: number, col: number, attr: number) {
    if (row < 0 || row >= ROWS || col < 0 || col >= COLS) return;
    this.at[row * COLS + col] = attr;
    this.touch();
  }

  /** Gives the character of a cell. Why: the tests and the line joining read cells. */
  charAt(row: number, col: number): string { return this.ch[row * COLS + col]; }
  /** Gives the attribute of a cell. Why: the tests read colours. */
  attrAt(row: number, col: number): number { return this.at[row * COLS + col]; }

  /** Saves a rectangle of cells. Why: a window saves what it covers. */
  save(r0 = 0, c0 = 0, r1 = ROWS - 1, c1 = COLS - 1): Saved {
    r0 = Math.max(0, r0); c0 = Math.max(0, c0); r1 = Math.min(ROWS - 1, r1); c1 = Math.min(COLS - 1, c1);
    const ch: string[] = [];
    const at: number[] = [];
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        ch.push(this.ch[r * COLS + c]);
        at.push(this.at[r * COLS + c]);
      }
    }
    return { r0, c0, r1, c1, ch, at };
  }

  /** Puts a saved rectangle back. Why: a closed window shows what was under it. */
  restore(s: Saved) {
    let k = 0;
    for (let r = s.r0; r <= s.r1; r++) {
      for (let c = s.c0; c <= s.c1; c++) {
        this.ch[r * COLS + c] = s.ch[k];
        this.at[r * COLS + c] = s.at[k];
        k++;
      }
    }
    this.touch();
  }

  /** Moves the cursor and shows or hides it. Why: the input fields show the cursor. */
  setCursor(row: number, col: number, visible = true) {
    this.cursor.row = row;
    this.cursor.col = col;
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
    return this.ch.slice(row * COLS, (row + 1) * COLS).join('');
  }

  /**
   * Gives the whole screen as 25 lines of text (trailing blanks removed when `trim`). Why: the tests and the logs
   * read it.
   */
  text(trim = true): string {
    const lines: string[] = [];
    for (let r = 0; r < ROWS; r++) {
      const t = this.rowText(r).replace(/ /g, ' ');
      lines.push(trim ? t.replace(/\s+$/, '') : t);
    }
    return lines.join('\n');
  }

  /** Gives the text of a rectangle, for example one window. Why: the tests read one window. */
  region(r0: number, c0: number, r1: number, c1: number): string {
    const lines: string[] = [];
    for (let r = r0; r <= r1; r++) lines.push(this.ch.slice(r * COLS + c0, r * COLS + c1 + 1).join(''));
    return lines.join('\n');
  }

  /** Finds text on the screen. Gives [row, col] or null. Why: the tests find fields by their labels. */
  find(text: string): [number, number] | null {
    for (let r = 0; r < ROWS; r++) {
      const i = this.rowText(r).indexOf(text);
      if (i >= 0) return [r, i];
    }
    return null;
  }
}
