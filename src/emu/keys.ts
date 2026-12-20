/**
 * The BIOS (Basic Input/Output System) key codes: the tokens of key scripts (as --keys of mcomtui) and the map of browser KeyboardEvents.
 *
 * Why a separate file: the key map is one job. `main.ts` and `bios.ts` use it.
 */
import { typedCodePage437 } from '../mc3/core/cp437';

/** Key-script token -> BIOS key code (scan << 8 | ASCII (American Standard Code for Information Interchange)). */
export const KEY_TOKENS: Record<string, number> = {
  F1: 0x3B00, F2: 0x3C00, F3: 0x3D00, F4: 0x3E00, F5: 0x3F00, F6: 0x4000,
  F7: 0x4100, F8: 0x4200, F9: 0x4300, F10: 0x4400, SF6: 0x5900, SF7: 0x5A00,
  ENTER: 0x1C0D, ESC: 0x011B, TAB: 0x0F09, STAB: 0x0F00, BKSP: 0x0E08,
  UP: 0x4800, DOWN: 0x5000, LEFT: 0x4B00, RIGHT: 0x4D00, HOME: 0x4700, END: 0x4F00,
  PGUP: 0x4900, PGDN: 0x5100, INS: 0x5200, DEL: 0x5300, SPACE: 0x3920,
};

/** BIOS scan codes for printable ASCII (US layout). */
export const SCAN: Record<string, number> = { ' ': 0x39 };
/** The rows of the US keyboard: [first scan code, characters]. */
const ROWS: [number, string][] = [[0x02, '1234567890-='], [0x10, 'qwertyuiop[]'], [0x1E, "asdfghjkl;'`"], [0x2B, '\\zxcvbnm,./']];
for (const [start, characters] of ROWS) [...characters].forEach((character, offset) => { SCAN[character] = start + offset; });
/** Shifted character -> the key's unshifted character. */
const SHIFTED: Record<string, string> = {
  '!': '1', '@': '2', '#': '3', $: '4', '%': '5', '^': '6', '&': '7', '*': '8', '(': '9', ')': '0',
  _: '-', '+': '=', '{': '[', '}': ']', ':': ';', '"': "'", '~': '`', '|': '\\', '<': ',', '>': '.', '?': '/',
};

/** One item of a key script: a key code, or a wait in seconds. */
export type KeyItem = number | ['wait', number];

/** Parses '{F10}{WAIT 0.5}abc{ENTER}' into key codes and ['wait', seconds] items (the rules of mcomtui).
 * Why: the page and the tests type key scripts into MCOM.EXE. */
export function parseKeys(script: string): KeyItem[] {
  const out: KeyItem[] = [];
  for (const token of script.match(/\{[^}]+\}|[\s\S]/g) ?? []) {
    if (token.startsWith('{')) {
      const name = token.slice(1, -1).trim().toUpperCase();
      if (name.startsWith('WAIT')) out.push(['wait', Number(name.slice(4)) || 1]);
      else if (name in KEY_TOKENS) out.push(KEY_TOKENS[name]);
      else throw new Error(`unknown key token ${token}`);
    } else out.push(((SCAN[token.toLowerCase()] ?? 0) << 8) | token.charCodeAt(0));
  }
  return out;
}

/** The BDA (BIOS Data Area) shift flags. */
const LEFT_SHIFT = 0x02, CONTROL = 0x04, ALTERNATE = 0x08;

/** Browser key name -> BIOS key code. */
const NAMED: Record<string, number> = {
  Enter: 0x1C0D, Escape: 0x011B, Backspace: 0x0E08, Tab: 0x0F09,
  ArrowUp: 0x4800, ArrowDown: 0x5000, ArrowLeft: 0x4B00, ArrowRight: 0x4D00,
  Home: 0x4700, End: 0x4F00, PageUp: 0x4900, PageDown: 0x5100, Insert: 0x5200, Delete: 0x5300,
};

/** Gives [BIOS code, BDA shift flags] for a browser key event, or null when the key is not for the PC. */
export function browserKey(keyEvent: Pick<KeyboardEvent, 'key' | 'code' | 'shiftKey' | 'ctrlKey' | 'altKey' | 'metaKey'>): [number, number] | null {
  const flags = (keyEvent.shiftKey ? LEFT_SHIFT : 0) | (keyEvent.ctrlKey ? CONTROL : 0) | (keyEvent.altKey ? ALTERNATE : 0);
  if (keyEvent.metaKey) return null;
  const functionKeyMatch = /^F(\d+)$/.exec(keyEvent.key);
  if (functionKeyMatch) {
    const functionNumber = Number(functionKeyMatch[1]);
    if (functionNumber < 1 || functionNumber > 10) return null;
    const base = keyEvent.shiftKey ? 0x5400 : keyEvent.ctrlKey ? 0x5E00 : keyEvent.altKey ? 0x6800 : 0x3B00;
    return [base + (functionNumber - 1) * 0x100, flags];
  }
  if (keyEvent.key === 'Tab' && keyEvent.shiftKey) return [0x0F00, flags];
  if (keyEvent.key in NAMED) return [NAMED[keyEvent.key], flags];
  // Alt+1..Alt+0 act as F1..F10 (for browsers and systems that keep the F keys).
  if (keyEvent.altKey && !keyEvent.ctrlKey && /^Digit\d$/.test(keyEvent.code)) {
    const digit = Number(keyEvent.code[5]);
    return [0x3B00 + ((digit + 9) % 10) * 0x100, 0];
  }
  if (keyEvent.key.length !== 1) return null;
  const character = keyEvent.key;
  const base = SHIFTED[character] ?? character.toLowerCase();
  const scan = SCAN[base] ?? 0;
  if (keyEvent.altKey && /[a-z]/i.test(character)) return [scan << 8, flags];
  if (keyEvent.ctrlKey && /[a-z]/i.test(character)) return [(scan << 8) | (character.toLowerCase().charCodeAt(0) - 96), flags];
  const code = character.charCodeAt(0) < 0x80 ? character.charCodeAt(0) : typedCodePage437(character);
  if (code === undefined) return null;
  return [(scan << 8) | code, flags];
}
