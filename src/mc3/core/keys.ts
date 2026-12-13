/**
 * The abstract key events of both front ends.
 *
 * A key is one printable character (a grapheme, for example "a", "{", "🎤") or a named key in braces. The names are
 * the same as the headless --keys option of mcom-tui: {F1}..{F10} {SF1}..{SF10} {ENTER} {ESC} {TAB} {STAB} {UP}
 * {DOWN} {LEFT} {RIGHT} {HOME} {END} {PGUP} {PGDN} {INS} {DEL} {BKSP} {CENTER} (Ctrl-Enter) {CLEFT} {CRIGHT} {ALT-x}
 * {CTRL-x}.
 *
 * Why a separate file: the core, the browser front end (webkeys.ts), the terminal front end (ansi.ts) and the
 * emulator use the same keys.
 */

/** One key: a grapheme or a named key in braces. Why: a string is easy to log and to script. */
export type Key = string;

/** The named keys that the core uses. Why: the screens compare keys with these names, not with literal strings. */
export const K = {
  F1: '{F1}', F2: '{F2}', F3: '{F3}', F4: '{F4}', F5: '{F5}', F6: '{F6}', F7: '{F7}', F8: '{F8}',
  F9: '{F9}', F10: '{F10}', SF6: '{SF6}', SF7: '{SF7}',
  ENTER: '{ENTER}', ESC: '{ESC}', TAB: '{TAB}', STAB: '{STAB}', UP: '{UP}', DOWN: '{DOWN}',
  LEFT: '{LEFT}', RIGHT: '{RIGHT}', HOME: '{HOME}', END: '{END}', PGUP: '{PGUP}', PGDN: '{PGDN}',
  INS: '{INS}', DEL: '{DEL}', BKSP: '{BKSP}', CENTER: '{CENTER}', CLEFT: '{CLEFT}', CRIGHT: '{CRIGHT}',
  ALT_P: '{ALT-P}', ALT_V: '{ALT-V}',
} as const;

/** Tells if a key is a printable character (not a named key). Why: the input fields accept only characters. */
export function isChar(k: Key): boolean {
  return !(k.length > 2 && k[0] === '{' && k[k.length - 1] === '}');
}

/** Gives the number 1 … 10 of {F1} … {F10}, else 0. Why: the menus act on function keys by number. */
export function fnum(k: Key): number {
  const m = /^\{F(\d+)\}$/.exec(k);
  return m ? Number(m[1]) : 0;
}

/**
 * Splits a key script such as "abc{ENTER}{WAIT 0.5}x" into keys. {WAIT s} stays one key. Why: the tests and the
 * headless mode type scripts.
 */
export function parseKeys(script: string): Key[] {
  const out: Key[] = [];
  const re = /\{[A-Z0-9-]+(?: [0-9.]+)?\}|\{SPACE\}|[\s\S]/gu;
  for (const m of script.matchAll(re)) {
    const t = m[0];
    out.push(t === '{SPACE}' ? ' ' : t);
  }
  return out;
}
