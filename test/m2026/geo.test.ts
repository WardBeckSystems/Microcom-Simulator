/**
 * Tests the geography of MicroCOM 2026 (src/m2026/geo.ts): great circles, map projections, floor plans and arrow
 * navigation.
 *
 * Why a separate file: one test file for each source file.
 */
import { describe, expect, it } from 'vitest';
import {
  bearingDegrees, clockDirection, compass, distanceKm, equirect, greatCircle, nextInDirection, ortho, packRooms,
  planBearing, planDistance, wrapLon,
} from '../../src/m2026/geo';

/** A test place. Why: known distances between big cities. */
const TORONTO = { lat: 43.6426, lon: -79.3871 };
/** A test place. Why: known distances between big cities. */
const LONDON = { lat: 51.5094, lon: -0.2264 };
/** A test place. Why: it is across the date line from Toronto. */
const SYDNEY = { lat: -33.8688, lon: 151.2093 };

describe('great circle', () => {
  it('measures Toronto–London ≈ 5,700 km', () => {
    expect(distanceKm(TORONTO, LONDON)).toBeGreaterThan(5650);
    expect(distanceKm(TORONTO, LONDON)).toBeLessThan(5760);
    expect(distanceKm(TORONTO, TORONTO)).toBe(0);
  });
  it('gives initial bearings and compass points', () => {
    expect(bearingDegrees(TORONTO, LONDON)).toBeGreaterThan(45);   // leaves Toronto to the NE
    expect(bearingDegrees(TORONTO, LONDON)).toBeLessThan(60);
    expect(compass(bearingDegrees(TORONTO, LONDON))).toBe('NE');
    expect(bearingDegrees({ lat: 0, lon: 0 }, { lat: 10, lon: 0 })).toBeCloseTo(0);
    expect(bearingDegrees({ lat: 0, lon: 0 }, { lat: 0, lon: 10 })).toBeCloseTo(90);
    expect(compass(359)).toBe('N');
    expect(compass(-90)).toBe('W');
  });
  it('interpolates arcs that start and end at the endpoints', () => {
    const arc = greatCircle(TORONTO, SYDNEY, 10);
    expect(arc).toHaveLength(11);
    expect(arc[0].lat).toBeCloseTo(TORONTO.lat);
    expect(arc[10].lon).toBeCloseTo(SYDNEY.lon);
  });
  it('wraps longitudes', () => {
    expect(wrapLon(190)).toBe(-170);
    expect(wrapLon(-180)).toBe(-180);
    expect(wrapLon(540)).toBe(-180);
  });
});

describe('projections', () => {
  it('puts the globe centre at the centre and hides the far side', () => {
    const centre = ortho(TORONTO, TORONTO, 40, 50, 50);
    expect(centre).toEqual({ horizontal: 50, vertical: 50, visible: true });
    const back = ortho({ lat: -TORONTO.lat, lon: TORONTO.lon + 180 }, TORONTO, 40, 50, 50);
    expect(back.visible).toBe(false);
    expect(Math.hypot(back.horizontal - 50, back.vertical - 50)).toBeCloseTo(40, 0);   // pulled onto the limb
  });
  it('places north up and east right on the globe', () => {
    const centre = { lat: 0, lon: 0 };
    expect(ortho({ lat: 30, lon: 0 }, centre, 40, 0, 0).vertical).toBeLessThan(0);
    expect(ortho({ lat: 0, lon: 30 }, centre, 40, 0, 0).horizontal).toBeGreaterThan(0);
    expect(ortho({ lat: 0, lon: 90 }, centre, 40, 0, 0).horizontal).toBeCloseTo(40);
  });
  it('maps the world with the centre longitude in the middle', () => {
    const point = equirect({ lat: 10, lon: 170 }, { lat: 0, lon: -170 }, 1, 0, 0);
    expect(point.horizontal).toBeCloseTo(-20);    // across the date line, the short way
    expect(point.vertical).toBeCloseTo(-10);
  });
});

describe('floor plans', () => {
  it('gives clockwise bearings from ahead (screen up)', () => {
    expect(planBearing({ horizontal: 0, vertical: 0 }, { horizontal: 0, vertical: -1 })).toBeCloseTo(0);
    expect(planBearing({ horizontal: 0, vertical: 0 }, { horizontal: 1, vertical: 0 })).toBeCloseTo(90);
    expect(planBearing({ horizontal: 0, vertical: 0 }, { horizontal: 0, vertical: 3 })).toBeCloseTo(180);
    expect(clockDirection(90)).toBe("3 o'clock");
    expect(clockDirection(0)).toBe("12 o'clock");
    expect(planDistance({ horizontal: 1.5, vertical: 2 }, { horizontal: 4.7, vertical: 2 })).toBeCloseTo(3.2);
  });
  it('packs rooms left to right without overlap', () => {
    const rooms = packRooms([{ name: 'CR', points: [{ horizontal: 1.5, vertical: 2 }, { horizontal: 6.3, vertical: 4 }] }, { name: 'ST', points: [{ horizontal: 4, vertical: 8 }] }]);
    expect(rooms[0].horizontal).toBe(0);
    expect(rooms[1].horizontal).toBeGreaterThan(rooms[0].horizontal + rooms[0].width);
    // The plan position of a member is inside its room.
    const planHorizontal = rooms[0].offsetHorizontal + 6.3, planVertical = rooms[0].offsetVertical + 4;
    expect(planHorizontal).toBeLessThan(rooms[0].horizontal + rooms[0].width);
    expect(planVertical).toBeLessThan(rooms[0].vertical + rooms[0].height);
  });
});

describe('arrow navigation', () => {
  const points = [{ horizontal: 0, vertical: 0 }, { horizontal: 10, vertical: 1 }, { horizontal: 30, vertical: 0 }, { horizontal: 0, vertical: -10 }, { horizontal: -8, vertical: 9 }];
  it('picks the nearest point roughly in the arrow direction', () => {
    expect(nextInDirection(points, 0, 'right')).toBe(1);
    expect(nextInDirection(points, 1, 'right')).toBe(2);
    expect(nextInDirection(points, 0, 'up')).toBe(3);
    expect(nextInDirection(points, 0, 'down')).toBe(4);
    expect(nextInDirection(points, 2, 'right')).toBe(-1);
  });
  it('starts at the first point when nothing is selected', () => {
    expect(nextInDirection(points, -1, 'left')).toBe(0);
    expect(nextInDirection([], -1, 'left')).toBe(-1);
  });
});
