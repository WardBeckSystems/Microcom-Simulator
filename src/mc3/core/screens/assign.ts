/**
 * Terminal Assignments (segment 19b2, specification 04): the bus list of Assignment Edit, Terminal Group Edit, Transfer
 * Assignment and Transfer Group, and the talent information box.
 *
 * MicroCOM III:
 * - The classic 7800-series terminals keep their MCOM (MicroCOM) key slots. They get one more page of matrix keys (engine
 *   extended keys, to each port of each production).
 * - The M7832, M7864 and M2026 panels show all their 32 or 64 keys.
 * - The talent (IFB (Interruptible Foldback)/Mic) positions have no keys.
 *
 * Why a separate file: the bus list is the entry of the four Terminal Assignments items (app.ts). The key editor
 * (keyEditor.ts), the group editor (groupEditor.ts), the pickers (pickers.ts) and the station transfer (transfer.ts)
 * are in their own files. This file exports their items again, so that the imports from './assign' stay the same.
 */
import { padTwo, padThree, loadProduction, type ScreenContext } from '../ctx';
import { KEY } from '../keys';
import type { Production } from '../model';
import { messageBox, message, messageWait, openWindow } from '../tcxl';
import { buildLayout, keyEditor, printTerminal } from './keyEditor';
import { groupEditor } from './groupEditor';
import { applyStations } from './transfer';

export { slotValue, extendedValue, cellText, resolve, buildLayout, storeLayout, bankArt, keyEditor } from './keyEditor';
export type { CellValue, CellKind, Cell } from './keyEditor';
export { mnemonicOf, codePicker, pickProduction } from './pickers';
export { groupEditor } from './groupEditor';
export { applyStations } from './transfer';

// ---------------------------------------------------------------------------------------------
// Talent positions (IFB/Mic ports 25-32).

/**
 * Shows the information box of a talent position: the person, the IFB number and its program. Why: a talent position
 * has no keys to edit, so Enter shows this.
 */
async function talentInformation(context: ScreenContext, production: Production, bus: number) {
  const ifbIndex = ifbNumber(production, bus);
  const programs = ifbIndex ? production.configuration.ifb_pgm[ifbIndex - 1] : 0;
  const meta = context.engine.meta[String(production.globalPortId(bus))];
  await messageBox(context.runtime, [
    `Talent Position ${production.mnemonic(bus).trim() || padThree(bus)}  (Bus ${padThree(bus)})`,
    '',
    meta?.name ? `${meta.name}${meta.role ? ' - ' + meta.role : ''}` : 'IFB earpiece + talent microphone',
    `IFB ${ifbIndex ? padTwo(ifbIndex) : '--'}   Program: ${programs && programs !== 0xff ? production.mnemonic(programs) + ' (bus ' + padThree(programs) + ')' : 'none'}`,
    'Turret: MIC ON/OFF and cough key.',
    'The talent mic is listen-only (no talk keys).',
    '',
    'Press any key to continue.',
  ], 0x2f, 0x2e);
}

/**
 * Gives the IFB number (1 … 48) of a bus whose mnemonic is IFnn, else 0. Why: the talent box shows the IFB and its
 * program.
 */
export function ifbNumber(production: Production, bus: number): number {
  const mn = production.mnemonic(bus);
  if (mn.slice(0, 2).toUpperCase() === 'IF' && /^\d+$/.test(mn.slice(2, 4).trim())) {
    const ifbIndex = Number(mn.slice(2, 4));
    return ifbIndex >= 1 && ifbIndex <= 48 ? ifbIndex : 0;
  }
  return 0;
}

// ---------------------------------------------------------------------------------------------
// The bus list (19b2:002c).

/**
 * Shows the bus list of one Terminal Assignments item (mode 1 edit, 2 group edit, 3 transfer assignment, 4 transfer
 * group).
 *
 * Why: the operator picks a terminal here. In modes 3 and 4, Space tags terminals, and Enter sends the tagged ones
 * (or the one under the cursor).
 */
