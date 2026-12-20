/**
 * Define System ▸ IFB/PGM Sound (seg 153b, spec 03 §1).
 *
 * Why a separate file: each Define System editor is its own screen. arrays.ts exports it to app.ts.
 */
import { padThree, production, type ScreenContext } from '../ctx';
import { KEY } from '../keys';
import type { Production } from '../model';
import { runPrint } from '../printer';
import { clearMessage, DIGITS, editField, message, messageWait, openWindow, type TextWindow } from '../tcxl';
import { atoi, commit, valid } from './arrayUtil';

/** The program limits that the user can pick. Why: MCOM offers these values. */
const LIMITS = [24, 48, 96, 144, 192, 240];

/**
 * Gives, for each IFB n, the bus whose mnemonic is IFnn (engine config.ifb_number_of), else 0. Why: the IFB rows show
 * their bus.
 */
export function ifbBuses(p: Production): number[] {
  const out = new Array(48).fill(0);
  for (let b = 1; b <= p.busCount; b++) {
    const mn = p.mnemonic(b);
    if (mn.slice(0, 2).toUpperCase() !== 'IF' || !/^\d+$/.test(mn.slice(2, 4).trim())) continue;
    const n = Number(mn.slice(2, 4));
    if (n >= 1 && n <= 48 && !out[n - 1]) out[n - 1] = b;
  }
  return out;
}

/**
 * Gives the lowest PGM source of a mode (1, 4, 8, 12, 1 sources for modes 0 … 4). Why: the PGM field accepts only
 * sources from there to the limit.
 */
export const lowOf = (mode: number, limit: number) => limit - ([0, 3, 7, 11, 0][mode] ?? 0);

/** Runs the IFB/PGM Sound editor until Esc or F10. Why: the operator sets the program source of each IFB. */
export async function ifbEditor(ctx: ScreenContext) {
  const { runtime: rt } = ctx;
  clearMessage(rt);
  message(rt, 24, 'IFB Table loading.... please wait!');
  const p = await production(ctx);
  if (!p) return;
  const bus = ifbBuses(p);
  const pgm = p.configuration.ifb_pgm.map(v => (v === 0xff ? 0 : v));
  let mode = Math.min(4, Math.max(0, p.configuration.ifb_mode | 0));
  let limit = LIMITS.includes(p.configuration.pgm_limit) ? p.configuration.pgm_limit : 48;

  const av = openWindow(rt, 2, 60, 18, 68, 0, 0x30, 0x30);
  av.prints(0, 0, 0x30, ' Avail');
  av.prints(1, 0, 0x30, 'PGM SND');
  av.horizontalLine(2, 0, 8, 0, 0x30);
  const w = openWindow(rt, 2, 24, 21, 50, 0, 0x30, 0x30);
  w.prints(0, 0, 0x30, 'IFB Bus    IFB    PGM SND');
  w.prints(1, 0, 0x30, ' #   #  Mnem Ovly Source ');
  w.horizontalLine(2, 0, 25, 0, 0x30);
  w.horizontalLine(15, 0, 25, 0, 0x30);
  w.verticalLine(0, 3, 16, 0, 0x30);
  w.verticalLine(0, 7, 16, 0, 0x30);
  w.verticalLine(1, 12, 15, 0, 0x30);
  w.verticalLine(0, 17, 16, 2, 0x30);
  w.prints(16, 1, 0x30, 'IFB Mode:');
  w.prints(17, 1, 0x30, 'Source Upper Limit:');
  const showMode = () => { w.prints(16, 12, 0x34, String(mode)); w.prints(17, 21, 0x34, padThree(limit)); };
  const avail = () => {
    for (let r = 3; r <= 14; r++) av.prints(r, 2, 0x31, '   ');
    const low = lowOf(mode, limit);
    for (let v = low, r = 3; v <= limit && r <= 14; v++, r++) av.prints(r, 2, 0x31, padThree(v));
  };
  const row = (win: TextWindow, attr: number, wrow: number, n: number) => {
    win.prints(wrow, 0, attr, padThree(n));
    const b = bus[n - 1];
    win.prints(wrow, 4, attr, b ? padThree(b) : '   ');
    win.prints(wrow, 8, attr, b ? p.mnemonic(b) : '    ');
    win.prints(wrow, 13, attr, b ? p.overlay(b) : '    ');
    win.prints(wrow, 20, attr, b && pgm[n - 1] > 0 && pgm[n - 1] <= p.busCount ? padThree(pgm[n - 1]) : '   ');
  };
  let cur = 1;
  let wrow = 3;
  const paint = () => { for (let i = 0; i < 12; i++) row(w, 0x31, 3 + i, cur - (wrow - 3) + i); };
  showMode();
  avail();
  paint();
  const save = () => {
    commit(p, 'ifb_mode', mode);
    commit(p, 'pgm_limit', limit);
    commit(p, 'ifb_pgm', pgm.map((v, i) => (bus[i] ? v : p.configuration.ifb_pgm[i])));
    commit(p, 'ifb_bus', bus);
  };
  const close = () => { w.close(); av.close(); clearMessage(rt); };
  for (;;) {
    message(rt, 7, 'F3..IFB Mode   F5..Source Upper Limit   F10..Save/End   ESC..Abort');
    row(w, 0x1f, wrow, cur);
    let key;
    const low = lowOf(mode, limit);
    if (mode >= 1 && mode <= 3 && bus[cur - 1]) {
      const v = pgm[cur - 1];
      const s = v > limit || v < low ? padThree(limit) : padThree(v);
      const r = await editField(rt, {
        row: w.top + wrow, column: w.left + 20, width: 3, value: s, upper: true, charOk: DIGITS,
        validate: t => {
          const n = atoi(t);
          if (n >= low && n <= limit) return true;
          message(rt, 14, 'Program Sound Assignment must be within defined Range!');
          return false;
        },
      }, 0x1f, k => /^\{F([1-9]|10)\}$/.test(k) || k === KEY.UP || k === KEY.DOWN || k === KEY.HOME || k === KEY.SHIFT_F7, 0x1f);
      key = r.key;
      if (key !== KEY.ESCAPE) pgm[cur - 1] = atoi(r.value);
    } else {
      rt.screen.hideCursor();
      key = await rt.getKey();
    }
    rt.screen.hideCursor();
    row(w, 0x31, wrow, cur);
    switch (key) {
      case KEY.ESCAPE:
        if (mode === 0 || mode === 4) save();
        close();
        return;
      case KEY.CONTROL_ENTER: case KEY.F10:
        message(rt, 18, 'Saving IFB Table....  please wait!');
        save();
        await rt.sleep(120);
        if (key === KEY.F10) { close(); return; }
        break;
      case KEY.ENTER: case KEY.DOWN:
        if (cur < 48) { cur++; if (wrow < 14) wrow++; else paint(); }
        break;
      case KEY.UP:
        if (cur > 1) { cur--; if (wrow > 3) wrow--; else paint(); }
        break;
      case KEY.HOME: cur = 1; wrow = 3; paint(); break;
      case KEY.F3: {
        message(rt, 8, 'Press <SPACE> to toggle IFB Mode from 0 to 4 ,<ENTER> to accept.');
        for (;;) {
          w.cursor(16, 12);
          const k = await rt.getKey();
          if (k === ' ') { mode = (mode + 1) % 5; showMode(); avail(); continue; }
          if (k === KEY.ENTER || k === KEY.ESCAPE || k === KEY.F10) break;
        }
        rt.screen.hideCursor();
        cur = 1; wrow = 3; paint();
        break;
      }
      case KEY.F5: {
        message(rt, 6, 'Press <SPACE> to toggle Program Sound Upper Limit, <ENTER> to accept.');
        for (;;) {
          w.cursor(17, 21);
          const k = await rt.getKey();
          if (k === ' ') {
            const i = LIMITS.indexOf(limit);
            limit = i >= 0 && i < LIMITS.length - 1 && p.busCount > LIMITS[i] ? LIMITS[i + 1] : 24;
            showMode(); avail();
            continue;
          }
          if (k === KEY.ENTER || k === KEY.ESCAPE || k === KEY.F10) break;
        }
        rt.screen.hideCursor();
        cur = 1; wrow = 3; paint();
        break;
      }
      case KEY.SHIFT_F7: await printIfb(ctx, p, mode, limit, bus, pgm); break;
      default:
        if (key === KEY.F2) await messageWait(rt, 14, 'Program Sound Sources are entered as numbers!', false, 600);
        break;
    }
  }
}

