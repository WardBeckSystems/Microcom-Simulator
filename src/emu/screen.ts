/**
 * The 80x25 colour text screen on a canvas.
 *
 * - CP437 (Code Page 437, the IBM PC character set), with the box-drawing and block characters drawn as geometry. Thus the lines join cleanly (as in the
 *   episode-3.1 screenshots).
 * - Attribute bit 7 gives blink or a bright background.
 * - The hardware cursor.
 *
 * Why a separate file: the drawing of the screen is one job. `main.ts` draws the VRAM (Video Random-Access Memory) with it.
 */
import { CP437 } from '../mc3/core/cp437';

/** The 16 CGA (Color Graphics Adapter) colours. */
export const CGA = ['#000000', '#0000aa', '#00aa00', '#00aaaa', '#aa0000', '#aa00aa', '#aa5500', '#aaaaaa',
  '#555555', '#5555ff', '#55ff55', '#55ffff', '#ff5555', '#ff55ff', '#ffff55', '#ffffff'];

/** Canvas pixels for each VGA (Video Graphics Array) pixel. */
const PIXEL_SCALE = 2;
/** The width and the height of a character cell, in canvas pixels. */
export const CELL_WIDTH = 9 * PIXEL_SCALE, CELL_HEIGHT = 16 * PIXEL_SCALE;
/** The line thickness. */
const LINE_THICKNESS = PIXEL_SCALE;
/** The half spacing of double lines. */
const DOUBLE_LINE_OFFSET = 2 * PIXEL_SCALE;

/** The arms of a box-drawing character: up, down, left, right; 1 single, 2 double. */
type Arms = Partial<Record<'up' | 'down' | 'left' | 'right', 1 | 2>>;

/** The box-drawing arms of CP437 0xB3-0xDA: [up, down, left, right]; 0 none, 1 single, 2 double. */
const BOX: Record<string, [number, number, number, number]> = {
  '│': [1, 1, 0, 0], '┤': [1, 1, 1, 0], '╡': [1, 1, 2, 0], '╢': [2, 2, 1, 0], '╖': [0, 2, 1, 0], '╕': [0, 1, 2, 0],
  '╣': [2, 2, 2, 0], '║': [2, 2, 0, 0], '╗': [0, 2, 2, 0], '╝': [2, 0, 2, 0], '╜': [2, 0, 1, 0], '╛': [1, 0, 2, 0],
  '┐': [0, 1, 1, 0], '└': [1, 0, 0, 1], '┴': [1, 0, 1, 1], '┬': [0, 1, 1, 1], '├': [1, 1, 0, 1], '─': [0, 0, 1, 1],
  '┼': [1, 1, 1, 1], '╞': [1, 1, 0, 2], '╟': [2, 2, 0, 1], '╚': [2, 0, 0, 2], '╔': [0, 2, 0, 2], '╩': [2, 0, 2, 2],
  '╦': [0, 2, 2, 2], '╠': [2, 2, 0, 2], '═': [0, 0, 2, 2], '╬': [2, 2, 2, 2], '╧': [1, 0, 2, 2], '╨': [2, 0, 1, 1],
  '╤': [0, 1, 2, 2], '╥': [0, 2, 1, 1], '╙': [2, 0, 0, 1], '╘': [1, 0, 0, 2], '╒': [0, 1, 0, 2], '╓': [0, 2, 0, 1],
  '╫': [2, 2, 1, 1], '╪': [1, 1, 2, 2], '┘': [1, 0, 1, 0], '┌': [0, 1, 0, 1],
};
/** Character -> arms, made from BOX. */
const ARMS: Record<string, Arms> = {};
for (const [character, [up, down, left, right]] of Object.entries(BOX)) {
  const characterArms: Arms = {};
  if (up) characterArms.up = up as 1 | 2;
  if (down) characterArms.down = down as 1 | 2;
  if (left) characterArms.left = left as 1 | 2;
  if (right) characterArms.right = right as 1 | 2;
  ARMS[character] = characterArms;
}

