/**
 * Tests the grid arithmetic of the crosspoint view (source/matrix/gridMath.ts): pan, zoom, hit tests.
 *
 * Why a separate file: one test file for each source file.
 */
import { describe, expect, it } from 'vitest';
import { cellAt, fitRange, hitRoute, MAXIMUM_SCALE, pan, screenToWorld, visibleRange, worldToScreen, zoomAt } from '../../src/matrix/gridMath';
import { routeKey } from '../../src/matrix/store';
import type { Route } from '../../src/matrix/types';

/** Makes a talk route. Why: the hit tests need routes. */
const route = (source: number, destination: number): Route => ({ source: source, destination: destination, kind: 'talk', gain: 1, via: '' });
/** Makes a route index. Why: the same shape as Store.routeIndex. */
const index = (...routes: Route[]) => new Map(routes.map(each => [routeKey(each.source, each.destination), each]));

describe('grid math', () => {
  it('maps cells: x = destination, y = source', () => {
    const view = { scale: 10, originLeft: 50, originTop: 20 };
    expect(cellAt(view, 55, 25, 2048)).toEqual({ source: 1, destination: 1 });
    expect(cellAt(view, 50 + 10 * 4 + 1, 20 + 10 * 7 + 9, 2048)).toEqual({ source: 8, destination: 5 });
    expect(cellAt(view, 49, 25, 2048)).toBeNull();
    expect(cellAt(view, 50 + 10 * 2048, 25, 2048)).toBeNull();
    const [screenLeft, screenTop] = worldToScreen(view, 3.5, 7.25);
    expect(screenToWorld(view, screenLeft, screenTop)).toEqual([3.5, 7.25]);
  });

  it('zooms around the cursor (point under cursor stays fixed)', () => {
    const view = { scale: 2, originLeft: 10, originTop: 10 };
    const before = screenToWorld(view, 300, 200);
    const zoomed = zoomAt(view, 300, 200, 3);
    expect(zoomed.scale).toBe(6);
    const after = screenToWorld(zoomed, 300, 200);
    expect(after[0]).toBeCloseTo(before[0]);
    expect(after[1]).toBeCloseTo(before[1]);
    expect(zoomAt(view, 0, 0, 1e6).scale).toBe(MAXIMUM_SCALE);
    expect(pan(view, 5, -5)).toEqual({ scale: 2, originLeft: 15, originTop: 5 });
  });

  it('fits a facility into the plot', () => {
    const plot = { left: 40, top: 20, width: 640, height: 512 };
    const view = fitRange(plot, 129, 192);                 // facility 3 (64 ports)
    expect(view.scale).toBe(8);
    expect(cellAt(view, plot.left + (640 - 512) / 2 + 1, plot.top + 1, 2048)).toEqual({ source: 129, destination: 129 });
    expect(visibleRange(view, plot, 2048, 'y')).toEqual([129, 192]);
    const all = fitRange(plot, 1, 2048);
    expect(all.scale).toBe(0.25);
    expect(visibleRange(all, plot, 2048, 'x')).toEqual([1, 2048]);
  });

  it('hit-tests routes exactly when zoomed in and with slop when zoomed out', () => {
    const routeIndex = index(route(10, 20), route(100, 100 + 1));
    const big = { scale: 10, originLeft: 0, originTop: 0 };
    expect(hitRoute(big, 19 * 10 + 5, 9 * 10 + 5, 2048, routeIndex)).toMatchObject({ source: 10, destination: 20 });
    expect(hitRoute(big, 19 * 10 + 5, 12 * 10 + 5, 2048, routeIndex)).toBeNull();
    const small = { scale: 0.5, originLeft: 0, originTop: 0 };          // cells are half a pixel: slop finds near route
    expect(hitRoute(small, 20 * 0.5 + 2, 10 * 0.5 + 1, 2048, routeIndex)).toMatchObject({ source: 10, destination: 20 });
    expect(hitRoute(small, 400, 400, 2048, routeIndex)).toBeNull();
  });
});
