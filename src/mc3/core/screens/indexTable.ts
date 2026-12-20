/**
 * Define System ▸ Matrix Index Table (1de4:0004 / 062c, spec 02 §3.1 and §4.1) of the 64 ports of the active
 * production.
 *
 * MicroCOM III: the terminal types include the matrix panel models. An IFB/Mic port without a terminal shows as a
 * talent position.
 *
 * Why a separate file: the index table is one screen. app.ts opens it, and the other editors use its row filter.
 */
import { padThree, production, type ScreenContext } from '../ctx';
import { KEY, type Key } from '../keys';
import { MODEL_NAMES, TERM_NAMES, type Production } from '../model';
import { runPrint } from '../printer';
import { ASCII, clearMessage, form, message, pickList, openWindow, type TextWindow } from '../tcxl';

/**
 * Tells if a key ends the row form (filter 16b8:1a82). Why: the index table, the overlay editors and the arrays end a
 * field on these keys.
 */
export const FILTER_1A82 = (k: Key) => /^\{F([1-9]|10)\}$/.test(k) || k === KEY.SHIFT_F6 || k === KEY.SHIFT_F7
  || k === KEY.PAGE_UP || k === KEY.PAGE_DOWN || k === KEY.UP || k === KEY.DOWN || k === KEY.TAB || k === KEY.SHIFT_TAB
  || k === KEY.HOME || k === KEY.END;

/** The texts of the terminal type pick list: the terminal types, then the panel models. Why: one list for both. */
const TYPE_LIST = [...TERM_NAMES.map(t => t.padEnd(8)), ...MODEL_NAMES.map(m => m.padEnd(8))];

/** One row of the index table as the editor holds it. Why: the edit works on rows; `save` writes only the changes. */
interface Row { mn: string; ovl: string; attr: number; term: string; desc: string; model: string; kind: string }

/** Reads the rows of the production (index = bus). Why: the editor edits a copy. */
function load(p: Production): Row[] {
  const rows: Row[] = [{ mn: '', ovl: '    ', attr: 0, term: '0', desc: ' '.repeat(22), model: '', kind: '' }];
  for (let b = 1; b <= p.busCount; b++) {
    rows.push({ mn: p.mnemonic(b), ovl: p.overlay(b), attr: p.attribute(b), term: p.term(b), desc: p.description(b), model: p.model(b), kind: p.kind(b) });
  }
  return rows;
}

/** Gives the Type column of a row (the model, the terminal type, or Talent). Why: the table shows it. */
function typeText(r: Row): string {
  if (r.model) return r.model.padEnd(8);
  const t = TERM_NAMES[Number(r.term) & 0x0f] ?? '';
  return (t || (r.kind === 'ifb' ? 'Talent' : '')).padEnd(8);
}

/** Gives the priority digit (1 … 3) of an attribute. Why: the Prio column shows it. */
const prioChar = (a: number) => ' 123'[(a >> 3) & 3];
/** Gives 'x' or a blank. Why: the attribute columns show a mark. */
const x = (on: boolean) => (on ? 'x' : ' ');

/** Draws one row of the index table. Why: the editor draws the rows after each move and each edit. */
export function paintRow(w: TextWindow, attr: number, row: number, bus: number, r: Row | undefined) {
  const f = r ? [padThree(bus), r.mn, r.ovl, x(!!(r.attr & 0x40)), x(!!(r.attr & 0x80)), x(!!(r.attr & 0x20)),
    x(!!(r.attr & 0x02)), prioChar(r.attr), r.desc, typeText(r)]
    : ['   ', '    ', '    ', ' ', ' ', ' ', ' ', ' ', ' '.repeat(22), ' '.repeat(8)];
  [0, 4, 9, 14, 16, 18, 20, 22, 24, 48].forEach((c, i) => w.prints(row, c, attr, f[i]));
}

/**
 * Runs the Matrix Index Table editor until Esc or F10. Why: the operator names the ports and sets their attributes
 * and terminal types.
 */
