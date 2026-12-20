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
export function mnemonicOf(p: Production, f: number, bus: number): string {
  if (f === p.facility) return p.mnemonic(bus);
  return (p.engine.port(p.engine.globalPortId(f, bus))?.[3] ?? '').padEnd(4).slice(0, 4);
}

/**
 * Shows the F2 code picker (19b2:2650): 8 buses at a time. Left and Right change the production when allowed. Why:
 * the user picks a code without typing it.
 */
export async function codePicker(ctx: ScreenContext, p: Production, startProd: number | null): Promise<[number, number] | null> {
  const { runtime: rt, engine: eng } = ctx;
  let f = startProd ?? p.facility;
  const N = eng.slice;
  const w = openWindow(rt, 4, 3, 14, 20, 0, 0x1f, 0x1f);
  w.prints(0, 0, 0x47, 'Bus│Code│Overlay ');
  w.verticalLine(1, 3, 8, 0, 0x17);
  w.verticalLine(1, 8, 8, 0, 0x17);
  let top = 1;
  let row = 1;
  const line = (b: number, r: number, attr: number) => {
    const ovl = f === p.facility ? p.overlay(b) : (eng.port(eng.globalPortId(f, b))?.[4] ?? '').padEnd(4).slice(0, 4);
    w.prints(r, 0, attr, padThree(b));
    w.prints(r, 4, attr, mnemonicOf(p, f, b));
    w.prints(r, 10, attr, ovl + '   ');
  };
  const draw = () => {
    w.title(`${startProd === null ? '' : '◄'}${eng.facilityName(f)}${startProd === null ? '' : '►'}`, 2, 0x1f);
    for (let i = 0; i < 8; i++) line(top + i, i + 1, i + 1 === row ? 0x70 : 0x17);
  };
  message(rt, 12, `Press <ENTER> to select Code under cursor, <ESC> to abort!${startProd === null ? '' : ' </> Prod'}`);
  rt.screen.hideCursor();
  draw();
  for (;;) {
    const k = await rt.getKey();
    if (k === KEY.ENTER) { w.close(); clearMessage(rt); return [f, top + row - 1]; }
    if (k === KEY.ESCAPE) { w.close(); clearMessage(rt); return null; }
    if (k === KEY.DOWN) { if (row < 8) row++; else if (top + 8 <= N) top++; }
    else if (k === KEY.UP) { if (row > 1) row--; else if (top > 1) top--; }
    else if (k === KEY.HOME) { top = 1; row = 1; }
    else if (k === KEY.END) { top = N - 7; row = 8; }
    else if (k === KEY.PAGE_UP) { top = Math.max(1, top - 8); row = 1; }
    else if (k === KEY.PAGE_DOWN) { top = Math.min(N - 7, top + 8); row = 1; }
    else if ((k === KEY.LEFT || k === KEY.RIGHT) && startProd !== null) {
      f = (f + (k === KEY.RIGHT ? 1 : eng.facilities - 1)) % eng.facilities;
    } else if (isCharacter(k)) {
      // Go to the next code that starts with the letter.
      const u = k.toUpperCase();
      for (let i = 1; i <= N; i++) {
        const b = ((top + row - 2 + i) % N) + 1;
        if (mnemonicOf(p, f, b).startsWith(u)) { top = Math.min(Math.max(1, b - 7), N - 7); row = b - top + 1; break; }
      }
    } else continue;
    draw();
  }
}

/**
 * Shows the production pick list. Gives the production (0-based) or −1. Why: the production selector and F5 in the
 * key editor use it.
 */
export async function pickProduction(ctx: ScreenContext, cur: number, title: string): Promise<number> {
  const { engine: eng, workspace: ws } = ctx;
  const dirty = new Set(ws.dirtyProductions());
  const items = Array.from({ length: eng.facilities }, (_, f) =>
    `${eng.facilityName(f)}${dirty.has(f) ? '*' : ' '}${eng.productionName(f).padEnd(14).slice(0, 14)}`);
  message(ctx.runtime, 18, 'Select a Production, <ENTER> to confirm!');
  const r = await pickList(ctx.runtime, 3, 14, 20, 66, 0, 0x1f, 0x17, 0x2f, items, cur, { title: ` ${title} ` });
  clearMessage(ctx.runtime);
  return r;
}