export async function assignmentMenu(context: ScreenContext, mode: 1 | 2 | 3 | 4) {
  const { runtime } = context;
  const production = await loadProduction(context);
  if (!production) return;
  const busCount = production.busCount;
  const tags = new Set<number>();
  const window = openWindow(runtime, mode + 3, 25, mode + 18, 55, 0, 0x2f, 0x2f);
  window.prints(0, 1, mode <= 2 ? 0x2f : 0x2e, 'Bus#  Code  Overlay Terminal');
  window.horizontalLine(1, 0, 30, 0, 0x2f);
  for (const column of [5, 12, 20]) window.verticalLine(0, column, 14, 0, 0x2f);
  window.title(` ${context.engine.facilityName(production.facility)} `, 2, 0x2f);
  const line = (attribute: number, row: number, lineBus: number) => {
    if (lineBus < 1 || lineBus > busCount) return;
    window.printCharacter(row, 0, 0x28, tags.has(lineBus) ? '♦' : ' ');
    window.prints(row, 1, attribute, padThree(lineBus));
    window.prints(row, 7, attribute, production.mnemonic(lineBus));
    window.prints(row, 14, attribute, production.overlay(lineBus));
    window.prints(row, 21, attribute, production.typeName(lineBus));
  };
  let top = 1;
  let row = 2;
  const paint = () => { for (let index = 0; index < 12; index++) line(0x28, 2 + index, top + index); };
  paint();
  const helps: Record<number, [number, string]> = {
    1: [4, 'Press <ENTER> to Edit Terminal under Cursor, <F10> or <ESC> to EXIT!'],
    2: [4, '<ENTER> to Edit Group for Terminal under Cursor, <F10> or <ESC> to EXIT!'],
    3: [4, '<ENTER> to Transfer Data, <SPACE> to Tag Terminal, <F10> or <ESC> to EXIT!'],
    4: [4, '<ENTER> to Transfer Data, <SPACE> to Tag Terminal, <F10> or <ESC> to EXIT!'],
  };
  runtime.helpCategory = mode === 2 ? 8 : mode === 1 ? 4 : 6;
  const down = () => {
    const rowBus = top + row - 2;
    if (rowBus >= busCount) return;
    if (row < 13) row++; else { top++; paint(); }
  };
  for (;;) {
    const bus = top + row - 2;
    message(runtime, helps[mode][0], helps[mode][1], 0x47);
    line(0x1f, row, bus);
    runtime.screen.hideCursor();
    const key = await runtime.getKey();
    line(0x28, row, bus);
    if (key === KEY.ESCAPE || key === KEY.F10) { window.close(); return; }
    if (key === KEY.DOWN || (key === ' ' && mode <= 2)) down();
    else if (key === KEY.UP) { if (bus > 1) { if (row > 2) row--; else { top--; paint(); } } }
    else if (key === KEY.HOME) { top = 1; row = 2; paint(); }
    else if (key === KEY.END) { top = Math.max(1, busCount - 11); row = 2 + (busCount - top); paint(); }
    else if (key === KEY.PAGE_UP) { top = bus < 25 ? 1 : Math.max(1, top - 12); row = 2; paint(); }
    else if (key === KEY.PAGE_DOWN) { top = top + 12 > busCount - 11 ? Math.max(1, busCount - 11) : top + 12; row = 2; paint(); }
    else if (key === ' ' && mode >= 3) {
      if (!production.hasTerminal(bus)) await messageWait(runtime, 8, 'No Terminal associated with this Bus, any Key to continue!');
      else { if (tags.has(bus)) tags.delete(bus); else tags.add(bus); line(0x28, row, bus); down(); }
    } else if (key === KEY.SHIFT_F7) {
      await printTerminal(context, production, bus, buildLayout(production, bus));
    } else if (key === KEY.ENTER) {
      if (!production.hasTerminal(bus) && !tags.size) {
        if (production.kind(bus) === 'ifb') await talentInformation(context, production, bus);
        else await messageWait(runtime, 8, 'No Terminal associated with this Bus, any Key to continue!');
        continue;
      }
      if (mode === 1) { runtime.helpCategory = 4; await keyEditor(context, production, bus); runtime.helpCategory = 4; }
      else if (mode === 2) { runtime.helpCategory = 8; await groupEditor(context, production, bus); }
      else {
        const list = tags.size ? [...tags].sort((left, right) => left - right) : [bus];
        await applyStations(context, production, list, mode === 3 ? 'keys' : 'groups');
        tags.clear();
        paint();
      }
      paint();
    }
  }
}
