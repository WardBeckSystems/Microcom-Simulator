/**
 * The context that each screen gets, the status panel (rows 19-24) and small common helpers.
 *
 * Why a separate file: each screen of MicroCOM III needs the runtime, the engine and the workspace. This file gives
 * them in one object without an import loop to app.ts.
 */
import type { EngineClient } from './engine';
import type { Production, Workspace } from './model';
import type { Runtime } from './runtime';
import { messageBox, messageWait } from './tcxl';

/** The printer setup. Why: the print screens format for the printer type. */
export interface PrinterSettings { type: number /* 0 plain text, 1 Epson dot matrix, 2 LaserJet. */ }

/**
 * The context of the screens: runtime, engine client, workspace, printer and server name. Why: each screen function
 * takes it as its first argument.
 */
export interface ScreenContext {
  runtime: Runtime;
  engine: EngineClient;
  workspace: Workspace;
  printer: PrinterSettings;
  /** The server, for example "127.0.0.1:8048". The status panel shows it as the drive and path. */
  server: string;
}

/** Gives a number with three digits. Why: bus numbers show as 001 … 064. */
export const padThree = (value: number) => String(value).padStart(3, '0');
/** Gives a number with two digits. Why: production numbers show as 01 … 32. */
export const padTwo = (value: number) => String(value).padStart(2, '0');

/** The month names of `sysdate`. Why: the date shows the month as a word. */
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September',
  'October', 'November', 'December'];

/** Gives the date as sysdate(0) does: "October 21, 2026". Why: the status panel shows it. */
export function systemDate(date: Date): string {
  return `${MONTHS[date.getMonth()]} ${date.getDate()}, ${date.getFullYear()}`;
}

/** Gives the time as systime(2) does: "7:46 PM". Why: the status panel clock shows it. */
export function systemTime(date: Date): string {
  const hours = date.getHours();
  return `${hours % 12 || 12}:${String(date.getMinutes()).padStart(2, '0')} ${hours < 12 ? 'A' : 'P'}M`;
}

/**
 * Draws the static part of the status panel at the bottom (specification 01 §2.1, MicroCOM III labels). Why: the title screen
 * shows it.
 */
export function drawStatusPanel(context: ScreenContext) {
  const screen = context.runtime.screen;
  for (let row = 19; row <= 23; row++) screen.fill(row, 0, row, 79, 0x1f);
  screen.fill(24, 0, 24, 79, 0x4f);
  screen.put(19, 6, 0x17, '@ Copyright 1991,92,93,2026 WARD-BECK SYSTEMS  - all rights reserved');
  screen.put(20, 1, 0x17, '[F1]=Help  [ENTER]=Select  [F10]=Save  [ESC]=Abort  [CURSOR]=Browse Selections');
  screen.put(21, 1, 0x17, 'Matrix Engine:');
  screen.put(21, 45, 0x17, 'Systems ID:');
  screen.put(21, 62, 0x17, 'Status:');
  screen.put(22, 1, 0x17, 'Production:');
  screen.put(22, 27, 0x17, 'Size:');
  screen.put(22, 45, 0x17, 'Name:');
  screen.put(23, 1, 0x17, 'Date:');
  screen.put(23, 27, 0x17, 'Time:');
  screen.put(23, 45, 0x17, 'Site:');
  screen.put(23, 62, 0x17, 'Pending:');
  screen.put(23, 7, 0x1f, systemDate(context.runtime.now()));
  clock(context);
  refreshStatus(context);
}

/**
 * Writes the values of the status panel (1000:2b1e). Why: the values change after each screen and each engine
 * message.
 */
export function refreshStatus(context: ScreenContext) {
  const screen = context.runtime.screen;
  const { engine, workspace } = context;
  const facility = workspace.current;
  const facilityMetadata = engine.facilityMetadata[String(facility)] ?? {};
  screen.put(21, 16, 0x1f, context.server.padEnd(28).slice(0, 28));
  screen.put(21, 57, 0x1f, padTwo(facility + 1));
  screen.put(21, 70, 0x1f, engine.connected ? 'ON-LINE ' : 'OFF-LINE');
  screen.put(22, 13, 0x1f, engine.facilityName(facility).padEnd(13));
  screen.put(22, 33, 0x1f, `${padThree(engine.slice)} of ${engine.profile?.ports ?? 2048}`.padEnd(11));
  screen.put(22, 51, 0x1f, (facilityMetadata.name ?? '').padEnd(28).slice(0, 28));
  screen.put(23, 51, 0x1f, (facilityMetadata.site ?? '').padEnd(10).slice(0, 10));
  const dirty = workspace.dirtyProductions();
  screen.put(23, 71, 0x1f, (dirty.includes(facility) ? 'YES' : dirty.length ? `${dirty.length} PRD` : 'NONE').padEnd(8));
}

/** Writes the time into the status panel (the idle hook, 1000:0d1e). Why: the clock runs while the menu waits. */
export function clock(context: ScreenContext) {
  context.runtime.screen.put(23, 33, 0x1f, systemTime(context.runtime.now()).padEnd(8));
}

/**
 * Gives the working copy of the active production, or null with a message when the engine does not answer. Why: each
 * editor screen starts with it.
 */
export async function loadProduction(context: ScreenContext): Promise<Production | null> {
  try {
    return await context.workspace.load();
  } catch (error) {
    await messageWait(context.runtime, 10, `Matrix Engine not ON-LINE!  ${(error as Error).message}`.slice(0, 68));
    return null;
  }
}

/** Shows a message for a screen that MicroCOM III does not have yet. Why: the menu keeps the items of the original. */
export async function notYet(context: ScreenContext, what: string) {
  await messageBox(context.runtime, [what, '', 'This function is not yet available', 'in MicroCOM III.', '', 'Press any key to continue.'], 0x4f, 0x4e);
}
