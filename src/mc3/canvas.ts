/**
 * The canvas renderer of the 80 × 25 cell buffer. The cells are VGA-like 9 × 16 cells, scaled to the window with
 * cell sizes in whole device pixels.
 *
 * The text comes from a monospace font stack. The renderer draws box-drawing and block characters as rectangles, so
 * that the lines join with each font.
 *
 * Why a separate file: the browser front end (web.ts) draws with it. The terminal front end uses ansi.ts instead.
 */
import { arms } from './core/boxes';
import { CGA } from './core/cp437';
import { COLUMNS, ROWS, type Screen } from './core/screen';

/**
 * The font stack of the cells: VGA (Video Graphics Array) fonts first, then system monospace fonts. Why: the screen looks like the DOS
 * original when a VGA font is installed.
 */
export const FONT_STACK = '"Perfect DOS VGA 437", "Px437 IBM VGA8", "Px437 IBM VGA 9x16", ui-monospace, "DejaVu Sans Mono", Menlo, Consolas, monospace';

/**
 * Draws the screen on a canvas, cell by cell, and only the cells that changed.
 *
 * Why: MicroCOM III in a browser must look like the DOS original. A redraw of only the changed cells keeps it fast.
 */
export class CanvasRenderer {
  readonly canvas: HTMLCanvasElement;
  private drawing: CanvasRenderingContext2D;
  private screen: Screen;
  private cellWidth = 9;
  private cellHeight = 16;
  private previous: string[] = [];
  private blinkOn = true;
  private lastCursor: [number, number] | null = null;
  private animationFrame = 0;

  /**
   * Connects to the screen's changes and starts the cursor blink (266 milliseconds). Why: the renderer draws on each change.
   */
  constructor(canvas: HTMLCanvasElement, screen: Screen) {
    this.canvas = canvas;
    this.screen = screen;
    this.drawing = canvas.getContext('2d', { alpha: false })!;
    screen.onChange(() => this.schedule());
    setInterval(() => { this.blinkOn = !this.blinkOn; this.drawCursor(); }, 266);
  }

  /** Fits the screen into (width, height) CSS (Cascading Style Sheets) pixels. Why: web.ts calls it when the window changes size. */
  resize(width: number, height: number) {
    const devicePixelRatio = window.devicePixelRatio || 1;
    const scale = Math.max(0.5, Math.min(width / 720, height / 400));
    this.cellWidth = Math.max(5, Math.floor(9 * scale * devicePixelRatio));
    this.cellHeight = Math.max(9, Math.floor(16 * scale * devicePixelRatio));
    this.canvas.width = this.cellWidth * COLUMNS;
    this.canvas.height = this.cellHeight * ROWS;
    this.canvas.style.width = `${(this.cellWidth * COLUMNS) / devicePixelRatio}px`;
    this.canvas.style.height = `${(this.cellHeight * ROWS) / devicePixelRatio}px`;
    this.previous = [];
    this.draw();
  }

  /** Asks for one draw in the next animation frame. Why: many changes in one frame give one draw. */
  schedule() {
    if (this.animationFrame) return;
    this.animationFrame = requestAnimationFrame(() => { this.animationFrame = 0; this.draw(); });
  }

  /** Draws each cell that changed, then the cursor. Why: `schedule` and `resize` call it. */
  draw() {
    const screen = this.screen;
    const drawing = this.drawing;
    drawing.textBaseline = 'middle';
    drawing.textAlign = 'center';
    drawing.font = `${Math.round(this.cellHeight * 0.82)}px ${FONT_STACK}`;
    for (let row = 0; row < ROWS; row++) {
      for (let column = 0; column < COLUMNS; column++) {
        const index = row * COLUMNS + column;
        const signature = screen.characters[index] + screen.attributes[index];
        if (this.previous[index] === signature) continue;
        this.previous[index] = signature;
        this.cell(row, column, screen.characters[index], screen.attributes[index]);
      }
    }
    this.drawCursor();
  }

