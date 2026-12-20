/**
 * The helpers of the spec-03 array editors (IFB (Interruptible Foldback), camera, call, relay, EPC (Electronic Pegboard)).
 *
 * Why a separate file: the five editors share them.
 */
import { padThree } from '../ctx';
import type { Production } from '../model';
import type { Printout } from '../printer';

/** Tells if a bus number is valid (1 … N). Why: the engine uses 0 for "empty" (MCOM (MicroCOM) used 0xFF). */
export const valid = (production: Production, candidateBus: number) => Number.isInteger(candidateBus) && candidateBus >= 1 && candidateBus <= production.busCount;

/** Sets a configuration field only when it changed. Why: data that the user did not change must not show as Pending. */
export function commit(production: Production, field: string, value: unknown) {
  const configuration = production.configuration as unknown as Record<string, unknown>;
  if (JSON.stringify(configuration[field]) === JSON.stringify(value)) return;
  configuration[field] = value;
  production.touch(field);
}

/** Gives the number of a typed text ("" → 0), as the C function atoi (ASCII to integer) does. Why: the editors read typed bus numbers. */
export const parseInteger = (text: string) => {
  const parsed = parseInt(text.trim(), 10);
  return Number.isFinite(parsed) ? parsed : 0;
};

/**
 * Gives the number in characters 2 … 3 of a mnemonic (the third character = '0' when not a digit), as atoi (ASCII (American Standard Code for Information Interchange) to integer) of characters 2 and 3 in MCOM (MicroCOM). Why: the
 * editors sort by it.
 */
export function digitsTwoAndThree(mn: string): number {
  const thirdCharacter = /\d/.test(mn[2] ?? '') ? mn[2] : '0';
  return parseInteger(thirdCharacter + (mn[3] ?? ''));
}

/** Writes one line of a two-column bus list. Why: the camera and call array printouts use it. */
export function pairLine(pr: Printout, production: Production, left: number, right: number) {
  if (valid(production, left)) pr.write(`        ${padThree(left)}     ${production.mnemonic(left)}     ${production.overlay(left)}`);
  else pr.write(' '.repeat(29));
  if (valid(production, right)) pr.write(`              ${padThree(right)}     ${production.mnemonic(right)}     ${production.overlay(right)}\r\n`);
  else pr.write('\r\n');
}

/** Gives an underlined blank line of `n` characters. Why: the printouts draw rules with it. */
export const UNDERLINE_LINE = (pr: Printout, width: number) => `${pr.UNDERLINE}${' '.repeat(width)}`;
