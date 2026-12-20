/**
 * Define System ▸ Overlay Definition (16b8:0002, specification 02 §3.4–3.7). MicroCOM III keeps one overlay for each
 * production (the engine's `overlay` and `phantom` fields), so "Select" only tells that.
 *
 * Why a separate file: each Define System editor is its own screen. app.ts opens it.
 */
import { padThree, loadProduction, type ScreenContext } from '../ctx';
import { KEY } from '../keys';
import type { Production } from '../model';
import { ASCII, clearMessage, editField, messageBox, message, verticalMenu, openWindow } from '../tcxl';
import { FILTER_1A82 } from './indexTable';

/**
 * Shows the Overlay Definition menu and runs the editor of the picked item. Why: the operator sets the overlay codes
 * of buses and phantoms.
 */
export async function overlayDefinition(context: ScreenContext) {
  const production = await loadProduction(context);
  if (!production) return;
  const ph = (first: number, count: number, si: number, labels: string[]) => () => phantomEditor(context, production, first, count, si, labels);
  const lab = (prefix: string, count: number, digits: number) => Array.from({ length: count }, (_, index) => prefix + String(index + 1).padStart(digits, '0'));
  await verticalMenu(context.runtime, 5, 13, 13, 26, 0x2f, 0x24, 0x1f, [
    { text: 'Select      ', hot: 0, run: async () => messageBox(context.runtime, ['Overlay Definition', '',
      `MicroCOM III keeps one overlay per Production.`, `Active overlay: ${context.engine.facilityName(production.facility)}`, '', 'Press any key to continue.'], 0x2f, 0x24) },
    { text: 'Matrix      ', hot: 0, run: () => matrixOverlay(context, production) },
    { text: 'Group       ', hot: 0, run: ph(0, 3, 10, lab('GRP', 4, 1)) },
    { text: 'Call Array  ', hot: 5, run: ph(4, 11, 18, lab('CA', 12, 2)) },
    { text: 'Camera Array', hot: 0, run: ph(16, 7, 14, lab('CMA', 8, 1)) },
    { text: 'ConFerence  ', hot: 3, run: ph(24, 7, 14, lab('CNF', 8, 1)) },
    { text: 'Event       ', hot: 0, run: ph(32, 23, 18, lab('EV', 24, 2)) },
  ]);
}

/** Runs the editor of the overlay code of each bus (16b8:0ffa). Why: the Matrix Index Overlay item. */
async function matrixOverlay(context: ScreenContext, production: Production) {
  const { runtime } = context;
  const busCount = production.busCount;
  const overlay = ['', ...Array.from({ length: busCount }, (_, index) => production.overlay(index + 1))];
  const window = openWindow(runtime, 3, 24, 20, 42, 0, 0x30, 0x30);
  window.prints(0, 0, 0x30, 'Bus# Code Overlay');
  window.horizontalLine(1, 0, 17, 0, 0x30);
  window.horizontalLine(14, 0, 17, 0, 0x30);
  window.verticalLine(0, 4, 14, 0, 0x30);
  window.verticalLine(0, 9, 14, 0, 0x30);
  window.prints(15, 0, 0x30, 'Active:');
  window.prints(15, 8, 0x34, context.engine.facilityName(production.facility));
  const line = (attribute: number, row: number, lineBus: number) => {
    if (lineBus < 1 || lineBus > busCount) return;
    window.prints(row, 0, attribute, padThree(lineBus));
    window.prints(row, 5, attribute, production.mnemonic(lineBus));
    window.prints(row, 11, attribute, overlay[lineBus]);
  };
  let top = 1;
  let row = 2;
  const paint = () => { for (let index = 0; index < 12; index++) line(0x31, 2 + index, top + index); };
  paint();
  for (;;) {
    message(runtime, 14, 'Editing Overlay Codes,     F10..Save/End   ESC..Abort ');
    const rowBus = top + row - 2;
    line(0x1f, row, rowBus);
    const result = await editField(runtime, { row: window.top + row, column: window.left + 11, width: 4, value: overlay[rowBus], upper: true, charOk: ASCII },
      0x1f, FILTER_1A82, 0x1f);
    if (result.key === KEY.ESCAPE) { window.close(); return; }
    overlay[rowBus] = result.value.padEnd(4);
    line(0x31, row, rowBus);
    switch (result.key) {
      case KEY.ENTER: case KEY.DOWN: if (rowBus < busCount) { if (row < 13) row++; else { top++; paint(); } } break;
      case KEY.UP: if (rowBus > 1) { if (row > 2) row--; else { top--; paint(); } } break;
      case KEY.HOME: top = 1; row = 2; paint(); break;
      case KEY.END: top = Math.max(1, busCount - 11); row = 2 + busCount - top; paint(); break;
      case KEY.PAGE_UP: top = rowBus < 25 ? 1 : Math.max(1, rowBus - (row - 2) - 12); row = 2; paint(); break;
      case KEY.PAGE_DOWN: { const topBus = rowBus - (row - 2); top = busCount < topBus + 24 ? Math.max(1, busCount - 11) : topBus + 12; row = 2; paint(); break; }
      case KEY.F10: case KEY.CONTROL_ENTER:
        message(runtime, 24, 'Saving Overlay Table, please wait!');
        for (let index = 1; index <= busCount; index++) {
          if (overlay[index] === production.overlay(index)) continue;
          if (overlay[index].trim()) production.configuration.overlay[index] = overlay[index]; else delete production.configuration.overlay[index];
        }
        production.touch('overlay');
        await runtime.sleep(120);
        clearMessage(runtime);
        window.close();
        return;
      default: break;
    }
  }
}

