/**
 * The map mathematics of MicroCOM 2026 (pure functions): globe and world projections, great-circle distance and
 * bearing, floor-plan bearings, room packing, and arrow-key navigation between plotted points.
 *
 * Why a separate file: pure mathematics can be tested without a DOM (Document Object Model) (test/m2026/geo.test.ts). `map.ts` uses it.
 */

/** A position on the earth, in degrees. */
export interface LatLon { lat: number; lon: number }
/** A point on the screen or on a plan. */
export interface PlanPoint { horizontal: number; vertical: number }
/** A projected point; `visible` is false on the far side of the globe. */
export interface Projected extends PlanPoint { visible: boolean }

/** Radians in one degree. */
const RADIANS_PER_DEGREE = Math.PI / 180;
/** The radius of the earth, in km. */
export const EARTH_KM = 6371;

/** Wraps a longitude to [-180, 180). */
export const wrapLon = (lon: number) => ((((lon + 180) % 360) + 360) % 360) - 180;
/** Limits a latitude to ±89.9°. Why: the poles break the projections. */
export const clampLat = (lat: number) => Math.max(-89.9, Math.min(89.9, lat));

/** Gives the great-circle distance in km (haversine). */
export function distanceKm(from: LatLon, to: LatLon): number {
  const latitudeDifference = (to.lat - from.lat) * RADIANS_PER_DEGREE, longitudeDifference = (to.lon - from.lon) * RADIANS_PER_DEGREE;
  const haversine = Math.sin(latitudeDifference / 2) ** 2 + Math.cos(from.lat * RADIANS_PER_DEGREE) * Math.cos(to.lat * RADIANS_PER_DEGREE) * Math.sin(longitudeDifference / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(haversine)));
}

/** Gives the initial great-circle bearing from a to b, in degrees clockwise from north, [0, 360). */
export function bearingDegrees(from: LatLon, to: LatLon): number {
  const fromLatitude = from.lat * RADIANS_PER_DEGREE, toLatitude = to.lat * RADIANS_PER_DEGREE, longitudeDifference = (to.lon - from.lon) * RADIANS_PER_DEGREE;
  const east = Math.sin(longitudeDifference) * Math.cos(toLatitude);
  const north = Math.cos(fromLatitude) * Math.sin(toLatitude) - Math.sin(fromLatitude) * Math.cos(toLatitude) * Math.cos(longitudeDifference);
  return (Math.atan2(east, north) / RADIANS_PER_DEGREE + 360) % 360;
}

/** The 16 points of the compass. */
const POINTS16 = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
/** Gives the 16-point compass name of a bearing. */
export const compass = (degrees: number) => POINTS16[Math.round((((degrees % 360) + 360) % 360) / 22.5) % 16];

/** Gives the clock-face direction ("3 o'clock") of a bearing relative to straight ahead. */
export function clockDirection(degrees: number): string {
  const hour = Math.round((((degrees % 360) + 360) % 360) / 30) % 12;
  return `${hour === 0 ? 12 : hour} o'clock`;
}

/** Gives the floor-plan bearing, clockwise from "ahead" (screen y increases downwards = towards the back of the room). */
export function planBearing(from: PlanPoint, to: PlanPoint): number {
  return (Math.atan2(to.horizontal - from.horizontal, -(to.vertical - from.vertical)) / RADIANS_PER_DEGREE + 360) % 360;
}
/** Gives the distance between two plan points, in m. */
export const planDistance = (from: PlanPoint, to: PlanPoint) => Math.hypot(to.horizontal - from.horizontal, to.vertical - from.vertical);

/** Gives a distance in km as text. */
export function formatKilometres(km: number): string {
  if (km < 1) return `${Math.round(km * 1000)} m`;
  if (km < 10) return `${km.toFixed(1)} km`;
  return `${Math.round(km).toLocaleString('en-US')} km`;
}
/** Gives a distance in m as text (1 decimal below 10 m). */
export const formatMetres = (metres: number) => (metres < 10 ? `${metres.toFixed(1)} m` : `${Math.round(metres)} m`);

/**
 * Gives the orthographic (globe) projection centred on `centre`, with the given radius around (centreHorizontal, centreVertical). SVG (Scalable Vector Graphics) y increases
 * downwards. Points on the far side go onto the limb and are marked invisible (thus outline polygons stay closed).
 */
export function ortho(place: LatLon, centre: LatLon, radius: number, centreHorizontal: number, centreVertical: number): Projected {
  const latitude = place.lat * RADIANS_PER_DEGREE, longitude = place.lon * RADIANS_PER_DEGREE, centreLatitude = centre.lat * RADIANS_PER_DEGREE, centreLongitude = centre.lon * RADIANS_PER_DEGREE;
  const cosineOfDistance = Math.sin(centreLatitude) * Math.sin(latitude) + Math.cos(centreLatitude) * Math.cos(latitude) * Math.cos(longitude - centreLongitude);
  let horizontal = Math.cos(latitude) * Math.sin(longitude - centreLongitude);
  let vertical = Math.cos(centreLatitude) * Math.sin(latitude) - Math.sin(centreLatitude) * Math.cos(latitude) * Math.cos(longitude - centreLongitude);
  const visible = cosineOfDistance >= 0;
  if (!visible) {
    const length = Math.hypot(horizontal, vertical) || 1;
    horizontal /= length; vertical /= length;
  }
  return { horizontal: centreHorizontal + radius * horizontal, vertical: centreVertical - radius * vertical, visible };
}