  /**
   * Draws one cell: the background, then a block, a box-drawing glyph or the text. Why: each kind of glyph has its
   * own drawing.
   */
  private cell(row: number, column: number, character: string, at: number) {
    const drawing = this.drawing;
    const left = column * this.cellWidth;
    const top = row * this.cellHeight;
    const foreground = CGA[at & 0x0f];
    const background = CGA[(at >> 4) & 0x0f];
    drawing.fillStyle = background;
    drawing.fillRect(left, top, this.cellWidth, this.cellHeight);
    if (character === ' ' || character === ' ') return;
    drawing.fillStyle = foreground;
    if (this.block(character, left, top, foreground, background)) return;
    const lineArms = arms(character);
    if (lineArms) { this.box(lineArms, left, top, background); return; }
    drawing.save();
    drawing.beginPath();
    drawing.rect(left, top, this.cellWidth, this.cellHeight);
    drawing.clip();
    drawing.fillText(character, left + this.cellWidth / 2, top + this.cellHeight / 2 + this.cellHeight * 0.04);
    drawing.restore();
  }

  /**
   * Draws the block and shade characters as rectangles. Gives false for other characters. Why: font glyphs leave
   * gaps between cells.
   */
  private block(character: string, left: number, top: number, foreground: string, background: string): boolean {
    const drawing = this.drawing;
    const { cellWidth, cellHeight } = this;
    const halfHeight = Math.floor(cellHeight / 2);
    const halfWidth = Math.floor(cellWidth / 2);
    switch (character) {
      case '█': drawing.fillRect(left, top, cellWidth, cellHeight); return true;
      case '▀': drawing.fillRect(left, top, cellWidth, halfHeight); return true;
      case '▄': drawing.fillRect(left, top + halfHeight, cellWidth, cellHeight - halfHeight); return true;
      case '▌': drawing.fillRect(left, top, halfWidth, cellHeight); return true;
      case '▐': drawing.fillRect(left + halfWidth, top, cellWidth - halfWidth, cellHeight); return true;
      case '░': case '▒': case '▓': {
        // An ordered dither, as in the shade glyphs of the VGA font.
        const production = character === '░' ? 0.25 : character === '▒' ? 0.5 : 0.75;
        drawing.fillStyle = background;
        drawing.fillRect(left, top, cellWidth, cellHeight);
        drawing.fillStyle = foreground;
        const step = Math.max(1, Math.round(cellWidth / 9));
        for (let lineTop = 0; lineTop < cellHeight; lineTop += step) {
          for (let xx = 0; xx < cellWidth; xx += step) {
            const key = ((xx / step) & 1) + 2 * ((lineTop / step) & 1);
            const on = production === 0.5 ? (key === 0 || key === 3) : production === 0.25 ? key === 0 : key !== 3;
            if (on) drawing.fillRect(left + xx, top + lineTop, step, step);
          }
        }
        return true;
      }
      default: return false;
    }
  }

