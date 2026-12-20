/**
 * Define System ▸ Electronic Pegboard (segment 2247, specification 03 §5): at most 240 items. Each item connects an input bus to an
 * output bus with a control type (PERM / INHB / XTnn / EVnn and an event mode) and a comment.
 *
 * Why a separate file: each Define System editor is its own screen. arrays.ts exports it to app.ts.
 */
import { padThree, loadProduction, type ScreenContext } from '../ctx';
import type { EpcEntry } from '../engine';
import { KEY } from '../keys';
import type { Production } from '../model';
import { runPrint } from '../printer';
import { ASCII, clearMessage, DIGITS, form, message, messageWait, pickList, openWindow } from '../tcxl';
import { parseInteger, commit } from './arrayUtil';
import { FILTER_1A82 } from './indexTable';

/** The maximum number of EPC (Electronic Pegboard) items. Why: MCOM (MicroCOM) has 240. */
const ITEM_LIMIT = 240;
/** The event modes: type byte and text. Why: an EVnn item has a talk/listen mode. */
const MODES: [number, string][] = [[0x44, 'T   '], [0x84, 'L   '], [0xc4, 'TL  '], [0xe4, 'TL/M']];

/** One EPC item as the editor holds it. Why: the same fields as EpcEntry, with 0xFF for not set. */
interface Item { in: number; out: number; type: number; ext: number; comment: string }
/** Gives an empty item. Why: new rows start empty. */
const blank = (): Item => ({ in: 0, out: 0, type: 0xff, ext: 0xff, comment: '' });

/** Gives the Type and Mode texts of an item (2247:0e90). Why: the table and the printout show them. */
export function typeText(it: Item): [string, string] {
  const two = String(it.ext).padStart(2, '0');
  if ((it.type & 6) === 4 && it.ext >= 1 && it.ext <= 24) {
    return [`EV${two}`, MODES.find(mode => mode[0] === it.type)?.[1] ?? 'T   '];
  }
  if (it.type === 0x40) return ['PERM', '    '];
  if (it.type === 0x41) return ['INHB', '    '];
  if (it.type === 0x42 && it.ext >= 1 && it.ext <= 24) return [`XT${two}`, '    '];
  return ['    ', '    '];
}

/**
 * Checks a typed type (2247:0ac4). Gives the normal text, or null when it is not valid. Why: the type field refuses
 * wrong text.
 */
export function normaliseType(typed: string): string | null {
  const upper = typed.trim().toUpperCase();
  if (!upper || upper[0] === 'P') return 'PERM';
  if (upper[0] === 'I') return 'INHB';
  if ((upper.startsWith('EV') || upper.startsWith('XT'))) {
    if (upper.length <= 2) return upper;
    const eventNumber = Number(upper.slice(2, 4));
    if (!/^\d{1,2}$/.test(upper.slice(2, 4)) || eventNumber < 1 || eventNumber > 24) return null;
    return upper.slice(0, 2) + String(eventNumber).padStart(2, '0');
  }
  return upper;
}

/** Sets the type and extension fields of an item from the type text (2247:1110). Why: the reverse of `typeText`. */
export function applyType(it: Item, typed: string) {
  const upper = typed.toUpperCase();
  it.ext = upper[0] === 'E' || upper[0] === 'X' ? parseInteger(upper.slice(2, 4)) || 0xff : 0xff;
  if (upper === 'PERM') it.type = 0x40;
  else if (upper === 'INHB') it.type = 0x41;
  else if (upper.startsWith('XT')) it.type = 0x42;
  else if (upper.startsWith('EV')) it.type = MODES.some(mode => mode[0] === it.type) ? it.type : 0x44;
  else if (!upper.trim()) it.type = 0xff;
}

/** Changes an item into an EpcEntry for the configuration. Why: the comment is saved without trailing spaces. */
const toEntry = (it: Item): EpcEntry => ({ in: it.in, out: it.out, type: it.type, ext: it.ext, comment: it.comment.trimEnd() });

/**
 * Runs the Electronic Pegboard editor until Escape or F10. Why: the operator sets the permanent and controlled
 * connections.
 */
