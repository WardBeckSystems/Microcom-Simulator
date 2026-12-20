/**
 * The MicroCOM III Assignment Software: the start, the title screen, the status panel and the main menu loop
 * (MCOM.EXE 1000:0000 / 00f0 / 0354). It is extended to the virtual matrix of 2048 ports and more.
 *
 * Why a separate file: this is the program's top level. The browser front end (web.ts), the terminal front end and
 * the tests (test/mc3/harness.ts) make an App and call `run`.
 */
import { clock, drawStatusPanel, notYet, refreshStatus, type ScreenContext } from './ctx';
import { EngineClient, type WebSocketFactory } from './engine';
import { HELP } from './help';
import { KEY } from './keys';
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
import { clearMessage, confirm, helpWindow, menuBar, openWindow, type BarItem } from './tcxl';

/** The version that the About box shows. Why: the title says Release 4.0. */
export const VERSION = '4.00';

/**
 * The options of an App: the engine URL (Uniform Resource Locator) and socket factory, the host, the server name and the first production. Why:
 * each front end gives its own socket and host.
 */
export interface AppOptions {
  url: string;
  factory: WebSocketFactory;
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
  readonly runtime: Runtime;
  readonly engine: EngineClient;
  readonly workspace: Workspace;
  readonly context: ScreenContext;
  private inMenu = false;
  private quit = false;
  /**
   * A production asked for from outside (goProduction) while a screen was open, and the production that was active
   * then. Why: it is applied when the main menu shows again, so that an open edit is not torn.
   */
  private pending: { facility: number; from: number } | null = null;

  /**
   * Makes the runtime, the engine client and the workspace, and picks the first production. It is kept to the
   * engine's productions when the snapshot comes (run), not to 32 here: the venues' matrix has 150. Why: `run` needs
   * them ready.
   */
  constructor(options: AppOptions) {
    this.runtime = options.runtime ?? new Runtime(options.host ?? {});
    if (options.host) this.runtime.host = options.host;
    this.engine = new EngineClient(options.url, options.factory);
    this.workspace = new Workspace(this.engine);
    const first = Math.floor(options.production ?? 0);
    this.workspace.current = Number.isFinite(first) ? Math.max(0, first) : 0;
    this.context = { runtime: this.runtime, engine: this.engine, workspace: this.workspace, printer: { type: 0 }, server: options.server ?? options.url };
  }

  /** Draws the title screen and the status panel (1000:00f0). Why: the program shows it under the menus. */
  drawTitle() {
    const screen = this.runtime.screen;
    screen.fill(0, 0, 24, 79, 0x70);
    screen.put(1, 0, 0x70, '▀'.repeat(80));
    screen.put(4, 21, 0x74, LOGO[0]);
    screen.put(5, 21, 0x70, LOGO[1]);
    screen.put(6, 21, 0x70, LOGO[2]);
    screen.put(8, 20, 0x74, 'C O M M U N I C A T I O N S  S Y S T E M');
    screen.put(9, 35, 0x70, 'Release 4.0');
    this.drawMatrixLine();
    drawStatusPanel(this.context);
  }

  /**
   * Draws the matrix line of the title as the engine reports it.
   *
   * Why: the size depends on the engine's profile (the venues: 9600 ports, 150 productions; classic: 2048, 32).
   */
  drawMatrixLine() {
    const pr = this.engine.profile;
    const what = pr ? `${pr.ports} Port Virtual Matrix - ${pr.facilities} Productions` : 'Virtual Matrix';
    this.runtime.screen.put(11, 0, 0x70, ' '.repeat(80));
    this.runtime.screen.put(11, Math.floor((80 - what.length) / 2), 0x78, what);
  }

  /** Shows the About box for 1 seconds (Alt-V, 1000:0b50). Why: the original has it. */
  async about() {
    const window = openWindow(this.runtime, 17, 10, 20, 43, 5, 0x2f, 0x2f);
    window.prints(0, 1, 0x24, 'MicroCOM III Assignment Software');
    window.prints(1, 10, 0x2f, `Version ${VERSION}`);
    window.prints(2, 1, 0x2f, 'Developed for WARD-BECK SYSTEMS');
    window.prints(3, 2, 0x2f, 'by WEITECH Computer Solutions');
    await this.runtime.waitKey(1000);
    window.close();
  }

