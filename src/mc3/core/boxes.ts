/**
 * The TCXL box types and the joining of lines.
 *
 * A box-drawing character has four arms (up, down, left, right). Each arm has a weight: 0 = none, 1 = single, 2 =
 * double. A line drawn over a line adds arms. This gives the junction glyphs (├ ┼ ╤ ╫ …), as TCXL whline and wvline
 * do.
 *
 * Why a separate file: tcxl.ts draws with it, and canvas.ts draws the box glyphs from their arms.
 */

/** The box characters TL, T, TR, L, R, BL, B, BR for each btype 0 … 5 (spec 01 §8.1). Why: TCXL windows use a btype. */
export const BOX: readonly string[] = [
  '┌─┐││└─┘',
  '╔═╗║║╚═╝',
  '╓─╖║║╙─╜',
  '╒═╕││╘═╛',
  '▄▄▄▌▐▀▀▀',
  '        ',
];

type Arms = [number, number, number, number]; // Up, down, left, right.

/** Gives the arms of each box-drawing character. Why: lines join by their arms. */
const GLYPHS: Record<string, Arms> = {
  '─': [0, 0, 1, 1], '│': [1, 1, 0, 0], '┌': [0, 1, 0, 1], '┐': [0, 1, 1, 0], '└': [1, 0, 0, 1],
  '┘': [1, 0, 1, 0], '├': [1, 1, 0, 1], '┤': [1, 1, 1, 0], '┬': [0, 1, 1, 1], '┴': [1, 0, 1, 1],
  '┼': [1, 1, 1, 1],
  '═': [0, 0, 2, 2], '║': [2, 2, 0, 0], '╔': [0, 2, 0, 2], '╗': [0, 2, 2, 0], '╚': [2, 0, 0, 2],
  '╝': [2, 0, 2, 0], '╠': [2, 2, 0, 2], '╣': [2, 2, 2, 0], '╦': [0, 2, 2, 2], '╩': [2, 0, 2, 2],
  '╬': [2, 2, 2, 2],
  '╒': [0, 1, 0, 2], '╓': [0, 2, 0, 1], '╕': [0, 1, 2, 0], '╖': [0, 2, 1, 0], '╘': [1, 0, 0, 2],
  '╙': [2, 0, 0, 1], '╛': [1, 0, 2, 0], '╜': [2, 0, 1, 0], '╞': [1, 1, 0, 2], '╟': [2, 2, 0, 1],
  '╡': [1, 1, 2, 0], '╢': [2, 2, 1, 0], '╤': [0, 1, 2, 2], '╥': [0, 2, 1, 1], '╧': [1, 0, 2, 2],
  '╨': [2, 0, 1, 1], '╪': [1, 1, 2, 2], '╫': [2, 2, 1, 1],
};

/** Gives the character of each set of arms. Why: the reverse of GLYPHS. */
const BY_ARMS = new Map<string, string>();
for (const [g, a] of Object.entries(GLYPHS)) BY_ARMS.set(a.join(''), g);

/**
 * Gives the arms of a character, or null when it is not a box-drawing character. Why: `merge` and canvas.ts use it.
 */
export function arms(ch: string): Arms | null {
  return GLYPHS[ch] ?? null;
}

/**
 * Gives the glyph of a set of arms. Mixed weights on one axis become the heavier weight. Why: CP437 has no glyph for
 * each mix.
 */
export function glyph(a: Arms): string {
  const exact = BY_ARMS.get(a.join(''));
  if (exact) return exact;
  const v = Math.max(a[0], a[1]);
  const h = Math.max(a[2], a[3]);
  const b: Arms = [a[0] ? v : 0, a[1] ? v : 0, a[2] ? h : 0, a[3] ? h : 0];
  const g = BY_ARMS.get(b.join(''));
  if (g) return g;
  // One arm only (the end of a line): draw the straight line.
  if (!b[2] && !b[3]) return v === 2 ? '║' : '│';
  if (!b[0] && !b[1]) return h === 2 ? '═' : '─';
  return '┼';
}

/**
 * Adds arms to a character on the screen. A character that is not a line is replaced. Why: lines that cross give
 * junctions.
 */
export function merge(existing: string, add: Arms): string {
  const e = arms(existing) ?? [0, 0, 0, 0];
  return glyph([Math.max(e[0], add[0]), Math.max(e[1], add[1]), Math.max(e[2], add[2]), Math.max(e[3], add[3])]);
}

/**
 * Gives the horizontal and vertical line weights of a box type (btypes 0 … 3): 1 single, 2 double. Why: whline and
 * wvline use the window's btype.
 */
export function lineWeight(btype: number): { h: number; v: number } {
  switch (btype) {
    case 1: return { h: 2, v: 2 };
    case 2: return { h: 1, v: 2 };
    case 3: return { h: 2, v: 1 };
    default: return { h: 1, v: 1 };
  }
}
