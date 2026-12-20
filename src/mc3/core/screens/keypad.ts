/**
 * Define System ▸ Keypad Prefix Codes (165c:000c, spec 02 §3.3 and §4.2).
 *
 * Why a separate file: each Define System editor is its own screen. app.ts opens it.
 */
import { production, type ScreenContext } from '../ctx';
import { KEY } from '../keys';
import { runPrint } from '../printer';
import { ASCII, clearMessage, form, message, openWindow } from '../tcxl';

/** The picture of the keypad and its attributes. Why: the editor writes the codes into it. */
const ART: [string, number][] = [
  [' ....   ....   ....   SAVE', 0x34], ['  1      2      3      A', 0x30], [' ....   ....   ....   PAGE', 0x31], ['', 0],
  [' ....   ....   ....   GRP.', 0x34], ['  4      5      6      B', 0x30], [' ....   ....   ....   CA..', 0x31], ['', 0],
  [' ....   ....   ....   CMA.', 0x34], ['  7      8      9      C', 0x30], [' ....   ....   ....   IS..', 0x31], ['', 0],
  ['         #            CNF.', 0x34], [' CLR     0      P      D', 0x30], ['                      EV..', 0x31],
];

/**
 * Gives the position (row, col) in the window of keypad code i (0 … 8: first code of key i+1; 9 … 17: second code of
 * key i−8). Why: the editor and the tests use it.
 */
export function keypadPos(i: number): [number, number] {
  const j = i % 9;
  return [4 * Math.floor(j / 3) + (i >= 9 ? 2 : 0), 1 + 7 * (j % 3)];
}

/** Runs the Keypad Prefix Codes editor until Esc or F10. Why: the operator sets the code of each keypad key. */
export async function keypadPrefix(ctx: ScreenContext) {
  const { runtime: rt } = ctx;
  const p = await production(ctx);
  if (!p) return;
  let codes = p.configuration.keypad.map(c => (c ?? '').padEnd(4).slice(0, 4));
  const w = openWindow(rt, 4, 6, 20, 34, 1, 0x30, 0x30);
  ART.forEach(([t, a], r) => { if (t) w.prints(r, 0, a, t); });
  for (const r of [3, 7, 11]) w.horizontalLine(r, 0, 28, 1, 0x30);
  for (const c of [6, 13, 20]) w.verticalLine(0, c, 16, 1, 0x30);
  const paint = () => codes.forEach((c, i) => {
    const [r, col] = keypadPos(i);
    w.prints(r, col, i < 9 ? 0x34 : 0x31, c);
  });
  for (;;) {
    paint();
    clearMessage(rt);
    message(rt, 16, 'ENTER..Edit Keypad   F10..Save/End   ESC..Abort');
    rt.screen.hideCursor();
    const k = await rt.getKey();
    if (k === KEY.ENTER) {
      message(rt, 10, 'Editing Keypad Mnemonics!  Press <F10> to save, <ESC> to abort.');
      const fields = codes.map((c, i) => {
        const [r, col] = keypadPos(i);
        return { row: w.top + r, column: w.left + col, width: 4, value: c, upper: true, charOk: ASCII };
      });
      const res = await form(rt, fields, 0x3f, 0x30, kk => kk === KEY.PAGE_UP || kk === KEY.PAGE_DOWN);
      if (res.key !== KEY.ESCAPE) codes = res.values.map(v => v.padEnd(4).slice(0, 4));
    } else if (k === KEY.F10) {
      p.configuration.keypad = [...codes];
      p.touch('keypad');
      clearMessage(rt);
      w.close();
      return;
    } else if (k === KEY.ESCAPE) {
      w.close();
      return;
    } else if (k === KEY.SHIFT_F7) {
      await runPrint(ctx, 'Keypad Definition Data', 'Printing Keypad Definition Data of current Production!',
        `${ctx.engine.facilityName(p.facility)}-keypad.txt`, pr => {
          pr.header('Keypad Definition Data');
          pr.write(`${pr.BOLD}\n                    Key  Primary  Secondary\n\r                    ${pr.UNDERLINE}${' '.repeat(24)}\n\r${pr.UNDERLINE_OFF}${pr.BOLD_OFF}\n`);
          for (let i = 1; i <= 9; i++) pr.write(`                     ${i}     ${codes[i - 1]}     ${codes[i + 8]}\n\r`);
          pr.footer(14);
        });
    }
  }
}
