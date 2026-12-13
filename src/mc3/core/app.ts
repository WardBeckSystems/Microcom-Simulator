/**
 * The MicroCOM III Assignment Software: the start, the title screen, the status panel and the main menu loop
 * (MCOM.EXE 1000:0000 / 00f0 / 0354). It is extended to the virtual matrix of 2048 ports and more.
 *
 * Why a separate file: this is the program's top level. The browser front end (web.ts), the terminal front end and
 * the tests (test/mc3/harness.ts) make an App and call `run`.
 */
import { clock, drawStatusPanel, notYet, refreshStatus, type Ctx } from './ctx';
import { EngineClient, type WsFactory } from './engine';
import { HELP } from './help';
import { K } from './keys';
import { Workspace } from './model';
import { Runtime, type Host } from './runtime';
import { assignmentMenu } from './screens/assign';
import { callArray, cameraArray, epcEditor, ifbEditor, relayEditor } from './screens/arrays';
import { matrixIndexTable } from './screens/indexTable';
import { keypadPrefix } from './screens/keypad';
import { overlayDefinition } from './screens/overlay';
import { peoplePlaces, productionSetup } from './screens/people';
import { copyProduction, goProduction, printerSetup, selectProduction } from './screens/prodsel';
import { dataLinkTest, transfer } from './screens/transfer';
import { clearMsg, confirm, helpWindow, menuBar, wopen, type BarItem } from './tcxl';

/** The version that the About box shows. Why: the title says Release 4.0. */
export const VERSION = '4.00';

/**
 * The options of an App: the engine URL and socket factory, the host, the server name and the first production. Why:
 * each front end gives its own socket and host.
 */
export interface AppOptions {
  url: string;
  factory: WsFactory;
  host?: Host;
  /** Shown in the status panel as "Matrix Engine:". */
  server?: string;
  /** 0-based production to start with. */
  production?: number;
  runtime?: Runtime;
}

/** The MicroCOM logo of the title screen, in block characters. Why: the title screen of MCOM.EXE shows it. */
const LOGO = [
  '█▀█▀█ ▀           █▀▀ █▀█ █▀█▀█  █ █ █',
  '█ █ █ █ █▀ █▀ █▀█ █   █ █ █ █ █  █ █ █',
  '█ █ █ █ █▄ █  █▄█ █▄▄ █▄█ █ █ █  █ █ █',
];

/**
 * One session of MicroCOM III: the runtime, the engine client, the workspace and the menus.
 *
 * Why: the front ends need one object that runs the whole program on a screen and a key source.
 */
export class App {
  readonly rt: Runtime;
  readonly eng: EngineClient;
  readonly ws: Workspace;
  readonly ctx: Ctx;
  private inMenu = false;
  private quit = false;
  /**
   * A production asked for from outside (goProduction) while a screen was open, and the production that was active
   * then. Why: it is applied when the main menu shows again, so that an open edit is not torn.
   */
  private pending: { f: number; from: number } | null = null;

  /**
   * Makes the runtime, the engine client and the workspace, and picks the first production. It is kept to the
   * engine's productions when the snapshot comes (run), not to 32 here: the venues' matrix has 150. Why: `run` needs
   * them ready.
   */
  constructor(o: AppOptions) {
    this.rt = o.runtime ?? new Runtime(o.host ?? {});
    if (o.host) this.rt.host = o.host;
    this.eng = new EngineClient(o.url, o.factory);
    this.ws = new Workspace(this.eng);
    const first = Math.floor(o.production ?? 0);
    this.ws.current = Number.isFinite(first) ? Math.max(0, first) : 0;
    this.ctx = { rt: this.rt, eng: this.eng, ws: this.ws, printer: { type: 0 }, server: o.server ?? o.url };
  }

  /** Draws the title screen and the status panel (1000:00f0). Why: the program shows it under the menus. */
  drawTitle() {
    const s = this.rt.screen;
    s.fill(0, 0, 24, 79, 0x70);
    s.put(1, 0, 0x70, '▀'.repeat(80));
    s.put(4, 21, 0x74, LOGO[0]);
    s.put(5, 21, 0x70, LOGO[1]);
    s.put(6, 21, 0x70, LOGO[2]);
    s.put(8, 20, 0x74, 'C O M M U N I C A T I O N S  S Y S T E M');
    s.put(9, 35, 0x70, 'Release 4.0');
    this.drawMatrixLine();
    drawStatusPanel(this.ctx);
  }

  /**
   * Draws the matrix line of the title as the engine reports it.
   *
   * Why: the size depends on the engine's profile (the venues: 9600 ports, 150 productions; classic: 2048, 32).
   */
  drawMatrixLine() {
    const pr = this.eng.profile;
    const what = pr ? `${pr.ports} Port Virtual Matrix - ${pr.facilities} Productions` : 'Virtual Matrix';
    this.rt.screen.put(11, 0, 0x70, ' '.repeat(80));
    this.rt.screen.put(11, Math.floor((80 - what.length) / 2), 0x78, what);
  }

