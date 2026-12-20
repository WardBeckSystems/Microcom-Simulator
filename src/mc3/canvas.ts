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
 * The font stack of the cells: VGA fonts first, then system monospace fonts. Why: the screen looks like the DOS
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
  private g: CanvasRenderingContext2D;
  private screen: Screen;
  private cw = 9;
  private chh = 16;
  private prev: string[] = [];
  private blinkOn = true;
  private lastCursor: [number, number] | null = null;
  private raf = 0;

  /**
   * Connects to the screen's changes and starts the cursor blink (266 ms). Why: the renderer draws on each change.
   */
  constructor(canvas: HTMLCanvasElement, screen: Screen) {
    this.canvas = canvas;
    this.screen = screen;
    this.g = canvas.getContext('2d', { alpha: false })!;
    screen.onChange(() => this.schedule());
    setInterval(() => { this.blinkOn = !this.blinkOn; this.drawCursor(); }, 266);
  }

  /** Fits the screen into (w, h) CSS pixels. Why: web.ts calls it when the window changes size. */
  resize(w: number, h: number) {
    const dpr = window.devicePixelRatio || 1;
    const s = Math.max(0.5, Math.min(w / 720, h / 400));
    this.cw = Math.max(5, Math.floor(9 * s * dpr));
    this.chh = Math.max(9, Math.floor(16 * s * dpr));
    this.canvas.width = this.cw * COLUMNS;
    this.canvas.height = this.chh * ROWS;
    this.canvas.style.width = `${(this.cw * COLUMNS) / dpr}px`;
    this.canvas.style.height = `${(this.chh * ROWS) / dpr}px`;
    this.prev = [];
    this.draw();
  }

  /** Asks for one draw in the next animation frame. Why: many changes in one frame give one draw. */
  schedule() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => { this.raf = 0; this.draw(); });
  }

  /** Draws each cell that changed, then the cursor. Why: `schedule` and `resize` call it. */
  draw() {
    const s = this.screen;
    const g = this.g;
    g.textBaseline = 'middle';
    g.textAlign = 'center';
    g.font = `${Math.round(this.chh * 0.82)}px ${FONT_STACK}`;
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLUMNS; c++) {
        const i = r * COLUMNS + c;
        const sig = s.characters[i] + s.attributes[i];
        if (this.prev[i] === sig) continue;
        this.prev[i] = sig;
        this.cell(r, c, s.characters[i], s.attributes[i]);
      }
    }
    this.drawCursor();
  }

  /**
   * Draws one cell: the background, then a block, a box-drawing glyph or the text. Why: each kind of glyph has its
   * own drawing.
   */
  private cell(r: number, c: number, ch: string, at: number) {
    const g = this.g;
    const x = c * this.cw;
    const y = r * this.chh;
    const fg = CGA[at & 0x0f];
    const bg = CGA[(at >> 4) & 0x0f];
    g.fillStyle = bg;
    g.fillRect(x, y, this.cw, this.chh);
    if (ch === ' ' || ch === ' ') return;
    g.fillStyle = fg;
    if (this.block(ch, x, y, fg, bg)) return;
    const a = arms(ch);
    if (a) { this.box(a, x, y, bg); return; }
    g.save();
    g.beginPath();
    g.rect(x, y, this.cw, this.chh);
    g.clip();
    g.fillText(ch, x + this.cw / 2, y + this.chh / 2 + this.chh * 0.04);
    g.restore();
  }

  /**
   * Draws the block and shade characters as rectangles. Gives false for other characters. Why: font glyphs leave
   * gaps between cells.
   */
  private block(ch: string, x: number, y: number, fg: string, bg: string): boolean {
    const g = this.g;
    const { cw, chh } = this;
    const hh = Math.floor(chh / 2);
    const hw = Math.floor(cw / 2);
    switch (ch) {
      case '█': g.fillRect(x, y, cw, chh); return true;
      case '▀': g.fillRect(x, y, cw, hh); return true;
      case '▄': g.fillRect(x, y + hh, cw, chh - hh); return true;
      case '▌': g.fillRect(x, y, hw, chh); return true;
      case '▐': g.fillRect(x + hw, y, cw - hw, chh); return true;
      case '░': case '▒': case '▓': {
        // An ordered dither, as in the shade glyphs of the VGA font.
        const p = ch === '░' ? 0.25 : ch === '▒' ? 0.5 : 0.75;
        g.fillStyle = bg;
        g.fillRect(x, y, cw, chh);
        g.fillStyle = fg;
        const step = Math.max(1, Math.round(cw / 9));
        for (let yy = 0; yy < chh; yy += step) {
          for (let xx = 0; xx < cw; xx += step) {
            const k = ((xx / step) & 1) + 2 * ((yy / step) & 1);
            const on = p === 0.5 ? (k === 0 || k === 3) : p === 0.25 ? k === 0 : k !== 3;
            if (on) g.fillRect(x + xx, y + yy, step, step);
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
  private box(a: readonly number[], x: number, y: number, bg: string) {
    const g = this.g;
    const { cw, chh } = this;
    const t = Math.max(1, Math.round(chh / 16));
    const cx = x + Math.floor(cw / 2) - Math.floor(t / 2);
    const cy = y + Math.floor(chh / 2) - Math.floor(t / 2);
    const off = t + Math.max(1, Math.round(t * 0.75));      // The centre of each double stroke, from the axis.
    const D = off + Math.ceil(t / 2);                        // The outer half-width of a double pair.
    const gp = off - Math.floor(t / 2);                      // The half-width of the gap between the strokes.
    const [u, d, l, r] = a;
    const vDouble = u === 2 || d === 2;
    const hDouble = l === 2 || r === 2;
    const mid = (v: number) => v + t / 2;
    const fgStyle = g.fillStyle;
    // 1) Draw thick bands for the double arms.
    const band = (half: number, extH: number, extV: number) => {
      if (l === 2) g.fillRect(x, mid(cy) - half, mid(cx) + extH - x, 2 * half);
      if (r === 2) g.fillRect(mid(cx) - extH, mid(cy) - half, x + cw - (mid(cx) - extH), 2 * half);
      if (u === 2) g.fillRect(mid(cx) - half, y, 2 * half, mid(cy) + extV - y);
      if (d === 2) g.fillRect(mid(cx) - half, mid(cy) - extV, 2 * half, y + chh - (mid(cy) - extV));
    };
    const extH = vDouble ? D : t / 2;
    const extV = hDouble ? D : t / 2;
    band(D, extH, extV);
    // 2) Remove the centre of the bands.
    g.fillStyle = bg;
    band(gp, vDouble ? gp : t / 2, hDouble ? gp : t / 2);
    g.fillStyle = fgStyle;
    // 3) Draw the single arms.
    const hThrough = l === 2 && r === 2;
    const vThrough = u === 2 && d === 2;
    // A single arm that meets a double line stops at the near stroke when the double line goes through (╢ ╤).
    // Else it goes to the far stroke (╖ ╕). With no double line, it overlaps the centre (┌ ┼).
    if (l === 1 && r === 1) g.fillRect(x, cy, cw, t);
    else if (l === 1) {
      const end = vDouble ? (vThrough ? mid(cx) - gp : mid(cx) + D) : cx + t;
      g.fillRect(x, cy, end - x, t);
    } else if (r === 1) {
      const start = vDouble ? (vThrough ? mid(cx) + gp : mid(cx) - D) : cx;
      g.fillRect(start, cy, x + cw - start, t);
    }
    if (u === 1 && d === 1) g.fillRect(cx, y, t, chh);
    else if (u === 1) {
      const end = hDouble ? (hThrough ? mid(cy) - gp : mid(cy) + D) : cy + t;
      g.fillRect(cx, y, t, end - y);
    } else if (d === 1) {
      const start = hDouble ? (hThrough ? mid(cy) + gp : mid(cy) - D) : cy;
      g.fillRect(cx, start, t, y + chh - start);
    }
  }

  /**
   * Draws the cell under the old cursor again, then draws the cursor (half a cell in insert mode). Why: the cursor
   * blinks and moves.
   */
  private drawCursor() {
    const s = this.screen;
    const cur = s.cursor;
    // Draw again the cell where the cursor was.
    if (this.lastCursor) {
      const [r, c] = this.lastCursor;
      const i = r * COLUMNS + c;
      if (i >= 0 && i < COLUMNS * ROWS) { this.prev[i] = ''; this.cell(r, c, s.characters[i], s.attributes[i]); this.prev[i] = s.characters[i] + s.attributes[i]; }
      this.lastCursor = null;
    }
    if (!cur.visible || !this.blinkOn || cur.row < 0 || cur.row >= ROWS || cur.column < 0 || cur.column >= COLUMNS) return;
    const at = s.attributes[cur.row * COLUMNS + cur.column];
    this.g.fillStyle = CGA[at & 0x0f];
    const h = cur.insert ? Math.floor(this.chh / 2) : Math.max(2, Math.round(this.chh / 8));
    this.g.fillRect(cur.column * this.cw, (cur.row + 1) * this.chh - h - Math.round(this.chh / 16), this.cw, h);
    this.lastCursor = [cur.row, cur.column];
  }
}
