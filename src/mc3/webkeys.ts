/**
 * Changes browser keyboard events into MCOM keys (with the meaning of the PC/AT layout).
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
 * Gives the MCOM key of a browser key event (null = the browser keeps the key). Why: Alt+1 … Alt+0 give F1 … F10
 * where the browser keeps the function keys.
 */
export function keyOf(e: KeyboardEvent): Key | null {
  const k = e.key;
  const f = /^F(\d+)$/.exec(k);
  if (f) {
    const n = Number(f[1]);
    if (n > 10) return null;
    return e.shiftKey ? `{SF${n}}` : `{F${n}}`;
  }
  if (e.altKey && !e.ctrlKey) {
    if (/^Digit\d$/.test(e.code)) {
      const d = Number(e.code.slice(5));
      return `{F${d === 0 ? 10 : d}}`;
    }
    if (/^Key[A-Z]$/.test(e.code)) return `{ALT-${e.code.slice(3)}}`;
    return null;
  }
  if (k === 'Enter') return e.ctrlKey ? '{CENTER}' : '{ENTER}';
  if (k === 'Tab') return e.shiftKey ? '{STAB}' : '{TAB}';
  if (e.ctrlKey && k === 'ArrowLeft') return '{CLEFT}';
  if (e.ctrlKey && k === 'ArrowRight') return '{CRIGHT}';
  if (NAMED[k]) return `{${NAMED[k]}}`;
  if (e.ctrlKey || e.metaKey) {
    if (e.ctrlKey && /^[uyrt]$/i.test(k)) return `{CTRL-${k.toUpperCase()}}`;
    return null;
  }
  if ([...k].length === 1 || /\p{Extended_Pictographic}/u.test(k)) return k;
  return null;
}
