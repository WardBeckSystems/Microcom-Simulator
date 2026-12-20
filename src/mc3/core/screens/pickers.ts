/**
 * The pick lists of Terminal Assignments: the code picker (F2) and the production picker.
 *
 * Why a separate file: the key editor, the group editor, the call array (call.ts) and the production selector
 * (prodsel.ts) use them.
 */
import { padThree, type ScreenContext } from '../ctx';
import { isCharacter, KEY } from '../keys';
import type { Production } from '../model';
import { clearMessage, message, pickList, openWindow } from '../tcxl';

/**
 * Gives the mnemonic of a port of a production: from the working copy for the own production, else from the engine.
 * Why: keys can target other productions.
 */
export function mnemonicOf(production: Production, targetFacility: number, bus: number): string {
  if (targetFacility === production.facility) return production.mnemonic(bus);
  return (production.engine.port(production.engine.globalPortId(targetFacility, bus))?.[3] ?? '').padEnd(4).slice(0, 4);
}

/**
 * Shows the F2 code picker (19b2:2650): 8 buses at a time. Left and Right change the production when allowed. Why:
 * the user picks a code without typing it.
 */
export async function codePicker(context: ScreenContext, production: Production, startProduction: number | null): Promise<[number, number] | null> {
  const { runtime, engine } = context;
  let targetFacility = startProduction ?? production.facility;
  const busCount = engine.slice;
  const window = openWindow(runtime, 4, 3, 14, 20, 0, 0x1f, 0x1f);
  window.prints(0, 0, 0x47, 'Bus│Code│Overlay ');
  window.verticalLine(1, 3, 8, 0, 0x17);
  window.verticalLine(1, 8, 8, 0, 0x17);
  let top = 1;
  let row = 1;
  const line = (lineBus: number, lineRow: number, attribute: number) => {
    const overlay = targetFacility === production.facility ? production.overlay(lineBus) : (engine.port(engine.globalPortId(targetFacility, lineBus))?.[4] ?? '').padEnd(4).slice(0, 4);
    window.prints(lineRow, 0, attribute, padThree(lineBus));
    window.prints(lineRow, 4, attribute, mnemonicOf(production, targetFacility, lineBus));
    window.prints(lineRow, 10, attribute, overlay + '   ');
  };
  const draw = () => {
    window.title(`${startProduction === null ? '' : '◄'}${engine.facilityName(targetFacility)}${startProduction === null ? '' : '►'}`, 2, 0x1f);
    for (let index = 0; index < 8; index++) line(top + index, index + 1, index + 1 === row ? 0x70 : 0x17);
  };
  message(runtime, 12, `Press <ENTER> to select Code under cursor, <ESC> to abort!${startProduction === null ? '' : ' </> Prod'}`);
  runtime.screen.hideCursor();
  draw();
  for (;;) {
    const key = await runtime.getKey();
    if (key === KEY.ENTER) { window.close(); clearMessage(runtime); return [targetFacility, top + row - 1]; }
    if (key === KEY.ESCAPE) { window.close(); clearMessage(runtime); return null; }
    if (key === KEY.DOWN) { if (row < 8) row++; else if (top + 8 <= busCount) top++; }
    else if (key === KEY.UP) { if (row > 1) row--; else if (top > 1) top--; }
    else if (key === KEY.HOME) { top = 1; row = 1; }
    else if (key === KEY.END) { top = busCount - 7; row = 8; }
    else if (key === KEY.PAGE_UP) { top = Math.max(1, top - 8); row = 1; }
    else if (key === KEY.PAGE_DOWN) { top = Math.min(busCount - 7, top + 8); row = 1; }
    else if ((key === KEY.LEFT || key === KEY.RIGHT) && startProduction !== null) {
      targetFacility = (targetFacility + (key === KEY.RIGHT ? 1 : engine.facilities - 1)) % engine.facilities;
    } else if (isCharacter(key)) {
      // Go to the next code that starts with the letter.
      const upper = key.toUpperCase();
      for (let index = 1; index <= busCount; index++) {
        const candidateBus = ((top + row - 2 + index) % busCount) + 1;
        if (mnemonicOf(production, targetFacility, candidateBus).startsWith(upper)) { top = Math.min(Math.max(1, candidateBus - 7), busCount - 7); row = candidateBus - top + 1; break; }
      }
    } else continue;
    draw();
  }
}

/**
 * Shows the production pick list. Gives the production (0-based) or −1. Why: the production selector and F5 in the
 * key editor use it.
 */
export async function pickProduction(context: ScreenContext, current: number, title: string): Promise<number> {
  const { engine, workspace } = context;
  const dirty = new Set(workspace.dirtyProductions());
  const items = Array.from({ length: engine.facilities }, (_, facilityIndex) =>
    `${engine.facilityName(facilityIndex)}${dirty.has(facilityIndex) ? '*' : ' '}${engine.productionName(facilityIndex).padEnd(14).slice(0, 14)}`);
  message(context.runtime, 18, 'Select a Production, <ENTER> to confirm!');
  const result = await pickList(context.runtime, 3, 14, 20, 66, 0, 0x1f, 0x17, 0x2f, items, current, { title: ` ${title} ` });
  clearMessage(context.runtime);
  return result;
}
