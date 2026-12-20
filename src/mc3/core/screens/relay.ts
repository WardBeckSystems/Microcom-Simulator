/**
 * Define System ▸ Relay Control (segment 186a, specification 03 §4): 12 relays. Each relay has an output bus and a 240-bit input
 * mask. The engine closes the relay when a selected input talks to the output bus.
 *
 * Why a separate file: each Define System editor is its own screen. arrays.ts exports it to app.ts.
 */
import { padThree, loadProduction, type ScreenContext } from '../ctx';
import { KEY } from '../keys';
import type { Production } from '../model';
import { runPrint } from '../printer';
import { clearMessage, DIGITS, editField, message, openWindow } from '../tcxl';
import { parseInteger, commit, valid } from './arrayUtil';

/** Changes a hexadecimal mask into 30 bytes. Why: the engine keeps the mask as hexadecimal text. */
const toBytes = (hexadecimal: string) => {
  const bytes = new Uint8Array(30).fill(0xff);
  for (let index = 0; index < 30 && index * 2 + 2 <= hexadecimal.length; index++) bytes[index] = parseInt(hexadecimal.slice(index * 2, index * 2 + 2), 16);
  return bytes;
};
/** Changes 30 bytes into a hexadecimal mask. Why: the reverse of `toBytes`. */
const toHexadecimal = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
/** Tells if a bus is set in a mask. Why: the mask editor and the tests read bits. */
export const bit = (maskBytes: Uint8Array, bus: number) => !!((maskBytes[(bus - 1) >> 3] >> ((bus - 1) & 7)) & 1);

/** Runs the Relay Control editor until Escape or F10. Why: the operator sets which inputs close each relay. */
export async function relayEditor(context: ScreenContext) {
  const { runtime } = context;
  const production = await loadProduction(context);
  if (!production) return;
  let out: number[] = [];
  let mask: Uint8Array[] = [];
  const load = () => {
    out = production.configuration.relay_out.map(output => (valid(production, output) ? output : 0));
    mask = production.configuration.relay_mask.map(toBytes);
  };
  load();
  const save = () => {
    commit(production, 'relay_out', out.map((output, index) => (output === (production.configuration.relay_out[index] === 0xff ? 0 : production.configuration.relay_out[index]) ? production.configuration.relay_out[index] : output)));
    commit(production, 'relay_mask', mask.map((maskBytes, index) => (toHexadecimal(maskBytes) === production.configuration.relay_mask[index]?.toLowerCase() ? production.configuration.relay_mask[index] : toHexadecimal(maskBytes))));
  };
  const window = openWindow(runtime, 5, 10, 20, 26, 0, 0x2f, 0x2f);
  window.prints(0, 0, 0x2f, 'Relay Bus# Code');
  window.horizontalLine(1, 0, 16, 0, 0x2f);
  window.verticalLine(0, 5, 14, 0, 0x2f);
  window.verticalLine(0, 10, 14, 0, 0x2f);
  const line = (attribute: number, relay: number) => {
    window.prints(1 + relay, 1, attribute, padThree(relay));
    const outputBus = out[relay - 1];
    window.prints(1 + relay, 6, attribute, outputBus ? padThree(outputBus) : '   ');
    window.prints(1 + relay, 11, attribute, outputBus ? production.mnemonic(outputBus) : '    ');
  };
  for (let relay = 1; relay <= 12; relay++) line(0x28, relay);
  let relay = 1;
  for (;;) {
    message(runtime, 6, 'ENTER..Edit Relay Mask   Shft F6..Clear   F10..Save/End   ESC..Abort');
    line(0x1f, relay);
    runtime.screen.hideCursor();
    const key = await runtime.getKey();
    line(0x28, relay);
    if (key === KEY.ESCAPE) { window.close(); clearMessage(runtime); return; }
    if (key === KEY.F10) {
      message(runtime, 20, 'Saving Relay Definition Table, please wait!');
      save();
      await runtime.sleep(120);
      window.close(); clearMessage(runtime);
      return;
    }
    if (key === KEY.UP && relay > 1) relay--;
    else if (key === KEY.DOWN && relay < 12) relay++;
    else if (key === KEY.HOME) relay = 1;
    else if (key === KEY.END) relay = 12;
    else if (key === KEY.SHIFT_F6) { out[relay - 1] = 0; mask[relay - 1].fill(0xff); }
    else if (key === KEY.SHIFT_F7) await printRelays(context, production, out, mask);
    else if (key === KEY.ENTER) {
      if (await maskEditor(context, production, relay, out, mask)) {
        message(runtime, 20, 'Saving Relay Definition Table, please wait!');
        save();
        await runtime.sleep(120);
      }
      line(0x28, relay);
    }
  }
}

