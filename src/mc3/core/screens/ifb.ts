/**
 * Define System ▸ IFB (Interruptible Foldback)/PGM Sound (segment 153b, specification 03 §1).
 *
 * Why a separate file: each Define System editor is its own screen. arrays.ts exports it to app.ts.
 */
import { padThree, loadProduction, type ScreenContext } from '../ctx';
import { KEY } from '../keys';
import type { Production } from '../model';
import { runPrint } from '../printer';
import { clearMessage, DIGITS, editField, message, messageWait, openWindow, type TextWindow } from '../tcxl';
import { parseInteger, commit, valid } from './arrayUtil';

/** The program limits that the user can pick. Why: MCOM (MicroCOM) offers these values. */
const LIMITS = [24, 48, 96, 144, 192, 240];

/**
 * Gives, for each IFB n, the bus whose mnemonic is IFnn (engine config.ifb_number_of), else 0. Why: the IFB rows show
 * their bus.
 */
export function ifbBuses(production: Production): number[] {
  const out = new Array(48).fill(0);
  for (let candidateBus = 1; candidateBus <= production.busCount; candidateBus++) {
    const mn = production.mnemonic(candidateBus);
    if (mn.slice(0, 2).toUpperCase() !== 'IF' || !/^\d+$/.test(mn.slice(2, 4).trim())) continue;
    const ifbIndex = Number(mn.slice(2, 4));
    if (ifbIndex >= 1 && ifbIndex <= 48 && !out[ifbIndex - 1]) out[ifbIndex - 1] = candidateBus;
  }
  return out;
}

/**
 * Gives the lowest programme source of a mode (1, 4, 8, 12, 1 sources for modes 0 … 4). Why: the programme field accepts only
 * sources from there to the limit.
 */
export const lowOf = (mode: number, limit: number) => limit - ([0, 3, 7, 11, 0][mode] ?? 0);

