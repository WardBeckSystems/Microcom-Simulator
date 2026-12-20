/**
 * Define System ▸ Matrix Index Table (1de4:0004 / 062c, specification 02 §3.1 and §4.1) of the 64 ports of the active
 * production.
 *
 * MicroCOM III: the terminal types include the matrix panel models. An IFB (Interruptible Foldback)/Mic port without a terminal shows as a
 * talent position.
 *
 * Why a separate file: the index table is one screen. app.ts opens it, and the other editors use its row filter.
 */
import { padThree, loadProduction, type ScreenContext } from '../ctx';
import { KEY, type Key } from '../keys';
import { MODEL_NAMES, TERM_NAMES, type Production } from '../model';
import { runPrint } from '../printer';
import { ASCII, clearMessage, form, message, pickList, openWindow, type TextWindow } from '../tcxl';

/**
 * Tells if a key ends the row form (filter 16b8:1a82). Why: the index table, the overlay editors and the arrays end a
 * field on these keys.
 */
export const FILTER_1A82 = (key: Key) => /^\{F([1-9]|10)\}$/.test(key) || key === KEY.SHIFT_F6 || key === KEY.SHIFT_F7
  || key === KEY.PAGE_UP || key === KEY.PAGE_DOWN || key === KEY.UP || key === KEY.DOWN || key === KEY.TAB || key === KEY.SHIFT_TAB
  || key === KEY.HOME || key === KEY.END;

/** The texts of the terminal type pick list: the terminal types, then the panel models. Why: one list for both. */
const TYPE_LIST = [...TERM_NAMES.map(terminalName => terminalName.padEnd(8)), ...MODEL_NAMES.map(modelName => modelName.padEnd(8))];

/** One row of the index table as the editor holds it. Why: the edit works on rows; `save` writes only the changes. */
interface Row { mn: string; overlay: string; attribute: number; term: string; description: string; model: string; kind: string }

/** Reads the rows of the production (index = bus). Why: the editor edits a copy. */
function load(production: Production): Row[] {
  const rows: Row[] = [{ mn: '', overlay: '    ', attribute: 0, term: '0', description: ' '.repeat(22), model: '', kind: '' }];
  for (let candidateBus = 1; candidateBus <= production.busCount; candidateBus++) {
    rows.push({ mn: production.mnemonic(candidateBus), overlay: production.overlay(candidateBus), attribute: production.attribute(candidateBus), term: production.term(candidateBus), description: production.description(candidateBus), model: production.model(candidateBus), kind: production.kind(candidateBus) });
  }
  return rows;
}

/** Gives the Type column of a row (the model, the terminal type, or Talent). Why: the table shows it. */
function typeText(entry: Row): string {
  if (entry.model) return entry.model.padEnd(8);
  const terminalName = TERM_NAMES[Number(entry.term) & 0x0f] ?? '';
  return (terminalName || (entry.kind === 'ifb' ? 'Talent' : '')).padEnd(8);
}

/** Gives the priority digit (1 … 3) of an attribute. Why: the Priority column shows it. */
const priorityCharacter = (attributeByte: number) => ' 123'[(attributeByte >> 3) & 3];
/** Gives 'x' or a blank. Why: the attribute columns show a mark. */
const mark = (on: boolean) => (on ? 'x' : ' ');

/** Draws one row of the index table. Why: the editor draws the rows after each move and each edit. */
export function paintRow(window: TextWindow, attribute: number, row: number, bus: number, entry: Row | undefined) {
  const fieldTexts = entry ? [padThree(bus), entry.mn, entry.overlay, mark(!!(entry.attribute & 0x40)), mark(!!(entry.attribute & 0x80)), mark(!!(entry.attribute & 0x20)),
    mark(!!(entry.attribute & 0x02)), priorityCharacter(entry.attribute), entry.description, typeText(entry)]
    : ['   ', '    ', '    ', ' ', ' ', ' ', ' ', ' ', ' '.repeat(22), ' '.repeat(8)];
  [0, 4, 9, 14, 16, 18, 20, 22, 24, 48].forEach((column, index) => window.prints(row, column, attribute, fieldTexts[index]));
}

/**
 * Runs the Matrix Index Table editor until Escape or F10. Why: the operator names the ports and sets their attributes
 * and terminal types.
 */
