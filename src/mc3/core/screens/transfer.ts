/**
 * Data Transfer ▸ … = MicroCOM III "Apply to Matrix" (the MCOM (MicroCOM) upload window 1f71:09a6, specification 05 §4.4/§6), the
 * station transfers of Terminal Assignments, and Utilities ▸ Data Link Test (the state of the engine connection).
 *
 * Why a separate file: each transfer to the matrix uses the same progress window. app.ts, assign.ts, keyEditor.ts,
 * groupEditor.ts and prodsel.ts use it.
 */
import { padThree, loadProduction, refreshStatus, type ScreenContext } from '../ctx';
import { KEY } from '../keys';
import { GROUPS, type Production } from '../model';
import { clearMessage, message, messageWait, openWindow, type TextWindow } from '../tcxl';

/** The window title and the message of each Data Transfer item. Why: `transfer` shows them. */
const TITLES: Record<string, [string, string]> = {
  index: ['Matrix Index Table Data', 'Uploading Index & Keypad Data to MicroCOM III Matrix!'],
  overlay: ['Matrix Index Overlay Data', 'Uploading Overlay Definitions to MicroCOM III Matrix!'],
  phantom: ['Phantom Code Overlay Data', 'Uploading Overlay Definitions to MicroCOM III Matrix!'],
  ifb: ['IFB/Program Sound Data', 'Uploading IFB/Program Sound Definitions to MicroCOM III Matrix!'],
  camera: ['Camera Assignment Data', 'Uploading Camera/ISO Definitions to MicroCOM III Matrix!'],
  epc: ['EPC Data', 'Uploading EPC Definitions to MicroCOM III Matrix!'],
  call: ['Call Array Data', 'Uploading Call Array Definitions to MicroCOM III Matrix!'],
  relay: ['Relay Definition Data', 'Uploading Relay Definitions to MicroCOM III Matrix!'],
  terminal: ['Terminal Assignment Data', 'Uploading Terminal Assignment Data to MicroCOM III Matrix!'],
  all: ['Production Data', 'Applying all changes of the Production to MicroCOM III Matrix!'],
};

/** The length of the progress bar, in cells. Why: `progress` and `runTransfer` count to it. */
const BAR = 37;

/**
 * Opens the transfer window (OpenTransferWindow). Gives the window after Enter, or null (the user stopped, or the
 * engine is off-line). Why: each transfer starts with it.
 */
export async function openTransferWindow(context: ScreenContext, prompt = true): Promise<TextWindow | null> {
  const { runtime, engine } = context;
  clearMessage(runtime);
  runtime.screen.hideCursor();
  const window = openWindow(runtime, 11, 20, 19, 62, 0, 0x2f, 0x2f);
  window.prints(0, 1, 0x2f, 'Prod:');
  window.prints(0, 7, 0x28, String(context.workspace.current + 1).padStart(2, '0'));
  window.prints(1, 1, 0x2f, '╒╦════════╤════════╤════════╤════════╦╕');
  window.prints(2, 1, 0x2f, '│' + '░'.repeat(BAR) + '│');
  window.prints(3, 1, 0x2f, '└╨────────┴────────╨────────┴────────╨┘');
  window.prints(4, 1, 0x2f, ' 0%      25%      50%      75%     100%');
  window.prints(5, 1, 0x2f, 'Status:');
  window.prints(6, 1, 0x2f, 'Errors:');
  if (!engine.connected) {
    runtime.screen.put(21, 70, 0x1f, 'OFF-LINE');
    message(runtime, 10, 'Matrix Engine not ON-LINE!  ...press any key to continue.');
    runtime.beep();
    await runtime.waitKey(1000);
    clearMessage(runtime);
    window.close();
    return null;
  }
  runtime.screen.put(21, 70, 0x1f, 'ON-LINE ');
  if (!prompt) return window;
  window.prints(5, 9, 0x24, 'Press <ENTER> to continue!');
  message(runtime, 10, 'Press <ENTER> to Upload Data, any other key to abort!');
  runtime.flush();
  const key = await runtime.getKey();
  clearMessage(runtime);
  if (key !== KEY.ENTER) { window.close(); return null; }
  window.prints(5, 9, 0x24, ' '.repeat(29));
  return window;
}

/** Moves the progress bar from cell `from` to `to` (0 … BAR). Why: the user sees that the transfer runs. */
export async function progress(context: ScreenContext, window: TextWindow, from: number, to: number) {
  for (let step = from; step < to; step++) {
    if (step > 0) window.printCharacter(2, 1 + step, 0x28, '█');
    window.printCharacter(2, 2 + step, 0x24, '█');
    await context.runtime.sleep(12);
  }
}

/**
 * Ends a transfer: it shows the result, waits, closes the window and updates the status. Why: each transfer ends the
 * same way.
 */
export async function finishTransfer(context: ScreenContext, window: TextWindow, ok: boolean, okText = 'Data Upload Complete!     ', errorText = '') {
  const { runtime } = context;
  if (ok) {
    window.prints(2, 36, 0x28, '██');
    window.printCharacter(2, 38, 0x24, '█');
  }
  window.prints(5, 9, 0x24, ok ? okText : 'Invalid Data Upload!      ');
  window.prints(6, 9, 0x24, ok ? '0' : '1');
  if (errorText) message(runtime, 1, errorText.slice(0, 78));
  await runtime.waitKey(ok ? 1100 : 2200);
  clearMessage(runtime);
  window.close();
  refreshStatus(context);
}

