/**
 * Define System ▸ Relay Control (seg 186a, spec 03 §4): 12 relays. Each relay has an output bus and a 240-bit input
 * mask. The engine closes the relay when a selected input talks to the output bus.
 *
 * Why a separate file: each Define System editor is its own screen. arrays.ts exports it to app.ts.
 */
import { padThree, production, type ScreenContext } from '../ctx';
import { KEY } from '../keys';
import type { Production } from '../model';
import { runPrint } from '../printer';
import { clearMessage, DIGITS, editField, message, openWindow } from '../tcxl';
import { atoi, commit, valid } from './arrayUtil';

/** Changes a hex mask into 30 bytes. Why: the engine keeps the mask as hex text. */
const toBytes = (hex: string) => {
  const b = new Uint8Array(30).fill(0xff);
  for (let i = 0; i < 30 && i * 2 + 2 <= hex.length; i++) b[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return b;
};
/** Changes 30 bytes into a hex mask. Why: the reverse of `toBytes`. */
const toHex = (b: Uint8Array) => Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
/** Tells if a bus is set in a mask. Why: the mask editor and the tests read bits. */
export const bit = (m: Uint8Array, bus: number) => !!((m[(bus - 1) >> 3] >> ((bus - 1) & 7)) & 1);

/** Runs the Relay Control editor until Esc or F10. Why: the operator sets which inputs close each relay. */
export async function relayEditor(ctx: ScreenContext) {
  const { runtime: rt } = ctx;
  const p = await production(ctx);
  if (!p) return;
  let out: number[] = [];
  let mask: Uint8Array[] = [];
  const load = () => {
    out = p.configuration.relay_out.map(v => (valid(p, v) ? v : 0));
    mask = p.configuration.relay_mask.map(toBytes);
  };
  load();
  const save = () => {
    commit(p, 'relay_out', out.map((v, i) => (v === (p.configuration.relay_out[i] === 0xff ? 0 : p.configuration.relay_out[i]) ? p.configuration.relay_out[i] : v)));
    commit(p, 'relay_mask', mask.map((m, i) => (toHex(m) === p.configuration.relay_mask[i]?.toLowerCase() ? p.configuration.relay_mask[i] : toHex(m))));
  };
  const w = openWindow(rt, 5, 10, 20, 26, 0, 0x2f, 0x2f);
  w.prints(0, 0, 0x2f, 'Relay Bus# Code');
  w.horizontalLine(1, 0, 16, 0, 0x2f);
  w.verticalLine(0, 5, 14, 0, 0x2f);
  w.verticalLine(0, 10, 14, 0, 0x2f);
  const line = (attr: number, r: number) => {
    w.prints(1 + r, 1, attr, padThree(r));
    const b = out[r - 1];
    w.prints(1 + r, 6, attr, b ? padThree(b) : '   ');
    w.prints(1 + r, 11, attr, b ? p.mnemonic(b) : '    ');
  };
  for (let r = 1; r <= 12; r++) line(0x28, r);
  let r = 1;
  for (;;) {
    message(rt, 6, 'ENTER..Edit Relay Mask   Shft F6..Clear   F10..Save/End   ESC..Abort');
    line(0x1f, r);
    rt.screen.hideCursor();
    const k = await rt.getKey();
    line(0x28, r);
    if (k === KEY.ESCAPE) { w.close(); clearMessage(rt); return; }
    if (k === KEY.F10) {
      message(rt, 20, 'Saving Relay Definition Table, please wait!');
      save();
      await rt.sleep(120);
      w.close(); clearMessage(rt);
      return;
    }
    if (k === KEY.UP && r > 1) r--;
    else if (k === KEY.DOWN && r < 12) r++;
    else if (k === KEY.HOME) r = 1;
    else if (k === KEY.END) r = 12;
    else if (k === KEY.SHIFT_F6) { out[r - 1] = 0; mask[r - 1].fill(0xff); }
    else if (k === KEY.SHIFT_F7) await printRelays(ctx, p, out, mask);
    else if (k === KEY.ENTER) {
      if (await maskEditor(ctx, p, r, out, mask)) {
        message(rt, 20, 'Saving Relay Definition Table, please wait!');
        save();
        await rt.sleep(120);
      }
      line(0x28, r);
    }
  }
}

/**
 * Edits the output bus and the input mask of one relay (186a:0466). Gives true when the user pressed F10 (save all).
 * Why: Enter on a relay row opens it.
 */
async function maskEditor(ctx: ScreenContext, p: Production, r: number, out: number[], mask: Uint8Array[]): Promise<boolean> {
  const { runtime: rt } = ctx;
  const N = p.busCount;
  const m = mask[r - 1];
  const w = openWindow(rt, 2, 16, 20, 75, 0, 0x30, 0x30);
  w.prints(0, 0, 0x1f, ' Relay #:           Output Bus:         Bus Code:         ');
  w.prints(0, 10, 0x1c, padThree(r));
  const showOut = () => {
    const b = out[r - 1];
    w.prints(0, 32, 0x1c, b ? padThree(b) : '   ');
    w.prints(0, 50, 0x1c, b ? p.mnemonic(b) : '    ');
  };
  showOut();
  w.prints(1, 0, 0x30, 'Bus# Code Sel  Bus# Code Sel  Bus# Code Sel  Bus# Code Sel');
  w.horizontalLine(2, 0, 58, 0, 0x30);
  for (const c of [4, 9, 13, 14, 19, 24, 28, 29, 34, 39, 43, 44, 49, 54]) w.verticalLine(1, c, 14, 0, 0x30);
  w.horizontalLine(15, 0, 58, 0, 0x30);
  w.prints(16, 3, 0x34, 'Press <SPACE> to Select/Deselect Bus under Cursor');
  let T = 1;
  let cb = 1;
  const posOf = (b: number): [number, number] => { const i = b - T; return [3 + (i % 12), 1 + 15 * Math.floor(i / 12)]; };
  const cell = (b: number, cursor: boolean) => {
    const [row, g] = posOf(b);
    w.prints(row, g, 0x31, padThree(b));
    w.prints(row, g + 4, 0x31, b <= N ? p.mnemonic(b) : '    ');
    w.printCharacter(row, g + 10, cursor ? 0x1f : 0x31, bit(m, b) ? 'x' : ' ');
  };
  const grid = () => { for (let b = T; b < T + 48; b++) cell(b, false); };
  grid();
  // Step 1: the output bus. (MicroCOM III: a relay that is not set starts blank, not with its relay number.)
  message(rt, 8, 'Please enter new Output Bus Number or <ENTER> to continue!');
  const res = await editField(rt, {
    row: w.top, column: w.left + 32, width: 3, value: out[r - 1] ? padThree(out[r - 1]) : '', charOk: DIGITS,
    validate: t => atoi(t) <= N,
  }, 0x1f, () => false, 0x1c);
  if (res.key === KEY.ESCAPE) { w.close(); clearMessage(rt); return false; }
  out[r - 1] = atoi(res.value);
  showOut();
  message(rt, 6, 'Editing Relay Definition Table, press <F10> to end, <ESC> to abort!');
  const toggle = () => { const i = (cb - 1) >> 3; m[i] ^= 1 << ((cb - 1) & 7); };
  for (;;) {
    cell(cb, true);
    const [row, g] = posOf(cb);
    w.cursor(row, g + 10);
    const k = await rt.getKey();
    cell(cb, false);
    const down = () => { if (cb < N) { cb++; if (cb >= T + 48) { T++; grid(); } } };
    if (k === ' ') toggle();
    else if (k === KEY.ENTER) { toggle(); down(); }
    else if (k === KEY.DOWN) down();
    else if (k === KEY.UP) { if (cb > 1) { cb--; if (cb < T) { T--; grid(); } } }
    else if (k === KEY.TAB || k === KEY.RIGHT) cb = cb - T < 36 ? cb + 12 : cb - 36;
    else if (k === KEY.SHIFT_TAB || k === KEY.LEFT) cb = cb - T >= 12 ? cb - 12 : cb + 36;
    else if (k === KEY.HOME) { T = 1; cb = 1; grid(); }
    else if (k === KEY.END) { T = Math.max(1, N - 47); cb = N; grid(); }
    else if (k === KEY.PAGE_UP) { if (cb < 49) { T = 1; cb = 1; } else { cb -= 48; T = Math.max(1, T - 48); } grid(); }
    else if (k === KEY.PAGE_DOWN) { if (cb + 48 >= N) { T = Math.max(1, N - 47); cb = N; } else { cb += 48; T += 48; } grid(); }
    else if (k === KEY.F10) { rt.screen.hideCursor(); w.close(); clearMessage(rt); return true; }
    else if (k === KEY.ESCAPE) { rt.screen.hideCursor(); w.close(); clearMessage(rt); return false; }
    else if (k === KEY.SHIFT_F7) await printRelays(ctx, p, out, mask);
    if (cb > N) cb = N;
  }
}

/** Prints the relay table (Shift F7). Why: the operator keeps a paper copy of the setup. */
async function printRelays(ctx: ScreenContext, p: Production, out: number[], mask: Uint8Array[]) {
  await runPrint(ctx, 'Relay Assignment Data', 'Printing Relay Assignment Data of current Production!',
    `${ctx.engine.facilityName(p.facility)}-relays.txt`, pr => {
      pr.header('Relay Assignment Data');
      pr.write(`\r\n${pr.BOLD}`);
      pr.centred(true, 'Relay to Output Bus Assignments');
      pr.write('\r\n\n                Relay#  Bus#  Mnemonic  Overlay\n\r');
      pr.write(`                ${pr.UNDERLINE}${' '.repeat(30)}\n\r${pr.UNDERLINE_OFF}${pr.BOLD_OFF}\n`);
      for (let r = 1; r <= 12; r++) {
        const b = out[r - 1];
        if (valid(p, b)) pr.write(`                 ${String(r).padStart(2)}     ${padThree(b)}     ${p.mnemonic(b)}     ${p.overlay(b)}\n\r`);
        else pr.write(`                 ${String(r).padStart(2)}     ...     ....\n\r`);
      }
      pr.footer(21);
      for (let B = 1; B <= p.busCount; B += 48) {
        pr.header('Relay Assignment Data');
        pr.write(pr.BOLD);
        pr.write('          Input Mask                        Relay #                      \n\r');
        pr.write('        Bus  Mnemonic Ovly  1   2   3   4   5   6   7   8   9  10  11  12\n\r');
        pr.write(`${pr.LINES_PER_INCH_8}        ${pr.UNDERLINE}${' '.repeat(66)}\n\r${pr.UNDERLINE_OFF}${pr.BOLD_OFF}\n`);
        for (let b = B; b < B + 48; b++) {
          pr.write(`        ${String(b).padStart(3)}   ${b <= p.busCount ? p.mnemonic(b) : '    '}    ${b <= p.busCount ? p.overlay(b) : '    '}  `);
          for (let r = 0; r < 12; r++) pr.write(!valid(p, out[r]) ? '    ' : bit(mask[r], b) ? 'x   ' : '    ');
          pr.write('\r\n');
        }
        pr.write(`\r\n        ${pr.UNDERLINE}${' '.repeat(66)}\r\n\n${pr.UNDERLINE_OFF}${pr.BOLD}        Output Bus Assign: ${pr.BOLD_OFF}`);
        for (let r = 0; r < 12; r++) pr.write(valid(p, out[r]) ? `${padThree(out[r])} ` : '    ');
        pr.write('\r\n');
        pr.footer(53);
      }
    });
}