export async function matrixIndexTable(context: ScreenContext) {
  const { runtime } = context;
  const production = await loadProduction(context);
  if (!production) return;
  const busCount = production.busCount;
  let rows = load(production);

  // Window A: the keypad prefix codes (read only).
  const wa = openWindow(runtime, 3, 64, 16, 76, 0, 0x30, 0x30);
  wa.prints(0, 0, 0x30, 'Prefix Code');
  wa.prints(1, 0, 0x30, 'Pri Key Sec');
  wa.horizontalLine(2, 0, 11, 0, 0x30);
  for (let key = 1; key <= 9; key++) {
    wa.prints(key + 2, 0, 0x34, (production.configuration.keypad[key - 1] ?? '').padEnd(4).slice(0, 4));
    wa.printCharacter(key + 2, 5, 0x30, String(key));
    wa.prints(key + 2, 7, 0x31, (production.configuration.keypad[key + 8] ?? '').padEnd(4).slice(0, 4));
  }
  // Window B: the index table.
  const window = openWindow(runtime, 3, 2, 19, 59, 0, 0x30, 0x30);
  window.prints(0, 0, 0x30, 'Bus Mnem Ovly Attribute                         Terminal');
  window.prints(1, 0, 0x30, ' #  Code Code T L M I P       Description         Type  ');
  window.horizontalLine(2, 0, 56, 0, 0x30);
  for (const column of [3, 8, 13, 23, 47]) window.verticalLine(0, column, 15, 0, 0x30);
  for (const column of [15, 17, 19, 21]) window.verticalLine(1, column, 14, 0, 0x30);

  let bus = 1;
  let row = 3;
  const paintFrom = (top: number) => {
    for (let index = 0; index < 12; index++) paintRow(window, 0x31, 3 + index, top + index, top + index <= busCount ? rows[top + index] : undefined);
  };
  paintFrom(1);
  const down = () => {
    if (bus >= busCount) return;
    paintRow(window, 0x31, row, bus, rows[bus]);
    bus++;
    if (row < 14) row++; else paintFrom(bus - 11);
  };
  const up = () => {
    if (bus <= 1) return;
    paintRow(window, 0x31, row, bus, rows[bus]);
    bus--;
    if (row > 3) row--; else paintFrom(bus);
  };
  const close = () => { window.close(); wa.close(); };

  for (;;) {
    clearMessage(runtime);
    message(runtime, 1, 'F2..Select Terminal  F3..Set Attributes  F4..Copy  F10..Save/End  ESC..Abort');
    const entry = rows[bus];
    paintRow(window, 0x1f, row, bus, entry);
    const base = window.top + row;
    const result = await form(runtime, [
      { row: base, column: window.left + 4, width: 4, value: entry.mn, upper: true, charOk: ASCII },
      { row: base, column: window.left + 9, width: 4, value: entry.overlay, upper: true, charOk: ASCII },
      { row: base, column: window.left + 24, width: 22, value: entry.description, charOk: ASCII },
    ], 0x1f, 0x1f, FILTER_1A82, 0, false);
    if (result.key === KEY.ESCAPE) {
      close();
      return;
    }
    entry.mn = result.values[0].padEnd(4);
    entry.overlay = result.values[1].padEnd(4);
    entry.description = result.values[2].padEnd(22);
    switch (result.key) {
      case KEY.ENTER: case KEY.DOWN: down(); break;
      case KEY.UP: up(); break;
      case KEY.HOME: bus = 1; row = 3; paintFrom(1); break;
      case KEY.END: bus = busCount; row = 14; paintFrom(Math.max(1, busCount - 11)); break;
      case KEY.PAGE_UP: {
        const top = bus < 25 ? 1 : Math.max(1, bus - (row - 3) - 12);
        paintFrom(top); bus = top; row = 3; break;
      }
      case KEY.PAGE_DOWN: {
        const topBus = bus - (row - 3);
        let top = topBus + 12;
        if (busCount < topBus + 24) top = Math.max(1, busCount - 11);
        paintFrom(top); bus = top; row = 3; break;
      }
      case KEY.F2: await pickType(context, window, row, entry); break;
      case KEY.F3: await attributeWalk(context, window, row, bus, entry); break;
      case KEY.F4: if (copyIncrement(rows, bus)) down(); break;
      case KEY.SHIFT_F6:
        rows[bus] = { ...entry, description: ' '.repeat(22), overlay: '    ', attribute: 0xc0, term: '0', model: '', mn: `$${padThree(bus)}`.slice(0, 4) };
        if (bus < busCount) down();
        break;
      case KEY.SHIFT_F7: await printIndex(context, production, rows); break;
      case KEY.F10:
        message(runtime, 24, 'Saving Index Table, please wait!', 0x47);
        save(production, rows);
        await runtime.sleep(150);
        clearMessage(runtime);
        close();
        return;
      default: break;
    }
  }
}

