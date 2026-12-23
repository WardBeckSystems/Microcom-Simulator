/**
 * The mathematics of the 'recently said' screen (pure functions): the 10-minute timeline, scrubbing, the highlight of
 * the word during replay, the unread and missed counts, and the wrap of the LED text.
 *
 * Why a separate file: pure functions can be tested without a DOM (Document Object Model) (test/m2026/history.test.ts). `screen.ts` uses it.
 */
import type { SaidItem, SaidWord } from '../matrix/types';

/** The seconds that the scrubber shows (the engine keeps 10 minutes). */
export const SPAN = 600;

/** Gives the timeline x of time t: `now` at the right edge (x0 + w), now - span at the left edge. Clamped. */
export function timeToPosition(time: number, now: number, left: number, width: number, span = SPAN): number {
  const fraction = 1 - (now - time) / span;
  return left + width * Math.max(0, Math.min(1, fraction));
}

/** Gives the inverse of timeToX (clamped to the visible window). Why: a drag on the scrubber gives a time. */
export function positionToTime(position: number, now: number, left: number, width: number, span = SPAN): number {
  const fraction = Math.max(0, Math.min(1, (position - left) / width));
  return now - span * (1 - fraction);
}

/** Gives the items in time order for a station (said to it, or by it), in the window. */
export function itemsFor(all: Iterable<SaidItem>, matches: (it: SaidItem) => boolean, now: number, span = SPAN): SaidItem[] {
  return [...all].filter(it => matches(it) && it.t1 >= now - span).sort((first, second) => first.t0 - second.t0 || first.id - second.id);
}

/**
 * Gives the item at `time`: an item with `time` in [t0, t1], else the nearest within `tolerance` seconds; -1 when there is none.
 * The items must be in time order. A later item wins a tie (the most recent talker).
 */
export function itemAt(items: SaidItem[], time: number, tolerance = 15): number {
  let best = -1, bestDistance = Infinity;
  items.forEach((it, index) => {
    const distance = time < it.t0 ? it.t0 - time : time > it.t1 ? time - it.t1 : 0;
    if (distance <= bestDistance && distance <= tolerance) { best = index; bestDistance = distance; }
  });
  return best;
}

/** Gives the index of the word spoken `secondsIn` seconds into the clip (-1 before the first word). */
export function activeWord(words: SaidWord[] | null | undefined, secondsIn: number): number {
  if (!words?.length) return -1;
  let found = -1;
  for (let index = 0; index < words.length; index++) {
    if (words[index][0] <= secondsIn) found = index; else break;
  }
  return found;
}

/** Gives a short 'how long ago' label for the LED screen. */
export function agoLabel(seconds: number): string {
  const wholeSeconds = Math.max(0, Math.round(seconds));
  if (wholeSeconds < 5) return 'now';
  if (wholeSeconds < 60) return `${wholeSeconds}s ago`;
  const minutes = Math.floor(wholeSeconds / 60), remainder = wholeSeconds % 60;
  return minutes < 10 && remainder >= 10 ? `${minutes}m ${String(remainder).padStart(2, '0')}s ago` : `${minutes}m ago`;
}

/** Gives the key of an item for the seen set. Why: ids start again after an engine restart, so the key adds t0. */
export const itemKey = (it: Pick<SaidItem, 'id' | 't0'>) => `${it.id}:${Math.round(it.t0)}`;

/** The items that this panel has seen, and the items it missed. */
export interface ReadState { seen: Set<string>; missed: Set<string> }

/** Gives the number of unread and missed items. Why: the screen shows the counts. */
export function counts(items: SaidItem[], readState: ReadState, self?: number): { unread: number; missed: number } {
  let unread = 0, missed = 0;
  for (const it of items) {
    if (it.src === self) continue;               // Own words are never unread.
    const key = itemKey(it);
    if (!readState.seen.has(key)) unread++;
    if (readState.missed.has(key) && !readState.seen.has(key)) missed++;
  }
  return { unread, missed };
}

/** Wraps text into at most `maximumLines` lines of `width` characters (ellipsis on overflow). */
export function wrap(text: string, width: number, maximumLines: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = '';
  for (const original of words) {
    const word = original.length > width ? `${original.slice(0, width - 1)}…` : original;
    if (!current) current = word;
    else if (current.length + 1 + word.length <= width) current += ` ${word}`;
    else { lines.push(current); current = word; }
  }
  if (current) lines.push(current);
  if (lines.length > maximumLines) {
    const keep = lines.slice(0, maximumLines);
    const last = keep[maximumLines - 1];
    keep[maximumLines - 1] = last.length >= width ? `${last.slice(0, width - 1)}…` : `${last}…`;
    return keep;
  }
  return lines;
}

/**
 * Puts the caption words on lines of `width` characters and keeps the index of each word (for the highlight of the
 * replayed word). When the text is longer than `maximumLines`, the window scrolls to keep `focus` visible.
 */
export function wordLines(words: string[], width: number, maximumLines: number, focus = 0): { index: number; word: string }[][] {
  const lines: { index: number; word: string }[][] = [];
  let current: { index: number; word: string }[] = [], length = 0;
  words.forEach((raw, index) => {
    const word = raw.trim();
    if (!word) return;
    if (current.length && length + 1 + word.length > width) { lines.push(current); current = []; length = 0; }
    length += (current.length ? 1 : 0) + word.length;
    current.push({ index: index, word: word });
  });
  if (current.length) lines.push(current);
  if (lines.length <= maximumLines) return lines;
  const at = Math.max(0, lines.findIndex(line => line.some(entry => entry.index >= focus)));
  const start = Math.min(Math.max(0, at - 1), lines.length - maximumLines);
  return lines.slice(start, start + maximumLines);
}

/** Gives the speaker lane (0..lanes-1) of each item. Why: talkers at the same time go on different scrubber rows. */
export function lanes(items: SaidItem[], laneCount = 3): number[] {
  const ends: number[] = Array(laneCount).fill(-Infinity);
  return items.map(it => {
    let lane = ends.findIndex(end => end <= it.t0);
    if (lane < 0) lane = ends.indexOf(Math.min(...ends));
    ends[lane] = it.t1;
    return lane;
  });
}
