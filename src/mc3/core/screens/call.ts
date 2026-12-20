/**
 * Define System ▸ Call Array (seg 1319, spec 03 §3): 12 call arrays CA01 … CA12 of bus numbers. The data has 24
 * slots in each array; slots 1 … 16 show, as in MCOM.
 *
 * Why a separate file: each Define System editor is its own screen. arrays.ts exports it to app.ts.
 */
import { padThree, production, type ScreenContext } from '../ctx';
import { KEY } from '../keys';
import type { Production } from '../model';
import { runPrint } from '../printer';
import { ASCII, clearMessage, editField, message, openWindow } from '../tcxl';
import { codePicker } from './assign';
import { commit, pairLine, valid } from './arrayUtil';
import { FILTER_1A82 } from './indexTable';

/** Runs the Call Array editor until Esc or F10. Why: the operator sets which buses each call key (CAnn) reaches. */
export async function callArray(ctx: ScreenContext) {
  const { runtime: rt } = ctx;
  const p = await production(ctx);
  if (!p) return;
  const call = p.configuration.call.map(arr => arr.map(v => (valid(p, v) ? v : 0)));
  const w = openWindow(rt, 1, 12, 21, 77, 0, 0x30, 0x30);
  w.prints(0, 0, 0x30, 'CAL: CA01 CA02 CA03 CA04 CA05 CA06 CA07 CA08 CA09 CA10 CA11 CA12');
  w.prints(1, 0, 0x30, 'OVL:');
  for (let a = 1; a <= 12; a++) w.prints(1, 5 * a, 0x34, (p.configuration.phantom[3 + a] ?? '').padEnd(4).slice(0, 4));
  w.horizontalLine(2, 0, 65, 0, 0x30);
  for (let c = 9; c <= 59; c += 5) w.verticalLine(0, c, 19, 0, 0x30);
  w.verticalLine(0, 4, 20, 2, 0x30);
  for (let s = 1; s <= 16; s++) w.prints(2 + s, 1, 0x31, padThree(s));
  const cell = (attr: number, a: number, s: number) => {
    const b = call[a - 1][s - 1];
    w.prints(2 + s, 5 * a, attr, b ? p.mnemonic(b) : '    ');
  };
  for (let a = 1; a <= 12; a++) for (let s = 1; s <= 16; s++) cell(0x31, a, s);
  let a = 1;
  let wrow = 3;
  const close = () => { w.close(); clearMessage(rt); };
  const save = () => commit(p, 'call', call.map((arr, i) => {
    // Keep slots 17 … 24 as they are (this screen does not edit them).
    const orig = p.configuration.call[i];
    return arr.map((v, j) => (j < 16 ? v : orig[j] ?? 0));
  }));
  for (;;) {
    message(rt, 1, 'F2..Select  TAB/Shft TAB..Next/Prev  Shft F6..Del  F10..Save/End  ESC..Abort');
    const s = wrow - 2;
    cell(0x1f, a, s);
    const cur = call[a - 1][s - 1];
    const r = await editField(rt, {
      row: w.top + wrow, column: w.left + 5 * a, width: 4, value: cur ? p.mnemonic(cur) : '', upper: true, charOk: ASCII,
      validate: t => !t.trim() || p.findBus(t) > 0,
    }, 0x1f, FILTER_1A82, 0x1f);
    if (r.key === KEY.ESCAPE) { close(); return; }
    if (r.value.trim()) call[a - 1][s - 1] = p.findBus(r.value);
    rt.screen.hideCursor();
    cell(0x31, a, s);
    const arr = call[a - 1];
    switch (r.key) {
      case KEY.TAB: case KEY.SHIFT_TAB:
        a = r.key === KEY.TAB ? (a % 12) + 1 : a === 1 ? 12 : a - 1;
        while (wrow > 3 && !call[a - 1][wrow - 4]) wrow--;
        break;
      case KEY.ENTER: case KEY.DOWN: if (wrow < 18 && arr[s - 1]) wrow++; break;
      case KEY.UP: if (wrow > 3) wrow--; break;
      case KEY.F2: {
        const pick = await codePicker(ctx, p, null);
        if (pick) { arr[s - 1] = pick[1]; cell(0x31, a, s); }
        break;
      }
      case KEY.SHIFT_F6: {
        arr.splice(s - 1, 1);
        arr.splice(23, 0, 0);
        for (let j = 1; j <= 16; j++) cell(0x31, a, j);
        break;
      }
      case KEY.CONTROL_ENTER: case KEY.F10:
        message(rt, 18, 'Saving CALL ARRAY Table - please wait!');
        save();
        await rt.sleep(120);
        if (r.key === KEY.F10) { close(); return; }
        break;
      case KEY.SHIFT_F7: await printCall(ctx, p, call); break;
      default: break;
    }
  }
}

/** Prints the call arrays (Shift F7). Why: the operator keeps a paper copy of the setup. */
async function printCall(ctx: ScreenContext, p: Production, call: number[][]) {
  await runPrint(ctx, 'Call Array Data', 'Printing Call Array Definition Data for current Production!',
    `${ctx.engine.facilityName(p.facility)}-call.txt`, pr => {
      for (let pg = 1; pg <= 4; pg++) {
        let lines = 26;
        pr.header('Call Array Definitions');
        for (let a = 3 * pg - 2; a <= 3 * pg; a++) {
          pr.write('\r\n\n');
          lines += 2;
          pr.write(`        Call Array: CA${String(a).padStart(2, '0')}       Overlay: ${(p.configuration.phantom[3 + a] ?? '').padEnd(4).slice(0, 4)}\r\n\n`);
          pr.write(`${pr.BOLD}        Bus#  Mnemonic  Overlay            Bus#  Mnemonic  Overlay\r\n`);
          pr.write(`        ${pr.UNDERLINE}${' '.repeat(58)}\r\n\n${pr.UNDERLINE_OFF}${pr.BOLD_OFF}`);
          for (let s = 1; s <= 8; s++) { pairLine(pr, p, call[a - 1][s - 1], call[a - 1][s + 7]); lines++; }
        }
        pr.footer(lines);
      }
    });
}

