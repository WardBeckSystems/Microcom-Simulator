/**
 * The TCXL (the text window library of MicroCOM) box types and the joining of lines.
 *
 * A box-drawing character has four arms (up, down, left, right). Each arm has a weight: 0 = none, 1 = single, 2 =
 * double. A line drawn over a line adds arms. This gives the junction glyphs (├ ┼ ╤ ╫ …), as TCXL whline and wvline
 * do.
 *
 * Why a separate file: tcxl.ts draws with it, and canvas.ts draws the box glyphs from their arms.
 */

/**
 * The box characters top-left, top, top-right, left, right, bottom-left, bottom, bottom-right for each border type
 * 0 … 5 (specification 01 §8.1). Why: TCXL windows use a border type.
 */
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
for (const [character, characterArms] of Object.entries(GLYPHS)) BY_ARMS.set(characterArms.join(''), character);

/**
 * Gives the arms of a character, or null when it is not a box-drawing character. Why: `merge` and canvas.ts use it.
 */
export function arms(character: string): Arms | null {
  return GLYPHS[character] ?? null;
}

/**
 * Gives the glyph of a set of arms. Mixed weights on one axis become the heavier weight. Why: CP437 has no glyph for
 * each mix.
 */
export function glyph(wanted: Arms): string {
  const exact = BY_ARMS.get(wanted.join(''));
  if (exact) return exact;
  const vertical = Math.max(wanted[0], wanted[1]);
  const horizontal = Math.max(wanted[2], wanted[3]);
  const heaviest: Arms = [wanted[0] ? vertical : 0, wanted[1] ? vertical : 0, wanted[2] ? horizontal : 0, wanted[3] ? horizontal : 0];
  const found = BY_ARMS.get(heaviest.join(''));
  if (found) return found;
  // One arm only (the end of a line): draw the straight line.
  if (!heaviest[2] && !heaviest[3]) return vertical === 2 ? '║' : '│';
  if (!heaviest[0] && !heaviest[1]) return horizontal === 2 ? '═' : '─';
  return '┼';
}

/**
 * Adds arms to a character on the screen. A character that is not a line is replaced. Why: lines that cross give
 * junctions.
 */
export function merge(existing: string, add: Arms): string {
  const present = arms(existing) ?? [0, 0, 0, 0];
  return glyph([Math.max(present[0], add[0]), Math.max(present[1], add[1]), Math.max(present[2], add[2]), Math.max(present[3], add[3])]);
}

/**
 * Gives the horizontal and vertical line weights of a box type (border types 0 … 3): 1 single, 2 double. Why: whline and
 * wvline use the window's border type.
 */
export function lineWeight(borderType: number): { horizontal: number; vertical: number } {
  switch (borderType) {
    case 1: return { horizontal: 2, vertical: 2 };
    case 2: return { horizontal: 1, vertical: 2 };
    case 3: return { horizontal: 2, vertical: 1 };
    default: return { horizontal: 1, vertical: 1 };
  }
}
