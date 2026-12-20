/**
 * The production selector (Alt-P, Terminal Assignments ▸ Select Definition, Utilities ▸ Select Production), Copy
 * Production (MCOM (MicroCOM) Copy Setup) and Printer Setup.
 *
 * Why a separate file: these Utilities screens act on productions as a whole. app.ts opens them.
 */
import { loadProduction, refreshStatus, type ScreenContext } from '../ctx';
import type { FacilityConfiguration } from '../engine';
import { PRINTER_TYPES } from '../printer';
import { clearMessage, confirm, message, messageWait, pickList } from '../tcxl';
import { pickProduction } from './assign';
import { finishTransfer, openTransferWindow, progress } from './transfer';

/**
 * Switches the active production to `f` and loads it. Goes back to the production before when the engine does not
 * answer, and gives the reason (null when it worked).
 *
 * Why: the picker below and a place picked outside the software (App.goProduction) switch the same way. It shows no
 * message, so that it can run while the main menu waits for a key.
 */
export async function goProduction(context: ScreenContext, facility: number): Promise<string | null> {
  const { workspace } = context;
  const previous = workspace.current;
  workspace.current = facility;
  refreshStatus(context);
  try {
    await workspace.load();
    return null;
  } catch (error) {
    workspace.current = previous;
    refreshStatus(context);
    return (error as Error).message;
  }
}

/** Lets the user pick the active production and loads it. Why: each editor works on the active production. */
export async function selectProduction(context: ScreenContext) {
  const { workspace } = context;
  const previous = workspace.current;
  context.runtime.helpCategory = 7;
  const facility = await pickProduction(context, previous, 'Select Production');
  if (facility < 0 || facility === previous) return;
  const failed = await goProduction(context, facility);
  if (failed !== null) { await messageWait(context.runtime, 10, `Matrix Engine not ON-LINE!  ${failed}`.slice(0, 68)); return; }
  message(context.runtime, 12, `Production now set to ${context.engine.facilityName(facility)} ${context.engine.productionName(facility)}`);
  await context.runtime.waitKey(700);
  clearMessage(context.runtime);
  refreshStatus(context);
}

/** The configuration fields that are maps by bus. Why: Copy Production sends their entries one by one. */
const MAPS = ['mnemonic', 'attr', 'term', 'desc', 'overlay', 'keys', 'groups'];

/**
 * Runs Utilities ▸ Copy Production: it copies the configuration of the active production to another production. Why:
 * the operator sets up similar productions fast.
 */
export async function copyProduction(context: ScreenContext) {
  const { runtime, engine, workspace } = context;
  const source = await loadProduction(context);
  if (!source) return;
  const target = await pickProduction(context, (source.facility + 1) % engine.facilities, `Copy ${engine.facilityName(source.facility)} to`);
  if (target < 0) return;
  if (target === source.facility) { await messageWait(runtime, 18, 'Cannot copy a Production onto itself!'); return; }
  if (!await confirm(runtime, 8, `Copy ${engine.facilityName(source.facility)} onto ${engine.facilityName(target)}, replacing its programming?  Press < ENTER > to confirm!`)) return;
  const window = await openTransferWindow(context, false);
  if (!window) return;
  window.prints(0, 14, 0x28, `Copy to ${engine.facilityName(target)}`);
  message(runtime, 10, `Copying ${engine.facilityName(source.facility)} working copy to ${engine.facilityName(target)} in MicroCOM III Matrix!`);
  try {
    const destination: FacilityConfiguration = await engine.getConfiguration(target);
    await progress(context, window, 0, 10);
    const changes: Record<string, unknown> = {};
    const sourceFields = source.configuration as unknown as Record<string, unknown>;
    const targetFields = destination as unknown as Record<string, unknown>;
    for (const field of Object.keys(sourceFields)) {
      if (MAPS.includes(field)) {
        const merged: Record<string, unknown> = { ...(sourceFields[field] as Record<string, unknown>) };
        for (const key of Object.keys(targetFields[field] as Record<string, unknown>)) if (!(key in merged)) merged[key] = null;
        changes[field] = merged;
      } else changes[field] = sourceFields[field];
    }
    const messages: object[] = [{ t: 'setcfg', facility: target, changes }];
    const remapPort = (globalPort: number) => {
      const [portFacility, portBus] = engine.local(globalPort);
      return portFacility === source.facility ? engine.globalPortId(target, portBus) : globalPort;
    };
    for (let sourceBus = 1; sourceBus <= source.busCount; sourceBus++) {
      const sourcePort = String(source.globalPortId(sourceBus));
      const targetPort = engine.globalPortId(target, sourceBus);
      const extendedKeys = source.extendedKeys[sourcePort] ?? [];
      if (extendedKeys.length || engine.extendedKeys[String(targetPort)]?.length) {
        messages.push({ t: 'extkeys', gid: targetPort, keys: extendedKeys.map(key => ({ ...key, targets: key.targets.map(remapPort) })) });
      }
      const model = source.models[sourcePort] ?? null;
      if (model !== (engine.panelModels[String(targetPort)] ?? null)) messages.push({ t: 'panelmodel', gid: targetPort, model });
    }
    await engine.transact(target, messages);
    await progress(context, window, 10, 36);
    const targetWorkingCopy = workspace.get(target);
    if (targetWorkingCopy) targetWorkingCopy.reset(await engine.getConfiguration(target));
    await finishTransfer(context, window, true, 'Production copied!        ');
  } catch (error) {
    await finishTransfer(context, window, false, '', `Matrix Engine error: ${(error as Error).message}`);
  }
}

/**
 * Runs Utilities ▸ Printer Setup (2379:0004). MicroCOM III prints to text files. Why: the control strings depend on
 * the printer type.
 */
export async function printerSetup(context: ScreenContext) {
  const { runtime } = context;
  message(runtime, 14, 'Select Printer Type!  Printouts are saved as text files.');
  const character = await pickList(runtime, 10, 30, 14, 49, 0, 0x1f, 0x17, 0x2f, PRINTER_TYPES, context.printer.type);
  clearMessage(runtime);
  if (character >= 0) {
    context.printer.type = character;
    await messageWait(runtime, 20, `Printer set to ${PRINTER_TYPES[character].trim()}`, false, 800);
  }
}
