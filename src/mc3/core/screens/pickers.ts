/**
 * The pick lists of Terminal Assignments: the code picker (F2) and the production picker.
 *
 * Why a separate file: the key editor, the group editor, the call array (call.ts) and the production selector
 * (prodsel.ts) use them.
 */
import { pad3, type Ctx } from '../ctx';
import { isChar, K } from '../keys';
import type { Production } from '../model';
import { clearMsg, msg, pickList, wopen } from '../tcxl';

/**
 * Gives the mnemonic of a port of a production: from the working copy for the own production, else from the engine.
 * Why: keys can target other productions.
 */
export function mnemonicOf(p: Production, f: number, bus: number): string {
  if (f === p.f) return p.mn(bus);
  return (p.eng.port(p.eng.gid(f, bus))?.[3] ?? '').padEnd(4).slice(0, 4);
}

/**
 * Shows the F2 code picker (19b2:2650): 8 buses at a time. Left and Right change the production when allowed. Why:
 * the user picks a code without typing it.
 */
export async function codePicker(ctx: Ctx, p: Production, startProd: number | null): Promise<[number, number] | null> {
  const { rt, eng } = ctx;
  let f = startProd ?? p.f;
  const N = eng.slice;
  const w = wopen(rt, 4, 3, 14, 20, 0, 0x1f, 0x1f);
  w.prints(0, 0, 0x47, 'Bus│Code│Overlay ');
  w.vline(1, 3, 8, 0, 0x17);
  w.vline(1, 8, 8, 0, 0x17);
  let top = 1;
  let row = 1;
  const line = (b: number, r: number, attr: number) => {
    const ovl = f === p.f ? p.ovl(b) : (eng.port(eng.gid(f, b))?.[4] ?? '').padEnd(4).slice(0, 4);
    w.prints(r, 0, attr, pad3(b));
    w.prints(r, 4, attr, mnemonicOf(p, f, b));
    w.prints(r, 10, attr, ovl + '   ');
  };
  const draw = () => {
    w.title(`${startProd === null ? '' : '◄'}${eng.fname(f)}${startProd === null ? '' : '►'}`, 2, 0x1f);
    for (let i = 0; i < 8; i++) line(top + i, i + 1, i + 1 === row ? 0x70 : 0x17);
  };
  msg(rt, 12, `Press <ENTER> to select Code under cursor, <ESC> to abort!${startProd === null ? '' : ' </> Prod'}`);
  rt.screen.hideCursor();
  draw();
  for (;;) {
    const k = await rt.getKey();
    if (k === K.ENTER) { w.close(); clearMsg(rt); return [f, top + row - 1]; }
    if (k === K.ESC) { w.close(); clearMsg(rt); return null; }
    if (k === K.DOWN) { if (row < 8) row++; else if (top + 8 <= N) top++; }
    else if (k === K.UP) { if (row > 1) row--; else if (top > 1) top--; }
    else if (k === K.HOME) { top = 1; row = 1; }
    else if (k === K.END) { top = N - 7; row = 8; }
    else if (k === K.PGUP) { top = Math.max(1, top - 8); row = 1; }
    else if (k === K.PGDN) { top = Math.min(N - 7, top + 8); row = 1; }
    else if ((k === K.LEFT || k === K.RIGHT) && startProd !== null) {
      f = (f + (k === K.RIGHT ? 1 : eng.facilities - 1)) % eng.facilities;
    } else if (isChar(k)) {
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
export async function pickProduction(ctx: Ctx, cur: number, title: string): Promise<number> {
  const { eng, ws } = ctx;
  const dirty = new Set(ws.dirtyProductions());
  const items = Array.from({ length: eng.facilities }, (_, f) =>
    `${eng.fname(f)}${dirty.has(f) ? '*' : ' '}${eng.prodName(f).padEnd(14).slice(0, 14)}`);
  msg(ctx.rt, 18, 'Select a Production, <ENTER> to confirm!');
  const r = await pickList(ctx.rt, 3, 14, 20, 66, 0, 0x1f, 0x17, 0x2f, items, cur, { title: ` ${title} ` });
  clearMsg(ctx.rt);
  return r;
}
