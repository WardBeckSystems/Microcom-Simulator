/**
 * Define System ▸ Keypad Prefix Codes (165c:000c, specification 02 §3.3 and §4.2).
 *
 * Why a separate file: each Define System editor is its own screen. app.ts opens it.
 */
import { loadProduction, type ScreenContext } from '../ctx';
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
 * Gives the position (row, column) in the window of keypad code i (0 … 8: first code of key i+1; 9 … 17: second code of
 * key i−8). Why: the editor and the tests use it.
 */
export function keypadPosition(index: number): [number, number] {
  const keyInRow = index % 9;
  return [4 * Math.floor(keyInRow / 3) + (index >= 9 ? 2 : 0), 1 + 7 * (keyInRow % 3)];
}

/** Runs the Keypad Prefix Codes editor until Escape or F10. Why: the operator sets the code of each keypad key. */
export async function keypadPrefix(context: ScreenContext) {
  const { runtime } = context;
  const production = await loadProduction(context);
  if (!production) return;
  let codes = production.configuration.keypad.map(code => (code ?? '').padEnd(4).slice(0, 4));
  const window = openWindow(runtime, 4, 6, 20, 34, 1, 0x30, 0x30);
  ART.forEach(([artText, artAttribute], artRow) => { if (artText) window.prints(artRow, 0, artAttribute, artText); });
  for (const lineRow of [3, 7, 11]) window.horizontalLine(lineRow, 0, 28, 1, 0x30);
  for (const lineColumn of [6, 13, 20]) window.verticalLine(0, lineColumn, 16, 1, 0x30);
  const paint = () => codes.forEach((code, index) => {
    const [keyRow, keyColumn] = keypadPosition(index);
    window.prints(keyRow, keyColumn, index < 9 ? 0x34 : 0x31, code);
  });
  for (;;) {
    paint();
    clearMessage(runtime);
    message(runtime, 16, 'ENTER..Edit Keypad   F10..Save/End   ESC..Abort');
    runtime.screen.hideCursor();
    const key = await runtime.getKey();
    if (key === KEY.ENTER) {
      message(runtime, 10, 'Editing Keypad Mnemonics!  Press <F10> to save, <ESC> to abort.');
      const fields = codes.map((code, index) => {
        const [keyRow, keyColumn] = keypadPosition(index);
        return { row: window.top + keyRow, column: window.left + keyColumn, width: 4, value: code, upper: true, charOk: ASCII };
      });
      const result = await form(runtime, fields, 0x3f, 0x30, innerKey => innerKey === KEY.PAGE_UP || innerKey === KEY.PAGE_DOWN);
      if (result.key !== KEY.ESCAPE) codes = result.values.map(typed => typed.padEnd(4).slice(0, 4));
    } else if (key === KEY.F10) {
      production.configuration.keypad = [...codes];
      production.touch('keypad');
      clearMessage(runtime);
      window.close();
      return;
    } else if (key === KEY.ESCAPE) {
      window.close();
      return;
    } else if (key === KEY.SHIFT_F7) {
      await runPrint(context, 'Keypad Definition Data', 'Printing Keypad Definition Data of current Production!',
        `${context.engine.facilityName(production.facility)}-keypad.txt`, pr => {
          pr.header('Keypad Definition Data');
          pr.write(`${pr.BOLD}\n                    Key  Primary  Secondary\n\r                    ${pr.UNDERLINE}${' '.repeat(24)}\n\r${pr.UNDERLINE_OFF}${pr.BOLD_OFF}\n`);
          for (let index = 1; index <= 9; index++) pr.write(`                     ${index}     ${codes[index - 1]}     ${codes[index + 8]}\n\r`);
          pr.footer(14);
        });
    }
  }
}
