/**
 * Terminal Assignments (seg 19b2, spec 04): the bus list of Assignment Edit, Terminal Group Edit, Transfer
 * Assignment and Transfer Group, and the talent information box.
 *
 * MicroCOM III:
 * - The classic 7800-series terminals keep their MCOM key slots. They get one more page of matrix keys (engine
 *   extended keys, to each port of each production).
 * - The M7832, M7864 and M2026 panels show all their 32 or 64 keys.
 * - The talent (IFB/Mic) positions have no keys.
 *
 * Why a separate file: the bus list is the entry of the four Terminal Assignments items (app.ts). The key editor
 * (keyEditor.ts), the group editor (groupEditor.ts), the pickers (pickers.ts) and the station transfer (transfer.ts)
 * are in their own files. This file exports their items again, so that the imports from './assign' stay the same.
 */
import { pad2, pad3, production, type Ctx } from '../ctx';
import { K } from '../keys';
import type { Production } from '../model';
import { messageBox, msg, msgWait, wopen } from '../tcxl';
import { buildLayout, keyEditor, printTerminal } from './keyEditor';
import { groupEditor } from './groupEditor';
import { applyStations } from './transfer';

export { slotVal, extVal, cellText, resolve, buildLayout, storeLayout, bankArt, keyEditor } from './keyEditor';
export type { Val, CellKind, Cell } from './keyEditor';
export { mnemonicOf, codePicker, pickProduction } from './pickers';
export { groupEditor } from './groupEditor';
export { applyStations } from './transfer';

// ---------------------------------------------------------------------------------------------
// Talent positions (IFB/Mic ports 25-32).

/**
 * Shows the information box of a talent position: the person, the IFB number and its program. Why: a talent position
 * has no keys to edit, so Enter shows this.
 */
async function talentInfo(ctx: Ctx, p: Production, bus: number) {
  const n = ifbNumber(p, bus);
  const pgm = n ? p.cfg.ifb_pgm[n - 1] : 0;
  const meta = ctx.eng.meta[String(p.gid(bus))];
  await messageBox(ctx.rt, [
    `Talent Position ${p.mn(bus).trim() || pad3(bus)}  (Bus ${pad3(bus)})`,
    '',
    meta?.name ? `${meta.name}${meta.role ? ' - ' + meta.role : ''}` : 'IFB earpiece + talent microphone',
    `IFB ${n ? pad2(n) : '--'}   Program: ${pgm && pgm !== 0xff ? p.mn(pgm) + ' (bus ' + pad3(pgm) + ')' : 'none'}`,
    'Turret: MIC ON/OFF and cough key.',
    'The talent mic is listen-only (no talk keys).',
    '',
    'Press any key to continue.',
  ], 0x2f, 0x2e);
}

/**
 * Gives the IFB number (1 … 48) of a bus whose mnemonic is IFnn, else 0. Why: the talent box shows the IFB and its
 * program.
 */
export function ifbNumber(p: Production, bus: number): number {
  const mn = p.mn(bus);
  if (mn.slice(0, 2).toUpperCase() === 'IF' && /^\d+$/.test(mn.slice(2, 4).trim())) {
    const n = Number(mn.slice(2, 4));
    return n >= 1 && n <= 48 ? n : 0;
  }
  return 0;
}

// ---------------------------------------------------------------------------------------------
// The bus list (19b2:002c).

/**
 * Shows the bus list of one Terminal Assignments item (mode 1 edit, 2 group edit, 3 transfer assignment, 4 transfer
 * group).
 *
 * Why: the operator picks a terminal here. In modes 3 and 4, Space tags terminals, and Enter sends the tagged ones
 * (or the one under the cursor).
 */