/** Runs one apply in the MCOM progress window. Why: the Data Transfer items and Copy Production use it. */
export async function runTransfer(context: ScreenContext, title: string, rowMessage: string, send: () => Promise<number>, okText?: string) {
  const { runtime } = context;
  const window = await openTransferWindow(context);
  if (!window) return;
  window.prints(0, 14, 0x28, title.slice(0, 26));
  message(runtime, Math.max(0, Math.floor((80 - rowMessage.length) / 2)), rowMessage);
  let position = 0;
  let ok = true;
  let errorText = '';
  let count = 0;
  const job = send().then(sent => { count = sent; }, error => { ok = false; errorText = String((error as Error).message ?? error); });
  // The bar moves to about 80 % while the engine works. Then it goes to the end.
  let done = false;
  void job.finally(() => { done = true; });
  while (!done && position < BAR - 8) { await progress(context, window, position, position + 1); position++; }
  await job;
  if (ok) await progress(context, window, position, BAR - 1);
  if (ok && count === 0) okText = 'No changes - Matrix is current';
  await finishTransfer(context, window, ok, okText, errorText ? `Matrix Engine error: ${errorText}` : '');
}

/** Runs one Data Transfer item: it applies the changed fields of the item. Why: the Data Transfer menu calls it. */
export async function transfer(context: ScreenContext, group: string) {
  const production = await loadProduction(context);
  if (!production) return;
  const fields = group === 'all' ? undefined : GROUPS[group];
  if (!production.changed(fields).length) {
    await messageWait(context.runtime, null, `No changes to apply - ${context.engine.facilityName(production.facility)} ${TITLES[group][0]} is current in the Matrix.`);
    return;
  }
  const [title, rowMessage] = TITLES[group];
  await runTransfer(context, title, rowMessage, () => context.workspace.apply(production.facility, fields));
}

/**
 * Runs Utilities ▸ Data Link Test: the engine connection, the matrix state and the time of a getcfg, until a key.
 * Why: the operator tests the link.
 */
export async function dataLinkTest(context: ScreenContext) {
  const { runtime, engine } = context;
  const window = openWindow(runtime, 12, 36, 19, 76, 0, 0x2f, 0x2f);
  window.prints(0, 3, 0x24, 'Matrix Engine Status & Data Link Test');
  const draw = () => {
    window.prints(1, 1, 0x2f, 'Server:');
    window.prints(1, 9, 0x28, context.server.padEnd(29).slice(0, 29));
    window.prints(2, 1, 0x2f, 'Status:');
    window.prints(2, 9, 0x24, (engine.connected ? (engine.admin ? 'ON-LINE (operator)' : 'ON-LINE (panel only!)') : 'OFF-LINE').padEnd(29));
    window.prints(3, 1, 0x2f, 'Matrix:');
    const prof = engine.profile;
    window.prints(3, 9, 0x28, (prof ? `${prof.ports} ports, ${prof.facilities} x ${prof.slice}` : '-').padEnd(29));
    window.prints(4, 1, 0x2f, 'Configured:');
    const configuredCount = engine.configured.filter(Boolean).length;
    window.prints(4, 13, 0x28, `${padThree(configuredCount)} of ${padThree(engine.facilities)} Productions`.padEnd(27));
    window.prints(5, 1, 0x2f, 'Last error:');
    window.prints(5, 13, 0x28, (engine.lastError || 'none').padEnd(27).slice(0, 27));
  };
  message(runtime, 4, 'Testing Link to MicroCOM III Matrix Engine!  ...press any key to terminate.');
  runtime.screen.hideCursor();
  for (;;) {
    draw();
    const startTime = Date.now();
    let rtt = '';
    try {
      await engine.getConfiguration(context.workspace.current, 3000);
      rtt = `${Date.now() - startTime} ms`;
    } catch (error) {
      rtt = (error as Error).message;
    }
    window.prints(2, 28, 0x24, rtt.padEnd(10).slice(0, 10));
    const key = await runtime.waitKey(1000);
    if (key !== null || runtime.keyReady) break;
  }
  if (runtime.keyReady) await runtime.getKey();
  clearMessage(runtime);
  window.close();
}

// ---------------------------------------------------------------------------------------------
// Station transfers (Transfer Assignment, Transfer Group, F9).

/**
 * Sends the keys or the groups of some stations to the matrix, one station at a time, with the progress bar.
 *
 * Why: Transfer Assignment, Transfer Group and F9 in the editors send stations, not a whole production.
 */
export async function applyStations(context: ScreenContext, production: Production, buses: number[], what: 'keys' | 'groups') {
  const { runtime } = context;
  const window = await openTransferWindow(context);
  if (!window) return;
  window.prints(0, 14, 0x28, what === 'keys' ? 'Bus#     Assignment Data' : 'Bus#     Group Data');
  message(runtime, what === 'keys' ? 10 : 12, what === 'keys' ? 'Uploading Terminal Assignment Data to MicroCOM III Matrix!'
    : 'Uploading Terminal Group Data to MicroCOM III Matrix!');
  let position = 0;
  try {
    for (let index = 0; index < buses.length; index++) {
      const bus = buses[index];
      window.prints(0, 19, 0x28, padThree(bus));
      const messages = production.stationMessages(bus, what);
      if (messages.length) await context.engine.transact(production.facility, messages);
      production.stationApplied(bus, what);
      const to = Math.round(((index + 1) / buses.length) * 36);
      await progress(context, window, position, to);
      position = to;
    }
  } catch (error) {
    await finishTransfer(context, window, false, '', `Matrix Engine error: ${(error as Error).message}`);
    return;
  }
  await finishTransfer(context, window, true);
}
