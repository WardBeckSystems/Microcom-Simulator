/**
 * Define System ▸ Overlay Definition (16b8:0002, spec 02 §3.4–3.7). MicroCOM III keeps one overlay for each
 * production (the engine's `overlay` and `phantom` fields), so "Select" only tells that.
 *
 * Why a separate file: each Define System editor is its own screen. app.ts opens it.
 */
import { padThree, production, type ScreenContext } from '../ctx';
import { KEY } from '../keys';
import type { Production } from '../model';
import { ASCII, clearMessage, editField, messageBox, message, verticalMenu, openWindow } from '../tcxl';
import { FILTER_1A82 } from './indexTable';

/**
 * Shows the Overlay Definition menu and runs the editor of the picked item. Why: the operator sets the overlay codes
 * of buses and phantoms.
 */
export async function overlayDefinition(ctx: ScreenContext) {
  const p = await production(ctx);
  if (!p) return;
  const ph = (first: number, count: number, si: number, labels: string[]) => () => phantomEditor(ctx, p, first, count, si, labels);
  const lab = (pre: string, n: number, d: number) => Array.from({ length: n }, (_, i) => pre + String(i + 1).padStart(d, '0'));
  await verticalMenu(ctx.runtime, 5, 13, 13, 26, 0x2f, 0x24, 0x1f, [
    { text: 'Select      ', hot: 0, run: async () => messageBox(ctx.runtime, ['Overlay Definition', '',
      `MicroCOM III keeps one overlay per Production.`, `Active overlay: ${ctx.engine.facilityName(p.facility)}`, '', 'Press any key to continue.'], 0x2f, 0x24) },
    { text: 'Matrix      ', hot: 0, run: () => matrixOverlay(ctx, p) },
    { text: 'Group       ', hot: 0, run: ph(0, 3, 10, lab('GRP', 4, 1)) },
    { text: 'Call Array  ', hot: 5, run: ph(4, 11, 18, lab('CA', 12, 2)) },
    { text: 'Camera Array', hot: 0, run: ph(16, 7, 14, lab('CMA', 8, 1)) },
    { text: 'ConFerence  ', hot: 3, run: ph(24, 7, 14, lab('CNF', 8, 1)) },
    { text: 'Event       ', hot: 0, run: ph(32, 23, 18, lab('EV', 24, 2)) },
  ]);
}

/** Runs the editor of the overlay code of each bus (16b8:0ffa). Why: the Matrix Index Overlay item. */
async function matrixOverlay(ctx: ScreenContext, p: Production) {
  const { runtime: rt } = ctx;
  const N = p.busCount;
  const ovl = ['', ...Array.from({ length: N }, (_, i) => p.overlay(i + 1))];
  const w = openWindow(rt, 3, 24, 20, 42, 0, 0x30, 0x30);
  w.prints(0, 0, 0x30, 'Bus# Code Overlay');
  w.horizontalLine(1, 0, 17, 0, 0x30);
  w.horizontalLine(14, 0, 17, 0, 0x30);
  w.verticalLine(0, 4, 14, 0, 0x30);
  w.verticalLine(0, 9, 14, 0, 0x30);
  w.prints(15, 0, 0x30, 'Active:');
  w.prints(15, 8, 0x34, ctx.engine.facilityName(p.facility));
  const line = (attr: number, row: number, b: number) => {
    if (b < 1 || b > N) return;
    w.prints(row, 0, attr, padThree(b));
    w.prints(row, 5, attr, p.mnemonic(b));
    w.prints(row, 11, attr, ovl[b]);
  };
  let top = 1;
  let row = 2;
  const paint = () => { for (let i = 0; i < 12; i++) line(0x31, 2 + i, top + i); };
  paint();
  for (;;) {
    message(rt, 14, 'Editing Overlay Codes,     F10..Save/End   ESC..Abort ');
    const b = top + row - 2;
    line(0x1f, row, b);
    const r = await editField(rt, { row: w.top + row, column: w.left + 11, width: 4, value: ovl[b], upper: true, charOk: ASCII },
      0x1f, FILTER_1A82, 0x1f);
    if (r.key === KEY.ESCAPE) { w.close(); return; }
    ovl[b] = r.value.padEnd(4);
    line(0x31, row, b);
    switch (r.key) {
      case KEY.ENTER: case KEY.DOWN: if (b < N) { if (row < 13) row++; else { top++; paint(); } } break;
      case KEY.UP: if (b > 1) { if (row > 2) row--; else { top--; paint(); } } break;
      case KEY.HOME: top = 1; row = 2; paint(); break;
      case KEY.END: top = Math.max(1, N - 11); row = 2 + N - top; paint(); break;
      case KEY.PAGE_UP: top = b < 25 ? 1 : Math.max(1, b - (row - 2) - 12); row = 2; paint(); break;
      case KEY.PAGE_DOWN: { const t = b - (row - 2); top = N < t + 24 ? Math.max(1, N - 11) : t + 12; row = 2; paint(); break; }
      case KEY.F10: case KEY.CONTROL_ENTER:
        message(rt, 24, 'Saving Overlay Table, please wait!');
        for (let i = 1; i <= N; i++) {
          if (ovl[i] === p.overlay(i)) continue;
          if (ovl[i].trim()) p.configuration.overlay[i] = ovl[i]; else delete p.configuration.overlay[i];
        }
        p.touch('overlay');
        await rt.sleep(120);
        clearMessage(rt);
        w.close();
        return;
      default: break;
    }
  }
}

