/**
 * The ANSI (American National Standards Institute) terminal adapter of MicroCOM III: a truecolor renderer for the cell buffer and a parser that changes
 * terminal input into keys. It uses no Node API (Application Programming Interface).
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
  private previous: string[] = [];
  private previousCursor = '';

  /** Forgets what is on the terminal. Why: after a resize or a resume, the next frame must draw all rows. */
  invalidate() { this.previous = []; this.previousCursor = ''; }

  /**
   * Gives the escape sequences that make the terminal the same as the screen ('' when nothing changed). Why: the
   * front end writes them to stdout.
   */
  frame(screen: Screen): string {
    const out: string[] = [];
    let last = -1;
    for (let row = 0; row < ROWS; row++) {
      let signature = '';
      for (let column = 0; column < COLUMNS; column++) signature += screen.characters[row * COLUMNS + column] + String.fromCharCode(screen.attributes[row * COLUMNS + column] + 0x100);
      if (this.previous[row] === signature) continue;
      this.previous[row] = signature;
      out.push(`\x1b[${row + 1};1H`);
      for (let column = 0; column < COLUMNS; column++) {
        const index = row * COLUMNS + column;
        const attribute = screen.attributes[index];
        if (attribute !== last) {
          const foreground = CGA_RED_GREEN_BLUE[attribute & 0x0f];
          const background = CGA_RED_GREEN_BLUE[(attribute >> 4) & 0x0f];
          out.push(`\x1b[0;38;2;${foreground[0]};${foreground[1]};${foreground[2]};48;2;${background[0]};${background[1]};${background[2]}m`);
          last = attribute;
        }
        let character = screen.characters[index];
        if (character === ' ') character = ' ';
        if (character.length > 1 || WIDE.test(character)) {
          out.push(character);
          if (column + 1 < COLUMNS && screen.characters[index + 1] === ' ' && screen.attributes[index + 1] === attribute) column++;   // The glyph covers the blank cell.
          out.push(`\x1b[${row + 1};${column + 2}H`);
          continue;
        }
        out.push(character);
      }
    }
    const current = screen.cursor;
    const cs = `${current.visible}:${current.row}:${current.column}:${current.insert}`;
    if (out.length || cs !== this.previousCursor) {
      this.previousCursor = cs;
      if (current.visible) out.push(`\x1b[${current.insert ? 1 : 3} q\x1b[${current.row + 1};${current.column + 1}H\x1b[?25h`);
      else out.push('\x1b[?25l');
    }
    return out.length ? out.join('') : '';
  }
}

/** The key that `parseInput` gives for Control+] . Why: the terminal front end stops on it. */
export const QUIT = '{QUIT}';

/**
 * Gives the key of each escape sequence (xterm, VT and Linux console forms). Why: terminals send different sequences
 * for the same key.
 */
const SEQUENCES: Record<string, Key> = {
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

/** Gives F1 … F10 for Alternate+1 … Alternate+0. Why: some terminals keep the function keys for themselves. */
const ALTERNATE_DIGIT: Record<string, Key> = Object.fromEntries(
  Array.from({ length: 10 }, (_, index) => [String((index + 1) % 10), `{F${index + 1}}`]));

/**
 * Changes a block of terminal input into keys: escape sequences, control keys and printable graphemes.
 *
 * Why: the core takes keys in its own names ({F1}, {UP} …). Enter gives {ENTER}, and Control+Enter (a line feed) gives
 * {CENTER}.
 */
export function parseInput(input: string): Key[] {
  const out: Key[] = [];
  let index = 0;
  while (index < input.length) {
    const character = input[index];
    if (character === '\x1b') {
      if (index + 1 >= input.length) { out.push('{ESC}'); index++; continue; }
      const next = input[index + 1];
      if (next === '[' || next === 'O') {
        let end = index + 2;
        if (next === '[' && input[end] === '[') end++;                  // The Linux console sends "[[A".
        while (end < input.length && !/[A-Za-z~]/.test(input[end])) end++;
        const sequence = input.slice(index + 1, end + 1);
        const key = SEQUENCES[sequence];
        if (key) out.push(key);
        index = end + 1;
        continue;
      }
      if (next === '\x1b') { out.push('{ESC}'); index++; continue; }
      if (/[a-zA-Z]/.test(next)) { out.push(`{ALT-${next.toUpperCase()}}`); index += 2; continue; }
      if (ALTERNATE_DIGIT[next]) { out.push(ALTERNATE_DIGIT[next]); index += 2; continue; }
      out.push('{ESC}');
      index++;
      continue;
    }
    const code = character.charCodeAt(0);
    if (character === '\x1d') { out.push(QUIT); index++; continue; }
    if (character === '\r') { out.push('{ENTER}'); index++; continue; }
    if (character === '\n') { out.push('{CENTER}'); index++; continue; }
    if (character === '\t') { out.push('{TAB}'); index++; continue; }
    if (code === 0x7f || code === 0x08) { out.push('{BKSP}'); index++; continue; }
    if (code < 0x20) { out.push(`{CTRL-${String.fromCharCode(code + 0x40)}}`); index++; continue; }
    // A run of printable characters: split it into graphemes.
    let end = index;
    while (end < input.length && input.charCodeAt(end) >= 0x20 && input[end] !== '\x1b' && input.charCodeAt(end) !== 0x7f) end++;
    out.push(...cells(input.slice(index, end)));
    index = end;
  }
  return out;
}

/**
 * Tells if the input stops in an escape sequence. Why: the front end then waits a short time for the remaining bytes.
 */
export function incomplete(input: string): boolean {
  return /\x1b(\[[\d;[]*|O)?$/.test(input);
}
