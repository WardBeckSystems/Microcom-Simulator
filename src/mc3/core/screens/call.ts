/**
 * Define System ▸ Call Array (segment 1319, specification 03 §3): 12 call arrays CA01 … CA12 of bus numbers. The data has 24
 * slots in each array; slots 1 … 16 show, as in MCOM (MicroCOM).
 *
 * Why a separate file: each Define System editor is its own screen. arrays.ts exports it to app.ts.
 */
import { padThree, loadProduction, type ScreenContext } from '../ctx';
import { KEY } from '../keys';
import type { Production } from '../model';
import { runPrint } from '../printer';
import { ASCII, clearMessage, editField, message, openWindow } from '../tcxl';
import { codePicker } from './assign';
import { commit, pairLine, valid } from './arrayUtil';
import { FILTER_1A82 } from './indexTable';

/** Runs the Call Array editor until Escape or F10. Why: the operator sets which buses each call key (CAnn) reaches. */
export async function callArray(context: ScreenContext) {
  const { runtime } = context;
  const production = await loadProduction(context);
  if (!production) return;
  const call = production.configuration.call.map(callRow => callRow.map(member => (valid(production, member) ? member : 0)));
  const window = openWindow(runtime, 1, 12, 21, 77, 0, 0x30, 0x30);
  window.prints(0, 0, 0x30, 'CAL: CA01 CA02 CA03 CA04 CA05 CA06 CA07 CA08 CA09 CA10 CA11 CA12');
  window.prints(1, 0, 0x30, 'OVL:');
  for (let callArray = 1; callArray <= 12; callArray++) window.prints(1, 5 * callArray, 0x34, (production.configuration.phantom[3 + callArray] ?? '').padEnd(4).slice(0, 4));
  window.horizontalLine(2, 0, 65, 0, 0x30);
  for (let column = 9; column <= 59; column += 5) window.verticalLine(0, column, 19, 0, 0x30);
  window.verticalLine(0, 4, 20, 2, 0x30);
  for (let slot = 1; slot <= 16; slot++) window.prints(2 + slot, 1, 0x31, padThree(slot));
  const cell = (attribute: number, callArray: number, slot: number) => {
    const member = call[callArray - 1][slot - 1];
    window.prints(2 + slot, 5 * callArray, attribute, member ? production.mnemonic(member) : '    ');
  };
  for (let callArray = 1; callArray <= 12; callArray++) for (let slot = 1; slot <= 16; slot++) cell(0x31, callArray, slot);
  let callArray = 1;
  let windowRow = 3;
  const close = () => { window.close(); clearMessage(runtime); };
  const save = () => commit(production, 'call', call.map((callRow, index) => {
    // Keep slots 17 … 24 as they are (this screen does not edit them).
    const original = production.configuration.call[index];
    return callRow.map((member, slotIndex) => (slotIndex < 16 ? member : original[slotIndex] ?? 0));
  }));
  for (;;) {
    message(runtime, 1, 'F2..Select  TAB/Shft TAB..Next/Prev  Shft F6..Del  F10..Save/End  ESC..Abort');
    const slot = windowRow - 2;
    cell(0x1f, callArray, slot);
    const current = call[callArray - 1][slot - 1];
    const result = await editField(runtime, {
      row: window.top + windowRow, column: window.left + 5 * callArray, width: 4, value: current ? production.mnemonic(current) : '', upper: true, charOk: ASCII,
      validate: typed => !typed.trim() || production.findBus(typed) > 0,
    }, 0x1f, FILTER_1A82, 0x1f);
    if (result.key === KEY.ESCAPE) { close(); return; }
    if (result.value.trim()) call[callArray - 1][slot - 1] = production.findBus(result.value);
    runtime.screen.hideCursor();
    cell(0x31, callArray, slot);
    const callRow = call[callArray - 1];
    switch (result.key) {
      case KEY.TAB: case KEY.SHIFT_TAB:
        callArray = result.key === KEY.TAB ? (callArray % 12) + 1 : callArray === 1 ? 12 : callArray - 1;
        while (windowRow > 3 && !call[callArray - 1][windowRow - 4]) windowRow--;
        break;
      case KEY.ENTER: case KEY.DOWN: if (windowRow < 18 && callRow[slot - 1]) windowRow++; break;
      case KEY.UP: if (windowRow > 3) windowRow--; break;
      case KEY.F2: {
        const pick = await codePicker(context, production, null);
        if (pick) { callRow[slot - 1] = pick[1]; cell(0x31, callArray, slot); }
        break;
      }
      case KEY.SHIFT_F6: {
        callRow.splice(slot - 1, 1);
        callRow.splice(23, 0, 0);
        for (let slot = 1; slot <= 16; slot++) cell(0x31, callArray, slot);
        break;
      }
      case KEY.CONTROL_ENTER: case KEY.F10:
        message(runtime, 18, 'Saving CALL ARRAY Table - please wait!');
        save();
        await runtime.sleep(120);
        if (result.key === KEY.F10) { close(); return; }
        break;
      case KEY.SHIFT_F7: await printCall(context, production, call); break;
      default: break;
    }
  }
}

/** Prints the call arrays (Shift F7). Why: the operator keeps a paper copy of the setup. */
async function printCall(context: ScreenContext, production: Production, call: number[][]) {
  await runPrint(context, 'Call Array Data', 'Printing Call Array Definition Data for current Production!',
    `${context.engine.facilityName(production.facility)}-call.txt`, pr => {
      for (let printedPage = 1; printedPage <= 4; printedPage++) {
        let lines = 26;
        pr.header('Call Array Definitions');
        for (let callArray = 3 * printedPage - 2; callArray <= 3 * printedPage; callArray++) {
          pr.write('\r\n\n');
          lines += 2;
          pr.write(`        Call Array: CA${String(callArray).padStart(2, '0')}       Overlay: ${(production.configuration.phantom[3 + callArray] ?? '').padEnd(4).slice(0, 4)}\r\n\n`);
          pr.write(`${pr.BOLD}        Bus#  Mnemonic  Overlay            Bus#  Mnemonic  Overlay\r\n`);
          pr.write(`        ${pr.UNDERLINE}${' '.repeat(58)}\r\n\n${pr.UNDERLINE_OFF}${pr.BOLD_OFF}`);
          for (let slot = 1; slot <= 8; slot++) { pairLine(pr, production, call[callArray - 1][slot - 1], call[callArray - 1][slot + 7]); lines++; }
        }
        pr.footer(lines);
      }
    });
}

