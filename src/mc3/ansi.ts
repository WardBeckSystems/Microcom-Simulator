/**
 * The ANSI terminal adapter of MicroCOM III: a truecolor renderer for the cell buffer and a parser that changes
 * terminal input into keys. It uses no Node API.
 *
 * The key table has the same idea as mcom-tui/mcomtui/terminal.py.
 *
 * Why a separate file: the terminal front end (bin/mc3.mjs) needs the output and the input of one terminal. The core
 * stays free of terminal code. test/mc3/core.test.ts tests it.
 */
import { CGA_RED_GREEN_BLUE } from './core/cp437';
import type { Key } from './core/keys';
import { cells, COLUMNS, ROWS, type Screen } from './core/screen';

/**
 * Matches the characters that take two terminal columns. Why: after a wide glyph, the renderer skips the blank cell
 * that it covers.
 */
const WIDE = /\p{Extended_Pictographic}|[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/u;

/**
 * Changes the 80 × 25 cell buffer into ANSI escape sequences, and sends only the rows that changed.
 *
 * Why: a terminal over SSH is slow. Each frame sends only the changed rows and the cursor.
 */
export class AnsiRenderer {
  private prev: string[] = [];
  private prevCursor = '';

  /** Forgets what is on the terminal. Why: after a resize or a resume, the next frame must draw all rows. */
  invalidate() { this.prev = []; this.prevCursor = ''; }

  /**
   * Gives the escape sequences that make the terminal the same as the screen ('' when nothing changed). Why: the
   * front end writes them to stdout.
   */
  frame(s: Screen): string {
    const out: string[] = [];
    let last = -1;
    for (let r = 0; r < ROWS; r++) {
      let sig = '';
      for (let c = 0; c < COLUMNS; c++) sig += s.characters[r * COLUMNS + c] + String.fromCharCode(s.attributes[r * COLUMNS + c] + 0x100);
      if (this.prev[r] === sig) continue;
      this.prev[r] = sig;
      out.push(`\x1b[${r + 1};1H`);
      for (let c = 0; c < COLUMNS; c++) {
        const i = r * COLUMNS + c;
        const a = s.attributes[i];
        if (a !== last) {
          const fg = CGA_RED_GREEN_BLUE[a & 0x0f];
          const bg = CGA_RED_GREEN_BLUE[(a >> 4) & 0x0f];
          out.push(`\x1b[0;38;2;${fg[0]};${fg[1]};${fg[2]};48;2;${bg[0]};${bg[1]};${bg[2]}m`);
          last = a;
        }
        let ch = s.characters[i];
        if (ch === ' ') ch = ' ';
        if (ch.length > 1 || WIDE.test(ch)) {
          out.push(ch);
          if (c + 1 < COLUMNS && s.characters[i + 1] === ' ' && s.attributes[i + 1] === a) c++;   // The glyph covers the blank cell.
          out.push(`\x1b[${r + 1};${c + 2}H`);
          continue;
        }
        out.push(ch);
      }
    }
    const cur = s.cursor;
    const cs = `${cur.visible}:${cur.row}:${cur.column}:${cur.insert}`;
    if (out.length || cs !== this.prevCursor) {
      this.prevCursor = cs;
      if (cur.visible) out.push(`\x1b[${cur.insert ? 1 : 3} q\x1b[${cur.row + 1};${cur.column + 1}H\x1b[?25h`);
      else out.push('\x1b[?25l');
    }
    return out.length ? out.join('') : '';
  }
}

/** The key that `parseInput` gives for Ctrl+] . Why: the terminal front end stops on it. */
export const QUIT = '{QUIT}';

/**
 * Gives the key of each escape sequence (xterm, VT and Linux console forms). Why: terminals send different sequences
 * for the same key.
 */
const SEQ: Record<string, Key> = {
  OP: '{F1}', OQ: '{F2}', OR: '{F3}', OS: '{F4}',
  '[11~': '{F1}', '[12~': '{F2}', '[13~': '{F3}', '[14~': '{F4}', '[15~': '{F5}', '[17~': '{F6}',
  '[18~': '{F7}', '[19~': '{F8}', '[20~': '{F9}', '[21~': '{F10}',
  '[[A': '{F1}', '[[B': '{F2}', '[[C': '{F3}', '[[D': '{F4}', '[[E': '{F5}',
  '[A': '{UP}', '[B': '{DOWN}', '[C': '{RIGHT}', '[D': '{LEFT}',
  OA: '{UP}', OB: '{DOWN}', OC: '{RIGHT}', OD: '{LEFT}',
  '[H': '{HOME}', '[F': '{END}', OH: '{HOME}', OF: '{END}', '[1~': '{HOME}', '[4~': '{END}', '[7~': '{HOME}', '[8~': '{END}',
  '[5~': '{PGUP}', '[6~': '{PGDN}', '[2~': '{INS}', '[3~': '{DEL}', '[Z': '{STAB}',
  '[1;5C': '{CRIGHT}', '[1;5D': '{CLEFT}', '[1;5H': '{CHOME}', '[1;5F': '{CEND}',
  '[1;2P': '{SF1}', '[1;2Q': '{SF2}', '[1;2R': '{SF3}', '[1;2S': '{SF4}', '[15;2~': '{SF5}', '[17;2~': '{SF6}',
  '[18;2~': '{SF7}', '[19;2~': '{SF8}', '[20;2~': '{SF9}', '[21;2~': '{SF10}',
  '[25~': '{SF3}', '[26~': '{SF4}', '[28~': '{SF5}', '[29~': '{SF6}', '[31~': '{SF7}', '[32~': '{SF8}', '[33~': '{SF9}', '[34~': '{SF10}',
  '[13;5u': '{CENTER}', '[27;5;13~': '{CENTER}',
};

/** Gives F1 … F10 for Alt+1 … Alt+0. Why: some terminals keep the function keys for themselves. */
const ALT_DIGIT: Record<string, Key> = Object.fromEntries(
  Array.from({ length: 10 }, (_, i) => [String((i + 1) % 10), `{F${i + 1}}`]));

/**
 * Changes a block of terminal input into keys: escape sequences, control keys and printable graphemes.
 *
 * Why: the core takes keys in its own names ({F1}, {UP} …). Enter gives {ENTER}, and Ctrl+Enter (a line feed) gives
 * {CENTER}.
 */
export function parseInput(s: string): Key[] {
  const out: Key[] = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === '\x1b') {
      if (i + 1 >= s.length) { out.push('{ESC}'); i++; continue; }
      const n = s[i + 1];
      if (n === '[' || n === 'O') {
        let j = i + 2;
        if (n === '[' && s[j] === '[') j++;                  // The Linux console sends "[[A".
        while (j < s.length && !/[A-Za-z~]/.test(s[j])) j++;
        const seq = s.slice(i + 1, j + 1);
        const k = SEQ[seq];
        if (k) out.push(k);
        i = j + 1;
        continue;
      }
      if (n === '\x1b') { out.push('{ESC}'); i++; continue; }
      if (/[a-zA-Z]/.test(n)) { out.push(`{ALT-${n.toUpperCase()}}`); i += 2; continue; }
      if (ALT_DIGIT[n]) { out.push(ALT_DIGIT[n]); i += 2; continue; }
      out.push('{ESC}');
      i++;
      continue;
    }
    const o = c.charCodeAt(0);
    if (c === '\x1d') { out.push(QUIT); i++; continue; }
    if (c === '\r') { out.push('{ENTER}'); i++; continue; }
    if (c === '\n') { out.push('{CENTER}'); i++; continue; }
    if (c === '\t') { out.push('{TAB}'); i++; continue; }
    if (o === 0x7f || o === 0x08) { out.push('{BKSP}'); i++; continue; }
    if (o < 0x20) { out.push(`{CTRL-${String.fromCharCode(o + 0x40)}}`); i++; continue; }
    // A run of printable characters: split it into graphemes.
    let j = i;
    while (j < s.length && s.charCodeAt(j) >= 0x20 && s[j] !== '\x1b' && s.charCodeAt(j) !== 0x7f) j++;
    out.push(...cells(s.slice(i, j)));
    i = j;
  }
  return out;
}

/**
 * Tells if the input stops in an escape sequence. Why: the front end then waits a short time for the remaining bytes.
 */
export function incomplete(s: string): boolean {
  return /\x1b(\[[\d;[]*|O)?$/.test(s);
}
