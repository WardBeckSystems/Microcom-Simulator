/**
 * The printouts (segment 2379). MicroCOM III "prints" to a text file: a browser download, or a file in the current
 * directory of the terminal. The file has printer control strings only for the Epson and LaserJet settings of
 * Printer Setup (the default is plain text).
 *
 * Why a separate file: each screen that has Shift F7 (print) uses the same page header, footer and confirm window.
 */
import type { ScreenContext } from './ctx';
import { KEY } from './keys';
import { clearMessage, message, openWindow, type TextWindow } from './tcxl';

/** The escape character of the printer control strings. Why: the Epson and LaserJet codes start with it. */
const ESCAPE = '\x1b';
/**
 * The control strings of each printer type: initialise, bold, bold off, underline, underline off, 6 and 8 lines
 * per inch. Why: type 0 (text file) has
 * none.
 */
const CODES: string[][] = [
  ['', '', '', '', '', '', ''],
  [`${ESCAPE}@`, `${ESCAPE}G`, `${ESCAPE}H`, `${ESCAPE}-1`, `${ESCAPE}-0`, `${ESCAPE}2`, `${ESCAPE}0`],
  [`${ESCAPE}E${ESCAPE}&l0o2A`, `${ESCAPE}(s3B`, `${ESCAPE}(s0B`, `${ESCAPE}&dD`, `${ESCAPE}&d@`, `${ESCAPE}&l6D`, `${ESCAPE}&l8D`],
];
/** The names of the printer types, as Printer Setup shows them. Why: the index is `PrinterSettings.type`. */
export const PRINTER_TYPES = ['Text File       ', 'Dot Matrix      ', 'LaserJet        '];

/**
 * The text of one printout, with the control strings of the selected printer. Why: the screens write their lines
 * into it.
 */
export class Printout {
  readonly context: ScreenContext;
  readonly codes: string[];
  out = '';
  page = 1;

  /** Picks the control strings of the printer type. Why: an unknown type prints plain text. */
  constructor(context: ScreenContext) {
    this.context = context;
    this.codes = CODES[context.printer.type] ?? CODES[0];
  }

  /** The printer reset string. Why: each printout starts with it. */
  get INITIALISE() { return this.codes[0]; }
  /** The bold-on string. Why: the header is bold. */
  get BOLD() { return this.codes[1]; }
  /** The bold-off string. Why: the header ends the bold. */
  get BOLD_OFF() { return this.codes[2]; }
  /** The underline-on string. Why: titles and the footer line are underlined. */
  get UNDERLINE() { return this.codes[3]; }
  /** The underline-off string. Why: ends the underline. */
  get UNDERLINE_OFF() { return this.codes[4]; }
  /** The 6 lines-per-inch string. Why: the header uses 6 lines per inch. */
  get LINES_PER_INCH_6() { return this.codes[5]; }
  /** The 8 lines-per-inch string. Why: the body and the footer use 8 lines per inch. */
  get LINES_PER_INCH_8() { return this.codes[6]; }

  /** Adds text to the printout. Why: all other methods write through it. */
  write(text: string) { this.out += text; }

  /** Writes a centred line, underlined when `underline` is true (2379:0524). Why: the titles are centred. */
  centred(underline: boolean, text: string) {
    this.write(' '.repeat(Math.floor((80 - text.length) / 2)));
    if (underline) this.write(this.UNDERLINE);
    this.write(text + '\r\n');
    if (underline) this.write(this.UNDERLINE_OFF);
  }

  /** Writes the page header (2379:031c, MicroCOM III words). Why: each page names the production and the date. */
  header(title: string) {
    const { engine, workspace, runtime } = this.context;
    const now = runtime.now();
    const date = `${String(now.getMonth() + 1).padStart(2, '0')}/${String(now.getDate()).padStart(2, '0')}/${String(now.getFullYear()).slice(2)}`;
    const facility = workspace.current;
    this.write(`${this.LINES_PER_INCH_6}\r\n\n${this.BOLD}`);
    this.centred(true, 'WBS MicroCOM III Communications System');
    this.write('\n');
    this.centred(true, title);
    this.write(this.BOLD_OFF);
    this.write(`\n        Production    : ${engine.facilityName(facility).padEnd(8)}    Ports          : ${String(engine.slice).padStart(3, '0')} of ${engine.profile?.ports ?? 2048}\r\n`);
    this.write(`        Name          : ${(engine.productionName(facility) || '-').padEnd(20)}  Site: ${engine.facilityMetadata[String(facility)]?.site ?? '-'}\r\n`);
    this.write(`        Printout Date:  ${date}\r\n\n`);
  }

  /**
   * Fills the page to line 58 and writes the footer with the page number (2379:0418). Why: each page ends the same
   * way.
   */
  footer(lines: number) {
    this.write(this.LINES_PER_INCH_8);
    this.write('\n'.repeat(Math.max(0, 58 - lines)));
    this.write(`        ${this.UNDERLINE}${' '.repeat(66)}\n\n\r${this.UNDERLINE_OFF}`);
    this.centred(false, `Page ${this.page++}`);
    this.write('\f');
  }
}

/**
 * Shows the print confirm window (2379:01b0). Gives the open window (the caller closes it), or null when the user
 * stops. Why: a print starts only on Enter.
 */
export async function printConfirm(context: ScreenContext): Promise<TextWindow | null> {
  const { runtime } = context;
  const window = openWindow(runtime, 11, 15, 14, 50, 0, 0x2f, 0x2f);
  window.prints(0, 4, 0x24, 'Press <ENTER> to continue!');
  window.prints(1, 2, 0x24, 'Any other Key aborts Printout.');
  message(runtime, 14, 'Press <ENTER> to Print Data, any other key to abort!');
  runtime.screen.hideCursor();
  runtime.flush();
  const key = await runtime.getKey();
  clearMessage(runtime);
  if (key !== KEY.ENTER) {
    runtime.beep();
    window.close();
    return null;
  }
  return window;
}

/**
 * Runs a printout: it asks for a confirmation, makes the text, sends it to the host and shows where it went. Why:
 * each print screen uses this flow.
 */
export async function runPrint(context: ScreenContext, what: string, rowMessage: string, file: string, build: (printout: Printout) => void) {
  const { runtime } = context;
  const window = await printConfirm(context);
  if (!window) return;
  window.prints(0, 0, 0x28, ` Printing ${what}`.padEnd(34));
  window.prints(1, 0, 0x24, '          Please wait.....       ');
  message(runtime, Math.max(0, Math.floor((80 - rowMessage.length) / 2)), rowMessage);
  const printout = new Printout(context);
  printout.write(printout.INITIALISE);
  build(printout);
  let where = file;
  try {
    where = (await runtime.host.print?.(file, printout.out)) ?? file;
  } catch (error) {
    where = `failed: ${(error as Error).message}`;
  }
  window.prints(1, 0, 0x28, '      Printout Complete!     ');
  message(runtime, 2, `Printout saved to ${where}`.slice(0, 76));
  await runtime.waitKey(1500);
  clearMessage(runtime);
  window.close();
}