/** Prints the IFB/PGM table (Shift F7). Why: the operator keeps a paper copy of the setup. */
async function printIfb(ctx: ScreenContext, p: Production, mode: number, limit: number, bus: number[], pgm: number[]) {
  await runPrint(ctx, 'IFB/PGM Sound Data', 'Printing IFB/PGM Sound Definition Data for current Production!',
    `${ctx.engine.facilityName(p.facility)}-ifb.txt`, pr => {
      pr.header('IFB/PGM Sound Definition Data');
      pr.write(`\n        IFB Mode:               ${mode}\r`);
      pr.write(`\n        PGM Sound Upper Limit:  ${padThree(limit)}\r`);
      pr.write('\n        Program Sound Sources:  ');
      for (let v = lowOf(mode, limit); v <= limit; v++) pr.write(`${v} `);
      pr.write(`\r\n\n\n${pr.BOLD}`);
      pr.centred(true, 'IFB / Program Sound Assignments');
      pr.write('\r\n\n            IFB #   Bus No. Mnemonic  Overlay  Program Sound');
      pr.write(`\r\n            ${pr.UNDERLINE}${' '.repeat(48)}\r\n\n${pr.UNDERLINE_OFF}${pr.BOLD_OFF}`);
      let lines = 20;
      for (let n = 1; n <= 24; n++) {
        const b = bus[n - 1];
        if (valid(p, b)) {
          pr.write(`             ${String(n).padStart(2)}       ${String(b).padStart(3)}     ${p.mnemonic(b)}      ${p.overlay(b)}       ${String(pgm[n - 1]).padStart(3)}`);
        }
        pr.write('\r\n');
        lines++;
      }
      pr.footer(lines);
    });
}