  /** Shows the About box for 1 s (Alt-V, 1000:0b50). Why: the original has it. */
  async about() {
    const w = wopen(this.rt, 17, 10, 20, 43, 5, 0x2f, 0x2f);
    w.prints(0, 1, 0x24, 'MicroCOM III Assignment Software');
    w.prints(1, 10, 0x2f, `Version ${VERSION}`);
    w.prints(2, 1, 0x2f, 'Developed for WARD-BECK SYSTEMS');
    w.prints(3, 2, 0x2f, 'by WEITECH Computer Solutions');
    await this.rt.waitKey(1000);
    w.close();
  }

  /**
   * Wraps a menu action: it leaves the menu state, runs the action, then cleans up and enters the menu state again.
   *
   * Why: each screen must give back a clean status line and the menu's idle clock and Alt-P key.
   */
  private act(fn: () => Promise<unknown>, close = false): () => Promise<void | 'close'> {
    return async () => {
      this.inMenu = false;
      this.rt.idle = null;
      this.rt.onKey(K.ALT_P, null);
      try {
        await fn();
      } finally {
        clearMsg(this.rt);
        this.rt.screen.hideCursor();
        refreshStatus(this.ctx);
        this.enterMenu();
      }
      return close || this.quit ? 'close' : undefined;
    };
  }

  /**
   * Starts the clock and the Alt-P key (select production) of the main menu. Why: they work only while the menu
   * shows.
   */
  private enterMenu() {
    this.inMenu = true;
    this.rt.idle = () => clock(this.ctx);
    this.rt.onKey(K.ALT_P, async () => {
      this.inMenu = false;
      try { await selectProduction(this.ctx); } finally { refreshStatus(this.ctx); this.inMenu = true; this.applyPending(); }
    });
    this.applyPending();
  }

  /**
   * Switches the running software to production `f` (0-based), as Select Production does. While the main menu shows,
   * it switches at once; while a screen is open, it switches when the main menu shows again. Before the engine's
   * snapshot it only sets the production that the software starts with.
   *
   * Why: a place picked outside the software (the XTM's SPORTS / PLACES / PLACEMENT) shows its production at once.
   */
  goProduction(f: number): void {
    f = Math.floor(f);
    if (!Number.isFinite(f) || f < 0) return;
    if (!this.eng.connected || !this.eng.profile) {
      this.ws.current = f;
      if (this.inMenu) refreshStatus(this.ctx);
      return;
    }
    f = Math.min(f, this.eng.facilities - 1);
    if (this.inMenu) { this.pending = null; void goProduction(this.ctx, f); } else this.pending = { f, from: this.ws.current };
  }

  /**
   * Applies the production that goProduction kept while a screen was open. It is dropped when the user picked a
   * production of his own since then. Why: the main menu shows again.
   */
  private applyPending() {
    const p = this.pending;
    this.pending = null;
    if (!p || this.ws.current !== p.from || p.f === this.ws.current) return;
    void goProduction(this.ctx, p.f);
  }

  /**
   * Keeps the active production to the engine's productions. Why: a production saved or picked for a bigger matrix
   * must not point past the end of this one.
   */
  private keepInRange() {
    if (this.eng.profile && this.ws.current >= this.eng.facilities) this.ws.current = this.eng.facilities - 1;
  }

