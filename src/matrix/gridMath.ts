/**
 * The pure viewport mathematics of the crosspoint grid. World = cells (x = destination-1, y = source-1); screen = CSS
 * (Cascading Style Sheets) pixels.
 *
 * Why a separate file: pure functions can be tested without a canvas (test/matrix/gridMath.test.ts). `grid.ts` uses it.
 */
import { routeKey } from './store';
import type { Route } from './types';

/** The view of the grid. */
export interface Viewport {
  /** Pixels for each cell. */
  scale: number;
  /** The screen x of world x=0. */
  originLeft: number;
  /** The screen y of world y=0. */
  originTop: number;
}

/** A rectangle in screen pixels. */
export interface Rectangle { left: number; top: number; width: number; height: number }

/** The minimum and maximum pixels for each cell. */
export const MINIMUM_SCALE = 0.05;
export const MAXIMUM_SCALE = 64;

/** Limits `value` to [minimum, maximum]. */
export const clamp = (value: number, minimum: number, maximum: number) => Math.max(minimum, Math.min(maximum, value));

/** Gives the screen point of a world point. */
export function worldToScreen(view: Viewport, worldColumn: number, worldRow: number): [number, number] {
  return [view.originLeft + worldColumn * view.scale, view.originTop + worldRow * view.scale];
}

/** Gives the world point of a screen point. */
export function screenToWorld(view: Viewport, screenLeft: number, screenTop: number): [number, number] {
  return [(screenLeft - view.originLeft) / view.scale, (screenTop - view.originTop) / view.scale];
}

/** Gives the port numbers (global port ids) under a screen point, or null outside 1..`portCount`. */
export function cellAt(view: Viewport, screenLeft: number, screenTop: number, portCount: number): { source: number; destination: number } | null {
  const [worldColumn, worldRow] = screenToWorld(view, screenLeft, screenTop);
  const destination = Math.floor(worldColumn) + 1;
  const source = Math.floor(worldRow) + 1;
  if (destination < 1 || destination > portCount || source < 1 || source > portCount) return null;
  return { source, destination };
}

/** Zooms by `factor` and keeps the world point under (screenLeft, screenTop) fixed. */
export function zoomAt(view: Viewport, screenLeft: number, screenTop: number, factor: number): Viewport {
  const scale = clamp(view.scale * factor, MINIMUM_SCALE, MAXIMUM_SCALE);
  const ratio = scale / view.scale;
  return { scale, originLeft: screenLeft - (screenLeft - view.originLeft) * ratio, originTop: screenTop - (screenTop - view.originTop) * ratio };
}

/** Moves the view by (horizontalDelta, verticalDelta) pixels. */
export function pan(view: Viewport, horizontalDelta: number, verticalDelta: number): Viewport {
  return { scale: view.scale, originLeft: view.originLeft + horizontalDelta, originTop: view.originTop + verticalDelta };
}

/** Fits ports first..last (inclusive, both axes) into the plot rectangle, centred. */
export function fitRange(plot: Rectangle, first: number, last: number): Viewport {
  const cells = last - first + 1;
  const scale = clamp(Math.min(plot.width, plot.height) / cells, MINIMUM_SCALE, MAXIMUM_SCALE);
  const span = cells * scale;
  return {
    scale,
    originLeft: plot.left + (plot.width - span) / 2 - (first - 1) * scale,
    originTop: plot.top + (plot.height - span) / 2 - (first - 1) * scale,
  };
}

/** Gives the visible cell range [first, last] (1-based ports) of an axis. */
export function visibleRange(view: Viewport, plot: Rectangle, portCount: number, axis: 'x' | 'y'): [number, number] {
  const origin = axis === 'x' ? view.originLeft : view.originTop;
  const plotStart = axis === 'x' ? plot.left : plot.top;
  const plotLength = axis === 'x' ? plot.width : plot.height;
  const first = clamp(Math.floor((plotStart - origin) / view.scale) + 1, 1, portCount);
  const last = clamp(Math.ceil((plotStart + plotLength - origin) / view.scale), 1, portCount);
  return [first, last];
}

/**
 * Gives the route nearest to a screen point. When the cells are smaller than `slopPx`, routes in that radius count
 * as hits. Why: the small dots at full-matrix zoom must stay hoverable.
 */
export function hitRoute(view: Viewport, screenLeft: number, screenTop: number, portCount: number,
  index: Map<number, Route>, slopPixels = 4): Route | null {
  const cell = cellAt(view, screenLeft, screenTop, portCount);
  if (cell) {
    const exact = index.get(routeKey(cell.source, cell.destination));
    if (exact) return exact;
  }
  const radius = Math.ceil(slopPixels / view.scale);
  if (radius < 1 || radius > 64) return null;
  const [worldColumn, worldRow] = screenToWorld(view, screenLeft, screenTop);
  const centreColumn = Math.floor(worldColumn) + 1, centreRow = Math.floor(worldRow) + 1;
  let best: Route | null = null;
  let bestDistance = Infinity;
  for (let source = Math.max(1, centreRow - radius); source <= Math.min(portCount, centreRow + radius); source++) {
    for (let destination = Math.max(1, centreColumn - radius); destination <= Math.min(portCount, centreColumn + radius); destination++) {
      const route = index.get(routeKey(source, destination));
      if (!route) continue;
      const horizontalDelta = (destination - 0.5 - worldColumn) * view.scale, verticalDelta = (source - 0.5 - worldRow) * view.scale;
      const distance = horizontalDelta * horizontalDelta + verticalDelta * verticalDelta;
      if (distance < bestDistance && distance <= (slopPixels + view.scale) ** 2) { bestDistance = distance; best = route; }
    }
  }
  return best;
}
