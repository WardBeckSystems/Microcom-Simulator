/**
 * The group editor of Terminal Assignments (2610:000e): four groups of six stations for one terminal.
 *
 * Why a separate file: it is its own screen. assign.ts opens it from the bus list of Terminal Group Edit.
 */
import { pad3, type Ctx } from '../ctx';
import { K, type Key } from '../keys';
import type { Production } from '../model';
import { ASCII, clearMsg, editField, msg, wopen } from '../tcxl';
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
export async function groupEditor(ctx: Ctx, p: Production, bus: number) {
  const { rt } = ctx;
  const N = p.N;
  const g = [...(p.cfg.groups[bus] ?? new Array(24).fill(0))].map(x => (x > 0 && x <= N ? x : 0));
  while (g.length < 24) g.push(0);
  const w = wopen(rt, 5, 16, 21, 62, 5, 0x30, 0x30);
  GROUP_ART.forEach((l, r) => w.prints(r, 0, r < 2 ? 0x1f : r === 2 ? 0x10 : 0x30, l));
  w.prints(0, 10, 0x1c, p.mn(bus));
  w.prints(0, 29, 0x1c, p.ovl(bus));
  w.prints(0, 41, 0x1c, pad3(bus));
  w.prints(1, 11, 0x1c, p.typeName(bus).trim());
  w.prints(1, 32, 0x1c, ctx.eng.fname(p.f));
  for (let i = 0; i < 4; i++) w.prints(6 + 3 * i, 2, 0x34, (p.cfg.phantom[i] ?? '').padEnd(4).slice(0, 4));
  const cell = (gi: number, j: number, cursor: boolean) => {
    const b = g[gi * 6 + j];
    w.prints(5 + 3 * gi, 17 + 5 * j, cursor ? 0x1f : 0x31, b ? p.mn(b) : '....');
    w.prints(6 + 3 * gi, 17 + 5 * j, 0x34, b ? p.ovl(b) : '    ');
  };
  for (let gi = 0; gi < 4; gi++) for (let j = 0; j < 6; j++) cell(gi, j, false);
  let gi = 0;
  let j = 0;
  const filter = (k: Key) => /^\{F([2-9]|10)\}$/.test(k) || k === K.SF6 || k === K.SF7 || k === K.UP || k === K.DOWN
    || k === K.TAB || k === K.STAB || k === K.PGUP || k === K.PGDN || k === K.HOME || k === K.END;
  const save = () => {
    const out: number[] = [];
    for (let i = 0; i < 4; i++) {
      const m = g.slice(i * 6, i * 6 + 6).filter(b => b > 0 && b <= N);
      while (m.length < 6) m.push(0);
      out.push(...m);
    }
    p.cfg.groups[bus] = out;
    p.touch('groups');
  };
  for (;;) {
    msg(rt, 1, '<F2>..Select  <TAB/Shft TAB>..Next/Prev  <F10>..Save/End  <ESC>..Abort');
    cell(gi, j, true);
    const b = g[gi * 6 + j];
    const res = await editField(rt, {
      row: w.top + 5 + 3 * gi, col: w.left + 17 + 5 * j, width: 4, value: b ? p.mn(b) : '', upper: true, charOk: ASCII,
      validate: v => !v.trim() || p.findBus(v) > 0,
    }, 0x1f, filter, 0x31);
    if (res.key === K.ESC) { w.close(); return; }
    if (res.value.trim()) g[gi * 6 + j] = p.findBus(res.value);
    cell(gi, j, false);
    switch (res.key) {
      case K.ENTER: case K.TAB: j = (j + 1) % 6; break;
      case K.STAB: j = (j + 5) % 6; break;
      case K.DOWN: gi = (gi + 1) % 4; break;
      case K.UP: gi = (gi + 3) % 4; break;
      case K.SF6: g[gi * 6 + j] = 0; cell(gi, j, false); j = (j + 1) % 6; break;
      case K.F2: {
        const pick = await codePicker(ctx, p, null);
        if (pick) g[gi * 6 + j] = pick[1];
        break;
      }
      case K.F9: case K.F10: case K.CENTER:
        msg(rt, 14, 'Saving Group Assignment Table - please wait!');
        save();
        await rt.sleep(120);
        clearMsg(rt);
        if (res.key === K.F9) await applyStations(ctx, p, [bus], 'groups');
        if (res.key === K.F10) { w.close(); return; }
        break;
      default: break;
    }
  }
}