  /** Gives the main menu bar and its pull-down menus. Why: `menuBar` shows it in each pass of the main loop. */
  private menu(): BarItem[] {
    const c = this.ctx;
    const a = (fn: () => Promise<unknown>, close = false) => this.act(fn, close);
    return [
      { text: 'Define System', col: 3, hot: 0, help: 1, pull: { srow: 1, scol: 3, erow: 10, ecol: 25, barwidth: 21, init: 2, items: [
        { text: 'Matrix Index Table', hot: 0, help: 2, run: a(() => matrixIndexTable(c)) },
        { text: 'Keypad Prefix Codes', hot: 0, help: 3, run: a(() => keypadPrefix(c)) },
        { text: 'Overlay Definition', hot: 0, run: a(() => overlayDefinition(c)) },
        { text: 'IFB/PGM Sound', hot: 0, run: a(() => ifbEditor(c)) },
        { text: 'Camera Array', hot: 0, run: a(() => cameraArray(c)) },
        { text: 'Electronic Pegboard', hot: 0, run: a(() => epcEditor(c)) },
        { text: 'Call Array         ', hot: 5, run: a(() => callArray(c)) },
        { text: 'Relay Control      ', hot: 0, run: a(() => relayEditor(c)) },
      ] } },
      { text: 'Data Transfer', col: 20, hot: 5, help: 6, pull: { srow: 1, scol: 20, erow: 12, ecol: 42, barwidth: 22, init: 1, items: [
        { text: 'Index & Keypad      ', hot: 0, help: 6, run: a(() => transfer(c, 'index')) },
        { text: 'Matrix Index Overlay', hot: 0, help: 6, run: a(() => transfer(c, 'overlay')) },
        { text: 'Phantom Overlay     ', hot: 0, help: 6, run: a(() => transfer(c, 'phantom')) },
        { text: 'IFB/PGM Sound       ', hot: 1, help: 6, run: a(() => transfer(c, 'ifb')) },
        { text: 'Camera Array        ', hot: 0, help: 6, run: a(() => transfer(c, 'camera')) },
        { text: 'Electronic Pegboard ', hot: 0, help: 6, run: a(() => transfer(c, 'epc')) },
        { text: 'Call Array          ', hot: 5, help: 6, run: a(() => transfer(c, 'call')) },
        { text: 'Relay Control       ', hot: 0, help: 6, run: a(() => transfer(c, 'relay')) },
        { text: 'Terminal Assignment ', hot: 0, help: 6, run: a(() => transfer(c, 'terminal')) },
        { text: 'Whole Production    ', hot: 0, help: 6, run: a(() => transfer(c, 'all')) },
      ] } },
      { text: 'Terminal Assignments', col: 36, hot: 9, help: 1, pull: { srow: 1, scol: 36, erow: 7, ecol: 58, barwidth: 21, init: 1, items: [
        { text: 'Select Definition  ', hot: 0, help: 7, run: a(() => selectProduction(c)) },
        { text: 'Assignment Edit    ', hot: 11, help: 4, run: a(() => assignmentMenu(c, 1)) },
        { text: 'Terminal Group Edit', hot: 9, help: 8, run: a(() => assignmentMenu(c, 2)) },
        { text: 'Transfer Assignment', hot: 9, help: 6, run: a(() => assignmentMenu(c, 3)) },
        { text: 'Transfer Group     ', hot: 0, help: 6, run: a(() => assignmentMenu(c, 4)) },
      ] } },
      { text: 'Utilities', col: 60, hot: 0, help: 1, pull: { srow: 1, scol: 57, erow: 8, ecol: 77, barwidth: 20, init: 0, items: [
        { text: 'Select Production', hot: 0, help: 7, run: a(() => selectProduction(c), true) },
        { text: 'Production Setup ', hot: 0, run: a(() => productionSetup(c), true) },
        { text: 'People & Places  ', hot: 4, help: 5, run: a(() => peoplePlaces(c)) },
        { text: 'Copy Production  ', hot: 0, run: a(() => copyProduction(c)) },
        { text: 'Printer Setup    ', hot: 1, run: a(() => printerSetup(c)) },
        { text: 'Data Link Test   ', hot: 10, run: a(() => dataLinkTest(c)) },
      ] } },
      { text: 'Quit', col: 72, hot: 0, help: 1, pull: { srow: 1, scol: 72, erow: 4, ecol: 77, barwidth: 5, init: 0, items: [
        { text: 'No ', hot: 0, close: true },
        { text: 'Yes', hot: 0, run: a(() => this.confirmQuit()) },
      ] } },
    ];
  }

  /**
   * Asks for a confirmation when productions have changes that are not applied, then sets quit. Why: a quit must not
   * lose changes without a warning.
   */
  private async confirmQuit() {
    const dirty = this.ws.dirtyProductions();
    if (dirty.length) {
      const names = dirty.map(f => this.eng.fname(f)).join(' ');
      if (!await confirm(this.rt, 1, `Changes for ${names} not applied! <ENTER> quits anyway, any other key returns.`.slice(0, 79))) return;
    }
    this.quit = true;
  }

  /** Runs the main program (1000:0000). The promise resolves when the user quits. Why: the front ends await it. */
  async run(): Promise<void> {
    const { rt } = this;
    rt.onKey(K.F1, async () => helpWindow(rt, HELP[rt.helpCat] ?? null, rt.helpCat));
    rt.onKey(K.ALT_V, async () => this.about());
    rt.screen.hideCursor();
    this.drawTitle();
    this.eng.on(() => { this.keepInRange(); if (this.inMenu) { this.drawMatrixLine(); refreshStatus(this.ctx); } });
    this.eng.connect();
    while (!this.quit) {
      refreshStatus(this.ctx);
      this.enterMenu();
      await menuBar(rt, this.menu(), 2);
    }
    this.inMenu = false;
    rt.idle = null;
    this.eng.close();
    rt.host.quit?.();
  }
}

export { notYet };
