/**
 * Define System ▸ Camera Array (segment 13c3, specification 03 §2): 24 isolated camera circuits (ISnn) and eight camera arrays CMA1 …
 * CMA8 of at most 12 isolated buses each, with the CPL (camera party line) and Sidetone flags.
 *
 * Why a separate file: each Define System editor is its own screen. arrays.ts exports it to app.ts.
 */
import { padThree, loadProduction, type ScreenContext } from '../ctx';
import { KEY } from '../keys';
import type { Production } from '../model';
import { runPrint } from '../printer';
import { ASCII, clearMessage, editField, message, openWindow } from '../tcxl';
import { commit, digitsTwoAndThree, pairLine, valid } from './arrayUtil';
import { FILTER_1A82 } from './indexTable';

/** Gives the label ISnn of isolated camera circuit `index`. Why: the screen and the printout show it. */
const isoLabel = (index: number) => `IS${String(index).padStart(2, '0')}`;

/**
 * Finds the isolated camera circuits: the bus with "CM" or "CAM" in its mnemonic and the circuit number in characters 3-4. Why: F7 (`ISO
 * Assign`) and an empty setup find them automatically.
 */
export function detectIso(production: Production): number[] {
  const iso = new Array(24).fill(0);
  for (let index = 1; index <= 24; index++) {
    for (let candidateBus = 1; candidateBus <= production.busCount; candidateBus++) {
      const mn = production.mnemonic(candidateBus);
      if ((mn.includes('CM') || mn.includes('CAM')) && digitsTwoAndThree(mn) === index) { iso[index - 1] = candidateBus; break; }
    }
  }
  return iso;
}

/**
 * Runs the Camera Array editor until Escape or F10. Why: the operator puts isolated camera buses into camera arrays and sets their
 * flags.
 */