export async function epcEditor(context: ScreenContext) {
  const { runtime } = context;
  const production = await loadProduction(context);
  if (!production) return;
  const busCount = production.busCount;
  let items: Item[] = [];
  const load = () => {
    items = production.configuration.epc.filter(error => error.in && error.in !== 0xff).slice(0, ITEM_LIMIT)
      .map(error => ({ in: error.in, out: error.out === 0xff ? 0 : error.out, type: error.type, ext: error.ext, comment: error.comment ?? '' }));
    while (items.length < ITEM_LIMIT) items.push(blank());
  };
  load();
  const save = () => {
    const list = items.filter(it => it.in && it.out).map(toEntry);
    const original = production.configuration.epc.map(error => ({ in: error.in, out: error.out, type: error.type, ext: error.ext, comment: (error.comment ?? '').trimEnd() }));
    if (JSON.stringify(list) !== JSON.stringify(original)) commit(production, 'epc', list);
  };

  const window = openWindow(runtime, 2, 24, 20, 69, 0, 0x30, 0x30);
  window.prints(0, 0, 0x30, 'Item Input Output  Control               ');
  window.prints(1, 0, 0x30, ' #    Bus   Bus   Type Mode     Comment  ');
  window.horizontalLine(2, 0, 45, 0, 0x30);
  window.verticalLine(0, 4, 15, 0, 0x30);
  window.verticalLine(0, 10, 15, 0, 0x30);
  window.verticalLine(0, 17, 15, 0, 0x30);
  window.verticalLine(1, 22, 15, 0, 0x30);
  window.verticalLine(0, 27, 15, 0, 0x30);
  window.horizontalLine(15, 0, 45, 0, 0x30);
  window.prints(16, 0, 0x30, ' Type:       anent      it     ent    ernal');
  window.prints(16, 9, 0x34, 'PERM');
  window.prints(16, 20, 0x34, 'INHB');
  window.prints(16, 29, 0x34, 'EV');
  window.prints(16, 36, 0x34, 'XT');
  const row = (attribute: number, windowRow: number, index: number) => {
    const it = items[index - 1];
    window.prints(windowRow, 1, attribute, padThree(index));
    if (!it.in || !it.out) {
      for (const [column, width] of [[6, 3], [12, 3], [18, 4], [23, 4], [28, 16]]) window.prints(windowRow, column, attribute, ' '.repeat(width));
      return;
    }
    const [typeLabel, modeLabel] = typeText(it);
    window.prints(windowRow, 6, attribute, padThree(it.in));
    window.prints(windowRow, 12, attribute, padThree(it.out));
    window.prints(windowRow, 18, attribute, typeLabel);
    window.prints(windowRow, 23, typeLabel.startsWith('EV') ? attribute : 0x31, typeLabel.startsWith('EV') ? modeLabel : '    ');
    window.prints(windowRow, 28, attribute, it.comment.padEnd(16).slice(0, 16));
  };
  let current = 1;
  let windowRow = 3;
  const top = () => current - (windowRow - 3);
  const paint = (topItem: number) => { for (let offset = 0; offset < 12; offset++) row(0x31, 3 + offset, topItem + offset); };
  paint(1);
  const close = () => { window.close(); clearMessage(runtime); };
  for (;;) {
    message(runtime, 4, 'F3..Set Event Mode  Shft F6..Delete Item   F10..Save/End   ESC..Abort');
    row(0x1f, windowRow, current);
    const it = items[current - 1];
    const [typeLabel] = typeText(it);
    const firstRow = window.top + windowRow;
    const result = await form(runtime, [
      { row: firstRow, column: window.left + 6, width: 3, value: it.in ? padThree(it.in) : '', upper: true, charOk: DIGITS, validate: typed => parseInteger(typed) <= busCount },
      { row: firstRow, column: window.left + 12, width: 3, value: it.out ? padThree(it.out) : '', upper: true, charOk: DIGITS, validate: typed => parseInteger(typed) <= busCount },
      { row: firstRow, column: window.left + 18, width: 4, value: typeLabel.trim(), upper: true, charOk: ASCII, validate: typed => normaliseType(typed) !== null },
      { row: firstRow, column: window.left + 28, width: 16, value: it.comment, charOk: ASCII },
    ], 0x1f, 0x1f, FILTER_1A82, 0, false);
    if (result.key === KEY.ESCAPE) { close(); return; }
    const [inputText, outputText, typeEntry, commentText] = result.values;
    it.in = parseInteger(inputText);
    it.out = parseInteger(outputText);
    it.comment = commentText.padEnd(16).slice(0, 16).trimEnd();
    applyType(it, normaliseType(typeEntry) ?? '');
    runtime.screen.hideCursor();
    row(0x31, windowRow, current);
    switch (result.key) {
      case KEY.ENTER: case KEY.DOWN:
        if (current < ITEM_LIMIT) { current++; if (windowRow < 14) windowRow++; else paint(top()); }
        break;
      case KEY.UP:
        if (current > 1) { current--; if (windowRow > 3) windowRow--; else paint(top()); }
        break;
      case KEY.HOME: current = 1; windowRow = 3; paint(1); break;
      case KEY.END: current = ITEM_LIMIT; windowRow = 14; paint(ITEM_LIMIT - 11); break;
      case KEY.PAGE_UP: { const targetProduction = current < 25 ? 1 : Math.max(1, top() - 12); current = targetProduction; windowRow = 3; paint(targetProduction); break; }
      case KEY.PAGE_DOWN: { let targetProduction = top() + 12; if (targetProduction + 12 > ITEM_LIMIT - 12) targetProduction = ITEM_LIMIT - 11; current = targetProduction; windowRow = 3; paint(targetProduction); break; }
      case KEY.F3:
        if (typeText(it)[0].startsWith('EV')) {
          message(runtime, 20, 'Select a Mode Bit for this Event!');
          const character = await pickList(runtime, 12, 3, 17, 24, 0, 0x1f, 0x17, 0x2f,
            ['Talk only         ', 'Listen only       ', 'Talk & Listen     ', 'Talk & Listen/Mute'], 0);
          if (character >= 0) it.type = MODES[character][0];
        } else await messageWait(runtime, 20, 'Mode can only be selected for an Event!');
        break;
      case KEY.SHIFT_F6: {
        items.splice(current - 1, 1);
        items.push(blank());
        paint(top());
        break;
      }
      case KEY.CONTROL_ENTER: case KEY.F10:
        message(runtime, 10, 'Saving Electronic Pegboard Control Table - please wait!');
        save();
        await runtime.sleep(120);
        if (result.key === KEY.F10) { close(); return; }
        // MicroCOM III: the table is packed and shown again (here MCOM left the memory empty).
        load();
        paint(top());
        break;
      case KEY.SHIFT_F7: await printEpc(context, production, items); break;
      default: break;
    }
  }
}

