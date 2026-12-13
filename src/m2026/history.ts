/**
 * The mathematics of the 'recently said' screen (pure functions): the 10-minute timeline, scrubbing, the highlight of
 * the word during replay, the unread and missed counts, and the wrap of the LED text.
 *
 * Why a separate file: pure functions can be tested without a DOM (test/m2026/history.test.ts). `screen.ts` uses it.
 */
import type { SaidItem, SaidWord } from '../matrix/types';

/** The seconds that the scrubber shows (the engine keeps 10 minutes). */
export const SPAN = 600;

/** Gives the timeline x of time t: `now` at the right edge (x0 + w), now - span at the left edge. Clamped. */
export function timeToX(t: number, now: number, x0: number, w: number, span = SPAN): number {
  const f = 1 - (now - t) / span;
  return x0 + w * Math.max(0, Math.min(1, f));
}

/** Gives the inverse of timeToX (clamped to the visible window). Why: a drag on the scrubber gives a time. */
export function xToTime(x: number, now: number, x0: number, w: number, span = SPAN): number {
  const f = Math.max(0, Math.min(1, (x - x0) / w));
  return now - span * (1 - f);
}

/** Gives the items in time order for a station (said to it, or by it), in the window. */
export function itemsFor(all: Iterable<SaidItem>, pred: (it: SaidItem) => boolean, now: number, span = SPAN): SaidItem[] {
  return [...all].filter(it => pred(it) && it.t1 >= now - span).sort((a, b) => a.t0 - b.t0 || a.id - b.id);
}

/**
 * Gives the item at time t: an item with t in [t0, t1], else the nearest within `tol` seconds; -1 when there is none.
 * The items must be in time order. A later item wins a tie (the most recent talker).
 */
export function itemAt(items: SaidItem[], t: number, tol = 15): number {
  let best = -1, bestD = Infinity;
  items.forEach((it, i) => {
    const d = t < it.t0 ? it.t0 - t : t > it.t1 ? t - it.t1 : 0;
    if (d <= bestD && d <= tol) { best = i; bestD = d; }
  });
  return best;
}

/** Gives the index of the word spoken `rel` seconds into the clip (-1 before the first word). */
export function activeWord(words: SaidWord[] | null | undefined, rel: number): number {
  if (!words?.length) return -1;
  let idx = -1;
  for (let i = 0; i < words.length; i++) {
    if (words[i][0] <= rel) idx = i; else break;
  }
  return idx;
}

/** Gives a short 'how long ago' label for the LED screen. */
export function agoLabel(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  if (s < 5) return 'now';
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60), r = s % 60;
  return m < 10 && r >= 10 ? `${m}m ${String(r).padStart(2, '0')}s ago` : `${m}m ago`;
}

/** Gives the key of an item for the seen set. Why: ids start again after an engine restart, so the key adds t0. */
export const itemKey = (it: Pick<SaidItem, 'id' | 't0'>) => `${it.id}:${Math.round(it.t0)}`;

/** The items that this panel has seen, and the items it missed. */
export interface ReadState { seen: Set<string>; missed: Set<string> }

/** Gives the number of unread and missed items. Why: the screen shows the counts. */
export function counts(items: SaidItem[], rs: ReadState, self?: number): { unread: number; missed: number } {
  let unread = 0, missed = 0;
  for (const it of items) {
    if (it.src === self) continue;               // Own words are never unread.
    const k = itemKey(it);
    if (!rs.seen.has(k)) unread++;
    if (rs.missed.has(k) && !rs.seen.has(k)) missed++;
  }
  return { unread, missed };
}

/** Wraps text into max. `maxLines` lines of `width` characters (ellipsis on overflow). */
export function wrap(text: string, width: number, maxLines: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = '';
  for (const w0 of words) {
    const w = w0.length > width ? `${w0.slice(0, width - 1)}…` : w0;
    if (!cur) cur = w;
    else if (cur.length + 1 + w.length <= width) cur += ` ${w}`;
    else { lines.push(cur); cur = w; }
  }
  if (cur) lines.push(cur);
  if (lines.length > maxLines) {
    const keep = lines.slice(0, maxLines);
    const last = keep[maxLines - 1];
    keep[maxLines - 1] = last.length >= width ? `${last.slice(0, width - 1)}…` : `${last}…`;
    return keep;
  }
  return lines;
}

/**
 * Puts the caption words on lines of `width` characters and keeps the index of each word (for the highlight of the
 * replayed word). When the text is longer than `maxLines`, the window scrolls to keep `focus` visible.
 */
export function wordLines(words: string[], width: number, maxLines: number, focus = 0): { i: number; w: string }[][] {
  const lines: { i: number; w: string }[][] = [];
  let cur: { i: number; w: string }[] = [], len = 0;
  words.forEach((raw, i) => {
    const w = raw.trim();
    if (!w) return;
    if (cur.length && len + 1 + w.length > width) { lines.push(cur); cur = []; len = 0; }
    len += (cur.length ? 1 : 0) + w.length;
    cur.push({ i, w });
  });
  if (cur.length) lines.push(cur);
  if (lines.length <= maxLines) return lines;
  const at = Math.max(0, lines.findIndex(l => l.some(x => x.i >= focus)));
  const start = Math.min(Math.max(0, at - 1), lines.length - maxLines);
  return lines.slice(start, start + maxLines);
}

/** Gives the speaker lane (0..lanes-1) of each item. Why: talkers at the same time go on different scrubber rows. */
export function lanes(items: SaidItem[], n = 3): number[] {
  const ends: number[] = Array(n).fill(-Infinity);
  return items.map(it => {
    let lane = ends.findIndex(e => e <= it.t0);
    if (lane < 0) lane = ends.indexOf(Math.min(...ends));
    ends[lane] = it.t1;
    return lane;
  });
}