  /**
   * Wraps a menu action: it leaves the menu state, runs the action, then cleans up and enters the menu state again.
   *
   * Why: each screen must give back a clean status line and the menu's idle clock and Alt-P key.
   */
  private act(action: () => Promise<unknown>, close = false): () => Promise<void | 'close'> {
    return async () => {
      this.inMenu = false;
      this.runtime.idle = null;
      this.runtime.onKey(KEY.ALTERNATE_P, null);
      try {
        await action();
      } finally {
        clearMessage(this.runtime);
        this.runtime.screen.hideCursor();
        refreshStatus(this.context);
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
    this.runtime.idle = () => clock(this.context);
    this.runtime.onKey(KEY.ALTERNATE_P, async () => {
      this.inMenu = false;
      try { await selectProduction(this.context); } finally { refreshStatus(this.context); this.inMenu = true; this.applyPending(); }
    });
    this.applyPending();
  }

  /**
   * Switches the running software to production `f` (0-based), as Select Production does. While the main menu shows,
   * it switches at once; while a screen is open, it switches when the main menu shows again. Before the engine's
   * snapshot it only sets the production that the software starts with.
   *
   * Why: a place picked outside the software (the XTM (Ward-Beck XTM console) SPORTS / PLACES / PLACEMENT) shows its production at once.
   */
  goProduction(facility: number): void {
    facility = Math.floor(facility);
    if (!Number.isFinite(facility) || facility < 0) return;
    if (!this.engine.connected || !this.engine.profile) {
      this.workspace.current = facility;
      if (this.inMenu) refreshStatus(this.context);
      return;
    }
    facility = Math.min(facility, this.engine.facilities - 1);
    if (this.inMenu) { this.pending = null; void goProduction(this.context, facility); } else this.pending = { facility, from: this.workspace.current };
  }

  /**
   * Applies the production that goProduction kept while a screen was open. It is dropped when the user picked a
   * production of his own since then. Why: the main menu shows again.
   */
  private applyPending() {
    const pending = this.pending;
    this.pending = null;
    if (!pending || this.workspace.current !== pending.from || pending.facility === this.workspace.current) return;
    void goProduction(this.context, pending.facility);
  }

  /**
   * Keeps the active production to the engine's productions. Why: a production saved or picked for a bigger matrix
   * must not point past the end of this one.
   */
  private keepInRange() {
    if (this.engine.profile && this.workspace.current >= this.engine.facilities) this.workspace.current = this.engine.facilities - 1;
  }

  /** Gives the main menu bar and its pull-down menus. Why: `menuBar` shows it in each pass of the main loop. */
  private menu(): BarItem[] {
    const context = this.context;
    const act = (action: () => Promise<unknown>, close = false) => this.act(action, close);
    return [
      { text: 'Define System', column: 3, hot: 0, help: 1, pull: { startRow: 1, startColumn: 3, endRow: 10, endColumn: 25, barWidth: 21, initialIndex: 2, items: [
        { text: 'Matrix Index Table', hot: 0, help: 2, run: act(() => matrixIndexTable(context)) },
        { text: 'Keypad Prefix Codes', hot: 0, help: 3, run: act(() => keypadPrefix(context)) },
        { text: 'Overlay Definition', hot: 0, run: act(() => overlayDefinition(context)) },
        { text: 'IFB/PGM Sound', hot: 0, run: act(() => ifbEditor(context)) },
        { text: 'Camera Array', hot: 0, run: act(() => cameraArray(context)) },
        { text: 'Electronic Pegboard', hot: 0, run: act(() => epcEditor(context)) },
        { text: 'Call Array         ', hot: 5, run: act(() => callArray(context)) },
        { text: 'Relay Control      ', hot: 0, run: act(() => relayEditor(context)) },
      ] } },
      { text: 'Data Transfer', column: 20, hot: 5, help: 6, pull: { startRow: 1, startColumn: 20, endRow: 12, endColumn: 42, barWidth: 22, initialIndex: 1, items: [
        { text: 'Index & Keypad      ', hot: 0, help: 6, run: act(() => transfer(context, 'index')) },
        { text: 'Matrix Index Overlay', hot: 0, help: 6, run: act(() => transfer(context, 'overlay')) },
        { text: 'Phantom Overlay     ', hot: 0, help: 6, run: act(() => transfer(context, 'phantom')) },
        { text: 'IFB/PGM Sound       ', hot: 1, help: 6, run: act(() => transfer(context, 'ifb')) },
        { text: 'Camera Array        ', hot: 0, help: 6, run: act(() => transfer(context, 'camera')) },
        { text: 'Electronic Pegboard ', hot: 0, help: 6, run: act(() => transfer(context, 'epc')) },
        { text: 'Call Array          ', hot: 5, help: 6, run: act(() => transfer(context, 'call')) },
        { text: 'Relay Control       ', hot: 0, help: 6, run: act(() => transfer(context, 'relay')) },
        { text: 'Terminal Assignment ', hot: 0, help: 6, run: act(() => transfer(context, 'terminal')) },
        { text: 'Whole Production    ', hot: 0, help: 6, run: act(() => transfer(context, 'all')) },
      ] } },
      { text: 'Terminal Assignments', column: 36, hot: 9, help: 1, pull: { startRow: 1, startColumn: 36, endRow: 7, endColumn: 58, barWidth: 21, initialIndex: 1, items: [
        { text: 'Select Definition  ', hot: 0, help: 7, run: act(() => selectProduction(context)) },
        { text: 'Assignment Edit    ', hot: 11, help: 4, run: act(() => assignmentMenu(context, 1)) },
        { text: 'Terminal Group Edit', hot: 9, help: 8, run: act(() => assignmentMenu(context, 2)) },
        { text: 'Transfer Assignment', hot: 9, help: 6, run: act(() => assignmentMenu(context, 3)) },
        { text: 'Transfer Group     ', hot: 0, help: 6, run: act(() => assignmentMenu(context, 4)) },
      ] } },
      { text: 'Utilities', column: 60, hot: 0, help: 1, pull: { startRow: 1, startColumn: 57, endRow: 8, endColumn: 77, barWidth: 20, initialIndex: 0, items: [
        { text: 'Select Production', hot: 0, help: 7, run: act(() => selectProduction(context), true) },
        { text: 'Production Setup ', hot: 0, run: act(() => productionSetup(context), true) },
        { text: 'People & Places  ', hot: 4, help: 5, run: act(() => peoplePlaces(context)) },
        { text: 'Copy Production  ', hot: 0, run: act(() => copyProduction(context)) },
        { text: 'Printer Setup    ', hot: 1, run: act(() => printerSetup(context)) },
        { text: 'Data Link Test   ', hot: 10, run: act(() => dataLinkTest(context)) },
      ] } },
      { text: 'Quit', column: 72, hot: 0, help: 1, pull: { startRow: 1, startColumn: 72, endRow: 4, endColumn: 77, barWidth: 5, initialIndex: 0, items: [
        { text: 'No ', hot: 0, close: true },
        { text: 'Yes', hot: 0, run: act(() => this.confirmQuit()) },
      ] } },
    ];
  }

  /**
   * Asks for a confirmation when productions have changes that are not applied, then sets quit. Why: a quit must not
   * lose changes without a warning.
   */
  private async confirmQuit() {
    const dirty = this.workspace.dirtyProductions();
    if (dirty.length) {
      const names = dirty.map(facility => this.engine.facilityName(facility)).join(' ');
      if (!await confirm(this.runtime, 1, `Changes for ${names} not applied! <ENTER> quits anyway, any other key returns.`.slice(0, 79))) return;
    }
    this.quit = true;
  }

  /** Runs the main program (1000:0000). The promise resolves when the user quits. Why: the front ends await it. */
  async run(): Promise<void> {
    const { runtime } = this;
    runtime.onKey(KEY.F1, async () => helpWindow(runtime, HELP[runtime.helpCategory] ?? null, runtime.helpCategory));
    runtime.onKey(KEY.ALTERNATE_V, async () => this.about());
    runtime.screen.hideCursor();
    this.drawTitle();
    this.engine.on(() => { this.keepInRange(); if (this.inMenu) { this.drawMatrixLine(); refreshStatus(this.context); } });
    this.engine.connect();
    while (!this.quit) {
      refreshStatus(this.context);
      this.enterMenu();
      await menuBar(runtime, this.menu(), 2);
    }
    this.inMenu = false;
    runtime.idle = null;
    this.engine.close();
    runtime.host.quit?.();
  }
}

export { notYet };