export async function matrixIndexTable(ctx: ScreenContext) {
  const { runtime: rt } = ctx;
  const p = await production(ctx);
  if (!p) return;
  const N = p.busCount;
  let rows = load(p);

  // Window A: the keypad prefix codes (read only).
  const wa = openWindow(rt, 3, 64, 16, 76, 0, 0x30, 0x30);
  wa.prints(0, 0, 0x30, 'Prefix Code');
  wa.prints(1, 0, 0x30, 'Pri Key Sec');
  wa.horizontalLine(2, 0, 11, 0, 0x30);
  for (let k = 1; k <= 9; k++) {
    wa.prints(k + 2, 0, 0x34, (p.configuration.keypad[k - 1] ?? '').padEnd(4).slice(0, 4));
    wa.printCharacter(k + 2, 5, 0x30, String(k));
    wa.prints(k + 2, 7, 0x31, (p.configuration.keypad[k + 8] ?? '').padEnd(4).slice(0, 4));
  }
  // Window B: the index table.
  const w = openWindow(rt, 3, 2, 19, 59, 0, 0x30, 0x30);
  w.prints(0, 0, 0x30, 'Bus Mnem Ovly Attribute                         Terminal');
  w.prints(1, 0, 0x30, ' #  Code Code T L M I P       Description         Type  ');
  w.horizontalLine(2, 0, 56, 0, 0x30);
  for (const c of [3, 8, 13, 23, 47]) w.verticalLine(0, c, 15, 0, 0x30);
  for (const c of [15, 17, 19, 21]) w.verticalLine(1, c, 14, 0, 0x30);

  let bus = 1;
  let row = 3;
  const paintFrom = (top: number) => {
    for (let i = 0; i < 12; i++) paintRow(w, 0x31, 3 + i, top + i, top + i <= N ? rows[top + i] : undefined);
  };
  paintFrom(1);
  const down = () => {
    if (bus >= N) return;
    paintRow(w, 0x31, row, bus, rows[bus]);
    bus++;
    if (row < 14) row++; else paintFrom(bus - 11);
  };
  const up = () => {
    if (bus <= 1) return;
    paintRow(w, 0x31, row, bus, rows[bus]);
    bus--;
    if (row > 3) row--; else paintFrom(bus);
  };
  const close = () => { w.close(); wa.close(); };

  for (;;) {
    clearMessage(rt);
    message(rt, 1, 'F2..Select Terminal  F3..Set Attributes  F4..Copy  F10..Save/End  ESC..Abort');
    const r = rows[bus];
    paintRow(w, 0x1f, row, bus, r);
    const base = w.top + row;
    const res = await form(rt, [
      { row: base, column: w.left + 4, width: 4, value: r.mn, upper: true, charOk: ASCII },
      { row: base, column: w.left + 9, width: 4, value: r.ovl, upper: true, charOk: ASCII },
      { row: base, column: w.left + 24, width: 22, value: r.desc, charOk: ASCII },
    ], 0x1f, 0x1f, FILTER_1A82, 0, false);
    if (res.key === KEY.ESCAPE) {
      close();
      return;
    }
    r.mn = res.values[0].padEnd(4);
    r.ovl = res.values[1].padEnd(4);
    r.desc = res.values[2].padEnd(22);
    switch (res.key) {
      case KEY.ENTER: case KEY.DOWN: down(); break;
      case KEY.UP: up(); break;
      case KEY.HOME: bus = 1; row = 3; paintFrom(1); break;
      case KEY.END: bus = N; row = 14; paintFrom(Math.max(1, N - 11)); break;
      case KEY.PAGE_UP: {
        const top = bus < 25 ? 1 : Math.max(1, bus - (row - 3) - 12);
        paintFrom(top); bus = top; row = 3; break;
      }
      case KEY.PAGE_DOWN: {
        const t = bus - (row - 3);
        let top = t + 12;
        if (N < t + 24) top = Math.max(1, N - 11);
        paintFrom(top); bus = top; row = 3; break;
      }
      case KEY.F2: await pickType(ctx, w, row, r); break;
      case KEY.F3: await attrWalk(ctx, w, row, bus, r); break;
      case KEY.F4: if (copyIncrement(rows, bus)) down(); break;
      case KEY.SHIFT_F6:
        rows[bus] = { ...r, desc: ' '.repeat(22), ovl: '    ', attr: 0xc0, term: '0', model: '', mn: `$${padThree(bus)}`.slice(0, 4) };
        if (bus < N) down();
        break;
      case KEY.SHIFT_F7: await printIndex(ctx, p, rows); break;
      case KEY.F10:
        message(rt, 24, 'Saving Index Table, please wait!', 0x47);
        save(p, rows);
        await rt.sleep(150);
        clearMessage(rt);
        close();
        return;
      default: break;
    }
  }
}