/** Gives the equirectangular world-map projection: lon0 at the centre, `scale` pixels for each degree. */
export function equirect(place: LatLon, centre: LatLon, scale: number, centreHorizontal: number, centreVertical: number): Projected {
  const horizontalDistance = wrapLon(place.lon - centre.lon);
  return { horizontal: centreHorizontal + horizontalDistance * scale, vertical: centreVertical - (place.lat - centre.lat) * scale, visible: true };
}

/** Gives points along the great circle a→b (spherical linear interpolation). Why: the map draws talk arcs. */
export function greatCircle(from: LatLon, to: LatLon, steps = 24): LatLon[] {
  const toVector = (place: LatLon) => [Math.cos(place.lat * RADIANS_PER_DEGREE) * Math.cos(place.lon * RADIANS_PER_DEGREE), Math.cos(place.lat * RADIANS_PER_DEGREE) * Math.sin(place.lon * RADIANS_PER_DEGREE), Math.sin(place.lat * RADIANS_PER_DEGREE)];
  const start = toVector(from), end = toVector(to);
  const dot = Math.max(-1, Math.min(1, start[0] * end[0] + start[1] * end[1] + start[2] * end[2]));
  const angle = Math.acos(dot);
  if (angle < 1e-9) return [from, to];
  const out: LatLon[] = [];
  for (let index = 0; index <= steps; index++) {
    const fraction = index / steps;
    const startWeight = Math.sin((1 - fraction) * angle) / Math.sin(angle), endWeight = Math.sin(fraction * angle) / Math.sin(angle);
    const forward = startWeight * start[0] + endWeight * end[0], sideways = startWeight * start[1] + endWeight * end[1], polar = startWeight * start[2] + endWeight * end[2];
    out.push({ lat: Math.atan2(polar, Math.hypot(forward, sideways)) / RADIANS_PER_DEGREE, lon: Math.atan2(sideways, forward) / RADIANS_PER_DEGREE });
  }
  return out;
}

/** An arrow-key direction. */
export type Direction = 'up' | 'down' | 'left' | 'right';
/** The screen angle of each direction, in degrees. */
const DIRECTION_ANGLE: Record<Direction, number> = { right: 0, down: 90, left: 180, up: 270 };

/**
 * Gives the index of the best point in `direction` from `points[from]` (screen coordinates), or -1 when no point is
 * in that direction. Near points close to the axis of the arrow win. Why: the arrow keys move the map selection.
 */
export function nextInDirection(points: PlanPoint[], from: number, direction: Direction): number {
  const origin = points[from];
  if (!origin) return points.length ? 0 : -1;
  let best = -1, bestScore = Infinity;
  points.forEach((point, index) => {
    if (index === from) return;
    const horizontalDistance = point.horizontal - origin.horizontal, verticalDistance = point.vertical - origin.vertical;
    const distance = Math.hypot(horizontalDistance, verticalDistance);
    if (distance < 1e-6) return;
    let offAngle = Math.abs((Math.atan2(verticalDistance, horizontalDistance) / RADIANS_PER_DEGREE - DIRECTION_ANGLE[direction] + 540) % 360 - 180);
    if (offAngle >= 70) return;
    const score = distance * (1 + offAngle / 25);
    if (score < bestScore) { bestScore = score; best = index; }
  });
  return best;
}

/** A room on the floor plan: its box, and the offset of its own coordinates. */
export interface RoomBox { name: string; horizontal: number; vertical: number; width: number; height: number; offsetHorizontal: number; offsetVertical: number }

/**
 * Puts the rooms side by side on a floor plan. The own coordinates (m) of each room keep their scale.
 * `offsetHorizontal`/`offsetVertical` change the room coordinates of a member to plan coordinates (plan horizontal = offsetHorizontal + horizontal).
 */
export function packRooms(rooms: { name: string; points: PlanPoint[] }[], gap = 1.5, pad = 1): RoomBox[] {
  const out: RoomBox[] = [];
  let horizontal = 0;
  for (const room of rooms) {
    const horizontals = room.points.map(point => point.horizontal), verticals = room.points.map(point => point.vertical);
    const minimumHorizontal = Math.min(0, ...horizontals) , minimumVertical = Math.min(0, ...verticals);
    const maximumHorizontal = Math.max(minimumHorizontal + 2, ...horizontals), maximumVertical = Math.max(minimumVertical + 2, ...verticals);
    const width = maximumHorizontal - minimumHorizontal + 2 * pad, height = maximumVertical - minimumVertical + 2 * pad;
    out.push({ name: room.name, horizontal: horizontal, vertical: 0, width: width, height: height, offsetHorizontal: horizontal + pad - minimumHorizontal, offsetVertical: pad - minimumVertical });
    horizontal += width + gap;
  }
  return out;
}

/** Gives the bounding box of points (with a minimum size). Why: the map fits a plan into its view. */
export function bounds(points: PlanPoint[], minimumSize = 1): { horizontal: number; vertical: number; width: number; height: number } {
  if (!points.length) return { horizontal: 0, vertical: 0, width: minimumSize, height: minimumSize };
  const leftmost = Math.min(...points.map(point => point.horizontal)), rightmost = Math.max(...points.map(point => point.horizontal));
  const topmost = Math.min(...points.map(point => point.vertical)), bottommost = Math.max(...points.map(point => point.vertical));
  const width = Math.max(minimumSize, rightmost - leftmost), height = Math.max(minimumSize, bottommost - topmost);
  return { horizontal: (leftmost + rightmost) / 2 - width / 2, vertical: (topmost + bottommost) / 2 - height / 2, width: width, height: height };
}
