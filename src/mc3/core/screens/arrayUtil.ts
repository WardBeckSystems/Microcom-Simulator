/**
 * The helpers of the spec-03 array editors (IFB, camera, call, relay, EPC).
 *
 * Why a separate file: the five editors share them.
 */
import { pad3 } from '../ctx';
import type { Production } from '../model';
import type { Printout } from '../printer';

/** Tells if a bus number is valid (1 … N). Why: the engine uses 0 for "empty" (MCOM used 0xFF). */
export const valid = (p: Production, b: number) => Number.isInteger(b) && b >= 1 && b <= p.N;

/** Sets a cfg field only when it changed. Why: data that the user did not change must not show as Pending. */
export function commit(p: Production, field: string, value: unknown) {
  const cfg = p.cfg as unknown as Record<string, unknown>;
  if (JSON.stringify(cfg[field]) === JSON.stringify(value)) return;
  cfg[field] = value;
  p.touch(field);
}

/** Gives the number of a typed text ("" → 0), as atoi does. Why: the editors read typed bus numbers. */
export const atoi = (s: string) => {
  const n = parseInt(s.trim(), 10);
  return Number.isFinite(n) ? n : 0;
};

/**
 * Gives the number in characters 2 … 3 of a mnemonic (c2 = '0' when not a digit), as atoi(c2 c3) in MCOM. Why: the
 * editors sort by it.
 */
export function num23(mn: string): number {
  const c2 = /\d/.test(mn[2] ?? '') ? mn[2] : '0';
  return atoi(c2 + (mn[3] ?? ''));
}

/** Writes one line of a two-column bus list. Why: the camera and call array printouts use it. */
export function pairLine(pr: Printout, p: Production, left: number, right: number) {
  if (valid(p, left)) pr.w(`        ${pad3(left)}     ${p.mn(left)}     ${p.ovl(left)}`);
  else pr.w(' '.repeat(29));
  if (valid(p, right)) pr.w(`              ${pad3(right)}     ${p.mn(right)}     ${p.ovl(right)}\r\n`);
  else pr.w('\r\n');
}

/** Gives an underlined blank line of `n` characters. Why: the printouts draw rules with it. */
export const UL_LINE = (pr: Printout, n: number) => `${pr.UL}${' '.repeat(n)}`;