/** Writes the changed fields of the rows into the working copy. Why: F10 saves the edit. */
function save(p: Production, rows: Row[]) {
  for (let b = 1; b <= p.busCount; b++) {
    const r = rows[b];
    // Change only the edited fields, so that the other ports keep the exact values of the engine.
    if (r.mn !== p.mnemonic(b)) p.configuration.mnemonic[b] = r.mn.padEnd(4).slice(0, 4);
    if (r.attr !== p.attribute(b)) p.configuration.attr[b] = r.attr;
    if (r.term !== p.term(b)) p.configuration.term[b] = r.term;
    if (r.desc !== p.description(b)) p.configuration.desc[b] = r.desc.replace(/\s+$/, '');
    if (r.ovl !== p.overlay(b)) { if (r.ovl.trim()) p.configuration.overlay[b] = r.ovl; else delete p.configuration.overlay[b]; }
    if (r.model !== p.model(b)) p.setModel(b, r.model || null);
  }
  p.touch('index');
}

/**
 * Lets the user pick the terminal type or the panel model of a row. Why: the Type column is a pick list, not a text
 * field.
 */
async function pickType(ctx: ScreenContext, w: TextWindow, row: number, r: Row) {
  const { runtime: rt } = ctx;
  message(rt, 18, 'Select a Terminal Type for current Bus!');
  const cur = r.model ? 10 + MODEL_NAMES.indexOf(r.model) : Number(r.term) & 0x0f;
  const top = w.top + row - 2;
  const choice = await pickList(rt, top, 59, Math.min(24, top + 6), 68, 0, 0x1f, 0x17, 0x2f, TYPE_LIST, cur);
  clearMessage(rt);
  if (choice < 0) return;
  if (choice === 0) {
    r.term = '0';
    r.model = '';
    r.attr &= 0xe7;
  } else {
    if (choice >= 10) r.model = MODEL_NAMES[choice - 10];
    else { r.term = String(choice); r.model = ''; }
    if (!(r.attr & 0x18)) r.attr |= 0x18;
  }
}

/**
 * Steps through the attribute columns of a row; Space toggles each attribute. Why: the attributes are bits, not
 * text.
 */
async function attrWalk(ctx: ScreenContext, w: TextWindow, row: number, bus: number, r: Row) {
  const { runtime: rt } = ctx;
  const steps: [number, number, string, number][] = [
    [14, 0x40, 'Press <SPACE> to Toggle Talk Attribute ON or OFF!', 16],
    [16, 0x80, 'Press <SPACE> to Toggle Listen Attribute ON or OFF!', 16],
    [18, 0x20, 'Press <SPACE> to Toggle Listen/Mute Attribute ON or OFF!', 14],
    [20, 0x02, 'Press <SPACE> to Toggle IFB Attribute ON or OFF!', 16],
  ];
  for (const [col, bit, prompt, mcol] of steps) {
    clearMessage(rt);
    message(rt, mcol, prompt);
    for (;;) {
      w.cursor(row, col);
      const k = await rt.getKey();
      if (k === ' ') { r.attr ^= bit; w.printCharacter(row, col, 0x1f, x(!!(r.attr & bit))); continue; }
      if (k === KEY.ENTER) break;
      if (k === KEY.ESCAPE || k === KEY.F10) { clearMessage(rt); rt.screen.hideCursor(); paintRow(w, 0x1f, row, bus, r); return; }
    }
  }
  clearMessage(rt);
  if (r.term === '0' && !r.model) {
    r.attr &= 0xe7;
  } else {
    message(rt, 16, 'Press <SPACE> to select IFB Priority 1, 2 or 3');
    let pr = (r.attr >> 3) & 3;
    for (;;) {
      w.cursor(row, 22);
      const k = await rt.getKey();
      if (k === ' ') { pr = pr >= 3 ? 1 : pr + 1; w.printCharacter(row, 22, 0x1f, ' 123'[pr]); continue; }
      if (k === KEY.ENTER || k === KEY.ESCAPE || k === KEY.F10) break;
    }
    r.attr = (r.attr & 0xe7) | (pr << 3);
  }
  clearMessage(rt);
  rt.screen.hideCursor();
  paintRow(w, 0x1f, row, bus, r);
}