/** Draws a box-drawing character as lines. */
function drawBox(context: CanvasRenderingContext2D, left: number, top: number, arms: Arms) {
  const horizontalCentre = left + CELL_WIDTH / 2, verticalCentre = top + CELL_HEIGHT / 2;
  const doubleOffset = (arm: keyof Arms) => (arms[arm] === 2 ? DOUBLE_LINE_OFFSET : 0);
  const verticalOffset = arms.up || arms.down ? Math.max(doubleOffset('up'), doubleOffset('down')) : 0;
  const horizontalOffset = arms.left || arms.right ? Math.max(doubleOffset('left'), doubleOffset('right')) : 0;
  const horizontalLine = (from: number, to: number, atVertical: number) => context.fillRect(Math.min(from, to), atVertical - LINE_THICKNESS / 2, Math.abs(to - from), LINE_THICKNESS);
  const verticalLine = (from: number, to: number, atHorizontal: number) => context.fillRect(atHorizontal - LINE_THICKNESS / 2, Math.min(from, to), LINE_THICKNESS, Math.abs(to - from));
  for (const [arm, edge, direction] of [['right', left + CELL_WIDTH, 1], ['left', left, -1]] as const) {
    if (!arms[arm]) continue;
    if (arms[arm] === 1) horizontalLine(verticalOffset ? horizontalCentre + direction * verticalOffset : horizontalCentre - direction * (LINE_THICKNESS / 2), edge, verticalCentre);
    else {
      const upperStart = arms.up ? horizontalCentre + direction * doubleOffset('up') : arms.down ? horizontalCentre - direction * doubleOffset('down') : horizontalCentre;
      const lowerStart = arms.down ? horizontalCentre + direction * doubleOffset('down') : arms.up ? horizontalCentre - direction * doubleOffset('up') : horizontalCentre;
      horizontalLine(upperStart, edge, verticalCentre - DOUBLE_LINE_OFFSET);
      horizontalLine(lowerStart, edge, verticalCentre + DOUBLE_LINE_OFFSET);
    }
  }
  for (const [arm, edge, direction] of [['down', top + CELL_HEIGHT, 1], ['up', top, -1]] as const) {
    if (!arms[arm]) continue;
    if (arms[arm] === 1) verticalLine(horizontalOffset ? verticalCentre + direction * horizontalOffset : verticalCentre - direction * (LINE_THICKNESS / 2), edge, horizontalCentre);
    else {
      const leftStart = arms.left ? verticalCentre + direction * doubleOffset('left') : arms.right ? verticalCentre - direction * doubleOffset('right') : verticalCentre;
      const rightStart = arms.right ? verticalCentre + direction * doubleOffset('right') : arms.left ? verticalCentre - direction * doubleOffset('left') : verticalCentre;
      verticalLine(leftStart, edge, horizontalCentre - DOUBLE_LINE_OFFSET);
      verticalLine(rightStart, edge, horizontalCentre + DOUBLE_LINE_OFFSET);
    }
  }
}

/** Draws a shade or block character as a dot pattern. */
function drawShade(context: CanvasRenderingContext2D, left: number, top: number, level: number) {
  for (let dotRow = 0; dotRow < 16; dotRow++) {
    for (let dotColumn = 0; dotColumn < 9; dotColumn++) {
      const on = level === 1 ? (dotRow % 4 === 0 ? dotColumn % 2 === 0 : dotRow % 2 === 0 && dotColumn % 2 === 1)
        : level === 2 ? (dotColumn + dotRow) % 2 === 0 : !(dotColumn % 2 === 0 && dotRow % 2 === 0);
      if (on) context.fillRect(left + dotColumn * PIXEL_SCALE, top + dotRow * PIXEL_SCALE, PIXEL_SCALE, PIXEL_SCALE);
    }
  }
}

/** What the screen shows: VRAM, cursor and blink mode. */
export interface ScreenState {
  vram: Uint8Array;
  cursor: [number, number];
  cursorVisible: boolean;
  blink: boolean;                          // Attribute bit 7 = blink (false: bright background).
}

