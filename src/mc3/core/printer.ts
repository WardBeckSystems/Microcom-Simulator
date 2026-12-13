/**
 * The printouts (seg 2379). MicroCOM III "prints" to a text file: a browser download, or a file in the current
 * directory of the terminal. The file has printer control strings only for the Epson and LaserJet settings of
 * Printer Setup (the default is plain text).
 *
 * Why a separate file: each screen that has Shift F7 (print) uses the same page header, footer and confirm window.
 */
import type { Ctx } from './ctx';
import { K } from './keys';
import { clearMsg, msg, wopen, type Win } from './tcxl';

/** The escape character of the printer control strings. Why: the Epson and LaserJet codes start with it. */
const ESC = '\x1b';
/**
 * The control strings of each printer type: INIT, BOLD, NOBOLD, UL, NOUL, LPI6, LPI8. Why: type 0 (text file) has
 * none.
 */
const CODES: string[][] = [
  ['', '', '', '', '', '', ''],
  [`${ESC}@`, `${ESC}G`, `${ESC}H`, `${ESC}-1`, `${ESC}-0`, `${ESC}2`, `${ESC}0`],
  [`${ESC}E${ESC}&l0o2A`, `${ESC}(s3B`, `${ESC}(s0B`, `${ESC}&dD`, `${ESC}&d@`, `${ESC}&l6D`, `${ESC}&l8D`],
];
/** The names of the printer types, as Printer Setup shows them. Why: the index is `PrinterCfg.type`. */
export const PRINTER_TYPES = ['Text File       ', 'Dot Matrix      ', 'LaserJet        '];

/**
 * The text of one printout, with the control strings of the selected printer. Why: the screens write their lines
 * into it.
 */
export class Printout {
  readonly ctx: Ctx;
  readonly c: string[];
  out = '';
  page = 1;

  /** Picks the control strings of the printer type. Why: an unknown type prints plain text. */
  constructor(ctx: Ctx) {
    this.ctx = ctx;
    this.c = CODES[ctx.printer.type] ?? CODES[0];
  }

  /** The printer reset string. Why: each printout starts with it. */
  get INIT() { return this.c[0]; }
  /** The bold-on string. Why: the header is bold. */
  get BOLD() { return this.c[1]; }
  /** The bold-off string. Why: the header ends the bold. */
  get NOBOLD() { return this.c[2]; }
  /** The underline-on string. Why: titles and the footer line are underlined. */
  get UL() { return this.c[3]; }
  /** The underline-off string. Why: ends the underline. */
  get NOUL() { return this.c[4]; }
  /** The 6 lines-per-inch string. Why: the header uses 6 lpi. */
  get LPI6() { return this.c[5]; }
  /** The 8 lines-per-inch string. Why: the body and the footer use 8 lpi. */
  get LPI8() { return this.c[6]; }

  /** Adds text to the printout. Why: all other methods write through it. */
  w(s: string) { this.out += s; }

  /** Writes a centred line, underlined when `ul` is true (2379:0524). Why: the titles are centred. */
  centred(ul: boolean, s: string) {
    this.w(' '.repeat(Math.floor((80 - s.length) / 2)));
    if (ul) this.w(this.UL);
    this.w(s + '\r\n');
    if (ul) this.w(this.NOUL);
  }

  /** Writes the page header (2379:031c, MicroCOM III words). Why: each page names the production and the date. */
  header(title: string) {
    const { eng, ws, rt } = this.ctx;
    const d = rt.now();
    const date = `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${String(d.getFullYear()).slice(2)}`;
    const f = ws.current;
    this.w(`${this.LPI6}\r\n\n${this.BOLD}`);
    this.centred(true, 'WBS MicroCOM III Communications System');
    this.w('\n');
    this.centred(true, title);
    this.w(this.NOBOLD);
    this.w(`\n        Production    : ${eng.fname(f).padEnd(8)}    Ports          : ${String(eng.slice).padStart(3, '0')} of ${eng.profile?.ports ?? 2048}\r\n`);
    this.w(`        Name          : ${(eng.prodName(f) || '-').padEnd(20)}  Site: ${eng.facMeta[String(f)]?.site ?? '-'}\r\n`);
    this.w(`        Printout Date:  ${date}\r\n\n`);
  }

  /**
   * Fills the page to line 58 and writes the footer with the page number (2379:0418). Why: each page ends the same
   * way.
   */
  footer(lines: number) {
    this.w(this.LPI8);
    this.w('\n'.repeat(Math.max(0, 58 - lines)));
    this.w(`        ${this.UL}${' '.repeat(66)}\n\n\r${this.NOUL}`);
    this.centred(false, `Page ${this.page++}`);
    this.w('\f');
  }
}

/**
 * Shows the print confirm window (2379:01b0). Gives the open window (the caller closes it), or null when the user
 * stops. Why: a print starts only on Enter.
 */
export async function printConfirm(ctx: Ctx): Promise<Win | null> {
  const { rt } = ctx;
  const w = wopen(rt, 11, 15, 14, 50, 0, 0x2f, 0x2f);
  w.prints(0, 4, 0x24, 'Press <ENTER> to continue!');
  w.prints(1, 2, 0x24, 'Any other Key aborts Printout.');
  msg(rt, 14, 'Press <ENTER> to Print Data, any other key to abort!');
  rt.screen.hideCursor();
  rt.flush();
  const k = await rt.getKey();
  clearMsg(rt);
  if (k !== K.ENTER) {
    rt.beep();
    w.close();
    return null;
  }
  return w;
}

/**
 * Runs a printout: it asks for a confirmation, makes the text, sends it to the host and shows where it went. Why:
 * each print screen uses this flow.
 */
export async function runPrint(ctx: Ctx, what: string, rowMsg: string, file: string, build: (p: Printout) => void) {
  const { rt } = ctx;
  const w = await printConfirm(ctx);
  if (!w) return;
  w.prints(0, 0, 0x28, ` Printing ${what}`.padEnd(34));
  w.prints(1, 0, 0x24, '          Please wait.....       ');
  msg(rt, Math.max(0, Math.floor((80 - rowMsg.length) / 2)), rowMsg);
  const p = new Printout(ctx);
  p.w(p.INIT);
  build(p);
  let where = file;
  try {
    where = (await rt.host.print?.(file, p.out)) ?? file;
  } catch (e) {
    where = `failed: ${(e as Error).message}`;
  }
  w.prints(1, 0, 0x28, '      Printout Complete!     ');
  msg(rt, 2, `Printout saved to ${where}`.slice(0, 76));
  await rt.waitKey(1500);
  clearMsg(rt);
  w.close();
}