export async function cameraArray(context: ScreenContext) {
  const { runtime } = context;
  const production = await loadProduction(context);
  if (!production) return;
  let iso = production.configuration.iso.map(member => (valid(production, member) ? member : 0));
  if (!iso.some(member => member)) iso = detectIso(production);
  const cam = production.configuration.cam.map(member => (valid(production, member) ? member : 0));
  const flags = production.configuration.cam_flags.map(flag => (flag === 0xff ? 0 : flag));
  /** Gives the array (1 … 8) that uses isolated circuit `index`, or 0 when it is free. */
  const used = (index: number) => {
    const isoBus = iso[index - 1];
    if (!isoBus) return 0;
    const key = cam.indexOf(isoBus);
    return key < 0 ? 0 : Math.floor(key / 12) + 1;
  };

  const av = openWindow(runtime, 2, 56, 18, 76, 0, 0x30, 0x30);
  av.prints(0, 1, 0x30, '    Available');
  av.prints(1, 1, 0x30, ' Camera Circuits ');
  av.horizontalLine(2, 0, 20, 0, 0x30);
  av.verticalLine(2, 4, 13, 0, 0x30);
  av.verticalLine(2, 9, 13, 2, 0x30);
  av.verticalLine(2, 14, 13, 0, 0x30);
  const drawAvail = () => {
    for (let index = 1; index <= 24; index++) {
      const cellRow = 3 + ((index - 1) % 12);
      const cellColumn = index <= 12 ? 0 : 10;
      const isoBus = iso[index - 1];
      if (!isoBus) { av.prints(cellRow, cellColumn, 0x38, isoLabel(index)); av.prints(cellRow, cellColumn + 5, 0x38, '    '); continue; }
      av.prints(cellRow, cellColumn, 0x31, isoLabel(index));
      av.prints(cellRow, cellColumn + 5, used(index) ? 0x38 : 0x3f, production.mnemonic(isoBus));
    }
  };

  const window = openWindow(runtime, 1, 8, 21, 53, 0, 0x30, 0x30);
  window.prints(0, 0, 0x30, 'CAM: CMA1 CMA2 CMA3 CMA4 CMA5 CMA6 CMA7 CMA8');
  window.prints(1, 0, 0x30, 'OVL:');
  for (let cameraGroup = 1; cameraGroup <= 8; cameraGroup++) window.prints(1, 5 * cameraGroup, 0x34, (production.configuration.phantom[15 + cameraGroup] ?? '').padEnd(4).slice(0, 4));
  window.horizontalLine(2, 0, 45, 0, 0x30);
  for (let column = 9; column <= 39; column += 5) window.verticalLine(0, column, 17, 0, 0x30);
  window.horizontalLine(17, 0, 45, 0, 0x30);
  window.verticalLine(0, 4, 18, 2, 0x30);
  window.prints(15, 1, 0x34, 'CPL');
  window.prints(16, 1, 0x34, 'ST');
  window.prints(18, 2, 0x30, 'F3..CPL   F5..Sidetone   F7..ISO Assign');
  for (let slot = 1; slot <= 12; slot++) window.prints(2 + slot, 1, 0x31, padThree(slot));
  const marks = (cameraGroup: number) => {
    const has = !!cam[(cameraGroup - 1) * 12];
    window.printCharacter(15, 5 * cameraGroup + 2, 0x34, has && flags[cameraGroup - 1] & 0x80 ? 'x' : ' ');
    window.printCharacter(16, 5 * cameraGroup + 2, 0x34, has && flags[cameraGroup - 1] & 0x01 ? 'x' : ' ');
  };
  const cell = (attribute: number, key: number) => {
    const cameraGroup = Math.floor((key - 1) / 12) + 1;
    const slot = ((key - 1) % 12) + 1;
    window.prints(2 + slot, 5 * cameraGroup, attribute, cam[key - 1] ? production.mnemonic(cam[key - 1]) : '    ');
    marks(cameraGroup);
  };
  const all = () => { for (let key = 1; key <= 96; key++) cell(0x31, key); drawAvail(); };
  all();

  let cameraGroup = 1;
  let windowRow = 3;
  const keyIndexOf = () => (cameraGroup - 1) * 12 + (windowRow - 2);
  const save = () => {
    commit(production, 'iso', iso);
    commit(production, 'cam', cam);
    commit(production, 'cam_flags', flags);
  };
  const close = () => { window.close(); av.close(); clearMessage(runtime); };
  const toggle = async (row: number, text: string, next: (flag: number) => number, chain: boolean): Promise<boolean> => {
    message(runtime, 8, text);
    if (!cam[(cameraGroup - 1) * 12]) return false;
    for (;;) {
      window.cursor(row, 5 * cameraGroup + 2);
      const key = await runtime.getKey();
      if (key === ' ') { flags[cameraGroup - 1] = next(flags[cameraGroup - 1]); marks(cameraGroup); continue; }
      if (chain && key === KEY.F5) return true;
      if (key === KEY.ENTER || key === KEY.ESCAPE || key === KEY.F10) return false;
    }
  };
  for (;;) {
    message(runtime, 2, '<TAB>..Next Array  <Shft TAB>..Prev Array  <F10>..Save/End  <ESC>..Abort');
    const key = keyIndexOf();
    cell(0x1f, key);
    const old = cam[key - 1];
    const result = await editField(runtime, {
      row: window.top + windowRow, column: window.left + 5 * cameraGroup, width: 4, value: old ? production.mnemonic(old) : '', upper: true, charOk: ASCII,
      validate: typed => !typed.trim() || iso.some(member => member && production.mnemonic(member) === typed.padEnd(4)),
    }, 0x1f, FILTER_1A82, 0x1f);
    if (result.key === KEY.ESCAPE) { close(); return; }
    const typed = result.value.padEnd(4);
    if (result.value.trim() && (!old || production.mnemonic(old) !== typed)) {
      const index = iso.findIndex((member, isoIndex) => member && production.mnemonic(member) === typed && !used(isoIndex + 1));
      if (index >= 0) cam[key - 1] = iso[index];
    }
    runtime.screen.hideCursor();
    cell(0x31, key);
    drawAvail();
    switch (result.key) {
      case KEY.TAB: case KEY.SHIFT_TAB:
        cameraGroup = result.key === KEY.TAB ? (cameraGroup % 8) + 1 : cameraGroup === 1 ? 8 : cameraGroup - 1;
        while (!cam[keyIndexOf() - 1] && windowRow > 3) windowRow--;
        break;
      case KEY.ENTER: case KEY.DOWN: if (windowRow < 14 && cam[key - 1]) windowRow++; break;
      case KEY.UP: if (windowRow > 3) windowRow--; break;
      case KEY.CONTROL_ENTER: case KEY.F10:
        message(runtime, 18, 'Saving CAMERA ARRAY Table - please wait!');
        save();
        await runtime.sleep(120);
        if (result.key === KEY.F10) { close(); return; }
        break;
      case KEY.F3: {
        const chain = await toggle(15, 'Press <SPACE> to toggle CPL Mode ON or OFF ,<ENTER> to accept.',
          flag => (flag === 0x80 ? 0 : flag === 0x81 ? 0x01 : flag === 0x01 ? 0x81 : 0x80), true);
        if (chain) await toggle(16, 'Press <SPACE> to toggle Sidetone ON or OFF ,<ENTER> to accept.',
          flag => (flag === 0x80 ? 0x81 : flag === 0x81 ? 0x80 : flag === 0x01 ? 0 : 0x01), false);
        runtime.screen.hideCursor();
        break;
      }
      case KEY.F5:
        await toggle(16, 'Press <SPACE> to toggle Sidetone ON or OFF ,<ENTER> to accept.',
          flag => (flag === 0x80 ? 0x81 : flag === 0x81 ? 0x80 : flag === 0x01 ? 0 : 0x01), false);
        runtime.screen.hideCursor();
        break;
      case KEY.F7: {
        // `ISO Assign`: find the isolated circuits again, and remove the array members that are not isolated buses.
        iso = detectIso(production);
        for (let cameraIndex = 0; cameraIndex < 96; cameraIndex++) if (cam[cameraIndex] && !iso.includes(cam[cameraIndex])) cam[cameraIndex] = 0;
        all();
        break;
      }
      case KEY.SHIFT_F6: {
        const base = (cameraGroup - 1) * 12;
        const slot = key - 1 - base;
        const cameraBlock = cam.slice(base, base + 12);
        cameraBlock.splice(slot, 1);
        cameraBlock.push(0);
        // Keep the array packed from slot 1.
        const packed = [...cameraBlock.filter(member => member), ...cameraBlock.filter(member => !member)];
        for (let slot = 0; slot < 12; slot++) cam[base + slot] = packed[slot];
        for (let slot = 1; slot <= 12; slot++) cell(0x31, base + slot);
        drawAvail();
        break;
      }
      case KEY.SHIFT_F7: await printCamera(context, production, iso, cam, flags); break;
      default: break;
    }
  }
}