/** Prints the EPC table (Shift F7). Why: the operator keeps a paper copy of the setup. */
async function printEpc(context: ScreenContext, production: Production, items: Item[]) {
  await runPrint(context, 'Electronic Pegboard Data', 'Printing Electronic Pegboard Control Data for current Production!',
    `${context.engine.facilityName(production.facility)}-epc.txt`, pr => {
      let index = 1;
      while (index <= ITEM_LIMIT && items[index - 1].in && items[index - 1].out) {
        pr.header('EPC Definitions');
        pr.write(`\r\n${pr.BOLD}`);
        pr.write('        Item   Input    Output      Control\r\n');
        pr.write('          #     Bus      Bus    Type     Mode      Comment\r\n');
        pr.write(`${pr.LINES_PER_INCH_8}        ${pr.UNDERLINE}${' '.repeat(55)}\r\n\n${pr.UNDERLINE_OFF}${pr.BOLD_OFF}`);
        for (let line = 0; line < 48 && index <= ITEM_LIMIT; line++, index++) {
          const it = items[index - 1];
          const [typeLabel, modeLabel] = typeText(it);
          const ok = it.in && it.out;
          pr.write(`        ${padThree(index)}     ${ok ? padThree(it.in) + ' ' : '    '}      ${ok ? padThree(it.out) + ' ' : '    '}    ${typeLabel}     ${typeLabel.startsWith('EV') ? modeLabel : '    '}   ${it.comment.padEnd(16)}\r\n`);
        }
        pr.footer(50);
      }
    });
}