/**
 * Edits the output bus and the input mask of one relay (186a:0466). Gives true when the user pressed F10 (save all).
 * Why: Enter on a relay row opens it.
 */
async function maskEditor(context: ScreenContext, production: Production, relay: number, out: number[], mask: Uint8Array[]): Promise<boolean> {
  const { runtime } = context;
  const busCount = production.busCount;
  const maskBytes = mask[relay - 1];
  const window = openWindow(runtime, 2, 16, 20, 75, 0, 0x30, 0x30);
  window.prints(0, 0, 0x1f, ' Relay #:           Output Bus:         Bus Code:         ');
  window.prints(0, 10, 0x1c, padThree(relay));
  const showOut = () => {
    const outputBus = out[relay - 1];
    window.prints(0, 32, 0x1c, outputBus ? padThree(outputBus) : '   ');
    window.prints(0, 50, 0x1c, outputBus ? production.mnemonic(outputBus) : '    ');
  };
  showOut();
  window.prints(1, 0, 0x30, 'Bus# Code Sel  Bus# Code Sel  Bus# Code Sel  Bus# Code Sel');
  window.horizontalLine(2, 0, 58, 0, 0x30);
  for (const column of [4, 9, 13, 14, 19, 24, 28, 29, 34, 39, 43, 44, 49, 54]) window.verticalLine(1, column, 14, 0, 0x30);
  window.horizontalLine(15, 0, 58, 0, 0x30);
  window.prints(16, 3, 0x34, 'Press <SPACE> to Select/Deselect Bus under Cursor');
  let topBus = 1;
  let currentBus = 1;
  const positionOf = (cellBus: number): [number, number] => { const index = cellBus - topBus; return [3 + (index % 12), 1 + 15 * Math.floor(index / 12)]; };
  const cell = (cellBus: number, cursor: boolean) => {
    const [row, gridColumn] = positionOf(cellBus);
    window.prints(row, gridColumn, 0x31, padThree(cellBus));
    window.prints(row, gridColumn + 4, 0x31, cellBus <= busCount ? production.mnemonic(cellBus) : '    ');
    window.printCharacter(row, gridColumn + 10, cursor ? 0x1f : 0x31, bit(maskBytes, cellBus) ? 'x' : ' ');
  };
  const grid = () => { for (let cellBus = topBus; cellBus < topBus + 48; cellBus++) cell(cellBus, false); };
  grid();
  // Step 1: the output bus. (MicroCOM III: a relay that is not set starts blank, not with its relay number.)
  message(runtime, 8, 'Please enter new Output Bus Number or <ENTER> to continue!');
  const result = await editField(runtime, {
    row: window.top, column: window.left + 32, width: 3, value: out[relay - 1] ? padThree(out[relay - 1]) : '', charOk: DIGITS,
    validate: typed => parseInteger(typed) <= busCount,
  }, 0x1f, () => false, 0x1c);
  if (result.key === KEY.ESCAPE) { window.close(); clearMessage(runtime); return false; }
  out[relay - 1] = parseInteger(result.value);
  showOut();
  message(runtime, 6, 'Editing Relay Definition Table, press <F10> to end, <ESC> to abort!');
  const toggle = () => { const index = (currentBus - 1) >> 3; maskBytes[index] ^= 1 << ((currentBus - 1) & 7); };
  for (;;) {
    cell(currentBus, true);
    const [row, gridColumn] = positionOf(currentBus);
    window.cursor(row, gridColumn + 10);
    const key = await runtime.getKey();
    cell(currentBus, false);
    const down = () => { if (currentBus < busCount) { currentBus++; if (currentBus >= topBus + 48) { topBus++; grid(); } } };
    if (key === ' ') toggle();
    else if (key === KEY.ENTER) { toggle(); down(); }
    else if (key === KEY.DOWN) down();
    else if (key === KEY.UP) { if (currentBus > 1) { currentBus--; if (currentBus < topBus) { topBus--; grid(); } } }
    else if (key === KEY.TAB || key === KEY.RIGHT) currentBus = currentBus - topBus < 36 ? currentBus + 12 : currentBus - 36;
    else if (key === KEY.SHIFT_TAB || key === KEY.LEFT) currentBus = currentBus - topBus >= 12 ? currentBus - 12 : currentBus + 36;
    else if (key === KEY.HOME) { topBus = 1; currentBus = 1; grid(); }
    else if (key === KEY.END) { topBus = Math.max(1, busCount - 47); currentBus = busCount; grid(); }
    else if (key === KEY.PAGE_UP) { if (currentBus < 49) { topBus = 1; currentBus = 1; } else { currentBus -= 48; topBus = Math.max(1, topBus - 48); } grid(); }
    else if (key === KEY.PAGE_DOWN) { if (currentBus + 48 >= busCount) { topBus = Math.max(1, busCount - 47); currentBus = busCount; } else { currentBus += 48; topBus += 48; } grid(); }
    else if (key === KEY.F10) { runtime.screen.hideCursor(); window.close(); clearMessage(runtime); return true; }
    else if (key === KEY.ESCAPE) { runtime.screen.hideCursor(); window.close(); clearMessage(runtime); return false; }
    else if (key === KEY.SHIFT_F7) await printRelays(context, production, out, mask);
    if (currentBus > busCount) currentBus = busCount;
  }
}

