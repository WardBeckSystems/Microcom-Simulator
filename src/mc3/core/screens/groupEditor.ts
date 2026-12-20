/**
 * The group editor of Terminal Assignments (2610:000e): four groups of six stations for one terminal.
 *
 * Why a separate file: it is its own screen. assign.ts opens it from the bus list of Terminal Group Edit.
 */
import { padThree, type ScreenContext } from '../ctx';
import { KEY, type Key } from '../keys';
import type { Production } from '../model';
import { ASCII, clearMessage, editField, message, openWindow } from '../tcxl';
import { codePicker } from './pickers';
import { applyStations } from './transfer';

// ---------------------------------------------------------------------------------------------
// The group editor (2610:000e).

/** The picture of the group editor window. Why: the editor writes the codes into its cells. */
const GROUP_ART = [
  ' Station:           Overlay:       Bus#:       ',
  ' Terminal:          Definition:                ',
  '▄'.repeat(47),
  '█    GROUPS     ║ 1    2    3    4    5    6  █',
  '█═════╤═════════╬════╤════╤════╤════╤════╤════█',
  '█ GRP1│ CODES   ║....│....│....│....│....│....█',
  '█     │ OVERLAY ║    │    │    │    │    │    █',
  '█─────┼─────────╫────┼────┼────┼────┼────┼────█',
  '█ GRP2│ CODES   ║....│....│....│....│....│....█',
  '█     │ OVERLAY ║    │    │    │    │    │    █',
  '█─────┼─────────╫────┼────┼────┼────┼────┼────█',
  '█ GRP3│ CODES   ║....│....│....│....│....│....█',
  '█     │ OVERLAY ║    │    │    │    │    │    █',
  '█─────┼─────────╫────┼────┼────┼────┼────┼────█',
  '█ GRP4│ CODES   ║....│....│....│....│....│....█',
  '█     │ OVERLAY ║    │    │    │    │    │    █',
  '▀'.repeat(47),
];

/**
 * Runs the group editor of one station until Esc or F10. Why: the operator sets the stations of GRP1 … GRP4. F9
 * sends, F10 saves.
 */
export async function groupEditor(ctx: ScreenContext, p: Production, bus: number) {
  const { runtime: rt } = ctx;
  const N = p.busCount;
  const g = [...(p.configuration.groups[bus] ?? new Array(24).fill(0))].map(x => (x > 0 && x <= N ? x : 0));
  while (g.length < 24) g.push(0);
  const w = openWindow(rt, 5, 16, 21, 62, 5, 0x30, 0x30);
  GROUP_ART.forEach((l, r) => w.prints(r, 0, r < 2 ? 0x1f : r === 2 ? 0x10 : 0x30, l));
  w.prints(0, 10, 0x1c, p.mnemonic(bus));
  w.prints(0, 29, 0x1c, p.overlay(bus));
  w.prints(0, 41, 0x1c, padThree(bus));
  w.prints(1, 11, 0x1c, p.typeName(bus).trim());
  w.prints(1, 32, 0x1c, ctx.engine.facilityName(p.facility));
  for (let i = 0; i < 4; i++) w.prints(6 + 3 * i, 2, 0x34, (p.configuration.phantom[i] ?? '').padEnd(4).slice(0, 4));
  const cell = (gi: number, j: number, cursor: boolean) => {
    const b = g[gi * 6 + j];
    w.prints(5 + 3 * gi, 17 + 5 * j, cursor ? 0x1f : 0x31, b ? p.mnemonic(b) : '....');
    w.prints(6 + 3 * gi, 17 + 5 * j, 0x34, b ? p.overlay(b) : '    ');
  };
  for (let gi = 0; gi < 4; gi++) for (let j = 0; j < 6; j++) cell(gi, j, false);
  let gi = 0;
  let j = 0;
  const filter = (k: Key) => /^\{F([2-9]|10)\}$/.test(k) || k === KEY.SHIFT_F6 || k === KEY.SHIFT_F7 || k === KEY.UP || k === KEY.DOWN
    || k === KEY.TAB || k === KEY.SHIFT_TAB || k === KEY.PAGE_UP || k === KEY.PAGE_DOWN || k === KEY.HOME || k === KEY.END;
  const save = () => {
    const out: number[] = [];
    for (let i = 0; i < 4; i++) {
      const m = g.slice(i * 6, i * 6 + 6).filter(b => b > 0 && b <= N);
      while (m.length < 6) m.push(0);
      out.push(...m);
    }
    p.configuration.groups[bus] = out;
    p.touch('groups');
  };
  for (;;) {
    message(rt, 1, '<F2>..Select  <TAB/Shft TAB>..Next/Prev  <F10>..Save/End  <ESC>..Abort');
    cell(gi, j, true);
    const b = g[gi * 6 + j];
    const res = await editField(rt, {
      row: w.top + 5 + 3 * gi, column: w.left + 17 + 5 * j, width: 4, value: b ? p.mnemonic(b) : '', upper: true, charOk: ASCII,
      validate: v => !v.trim() || p.findBus(v) > 0,
    }, 0x1f, filter, 0x31);
    if (res.key === KEY.ESCAPE) { w.close(); return; }
    if (res.value.trim()) g[gi * 6 + j] = p.findBus(res.value);
    cell(gi, j, false);
    switch (res.key) {
      case KEY.ENTER: case KEY.TAB: j = (j + 1) % 6; break;
      case KEY.SHIFT_TAB: j = (j + 5) % 6; break;
      case KEY.DOWN: gi = (gi + 1) % 4; break;
      case KEY.UP: gi = (gi + 3) % 4; break;
      case KEY.SHIFT_F6: g[gi * 6 + j] = 0; cell(gi, j, false); j = (j + 1) % 6; break;
      case KEY.F2: {
        const pick = await codePicker(ctx, p, null);
        if (pick) g[gi * 6 + j] = pick[1];
        break;
      }
      case KEY.F9: case KEY.F10: case KEY.CONTROL_ENTER:
        message(rt, 14, 'Saving Group Assignment Table - please wait!');
        save();
        await rt.sleep(120);
        clearMessage(rt);
        if (res.key === KEY.F9) await applyStations(ctx, p, [bus], 'groups');
        if (res.key === KEY.F10) { w.close(); return; }
        break;
      default: break;
    }
  }
}