/** Writes the changed fields of the rows into the working copy. Why: F10 saves the edit. */
function save(production: Production, rows: Row[]) {
  for (let candidateBus = 1; candidateBus <= production.busCount; candidateBus++) {
    const entry = rows[candidateBus];
    // Change only the edited fields, so that the other ports keep the exact values of the engine.
    if (entry.mn !== production.mnemonic(candidateBus)) production.configuration.mnemonic[candidateBus] = entry.mn.padEnd(4).slice(0, 4);
    if (entry.attribute !== production.attribute(candidateBus)) production.configuration.attr[candidateBus] = entry.attribute;
    if (entry.term !== production.term(candidateBus)) production.configuration.term[candidateBus] = entry.term;
    if (entry.description !== production.description(candidateBus)) production.configuration.desc[candidateBus] = entry.description.replace(/\s+$/, '');
    if (entry.overlay !== production.overlay(candidateBus)) { if (entry.overlay.trim()) production.configuration.overlay[candidateBus] = entry.overlay; else delete production.configuration.overlay[candidateBus]; }
    if (entry.model !== production.model(candidateBus)) production.setModel(candidateBus, entry.model || null);
  }
  production.touch('index');
}

/**
 * Lets the user pick the terminal type or the panel model of a row. Why: the Type column is a pick list, not a text
 * field.
 */
async function pickType(context: ScreenContext, window: TextWindow, row: number, entry: Row) {
  const { runtime } = context;
  message(runtime, 18, 'Select a Terminal Type for current Bus!');
  const current = entry.model ? 10 + MODEL_NAMES.indexOf(entry.model) : Number(entry.term) & 0x0f;
  const top = window.top + row - 2;
  const choice = await pickList(runtime, top, 59, Math.min(24, top + 6), 68, 0, 0x1f, 0x17, 0x2f, TYPE_LIST, current);
  clearMessage(runtime);
  if (choice < 0) return;
  if (choice === 0) {
    entry.term = '0';
    entry.model = '';
    entry.attribute &= 0xe7;
  } else {
    if (choice >= 10) entry.model = MODEL_NAMES[choice - 10];
    else { entry.term = String(choice); entry.model = ''; }
    if (!(entry.attribute & 0x18)) entry.attribute |= 0x18;
  }
}

/**
 * Steps through the attribute columns of a row; Space toggles each attribute. Why: the attributes are bits, not
 * text.
 */
async function attributeWalk(context: ScreenContext, window: TextWindow, row: number, bus: number, entry: Row) {
  const { runtime } = context;
  const steps: [number, number, string, number][] = [
    [14, 0x40, 'Press <SPACE> to Toggle Talk Attribute ON or OFF!', 16],
    [16, 0x80, 'Press <SPACE> to Toggle Listen Attribute ON or OFF!', 16],
    [18, 0x20, 'Press <SPACE> to Toggle Listen/Mute Attribute ON or OFF!', 14],
    [20, 0x02, 'Press <SPACE> to Toggle IFB Attribute ON or OFF!', 16],
  ];
  for (const [column, bit, prompt, messageColumn] of steps) {
    clearMessage(runtime);
    message(runtime, messageColumn, prompt);
    for (;;) {
      window.cursor(row, column);
      const key = await runtime.getKey();
      if (key === ' ') { entry.attribute ^= bit; window.printCharacter(row, column, 0x1f, mark(!!(entry.attribute & bit))); continue; }
      if (key === KEY.ENTER) break;
      if (key === KEY.ESCAPE || key === KEY.F10) { clearMessage(runtime); runtime.screen.hideCursor(); paintRow(window, 0x1f, row, bus, entry); return; }
    }
  }
  clearMessage(runtime);
  if (entry.term === '0' && !entry.model) {
    entry.attribute &= 0xe7;
  } else {
    message(runtime, 16, 'Press <SPACE> to select IFB Priority 1, 2 or 3');
    let pr = (entry.attribute >> 3) & 3;
    for (;;) {
      window.cursor(row, 22);
      const key = await runtime.getKey();
      if (key === ' ') { pr = pr >= 3 ? 1 : pr + 1; window.printCharacter(row, 22, 0x1f, ' 123'[pr]); continue; }
      if (key === KEY.ENTER || key === KEY.ESCAPE || key === KEY.F10) break;
    }
    entry.attribute = (entry.attribute & 0xe7) | (pr << 3);
  }
  clearMessage(runtime);
  runtime.screen.hideCursor();
  paintRow(window, 0x1f, row, bus, entry);
}