/** Prints the relay table (Shift F7). Why: the operator keeps a paper copy of the setup. */
async function printRelays(context: ScreenContext, production: Production, out: number[], mask: Uint8Array[]) {
  await runPrint(context, 'Relay Assignment Data', 'Printing Relay Assignment Data of current Production!',
    `${context.engine.facilityName(production.facility)}-relays.txt`, pr => {
      pr.header('Relay Assignment Data');
      pr.write(`\r\n${pr.BOLD}`);
      pr.centred(true, 'Relay to Output Bus Assignments');
      pr.write('\r\n\n                Relay#  Bus#  Mnemonic  Overlay\n\r');
      pr.write(`                ${pr.UNDERLINE}${' '.repeat(30)}\n\r${pr.UNDERLINE_OFF}${pr.BOLD_OFF}\n`);
      for (let relay = 1; relay <= 12; relay++) {
        const outputBus = out[relay - 1];
        if (valid(production, outputBus)) pr.write(`                 ${String(relay).padStart(2)}     ${padThree(outputBus)}     ${production.mnemonic(outputBus)}     ${production.overlay(outputBus)}\n\r`);
        else pr.write(`                 ${String(relay).padStart(2)}     ...     ....\n\r`);
      }
      pr.footer(21);
      for (let bankStart = 1; bankStart <= production.busCount; bankStart += 48) {
        pr.header('Relay Assignment Data');
        pr.write(pr.BOLD);
        pr.write('          Input Mask                        Relay #                      \n\r');
        pr.write('        Bus  Mnemonic Ovly  1   2   3   4   5   6   7   8   9  10  11  12\n\r');
        pr.write(`${pr.LINES_PER_INCH_8}        ${pr.UNDERLINE}${' '.repeat(66)}\n\r${pr.UNDERLINE_OFF}${pr.BOLD_OFF}\n`);
        for (let maskBus = bankStart; maskBus < bankStart + 48; maskBus++) {
          pr.write(`        ${String(maskBus).padStart(3)}   ${maskBus <= production.busCount ? production.mnemonic(maskBus) : '    '}    ${maskBus <= production.busCount ? production.overlay(maskBus) : '    '}  `);
          for (let relayIndex = 0; relayIndex < 12; relayIndex++) pr.write(!valid(production, out[relayIndex]) ? '    ' : bit(mask[relayIndex], maskBus) ? 'x   ' : '    ');
          pr.write('\r\n');
        }
        pr.write(`\r\n        ${pr.UNDERLINE}${' '.repeat(66)}\r\n\n${pr.UNDERLINE_OFF}${pr.BOLD}        Output Bus Assign: ${pr.BOLD_OFF}`);
        for (let relayIndex = 0; relayIndex < 12; relayIndex++) pr.write(valid(production, out[relayIndex]) ? `${padThree(out[relayIndex])} ` : '    ');
        pr.write('\r\n');
        pr.footer(53);
      }
    });
}