  /**
   * Draws a box-drawing glyph from its arms [up, down, left, right] (1 single, 2 double). Why: lines must join
   * between cells in each font.
   */
  private box(lineArms: readonly number[], left: number, top: number, background: string) {
    const drawing = this.drawing;
    const { cellWidth, cellHeight } = this;
    const thickness = Math.max(1, Math.round(cellHeight / 16));
    const cx = left + Math.floor(cellWidth / 2) - Math.floor(thickness / 2);
    const centreTop = top + Math.floor(cellHeight / 2) - Math.floor(thickness / 2);
    const off = thickness + Math.max(1, Math.round(thickness * 0.75));      // The centre of each double stroke, from the axis.
    const doubleHalfWidth = off + Math.ceil(thickness / 2);                        // The outer half-width of a double pair.
    const gp = off - Math.floor(thickness / 2);                      // The half-width of the gap between the strokes.
    const [up, down, leftArm, rightArm] = lineArms;
    const verticalDouble = up === 2 || down === 2;
    const horizontalDouble = leftArm === 2 || rightArm === 2;
    const mid = (position: number) => position + thickness / 2;
    const foregroundStyle = drawing.fillStyle;
    // 1) Draw thick bands for the double arms.
    const band = (half: number, horizontalExtent: number, verticalExtent: number) => {
      if (leftArm === 2) drawing.fillRect(left, mid(centreTop) - half, mid(cx) + horizontalExtent - left, 2 * half);
      if (rightArm === 2) drawing.fillRect(mid(cx) - horizontalExtent, mid(centreTop) - half, left + cellWidth - (mid(cx) - horizontalExtent), 2 * half);
      if (up === 2) drawing.fillRect(mid(cx) - half, top, 2 * half, mid(centreTop) + verticalExtent - top);
      if (down === 2) drawing.fillRect(mid(cx) - half, mid(centreTop) - verticalExtent, 2 * half, top + cellHeight - (mid(centreTop) - verticalExtent));
    };
    const horizontalExtent = verticalDouble ? doubleHalfWidth : thickness / 2;
    const verticalExtent = horizontalDouble ? doubleHalfWidth : thickness / 2;
    band(doubleHalfWidth, horizontalExtent, verticalExtent);
    // 2) Remove the centre of the bands.
    drawing.fillStyle = background;
    band(gp, verticalDouble ? gp : thickness / 2, horizontalDouble ? gp : thickness / 2);
    drawing.fillStyle = foregroundStyle;
    // 3) Draw the single arms.
    const horizontalThrough = leftArm === 2 && rightArm === 2;
    const verticalThrough = up === 2 && down === 2;
    // A single arm that meets a double line stops at the near stroke when the double line goes through (╢ ╤).
    // Else it goes to the far stroke (╖ ╕). With no double line, it overlaps the centre (┌ ┼).
    if (leftArm === 1 && rightArm === 1) drawing.fillRect(left, centreTop, cellWidth, thickness);
    else if (leftArm === 1) {
      const end = verticalDouble ? (verticalThrough ? mid(cx) - gp : mid(cx) + doubleHalfWidth) : cx + thickness;
      drawing.fillRect(left, centreTop, end - left, thickness);
    } else if (rightArm === 1) {
      const start = verticalDouble ? (verticalThrough ? mid(cx) + gp : mid(cx) - doubleHalfWidth) : cx;
      drawing.fillRect(start, centreTop, left + cellWidth - start, thickness);
    }
    if (up === 1 && down === 1) drawing.fillRect(cx, top, thickness, cellHeight);
    else if (up === 1) {
      const end = horizontalDouble ? (horizontalThrough ? mid(centreTop) - gp : mid(centreTop) + doubleHalfWidth) : centreTop + thickness;
      drawing.fillRect(cx, top, thickness, end - top);
    } else if (down === 1) {
      const start = horizontalDouble ? (horizontalThrough ? mid(centreTop) + gp : mid(centreTop) - doubleHalfWidth) : centreTop;
      drawing.fillRect(cx, start, thickness, top + cellHeight - start);
    }
  }

  /**
   * Draws the cell under the old cursor again, then draws the cursor (half a cell in insert mode). Why: the cursor
   * blinks and moves.
   */
  private drawCursor() {
    const screen = this.screen;
    const current = screen.cursor;
    // Draw again the cell where the cursor was.
    if (this.lastCursor) {
      const [row, column] = this.lastCursor;
      const index = row * COLUMNS + column;
      if (index >= 0 && index < COLUMNS * ROWS) { this.previous[index] = ''; this.cell(row, column, screen.characters[index], screen.attributes[index]); this.previous[index] = screen.characters[index] + screen.attributes[index]; }
      this.lastCursor = null;
    }
    if (!current.visible || !this.blinkOn || current.row < 0 || current.row >= ROWS || current.column < 0 || current.column >= COLUMNS) return;
    const at = screen.attributes[current.row * COLUMNS + current.column];
    this.drawing.fillStyle = CGA[at & 0x0f];
    const height = current.insert ? Math.floor(this.cellHeight / 2) : Math.max(2, Math.round(this.cellHeight / 8));
    this.drawing.fillRect(current.column * this.cellWidth, (current.row + 1) * this.cellHeight - height - Math.round(this.cellHeight / 16), this.cellWidth, height);
    this.lastCursor = [current.row, current.column];
  }
}