/** Runs the editor of the phantom overlay codes of one family (16b8:1582). Why: the phantom items of the menu. */
async function phantomEditor(context: ScreenContext, production: Production, first: number, count: number, si: number, labels: string[]) {
  const { runtime } = context;
  const codes = production.configuration.phantom.map(code => (code ?? '').padEnd(4).slice(0, 4));
  const window = openWindow(runtime, 3, 25, si + 3, 38, 0, 0x30, 0x30);
  const visibleIndex = si - 6;
  window.prints(0, 0, 0x30, 'Code Overlay');
  window.horizontalLine(1, 0, 12, 0, 0x30);
  window.horizontalLine(si - 4, 0, 12, 0, 0x30);
  window.verticalLine(0, 4, si - 3, 0, 0x30);
  window.prints(si - 3, 2, 0x30, 'Active:');
  window.prints(si - 2, 2, 0x34, context.engine.facilityName(production.facility));
  let top = first;
  let position = first;
  const line = (attribute: number, index: number) => {
    const screenRow = 2 + index - top;
    if (screenRow < 2 || screenRow >= 2 + visibleIndex) return;
    window.prints(screenRow, 0, attribute, labels[index - first]);
    window.prints(screenRow, 6, attribute, codes[index]);
  };
  const paint = () => { for (let index = 0; index < visibleIndex; index++) { window.clearRow(2 + index); window.verticalLine(2 + index, 4, 1, 0, 0x30); if (top + index <= first + count) line(0x31, top + index); } };
  paint();
  for (;;) {
    message(runtime, 12, 'Editing Phantom Overlay Codes,   F10..Save/End   ESC..Abort');
    line(0x1f, position);
    const result = await editField(runtime, { row: window.top + 2 + position - top, column: window.left + 6, width: 4, value: codes[position], upper: true, charOk: ASCII },
      0x1f, FILTER_1A82, 0x1f);
    if (result.key === KEY.ESCAPE) { window.close(); return; }
    codes[position] = result.value.padEnd(4);
    line(0x31, position);
    switch (result.key) {
      case KEY.ENTER: case KEY.DOWN:
        if (position < first + count) { position++; if (position >= top + visibleIndex) { top++; paint(); } }
        break;
      case KEY.UP:
        if (position > first) { position--; if (position < top) { top--; paint(); } }
        break;
      case KEY.PAGE_UP: if (count > 12) { top = first; position = first; paint(); } break;
      case KEY.PAGE_DOWN: if (count > 12) { top = first + 12; position = first + 12; paint(); } break;
      case KEY.F10: case KEY.CONTROL_ENTER:
        message(runtime, 24, 'Saving Overlay Table, please wait!', 0x47);
        production.configuration.phantom = production.configuration.phantom.map((code, index) => (index >= first && index <= first + count && codes[index].trimEnd() !== (code ?? '').trimEnd() ? codes[index] : code));
        production.touch('phantom');
        await runtime.sleep(120);
        clearMessage(runtime);
        window.close();
        return;
      default: break;
    }
  }
}