export async function assignmentMenu(ctx: Ctx, mode: 1 | 2 | 3 | 4) {
  const { rt } = ctx;
  const p = await production(ctx);
  if (!p) return;
  const N = p.N;
  const tags = new Set<number>();
  const w = wopen(rt, mode + 3, 25, mode + 18, 55, 0, 0x2f, 0x2f);
  w.prints(0, 1, mode <= 2 ? 0x2f : 0x2e, 'Bus#  Code  Overlay Terminal');
  w.hline(1, 0, 30, 0, 0x2f);
  for (const c of [5, 12, 20]) w.vline(0, c, 14, 0, 0x2f);
  w.title(` ${ctx.eng.fname(p.f)} `, 2, 0x2f);
  const line = (attr: number, row: number, b: number) => {
    if (b < 1 || b > N) return;
    w.printc(row, 0, 0x28, tags.has(b) ? '♦' : ' ');
    w.prints(row, 1, attr, pad3(b));
    w.prints(row, 7, attr, p.mn(b));
    w.prints(row, 14, attr, p.ovl(b));
    w.prints(row, 21, attr, p.typeName(b));
  };
  let top = 1;
  let row = 2;
  const paint = () => { for (let i = 0; i < 12; i++) line(0x28, 2 + i, top + i); };
  paint();
  const helps: Record<number, [number, string]> = {
    1: [4, 'Press <ENTER> to Edit Terminal under Cursor, <F10> or <ESC> to EXIT!'],
    2: [4, '<ENTER> to Edit Group for Terminal under Cursor, <F10> or <ESC> to EXIT!'],
    3: [4, '<ENTER> to Transfer Data, <SPACE> to Tag Terminal, <F10> or <ESC> to EXIT!'],
    4: [4, '<ENTER> to Transfer Data, <SPACE> to Tag Terminal, <F10> or <ESC> to EXIT!'],
  };
  rt.helpCat = mode === 2 ? 8 : mode === 1 ? 4 : 6;
  const down = () => {
    const b = top + row - 2;
    if (b >= N) return;
    if (row < 13) row++; else { top++; paint(); }
  };
  for (;;) {
    const bus = top + row - 2;
    msg(rt, helps[mode][0], helps[mode][1], 0x47);
    line(0x1f, row, bus);
    rt.screen.hideCursor();
    const k = await rt.getKey();
    line(0x28, row, bus);
    if (k === K.ESC || k === K.F10) { w.close(); return; }
    if (k === K.DOWN || (k === ' ' && mode <= 2)) down();
    else if (k === K.UP) { if (bus > 1) { if (row > 2) row--; else { top--; paint(); } } }
    else if (k === K.HOME) { top = 1; row = 2; paint(); }
    else if (k === K.END) { top = Math.max(1, N - 11); row = 2 + (N - top); paint(); }
    else if (k === K.PGUP) { top = bus < 25 ? 1 : Math.max(1, top - 12); row = 2; paint(); }
    else if (k === K.PGDN) { top = top + 12 > N - 11 ? Math.max(1, N - 11) : top + 12; row = 2; paint(); }
    else if (k === ' ' && mode >= 3) {
      if (!p.hasTerminal(bus)) await msgWait(rt, 8, 'No Terminal associated with this Bus, any Key to continue!');
      else { if (tags.has(bus)) tags.delete(bus); else tags.add(bus); line(0x28, row, bus); down(); }
    } else if (k === K.SF7) {
      await printTerminal(ctx, p, bus, buildLayout(p, bus));
    } else if (k === K.ENTER) {
      if (!p.hasTerminal(bus) && !tags.size) {
        if (p.kind(bus) === 'ifb') await talentInfo(ctx, p, bus);
        else await msgWait(rt, 8, 'No Terminal associated with this Bus, any Key to continue!');
        continue;
      }
      if (mode === 1) { rt.helpCat = 4; await keyEditor(ctx, p, bus); rt.helpCat = 4; }
      else if (mode === 2) { rt.helpCat = 8; await groupEditor(ctx, p, bus); }
      else {
        const list = tags.size ? [...tags].sort((a, b) => a - b) : [bus];
        await applyStations(ctx, p, list, mode === 3 ? 'keys' : 'groups');
        tags.clear();
        paint();
      }
      paint();
    }
  }
}