/** Prints the isolated camera circuits and the camera arrays (Shift F7). Why: the operator keeps a paper copy of the setup. */
async function printCamera(context: ScreenContext, production: Production, iso: number[], cam: number[], flags: number[]) {
  const usedBy = (candidateBus: number) => { const key = cam.indexOf(candidateBus); return key < 0 ? 0 : Math.floor(key / 12) + 1; };
  await runPrint(context, 'Camera Array Data', 'Printing CAM/ISO Definition Data for current Production!',
    `${context.engine.facilityName(production.facility)}-camera.txt`, pr => {
      pr.header('CAM/ISO Definition Data');
      pr.write(pr.BOLD);
      pr.centred(true, 'Available Camera Circuits');
      pr.write('\r\n\n                          Camera                 Current');
      pr.write('\r\n           ISO#    Bus#  Mnemonic   Overlay     Assignment  Avail.');
      pr.write(`\r\n           ${pr.UNDERLINE}${' '.repeat(55)}\r\n\n${pr.UNDERLINE_OFF}${pr.BOLD_OFF}`);
      let lines = 13;
      for (let index = 1; index <= 24; index++) {
        const isoBus = iso[index - 1];
        if (!valid(production, isoBus)) pr.write(`           ${isoLabel(index)}`);
        else {
          const usingGroup = usedBy(isoBus);
          const assign = usingGroup ? `CMA${usingGroup}` : '....';
          pr.write(`           ${isoLabel(index)}     ${padThree(isoBus)}    ${production.mnemonic(isoBus)}      ${production.overlay(isoBus)}          ${assign}      ${usingGroup ? ' ' : 'Y'}`);
        }
        pr.write('\n\r');
        lines++;
      }
      pr.footer(lines);
      for (const pair of [[1, 3], [5, 7]]) {
        lines = 30;
        pr.header('CAM/ISO Definition Data');
        pr.write(`${pr.BOLD}\r\n\n`);
        pr.centred(true, 'Camera Array Assignments');
        pr.write(pr.BOLD_OFF);
        for (const cameraGroup of pair) {
          const phantomOverlay = (phantomIndex: number) => (production.configuration.phantom[15 + phantomIndex] ?? '').padEnd(4).slice(0, 4);
          const yesNo = (yes: boolean) => (yes ? 'YES' : 'NO ');
          pr.write('\r\n\n');
          pr.write(`        Array: CMA${cameraGroup}  Overlay:  ${phantomOverlay(cameraGroup)}        Array: CMA${cameraGroup + 1}  Overlay:  ${phantomOverlay(cameraGroup + 1)}\r\n`);
          pr.write(`        CPL:   ${yesNo(!!(flags[cameraGroup - 1] & 0x80))}   Sidetone: ${yesNo(!!(flags[cameraGroup - 1] & 1))}`);
          pr.write(`         CPL:   ${yesNo(!!(flags[cameraGroup] & 0x80))}   Sidetone: ${yesNo(!!(flags[cameraGroup] & 1))}\r\n\n`);
          pr.write(`${pr.BOLD}        Bus#  Mnemonic  Overlay            Bus#  Mnemonic  Overlay\r\n`);
          pr.write(`        ${pr.UNDERLINE}${' '.repeat(61)}\r\n\n${pr.UNDERLINE_OFF}${pr.BOLD_OFF}`);
          for (let slot = 1; slot <= 12; slot++) { pairLine(pr, production, cam[(cameraGroup - 1) * 12 + slot - 1], cam[cameraGroup * 12 + slot - 1]); lines++; }
        }
        pr.write('\n\n        CPL .... Camera Party Line\r');
        pr.footer(lines + 2);
      }
    });
}