/** The canvas text screen. It draws only the cells that changed. */
export class Screen {
  readonly canvas: HTMLCanvasElement;
  private readonly context: CanvasRenderingContext2D;
  private previousCells = new Uint8Array(4000);
  private previousPhase = -1;
  private previousCursor = -1;
  private font = '';

  /** Sizes the canvas for 80x25 cells. */
  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    canvas.width = 80 * CELL_WIDTH;
    canvas.height = 25 * CELL_HEIGHT;
    this.context = canvas.getContext('2d', { alpha: false })!;
    this.font = `bold ${Math.round(CELL_HEIGHT * 0.86)}px "DejaVu Sans Mono", "Cascadia Mono", Consolas, Menlo, "Liberation Mono", monospace`;
    this.previousCells.fill(0xFF);
  }

  /** Draws again what changed. `phase` switches the text blink (about 1.9 hertz) and the cursor. */
  draw(state: ScreenState, phase: number, force = false) {
    const context = this.context, cells = state.vram;
    const blinkChanged = phase !== this.previousPhase;
    const cursorCell = state.cursorVisible ? state.cursor[0] * 80 + state.cursor[1] : -1;
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.font = this.font;
    for (let cellIndex = 0; cellIndex < 2000; cellIndex++) {
      const code = cells[cellIndex * 2], attribute = cells[cellIndex * 2 + 1];
      const blinking = state.blink && attribute & 0x80;
      const dirty = force || code !== this.previousCells[cellIndex * 2] || attribute !== this.previousCells[cellIndex * 2 + 1] ||
        (blinkChanged && blinking) || cellIndex === cursorCell || cellIndex === this.previousCursor;
      if (!dirty) continue;
      const left = (cellIndex % 80) * CELL_WIDTH, top = Math.floor(cellIndex / 80) * CELL_HEIGHT;
      const background = CGA[state.blink ? (attribute >> 4) & 7 : attribute >> 4];
      const foreground = CGA[attribute & 15];
      context.fillStyle = background;
      context.fillRect(left, top, CELL_WIDTH, CELL_HEIGHT);
      if (!(blinking && phase)) this.glyph(left, top, CP437[code], foreground);
      if (cellIndex === cursorCell && phase === 0) {
        context.fillStyle = foreground;
        context.fillRect(left, top + CELL_HEIGHT - 3 * PIXEL_SCALE, CELL_WIDTH, 2 * PIXEL_SCALE);
      }
    }
    this.previousCells.set(cells.subarray(0, 4000));
    this.previousPhase = phase;
    this.previousCursor = cursorCell;
  }

  /** Draws one character: a box line, a shade, or a font glyph. */
  private glyph(left: number, top: number, character: string, foreground: string) {
    const context = this.context;
    context.fillStyle = foreground;
    switch (character) {
      case ' ': case ' ': return;
      case '█': context.fillRect(left, top, CELL_WIDTH, CELL_HEIGHT); return;
      case '▀': context.fillRect(left, top, CELL_WIDTH, CELL_HEIGHT / 2); return;
      case '▄': context.fillRect(left, top + CELL_HEIGHT / 2, CELL_WIDTH, CELL_HEIGHT / 2); return;
      case '▌': context.fillRect(left, top, CELL_WIDTH / 2, CELL_HEIGHT); return;
      case '▐': context.fillRect(left + CELL_WIDTH / 2, top, CELL_WIDTH / 2, CELL_HEIGHT); return;
      case '░': drawShade(context, left, top, 1); return;
      case '▒': drawShade(context, left, top, 2); return;
      case '▓': drawShade(context, left, top, 3); return;
    }
    const arms = ARMS[character];
    if (arms) { drawBox(context, left, top, arms); return; }
    context.fillText(character, left + CELL_WIDTH / 2, top + CELL_HEIGHT / 2 + PIXEL_SCALE, CELL_WIDTH + PIXEL_SCALE);
  }
}