/**
 * Copies the previous bus to this bus and increases the number in the mnemonic (F4, spec 02 §4.1). Gives true when it
 * copied. Why: the operator fills rows of similar ports fast.
 */
export function copyIncrement(rows: { mn: string; ovl: string; attr: number; term: string; desc: string; model?: string }[], bus: number): boolean {
  if (bus < 2) return false;
  const prev = rows[bus - 1];
  const p = prev.mn.padEnd(4).split('');
  if (p[3] === '9' && p[2] < '9') { p[3] = '0'; p[2] = String.fromCharCode(p[2].charCodeAt(0) + 1); }
  else if (p[3] >= '0' && p[3] <= '8') p[3] = String.fromCharCode(p[3].charCodeAt(0) + 1);
  else return false;
  const cur = rows[bus];
  cur.mn = p.join('');
  cur.ovl = '    ';
  cur.attr = prev.attr;
  cur.term = prev.term;
  if ('model' in prev) cur.model = prev.model;
  const s = prev.desc.replace(/\s+$/, '');
  const d = prev.desc.padEnd(22).split('');
  const n = s.length;
  if (n > 0) {
    const last = s[n - 1];
    const isD = (c: string | undefined) => !!c && c >= '0' && c <= '9';
    if (last >= '0' && last <= '8') d[n - 1] = String.fromCharCode(last.charCodeAt(0) + 1);
    else if (last === '9' && isD(s[n - 2])) { d[n - 1] = '0'; d[n - 2] = String.fromCharCode(s.charCodeAt(n - 2) + 1); }
    else if (last === '9' && n < 22) { d[n - 1] = '1'; d[n] = '0'; }
    else d[n - 1] = '?';
  }
  cur.desc = d.join('').slice(0, 22);
  return true;
}

/** Prints the index table (Shift F7). Why: the operator keeps a paper copy of the setup. */
async function printIndex(ctx: ScreenContext, p: Production, rows: Row[]) {
  await runPrint(ctx, 'Matrix Index Table Data', 'Printing Matrix Index Data of current Production!',
    `${ctx.engine.facilityName(p.facility)}-index.txt`, pr => {
      let bus = 1;
      while (bus <= p.busCount) {
        pr.header('Matrix Index Table');
        pr.write(pr.BOLD);
        pr.write('                            Attribute                            Terminal\n\r');
        pr.write('        Bus  Mnemonic Ovly  T L M I P      Description             Type\n\r');
        pr.write(`${pr.LINES_PER_INCH_8}        ${pr.UNDERLINE}${' '.repeat(66)}\n\r${pr.UNDERLINE_OFF}${pr.BOLD ? pr.BOLD_OFF : ''}\n`);
        let line = 0;
        for (; line < 48 && bus <= p.busCount; line++, bus++) {
          const r = rows[bus];
          pr.write(`        ${padThree(bus)}   ${r.mn}    ${r.ovl}  ${x(!!(r.attr & 0x40))} ${x(!!(r.attr & 0x80))} `
            + `${x(!!(r.attr & 0x20))} ${x(!!(r.attr & 0x02))} ${prioChar(r.attr)}   ${r.desc}   ${typeText(r)}\n\r`);
        }
        pr.footer(line + 1);
      }
    });
}
