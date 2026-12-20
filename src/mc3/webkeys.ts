/**
 * Changes browser keyboard events into MCOM (MicroCOM) keys (with the meaning of the PC/AT layout).
 *
 * Why a separate file: web.ts uses it, and test/mc3/core.test.ts tests it without a page.
 */
import type { Key } from './core/keys';

/** Gives the MCOM key name of each browser key name that has one. Why: `keyOf` uses it for the navigation keys. */
const NAMED: Record<string, string> = {
  ArrowUp: 'UP', ArrowDown: 'DOWN', ArrowLeft: 'LEFT', ArrowRight: 'RIGHT', Home: 'HOME', End: 'END',
  PageUp: 'PGUP', PageDown: 'PGDN', Insert: 'INS', Delete: 'DEL', Backspace: 'BKSP', Escape: 'ESC',
};

/**
 * Gives the MCOM key of a browser key event (null = the browser keeps the key). Why: Alternate+1 … Alternate+0 give F1 … F10
 * where the browser keeps the function keys.
 */
export function keyOf(error: KeyboardEvent): Key | null {
  const key = error.key;
  const functionMatch = /^F(\d+)$/.exec(key);
  if (functionMatch) {
    const functionNumber = Number(functionMatch[1]);
    if (functionNumber > 10) return null;
    return error.shiftKey ? `{SF${functionNumber}}` : `{F${functionNumber}}`;
  }
  if (error.altKey && !error.ctrlKey) {
    if (/^Digit\d$/.test(error.code)) {
      const digit = Number(error.code.slice(5));
      return `{F${digit === 0 ? 10 : digit}}`;
    }
    if (/^Key[A-Z]$/.test(error.code)) return `{ALT-${error.code.slice(3)}}`;
    return null;
  }
  if (key === 'Enter') return error.ctrlKey ? '{CENTER}' : '{ENTER}';
  if (key === 'Tab') return error.shiftKey ? '{STAB}' : '{TAB}';
  if (error.ctrlKey && key === 'ArrowLeft') return '{CLEFT}';
  if (error.ctrlKey && key === 'ArrowRight') return '{CRIGHT}';
  if (NAMED[key]) return `{${NAMED[key]}}`;
  if (error.ctrlKey || error.metaKey) {
    if (error.ctrlKey && /^[uyrt]$/i.test(key)) return `{CTRL-${key.toUpperCase()}}`;
    return null;
  }
  if ([...key].length === 1 || /\p{Extended_Pictographic}/u.test(key)) return key;
  return null;
}
