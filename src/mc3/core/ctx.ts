/**
 * The context that each screen gets, the status panel (rows 19-24) and small common helpers.
 *
 * Why a separate file: each screen of MicroCOM III needs the runtime, the engine and the workspace. This file gives
 * them in one object without an import loop to app.ts.
 */
import type { EngineClient } from './engine';
import type { Production, Workspace } from './model';
import type { Runtime } from './runtime';
import { messageBox, msgWait } from './tcxl';

/** The printer setup. Why: the print screens format for the printer type. */
export interface PrinterCfg { type: number /* 0 plain text, 1 Epson dot matrix, 2 LaserJet. */ }

/**
 * The context of the screens: runtime, engine client, workspace, printer and server name. Why: each screen function
 * takes it as its first argument.
 */
export interface Ctx {
  rt: Runtime;
  eng: EngineClient;
  ws: Workspace;
  printer: PrinterCfg;
  /** The server, for example "127.0.0.1:8048". The status panel shows it as the drive and path. */
  server: string;
}

/** Gives a number with three digits. Why: bus numbers show as 001 … 064. */
export const pad3 = (n: number) => String(n).padStart(3, '0');
/** Gives a number with two digits. Why: production numbers show as 01 … 32. */
export const pad2 = (n: number) => String(n).padStart(2, '0');

/** The month names of `sysdate`. Why: the date shows the month as a word. */
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September',
  'October', 'November', 'December'];

/** Gives the date as sysdate(0) does: "October 21, 2026". Why: the status panel shows it. */
export function sysdate(d: Date): string {
  return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
}

/** Gives the time as systime(2) does: "7:46 PM". Why: the status panel clock shows it. */
export function systime(d: Date): string {
  const h = d.getHours();
  return `${h % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')} ${h < 12 ? 'A' : 'P'}M`;
}

/**
 * Draws the static part of the status panel at the bottom (spec 01 §2.1, MicroCOM III labels). Why: the title screen
 * shows it.
 */
export function drawStatusPanel(ctx: Ctx) {
  const s = ctx.rt.screen;
  for (let r = 19; r <= 23; r++) s.fill(r, 0, r, 79, 0x1f);
  s.fill(24, 0, 24, 79, 0x4f);
  s.put(19, 6, 0x17, '@ Copyright 1991,92,93,2026 WARD-BECK SYSTEMS  - all rights reserved');
  s.put(20, 1, 0x17, '[F1]=Help  [ENTER]=Select  [F10]=Save  [ESC]=Abort  [CURSOR]=Browse Selections');
  s.put(21, 1, 0x17, 'Matrix Engine:');
  s.put(21, 45, 0x17, 'Systems ID:');
  s.put(21, 62, 0x17, 'Status:');
  s.put(22, 1, 0x17, 'Production:');
  s.put(22, 27, 0x17, 'Size:');
  s.put(22, 45, 0x17, 'Name:');
  s.put(23, 1, 0x17, 'Date:');
  s.put(23, 27, 0x17, 'Time:');
  s.put(23, 45, 0x17, 'Site:');
  s.put(23, 62, 0x17, 'Pending:');
  s.put(23, 7, 0x1f, sysdate(ctx.rt.now()));
  clock(ctx);
  refreshStatus(ctx);
}

/**
 * Writes the values of the status panel (1000:2b1e). Why: the values change after each screen and each engine
 * message.
 */
export function refreshStatus(ctx: Ctx) {
  const s = ctx.rt.screen;
  const { eng, ws } = ctx;
  const f = ws.current;
  const fm = eng.facMeta[String(f)] ?? {};
  s.put(21, 16, 0x1f, ctx.server.padEnd(28).slice(0, 28));
  s.put(21, 57, 0x1f, pad2(f + 1));
  s.put(21, 70, 0x1f, eng.connected ? 'ON-LINE ' : 'OFF-LINE');
  s.put(22, 13, 0x1f, eng.fname(f).padEnd(13));
  s.put(22, 33, 0x1f, `${pad3(eng.slice)} of ${eng.profile?.ports ?? 2048}`.padEnd(11));
  s.put(22, 51, 0x1f, (fm.name ?? '').padEnd(28).slice(0, 28));
  s.put(23, 51, 0x1f, (fm.site ?? '').padEnd(10).slice(0, 10));
  const dirty = ws.dirtyProductions();
  s.put(23, 71, 0x1f, (dirty.includes(f) ? 'YES' : dirty.length ? `${dirty.length} PRD` : 'NONE').padEnd(8));
}

/** Writes the time into the status panel (the idle hook, 1000:0d1e). Why: the clock runs while the menu waits. */
export function clock(ctx: Ctx) {
  ctx.rt.screen.put(23, 33, 0x1f, systime(ctx.rt.now()).padEnd(8));
}

/**
 * Gives the working copy of the active production, or null with a message when the engine does not answer. Why: each
 * editor screen starts with it.
 */
export async function production(ctx: Ctx): Promise<Production | null> {
  try {
    return await ctx.ws.load();
  } catch (e) {
    await msgWait(ctx.rt, 10, `Matrix Engine not ON-LINE!  ${(e as Error).message}`.slice(0, 68));
    return null;
  }
}

/** Shows a message for a screen that MicroCOM III does not have yet. Why: the menu keeps the items of the original. */
export async function notYet(ctx: Ctx, what: string) {
  await messageBox(ctx.rt, [what, '', 'This function is not yet available', 'in MicroCOM III.', '', 'Press any key to continue.'], 0x4f, 0x4e);
}
