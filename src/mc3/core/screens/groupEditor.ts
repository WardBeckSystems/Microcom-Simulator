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
 * Runs the group editor of one station until Escape or F10. Why: the operator sets the stations of GRP1 … GRP4. F9
 * sends, F10 saves.
 */
export async function groupEditor(context: ScreenContext, production: Production, bus: number) {
  const { runtime } = context;
  const busCount = production.busCount;
  const members = [...(production.configuration.groups[bus] ?? new Array(24).fill(0))].map(member => (member > 0 && member <= busCount ? member : 0));
  while (members.length < 24) members.push(0);
  const window = openWindow(runtime, 5, 16, 21, 62, 5, 0x30, 0x30);
  GROUP_ART.forEach((artLine, artRow) => window.prints(artRow, 0, artRow < 2 ? 0x1f : artRow === 2 ? 0x10 : 0x30, artLine));
  window.prints(0, 10, 0x1c, production.mnemonic(bus));
  window.prints(0, 29, 0x1c, production.overlay(bus));
  window.prints(0, 41, 0x1c, padThree(bus));
  window.prints(1, 11, 0x1c, production.typeName(bus).trim());
  window.prints(1, 32, 0x1c, context.engine.facilityName(production.facility));
  for (let index = 0; index < 4; index++) window.prints(6 + 3 * index, 2, 0x34, (production.configuration.phantom[index] ?? '').padEnd(4).slice(0, 4));
  const cell = (gi: number, slot: number, cursor: boolean) => {
    const member = members[gi * 6 + slot];
    window.prints(5 + 3 * gi, 17 + 5 * slot, cursor ? 0x1f : 0x31, member ? production.mnemonic(member) : '....');
    window.prints(6 + 3 * gi, 17 + 5 * slot, 0x34, member ? production.overlay(member) : '    ');
  };
  for (let gi = 0; gi < 4; gi++) for (let slot = 0; slot < 6; slot++) cell(gi, slot, false);
  let gi = 0;
  let slot = 0;
  const filter = (key: Key) => /^\{F([2-9]|10)\}$/.test(key) || key === KEY.SHIFT_F6 || key === KEY.SHIFT_F7 || key === KEY.UP || key === KEY.DOWN
    || key === KEY.TAB || key === KEY.SHIFT_TAB || key === KEY.PAGE_UP || key === KEY.PAGE_DOWN || key === KEY.HOME || key === KEY.END;
  const save = () => {
    const out: number[] = [];
    for (let index = 0; index < 4; index++) {
      const groupMembers = members.slice(index * 6, index * 6 + 6).filter(member => member > 0 && member <= busCount);
      while (groupMembers.length < 6) groupMembers.push(0);
      out.push(...groupMembers);
    }
    production.configuration.groups[bus] = out;
    production.touch('groups');
  };
  for (;;) {
    message(runtime, 1, '<F2>..Select  <TAB/Shft TAB>..Next/Prev  <F10>..Save/End  <ESC>..Abort');
    cell(gi, slot, true);
    const member = members[gi * 6 + slot];
    const result = await editField(runtime, {
      row: window.top + 5 + 3 * gi, column: window.left + 17 + 5 * slot, width: 4, value: member ? production.mnemonic(member) : '', upper: true, charOk: ASCII,
      validate: typed => !typed.trim() || production.findBus(typed) > 0,
    }, 0x1f, filter, 0x31);
    if (result.key === KEY.ESCAPE) { window.close(); return; }
    if (result.value.trim()) members[gi * 6 + slot] = production.findBus(result.value);
    cell(gi, slot, false);
    switch (result.key) {
      case KEY.ENTER: case KEY.TAB: slot = (slot + 1) % 6; break;
      case KEY.SHIFT_TAB: slot = (slot + 5) % 6; break;
      case KEY.DOWN: gi = (gi + 1) % 4; break;
      case KEY.UP: gi = (gi + 3) % 4; break;
      case KEY.SHIFT_F6: members[gi * 6 + slot] = 0; cell(gi, slot, false); slot = (slot + 1) % 6; break;
      case KEY.F2: {
        const pick = await codePicker(context, production, null);
        if (pick) members[gi * 6 + slot] = pick[1];
        break;
      }
      case KEY.F9: case KEY.F10: case KEY.CONTROL_ENTER:
        message(runtime, 14, 'Saving Group Assignment Table - please wait!');
        save();
        await runtime.sleep(120);
        clearMessage(runtime);
        if (result.key === KEY.F9) await applyStations(context, production, [bus], 'groups');
        if (result.key === KEY.F10) { window.close(); return; }
        break;
      default: break;
    }
  }
}