/** Runs the IFB/PGM Sound editor until Escape or F10. Why: the operator sets the program source of each IFB. */
export async function ifbEditor(context: ScreenContext) {
  const { runtime } = context;
  clearMessage(runtime);
  message(runtime, 24, 'IFB Table loading.... please wait!');
  const production = await loadProduction(context);
  if (!production) return;
  const bus = ifbBuses(production);
  const programs = production.configuration.ifb_pgm.map(programme => (programme === 0xff ? 0 : programme));
  let mode = Math.min(4, Math.max(0, production.configuration.ifb_mode | 0));
  let limit = LIMITS.includes(production.configuration.pgm_limit) ? production.configuration.pgm_limit : 48;

  const av = openWindow(runtime, 2, 60, 18, 68, 0, 0x30, 0x30);
  av.prints(0, 0, 0x30, ' Avail');
  av.prints(1, 0, 0x30, 'PGM SND');
  av.horizontalLine(2, 0, 8, 0, 0x30);
  const window = openWindow(runtime, 2, 24, 21, 50, 0, 0x30, 0x30);
  window.prints(0, 0, 0x30, 'IFB Bus    IFB    PGM SND');
  window.prints(1, 0, 0x30, ' #   #  Mnem Ovly Source ');
  window.horizontalLine(2, 0, 25, 0, 0x30);
  window.horizontalLine(15, 0, 25, 0, 0x30);
  window.verticalLine(0, 3, 16, 0, 0x30);
  window.verticalLine(0, 7, 16, 0, 0x30);
  window.verticalLine(1, 12, 15, 0, 0x30);
  window.verticalLine(0, 17, 16, 2, 0x30);
  window.prints(16, 1, 0x30, 'IFB Mode:');
  window.prints(17, 1, 0x30, 'Source Upper Limit:');
  const showMode = () => { window.prints(16, 12, 0x34, String(mode)); window.prints(17, 21, 0x34, padThree(limit)); };
  const avail = () => {
    for (let valueRow = 3; valueRow <= 14; valueRow++) av.prints(valueRow, 2, 0x31, '   ');
    const low = lowOf(mode, limit);
    for (let programme = low, valueRow = 3; programme <= limit && valueRow <= 14; programme++, valueRow++) av.prints(valueRow, 2, 0x31, padThree(programme));
  };
  const row = (targetWindow: TextWindow, attribute: number, windowRow: number, ifbIndex: number) => {
    targetWindow.prints(windowRow, 0, attribute, padThree(ifbIndex));
    const ifbBus = bus[ifbIndex - 1];
    targetWindow.prints(windowRow, 4, attribute, ifbBus ? padThree(ifbBus) : '   ');
    targetWindow.prints(windowRow, 8, attribute, ifbBus ? production.mnemonic(ifbBus) : '    ');
    targetWindow.prints(windowRow, 13, attribute, ifbBus ? production.overlay(ifbBus) : '    ');
    targetWindow.prints(windowRow, 20, attribute, ifbBus && programs[ifbIndex - 1] > 0 && programs[ifbIndex - 1] <= production.busCount ? padThree(programs[ifbIndex - 1]) : '   ');
  };
  let current = 1;
  let windowRow = 3;
  const paint = () => { for (let index = 0; index < 12; index++) row(window, 0x31, 3 + index, current - (windowRow - 3) + index); };
  showMode();
  avail();
  paint();
  const save = () => {
    commit(production, 'ifb_mode', mode);
    commit(production, 'pgm_limit', limit);
    commit(production, 'ifb_pgm', programs.map((programme, index) => (bus[index] ? programme : production.configuration.ifb_pgm[index])));
    commit(production, 'ifb_bus', bus);
  };
  const close = () => { window.close(); av.close(); clearMessage(runtime); };
  for (;;) {
    message(runtime, 7, 'F3..IFB Mode   F5..Source Upper Limit   F10..Save/End   ESC..Abort');
    row(window, 0x1f, windowRow, current);
    let key;
    const low = lowOf(mode, limit);
    if (mode >= 1 && mode <= 3 && bus[current - 1]) {
      const programme = programs[current - 1];
      const shown = programme > limit || programme < low ? padThree(limit) : padThree(programme);
      const result = await editField(runtime, {
        row: window.top + windowRow, column: window.left + 20, width: 3, value: shown, upper: true, charOk: DIGITS,
        validate: typed => {
          const parsed = parseInteger(typed);
          if (parsed >= low && parsed <= limit) return true;
          message(runtime, 14, 'Program Sound Assignment must be within defined Range!');
          return false;
        },
      }, 0x1f, key => /^\{F([1-9]|10)\}$/.test(key) || key === KEY.UP || key === KEY.DOWN || key === KEY.HOME || key === KEY.SHIFT_F7, 0x1f);
      key = result.key;
      if (key !== KEY.ESCAPE) programs[current - 1] = parseInteger(result.value);
    } else {
      runtime.screen.hideCursor();
      key = await runtime.getKey();
    }
    runtime.screen.hideCursor();
    row(window, 0x31, windowRow, current);
    switch (key) {
      case KEY.ESCAPE:
        if (mode === 0 || mode === 4) save();
        close();
        return;
      case KEY.CONTROL_ENTER: case KEY.F10:
        message(runtime, 18, 'Saving IFB Table....  please wait!');
        save();
        await runtime.sleep(120);
        if (key === KEY.F10) { close(); return; }
        break;
      case KEY.ENTER: case KEY.DOWN:
        if (current < 48) { current++; if (windowRow < 14) windowRow++; else paint(); }
        break;
      case KEY.UP:
        if (current > 1) { current--; if (windowRow > 3) windowRow--; else paint(); }
        break;
      case KEY.HOME: current = 1; windowRow = 3; paint(); break;
      case KEY.F3: {
        message(runtime, 8, 'Press <SPACE> to toggle IFB Mode from 0 to 4 ,<ENTER> to accept.');
        for (;;) {
          window.cursor(16, 12);
          const key = await runtime.getKey();
          if (key === ' ') { mode = (mode + 1) % 5; showMode(); avail(); continue; }
          if (key === KEY.ENTER || key === KEY.ESCAPE || key === KEY.F10) break;
        }
        runtime.screen.hideCursor();
        current = 1; windowRow = 3; paint();
        break;
      }
      case KEY.F5: {
        message(runtime, 6, 'Press <SPACE> to toggle Program Sound Upper Limit, <ENTER> to accept.');
        for (;;) {
          window.cursor(17, 21);
          const key = await runtime.getKey();
          if (key === ' ') {
            const index = LIMITS.indexOf(limit);
            limit = index >= 0 && index < LIMITS.length - 1 && production.busCount > LIMITS[index] ? LIMITS[index + 1] : 24;
            showMode(); avail();
            continue;
          }
          if (key === KEY.ENTER || key === KEY.ESCAPE || key === KEY.F10) break;
        }
        runtime.screen.hideCursor();
        current = 1; windowRow = 3; paint();
        break;
      }
      case KEY.SHIFT_F7: await printIfb(context, production, mode, limit, bus, programs); break;
      default:
        if (key === KEY.F2) await messageWait(runtime, 14, 'Program Sound Sources are entered as numbers!', false, 600);
        break;
    }
  }
}

/** Prints the IFB/PGM table (Shift F7). Why: the operator keeps a paper copy of the setup. */
async function printIfb(context: ScreenContext, production: Production, mode: number, limit: number, bus: number[], programs: number[]) {
  await runPrint(context, 'IFB/PGM Sound Data', 'Printing IFB/PGM Sound Definition Data for current Production!',
    `${context.engine.facilityName(production.facility)}-ifb.txt`, pr => {
      pr.header('IFB/PGM Sound Definition Data');
      pr.write(`\n        IFB Mode:               ${mode}\r`);
      pr.write(`\n        PGM Sound Upper Limit:  ${padThree(limit)}\r`);
      pr.write('\n        Program Sound Sources:  ');
      for (let programme = lowOf(mode, limit); programme <= limit; programme++) pr.write(`${programme} `);
      pr.write(`\r\n\n\n${pr.BOLD}`);
      pr.centred(true, 'IFB / Program Sound Assignments');
      pr.write('\r\n\n            IFB #   Bus No. Mnemonic  Overlay  Program Sound');
      pr.write(`\r\n            ${pr.UNDERLINE}${' '.repeat(48)}\r\n\n${pr.UNDERLINE_OFF}${pr.BOLD_OFF}`);
      let lines = 20;
      for (let ifbIndex = 1; ifbIndex <= 24; ifbIndex++) {
        const ifbBus = bus[ifbIndex - 1];
        if (valid(production, ifbBus)) {
          pr.write(`             ${String(ifbIndex).padStart(2)}       ${String(ifbBus).padStart(3)}     ${production.mnemonic(ifbBus)}      ${production.overlay(ifbBus)}       ${String(programs[ifbIndex - 1]).padStart(3)}`);
        }
        pr.write('\r\n');
        lines++;
      }
      pr.footer(lines);
    });
}