/** Runs the editor of the phantom overlay codes of one family (16b8:1582). Why: the phantom items of the menu. */
async function phantomEditor(ctx: ScreenContext, p: Production, first: number, count: number, si: number, labels: string[]) {
  const { runtime: rt } = ctx;
  const codes = p.configuration.phantom.map(c => (c ?? '').padEnd(4).slice(0, 4));
  const w = openWindow(rt, 3, 25, si + 3, 38, 0, 0x30, 0x30);
  const vis = si - 6;
  w.prints(0, 0, 0x30, 'Code Overlay');
  w.horizontalLine(1, 0, 12, 0, 0x30);
  w.horizontalLine(si - 4, 0, 12, 0, 0x30);
  w.verticalLine(0, 4, si - 3, 0, 0x30);
  w.prints(si - 3, 2, 0x30, 'Active:');
  w.prints(si - 2, 2, 0x34, ctx.engine.facilityName(p.facility));
  let top = first;
  let idx = first;
  const line = (attr: number, i: number) => {
    const r = 2 + i - top;
    if (r < 2 || r >= 2 + vis) return;
    w.prints(r, 0, attr, labels[i - first]);
    w.prints(r, 6, attr, codes[i]);
  };
  const paint = () => { for (let i = 0; i < vis; i++) { w.clearRow(2 + i); w.verticalLine(2 + i, 4, 1, 0, 0x30); if (top + i <= first + count) line(0x31, top + i); } };
  paint();
  for (;;) {
    message(rt, 12, 'Editing Phantom Overlay Codes,   F10..Save/End   ESC..Abort');
    line(0x1f, idx);
    const r = await editField(rt, { row: w.top + 2 + idx - top, column: w.left + 6, width: 4, value: codes[idx], upper: true, charOk: ASCII },
      0x1f, FILTER_1A82, 0x1f);
    if (r.key === KEY.ESCAPE) { w.close(); return; }
    codes[idx] = r.value.padEnd(4);
    line(0x31, idx);
    switch (r.key) {
      case KEY.ENTER: case KEY.DOWN:
        if (idx < first + count) { idx++; if (idx >= top + vis) { top++; paint(); } }
        break;
      case KEY.UP:
        if (idx > first) { idx--; if (idx < top) { top--; paint(); } }
        break;
      case KEY.PAGE_UP: if (count > 12) { top = first; idx = first; paint(); } break;
      case KEY.PAGE_DOWN: if (count > 12) { top = first + 12; idx = first + 12; paint(); } break;
      case KEY.F10: case KEY.CONTROL_ENTER:
        message(rt, 24, 'Saving Overlay Table, please wait!', 0x47);
        p.configuration.phantom = p.configuration.phantom.map((c, i) => (i >= first && i <= first + count && codes[i].trimEnd() !== (c ?? '').trimEnd() ? codes[i] : c));
        p.touch('phantom');
        await rt.sleep(120);
        clearMessage(rt);
        w.close();
        return;
      default: break;
    }
  }
}