/**
 * Copies the previous bus to this bus and increases the number in the mnemonic (F4, specification 02 §4.1). Gives true when it
 * copied. Why: the operator fills rows of similar ports fast.
 */
export function copyIncrement(rows: { mn: string; overlay: string; attribute: number; term: string; description: string; model?: string }[], bus: number): boolean {
  if (bus < 2) return false;
  const previous = rows[bus - 1];
  const production = previous.mn.padEnd(4).split('');
  if (production[3] === '9' && production[2] < '9') { production[3] = '0'; production[2] = String.fromCharCode(production[2].charCodeAt(0) + 1); }
  else if (production[3] >= '0' && production[3] <= '8') production[3] = String.fromCharCode(production[3].charCodeAt(0) + 1);
  else return false;
  const current = rows[bus];
  current.mn = production.join('');
  current.overlay = '    ';
  current.attribute = previous.attribute;
  current.term = previous.term;
  if ('model' in previous) current.model = previous.model;
  const description = previous.description.replace(/\s+$/, '');
  const descriptionCharacters = previous.description.padEnd(22).split('');
  const descriptionLength = description.length;
  if (descriptionLength > 0) {
    const last = description[descriptionLength - 1];
    const isDigit = (character: string | undefined) => !!character && character >= '0' && character <= '9';
    if (last >= '0' && last <= '8') descriptionCharacters[descriptionLength - 1] = String.fromCharCode(last.charCodeAt(0) + 1);
    else if (last === '9' && isDigit(description[descriptionLength - 2])) { descriptionCharacters[descriptionLength - 1] = '0'; descriptionCharacters[descriptionLength - 2] = String.fromCharCode(description.charCodeAt(descriptionLength - 2) + 1); }
    else if (last === '9' && descriptionLength < 22) { descriptionCharacters[descriptionLength - 1] = '1'; descriptionCharacters[descriptionLength] = '0'; }
    else descriptionCharacters[descriptionLength - 1] = '?';
  }
  current.description = descriptionCharacters.join('').slice(0, 22);
  return true;
}

/** Prints the index table (Shift F7). Why: the operator keeps a paper copy of the setup. */
async function printIndex(context: ScreenContext, production: Production, rows: Row[]) {
  await runPrint(context, 'Matrix Index Table Data', 'Printing Matrix Index Data of current Production!',
    `${context.engine.facilityName(production.facility)}-index.txt`, pr => {
      let bus = 1;
      while (bus <= production.busCount) {
        pr.header('Matrix Index Table');
        pr.write(pr.BOLD);
        pr.write('                            Attribute                            Terminal\n\r');
        pr.write('        Bus  Mnemonic Ovly  T L M I P      Description             Type\n\r');
        pr.write(`${pr.LINES_PER_INCH_8}        ${pr.UNDERLINE}${' '.repeat(66)}\n\r${pr.UNDERLINE_OFF}${pr.BOLD ? pr.BOLD_OFF : ''}\n`);
        let line = 0;
        for (; line < 48 && bus <= production.busCount; line++, bus++) {
          const entry = rows[bus];
          pr.write(`        ${padThree(bus)}   ${entry.mn}    ${entry.overlay}  ${mark(!!(entry.attribute & 0x40))} ${mark(!!(entry.attribute & 0x80))} `
            + `${mark(!!(entry.attribute & 0x20))} ${mark(!!(entry.attribute & 0x02))} ${priorityCharacter(entry.attribute)}   ${entry.description}   ${typeText(entry)}\n\r`);
        }
        pr.footer(line + 1);
      }
    });
}
