/**
 * The map screen in the old speaker grille: "here, there, everywhere".
 *
 * - Here: this room (rows and seats).
 * - There: the floor plan of the production (rooms side by side).
 * - Everywhere: the world (orthographic globe or flat map) with each site.
 * - The map plots each station with its emoji and its live talk/listen state relative to this station.
 *
 * Why a separate file: the map is one job, apart from its pure mathematics (`geo.ts`). `view.ts` mounts it.
 */
import { roundToHundredths, svg } from '../matrix/panelSvg';
import type { Store } from '../matrix/store';
import { LISTEN_KINDS, TALK_KINDS, type Location } from '../matrix/types';
import {
  bearingDegrees, bounds, clampLat, clockDirection, compass, distanceKm, equirect, formatKilometres, formatMetres, greatCircle, nextInDirection,
  ortho, packRooms, planBearing, planDistance, wrapLon, type Direction, type LatLon, type PlanPoint,
} from './geo';
import { WORLD } from './world';

/** The map level: this room, this production, or the world. */
export type Level = 'here' | 'there' | 'everywhere';
/** The map type: globe or world map (everywhere), building (there), room (here). */
export type MapType = 'globe' | 'world' | 'building' | 'room';
/** The relation of a station to this station: talks in, talks out, both, listens, busy, or none. */
export type Relation = 'in' | 'out' | 'both' | 'listen' | 'busy' | null;

/** Gives the level of a map type. */
export const levelOf = (mapType: MapType): Level => (mapType === 'room' ? 'here' : mapType === 'building' ? 'there' : 'everywhere');

/** One plotted point: a site, a station or a remote. */
interface PlotPoint {
  id: string; kind: 'site' | 'station' | 'remote';
  label: string; emoji: string; sub: string;
  globalPortId?: number; facilities?: number[]; coordinates?: LatLon; plan?: PlanPoint; room?: string; row?: number;
  self?: boolean; horizontal: number; vertical: number; visible: boolean; relation: Relation; near?: boolean;
}

/** The maximum zoom of each map type. */
const MAXIMUM_ZOOM: Record<MapType, number> = { globe: 8, world: 10, building: 4, room: 3 };

/** The map screen of one panel. Why: the operator sees who is where and who talks to this station. */
export class StationMap {
  type: MapType = 'room';
  everywhere: 'globe' | 'world' = 'globe';
  zoom = 1;
  center: LatLon = { lat: 30, lon: -60 };
  selected: string | null = null;
  room: string | null = null;
  facility: number;
  onPick: ((globalPortId: number) => void) | null = null;
  onFacility: ((facility: number) => void) | null = null;
  private element: SVGSVGElement | null = null;
  private width = 122; private height = 95;
  private points: PlotPoint[] = [];
  private animationFrame = 0;

  /** Makes the map at the start level; it centres on this station when its position is known. */
  constructor(private store: Store, private self: number, facility: number, start: Level = 'here') {
    this.facility = facility;
    const me = this.locationOf(self);
    if (me?.lat !== undefined && me.lon !== undefined) this.center = { lat: clampLat(me.lat), lon: me.lon };
    this.type = start === 'here' ? 'room' : start === 'there' ? 'building' : this.everywhere;
    if (start === 'here' && !me?.room) this.type = 'building';
  }

  /** The level of the current map type. */
  get level(): Level { return levelOf(this.type); }

  /** Attaches the map to its SVG (Scalable Vector Graphics) element, with pointer and wheel input. */
  mount(element: SVGSVGElement) {
    this.element = element;
    const viewBox = element.viewBox.baseVal;
    this.width = viewBox.width; this.height = viewBox.height;
    element.addEventListener('pointerdown', event => this.pointer(event));
    element.addEventListener('wheel', event => { event.preventDefault(); this.act(event.deltaY < 0 ? 'zin' : 'zout'); }, { passive: false });
    this.render();
  }

  /** Stops the animation. */
  dispose() { cancelAnimationFrame(this.animationFrame); }

  /** Gives the location of a station. */
  private locationOf(globalPortId: number): Location | undefined { return this.store.personOf(globalPortId).location; }

  /** Shows production f. */
  setFacility(facility: number) {
    if (facility === this.facility) return;
    this.facility = facility;
    this.room = null;
    this.selected = null;
    const facilityData = this.store.facilityMeta.get(facility);
    if (facilityData?.lat !== undefined && facilityData.lon !== undefined && this.level === 'everywhere') this.flyTo({ lat: facilityData.lat, lon: facilityData.lon });
    this.render();
  }

  /** Shows level l. */
  setLevel(level: Level) {
    const mapType: MapType = level === 'here' ? 'room' : level === 'there' ? 'building' : this.everywhere;
    if (mapType === this.type) return;
    this.type = mapType;
    this.zoom = 1;
    this.render();
  }

  /** Goes to the next map type (MAP key). */
  cycleType() {
    const order: MapType[] = ['globe', 'world', 'building', 'room'];
    this.type = order[(order.indexOf(this.type) + 1) % order.length];
    if (this.type === 'globe' || this.type === 'world') this.everywhere = this.type;
    this.zoom = 1;
    this.render();
  }

  /** Does a keypad or keyboard action. */
  act(action: string) {
    switch (action) {
      case 'up': case 'down': case 'left': case 'right': this.move(action); break;
      case 'ok': this.enter(); break;
      case 'zin':
        if (this.zoom * 1.5 <= MAXIMUM_ZOOM[this.type] + 1e-6) { this.zoom *= 1.5; this.recentre(); this.render(); } else this.enter();
        break;
      case 'zout':
        if (this.zoom / 1.5 >= 1 - 1e-6) { this.zoom /= 1.5; this.render(); }
        else if (this.type === 'room') this.setLevel('there');
        else if (this.type === 'building') this.setLevel('everywhere');
        break;
      case 'here': this.room = null; this.setLevel('here'); this.selectSelf(); break;
      case 'there': this.setLevel('there'); break;
      case 'every': this.setLevel('everywhere'); break;
      case 'me': this.selectSelf(); break;
      case 'map': this.cycleType(); break;
    }
  }

  /** Selects this station (ME key). */
  private selectSelf() {
    const ownFacility = this.store.facilityOf(this.self);
    if (this.level !== 'everywhere' && ownFacility !== this.facility) { this.onFacility?.(ownFacility); this.setFacility(ownFacility); }
    this.room = null;
    this.build();
    const me = this.points.find(point => point.self);
    this.selected = me?.id ?? null;
    const place = this.locationOf(this.self);
    if (this.level === 'everywhere' && place?.lat !== undefined && place.lon !== undefined) this.flyTo({ lat: place.lat, lon: place.lon });
    this.render();
  }

  /** Moves the selection in a direction. */
  private move(direction: Direction) {
    this.build();
    const visible = this.points.filter(point => point.visible);
    const from = visible.findIndex(point => point.id === this.selected);
    const index = nextInDirection(visible, from, direction);
    if (index >= 0 && index !== from) {
      this.selected = visible[index].id;
      this.recentre();
    } else if (this.type === 'globe' || this.type === 'world') {
      const step = 25 / this.zoom;
      const centre = this.center;
      this.center = direction === 'left' ? { lat: centre.lat, lon: wrapLon(centre.lon - step) } : direction === 'right' ? { lat: centre.lat, lon: wrapLon(centre.lon + step) }
        : direction === 'up' ? { lat: clampLat(Math.min(80, centre.lat + step)), lon: centre.lon } : { lat: clampLat(Math.max(-80, centre.lat - step)), lon: centre.lon };
    }
    this.render();
  }

  /** Turns the globe or the world map to the selection. */
  private recentre() {
    const point = this.points.find(candidate => candidate.id === this.selected);
    if (point?.coordinates && (this.type === 'globe' || this.type === 'world')) this.flyTo(point.coordinates);
  }

  /** Goes in: site → the floor of its production; station on the floor → its room; in a room → pick. */
  private enter() {
    this.build();
    const point = this.points.find(candidate => candidate.id === this.selected);
    if (!point) { if (this.level === 'everywhere') this.setLevel('there'); else if (this.level === 'there') this.setLevel('here'); return; }
    if (point.kind === 'site' && point.facilities?.length) {
      const facility = point.facilities.includes(this.facility) ? this.facility : point.facilities[0];
      if (facility !== this.facility) { this.onFacility?.(facility); this.setFacility(facility); }
      this.setLevel('there');
    } else if (point.kind === 'station' && this.type === 'building' && point.room) {
      this.room = point.room;
      this.setLevel('here');
      this.selected = point.id;
      this.render();
    } else if (point.globalPortId) {
      this.onPick?.(point.globalPortId);
    }
  }

  /** Animates the centre to a target. */
  private flyTo(target: LatLon) {
    cancelAnimationFrame(this.animationFrame);
    const from = { ...this.center };
    const longitudeDifference = wrapLon(target.lon - from.lon);
    const startTime = performance.now();
    const stepFrame = (now: number) => {
      const progress = Math.min(1, (now - startTime) / 350);
      const eased = progress < 0.5 ? 2 * progress * progress : 1 - (-2 * progress + 2) ** 2 / 2;
      this.center = { lat: clampLat(from.lat + (target.lat - from.lat) * eased), lon: wrapLon(from.lon + longitudeDifference * eased) };
      this.render();
      if (progress < 1) this.animationFrame = requestAnimationFrame(stepFrame);
    };
    this.animationFrame = requestAnimationFrame(stepFrame);
  }

  // ---- Relations -------------------------------------------------------------------------------------
  /** Gives the relation of station g to this station. Why: the markers and arcs show it. */
  relationOf(globalPortId: number): Relation {
    const store = this.store, me = this.self;
    if (globalPortId === me) return store.getTally(me).talking ? 'out' : null;
    const incoming = store.route(globalPortId, me), outgoing = store.route(me, globalPortId);
    const into = !!incoming && incoming.gain > 0 && TALK_KINDS.has(incoming.kind);
    const out = !!outgoing && outgoing.gain > 0 && TALK_KINDS.has(outgoing.kind);
    if (into && out) return 'both';
    if (into) return 'in';
    if (out) return 'out';
    if (incoming && incoming.gain > 0 && (LISTEN_KINDS.has(incoming.kind) || incoming.kind === 'pgm')) return 'listen';
    return store.getTally(globalPortId).talking ? 'busy' : null;
  }

  /** Gives the stations near this station, with their score in decibels. */
  private nearSet(): Map<number, number> {
    const scores = new Map<number, number>();
    for (const [first, second, decibels] of this.store.near) {
      if (first === this.self) scores.set(second, decibels); else if (second === this.self) scores.set(first, decibels);
    }
    return scores;
  }

  // ---- Model -----------------------------------------------------------------------------------------
  /** Gives the stations of production f. */
  private stationsOf(facility: number) {
    return this.store.facilityPorts(facility).filter(point => this.store.meta.has(point.gid));
  }

  /** Gives the point data of a station (without its position). */
  private stationPoint(globalPortId: number, near: Map<number, number>): Omit<PlotPoint, 'horizontal' | 'vertical' | 'visible'> {
    const person = this.store.personOf(globalPortId);
    const point = this.store.port(globalPortId);
    const place = person.location ?? {};
    const where = [place.room, place.row !== undefined ? `row ${place.row}` : '', place.seat !== undefined ? `seat ${place.seat}` : ''].filter(Boolean).join(' ');
    return {
      id: `g${globalPortId}`, kind: 'station', globalPortId: globalPortId, label: person.name ?? point?.mnemonic.trim() ?? `#${globalPortId}`, emoji: person.emoji ?? '•',
      sub: [person.role, point?.mnemonic.trim(), where].filter(Boolean).join(' · '), room: place.room, row: place.row,
      coordinates: place.lat !== undefined && place.lon !== undefined ? { lat: place.lat, lon: place.lon } : undefined,
      self: globalPortId === this.self, relation: this.relationOf(globalPortId), near: near.has(globalPortId),
    };
  }

  /** Makes the points of the current view, projected to map coordinates. */
  private build() {
    const width = this.width, height = this.height;
    const planTop = 7, planHeight = height - planTop - 12;
    const near = this.nearSet();
    const points: PlotPoint[] = [];
    if (this.level === 'everywhere') {
      const sites = new Map<string, { coordinates: LatLon; facilities: number[] }>();
      for (const [facility, facilityData] of this.store.facilityMeta) {
        if (facilityData.lat === undefined || facilityData.lon === undefined) continue;
        const siteKey = facilityData.site ?? `${facilityData.lat},${facilityData.lon}`;
        const site = sites.get(siteKey) ?? sites.set(siteKey, { coordinates: { lat: facilityData.lat, lon: facilityData.lon }, facilities: [] }).get(siteKey)!;
        site.facilities.push(facility);
      }
      // Live: the productions that talk with this station.
      const live = new Map<number, Relation>();
      for (const route of [...(this.store.routesByDestination.get(this.self) ?? []), ...(this.store.routesBySource.get(this.self) ?? [])]) {
        if (route.gain <= 0 || route.source === route.destination) continue;
        const other = route.source === this.self ? route.destination : route.source;
        const relation = this.relationOf(other);
        if (relation && relation !== 'busy') live.set(this.store.facilityOf(other), relation);
      }
      const ownFacility = this.store.facilityOf(this.self);
      const selfSite = this.store.facilityMeta.get(ownFacility)?.site;
      for (const [name, site] of sites) {
        const relations = site.facilities.map(facility => live.get(facility)).filter(Boolean) as Relation[];
        points.push({ id: `s${name}`, kind: 'site', label: name, emoji: '📍', coordinates: site.coordinates, facilities: site.facilities,
          sub: site.facilities.map(facility => this.store.facilityMeta.get(facility)?.name ?? '').filter(Boolean).join(', '),
          self: name === selfSite, relation: relations.includes('in') || relations.includes('both') ? 'in' : relations[0] ?? null, horizontal: 0, vertical: 0, visible: true });
      }
      for (const point of this.store.facilityPorts(this.facility)) {
        if (point.kind !== 'remote') continue;
        const remotePoint = this.stationPoint(point.gid, near);
        if (remotePoint.coordinates) points.push({ ...remotePoint, kind: 'remote', horizontal: 0, vertical: 0, visible: true });
      }
      const cx = width / 2, centreVertical = planTop + planHeight / 2;
      for (const point of points) {
        const projected = this.type === 'globe' ? ortho(point.coordinates!, this.center, this.globeRadius(), cx, centreVertical)
          : equirect(point.coordinates!, this.center, this.worldScale(), cx, centreVertical);
        Object.assign(point, { x: projected.horizontal, y: projected.vertical, visible: projected.visible && projected.horizontal > -2 && projected.horizontal < width + 2 && projected.vertical > 0 && projected.vertical < height });
      }
    } else {
      const ports = this.stationsOf(this.facility).filter(point => {
        const place = this.locationOf(point.gid);
        return place?.room && place.x !== undefined && place.y !== undefined;
      });
      const byRoom = new Map<string, number[]>();
      for (const point of ports) {
        const roomName = this.locationOf(point.gid)!.room!;
        (byRoom.get(roomName) ?? byRoom.set(roomName, []).get(roomName)!).push(point.gid);
      }
      const names = [...byRoom.keys()].sort((first, second) => roomRank(first) - roomRank(second) || first.localeCompare(second));
      if (this.type === 'room') {
        const mine = this.locationOf(this.self)?.room;
        const room = this.room && byRoom.has(this.room) ? this.room : mine && byRoom.has(mine) ? mine : names[0];
        this.room = room ?? null;
        for (const globalPortId of byRoom.get(room ?? '') ?? []) {
          const place = this.locationOf(globalPortId)!;
          points.push({ ...this.stationPoint(globalPortId, near), plan: { horizontal: place.x!, vertical: place.y! }, horizontal: 0, vertical: 0, visible: true });
        }
      } else {
        const boxes = packRooms(names.map(name => ({ name: name, points: byRoom.get(name)!.map(globalPortId => ({ horizontal: this.locationOf(globalPortId)!.x!, vertical: this.locationOf(globalPortId)!.y! })) })));
        this.boxes = boxes;
        for (const box of boxes) {
          for (const globalPortId of byRoom.get(box.name)!) {
            const place = this.locationOf(globalPortId)!;
            points.push({ ...this.stationPoint(globalPortId, near), plan: { horizontal: box.offsetHorizontal + place.x!, vertical: box.offsetVertical + place.y! }, horizontal: 0, vertical: 0, visible: true });
          }
        }
      }
      // Fit the plan to the screen.
      const area = this.type === 'building' && this.boxes.length
        ? this.boxes.flatMap(box => [{ horizontal: box.horizontal, vertical: box.vertical }, { horizontal: box.horizontal + box.width, vertical: box.vertical + box.height }])
        : points.map(point => point.plan!).concat(points.length ? [] : [{ horizontal: 0, vertical: 0 }]);
      const boundingBox = bounds(area, 4);
      const pad = this.type === 'room' ? 1.2 : 0.3;
      const scale = Math.min(width / (boundingBox.width + 2 * pad), planHeight / (boundingBox.height + 2 * pad)) * this.zoom;
      const focus = this.zoom > 1 ? points.find(point => point.id === this.selected)?.plan : undefined;
      const focusHorizontal = focus?.horizontal ?? boundingBox.horizontal + boundingBox.width / 2, focusVertical = focus?.vertical ?? boundingBox.vertical + boundingBox.height / 2;
      this.planTransform = { scale, offsetHorizontal: width / 2 - focusHorizontal * scale, offsetVertical: planTop + planHeight / 2 - focusVertical * scale };
      for (const point of points) {
        point.horizontal = this.planTransform.offsetHorizontal + point.plan!.horizontal * scale;
        point.vertical = this.planTransform.offsetVertical + point.plan!.vertical * scale;
        point.visible = point.horizontal > -1 && point.horizontal < width + 1 && point.vertical > planTop - 1 && point.vertical < height - 11;
      }
    }
    this.points = points;
    if (this.selected && !points.some(point => point.id === this.selected)) this.selected = null;
  }

  /** The room boxes of the current plan. */
  private boxes: ReturnType<typeof packRooms> = [];
  /** The transform from plan to screen. */
  private planTransform = { scale: 1, offsetHorizontal: 0, offsetVertical: 0 };

  /** Gives the globe radius at the current zoom. */
  private globeRadius() { return (Math.min(this.width, this.height - 19) / 2) * 0.94 * this.zoom; }
  /** Gives the world-map scale at the current zoom. */
  private worldScale() { return (this.width / 360) * this.zoom; }

  // ---- Interaction ---------------------------------------------------------------------------------
  /** Handles a pointer on a point (select; a second click goes in) or on a header chip (its action). */
  private pointer(event: PointerEvent) {
    const target = (event.target as Element).closest('[data-act],[data-pt]');
    if (!target) return;
    event.preventDefault();
    event.stopPropagation();
    const act = target.getAttribute('data-act');
    if (act) { this.act(act); return; }
    const id = target.getAttribute('data-pt')!;
    if (this.selected === id) this.enter(); else { this.selected = id; this.recentre(); this.render(); }
  }

  // ---- Drawing -------------------------------------------------------------------------------------
  /** Draws the map. */
  render() {
    const element = this.element;
    if (!element) return;
    this.build();
    const width = this.width, height = this.height;
    const kids: SVGElement[] = [svg('rect', { x: 0, y: 0, width: width, height: height, class: 'm26-map-bg' })];
    if (this.type === 'globe') kids.push(...this.drawGlobe());
    else if (this.type === 'world') kids.push(...this.drawWorld());
    else kids.push(...this.drawPlan());
    // Talk arcs to the live sites (everywhere).
    if (this.level === 'everywhere') kids.push(...this.drawArcs());
    // Markers.
    const selectedPoint = this.points.find(point => point.id === this.selected);
    const me = this.points.find(point => point.self);
    const plan = this.level !== 'everywhere';
    if (plan && me) {
      for (const point of this.points) {
        if (point.near && point.visible && me.visible) kids.push(svg('line', { x1: roundToHundredths(me.horizontal), y1: roundToHundredths(me.vertical), x2: roundToHundredths(point.horizontal), y2: roundToHundredths(point.vertical), class: 'm26-nearline' }));
      }
    }
    const order = [...this.points].sort((first, second) => Number(!!first.relation) - Number(!!second.relation) || Number(!!first.self) - Number(!!second.self));
    for (const point of order) {
      if (!point.visible) continue;
      const className = `m26-pt k-${point.kind}${point.self ? ' self' : ''}${point.relation ? ` r-${point.relation}` : ''}${point.near ? ' near' : ''}${point.id === this.selected ? ' sel' : ''}`;
      const group = svg('g', { class: className, 'data-pt': point.id });
      const radius = point.kind === 'site' ? 1.9 : point.kind === 'remote' ? 1.2 : plan ? 2.6 : 1.5;
      if (point.relation === 'in' || point.relation === 'both') group.append(svg('circle', { cx: roundToHundredths(point.horizontal), cy: roundToHundredths(point.vertical), r: radius + 1.6, class: 'm26-pulse' }));
      if (point.near) group.append(svg('circle', { cx: roundToHundredths(point.horizontal), cy: roundToHundredths(point.vertical), r: radius + 1.1, class: 'm26-nearring' }));
      group.append(svg('circle', { cx: roundToHundredths(point.horizontal), cy: roundToHundredths(point.vertical), r: radius + 2.5, class: 'm26-hit' }),
        svg('circle', { cx: roundToHundredths(point.horizontal), cy: roundToHundredths(point.vertical), r: radius, class: 'm26-dot' }));
      if (plan) group.append(svg('text', { x: roundToHundredths(point.horizontal), y: roundToHundredths(point.vertical + 1.1), class: 'm26-pt-emoji', 'text-anchor': 'middle' }, point.emoji));
      const showLabel = point.kind === 'site' || point.self || (point.relation && point.relation !== 'busy') || point.id === this.selected || this.type === 'room';
      if (showLabel) {
        const label = point.self && point.kind !== 'site' ? 'YOU' : point.kind === 'site' ? point.label : point.label.split(' ')[0];
        group.append(svg('text', { x: roundToHundredths(point.horizontal), y: roundToHundredths(point.vertical + radius + 3), class: 'm26-pt-t', 'text-anchor': 'middle' }, label));
      }
      kids.push(group);
    }
    if (selectedPoint?.visible) kids.push(svg('circle', { cx: roundToHundredths(selectedPoint.horizontal), cy: roundToHundredths(selectedPoint.vertical), r: plan ? 4.6 : 3.4, class: 'm26-selring' }));
    kids.push(...this.drawChrome(selectedPoint ?? null));
    element.replaceChildren(...kids);
  }

  /** Draws the globe: the sea and the world outline. */
  private drawGlobe(): SVGElement[] {
    const width = this.width, height = this.height;
    const cx = width / 2, centreVertical = 7 + (height - 19) / 2, radius = this.globeRadius();
    const centre = this.center;
    const out: SVGElement[] = [svg('circle', { cx: roundToHundredths(cx), cy: roundToHundredths(centreVertical), r: roundToHundredths(radius), class: 'm26-sea' })];
    const runs = (points: LatLon[]) => {
      const segments: string[] = [];
      let current: string[] = [];
      for (const point of points) {
        const projected = ortho(point, centre, radius, cx, centreVertical);
        if (projected.visible) current.push(`${roundToHundredths(projected.horizontal)},${roundToHundredths(projected.vertical)}`);
        else if (current.length) { segments.push(current.join(' ')); current = []; }
      }
      if (current.length) segments.push(current.join(' '));
      return segments.filter(segment => segment.includes(' '));
    };
    let graticule = '';
    for (let lat = -60; lat <= 60; lat += 30) for (const run of runs(Array.from({ length: 73 }, (_, index) => ({ lat, lon: -180 + index * 5 })))) graticule += `M ${run} `;
    for (let lon = -180; lon < 180; lon += 30) for (const run of runs(Array.from({ length: 35 }, (_, index) => ({ lat: -85 + index * 5, lon })))) graticule += `M ${run} `;
    out.push(svg('path', { d: graticule, class: 'm26-grat' }));
    let land = '';
    for (const ring of WORLD) {
      const projected = ring.map(([lon, lat]) => ortho({ lat, lon }, centre, radius, cx, centreVertical));
      if (!projected.some(point => point.visible)) continue;
      land += `M ${projected.map(point => `${roundToHundredths(point.horizontal)},${roundToHundredths(point.vertical)}`).join(' L ')} Z `;
    }
    out.push(svg('path', { d: land, class: 'm26-land' }),
      svg('circle', { cx: roundToHundredths(cx), cy: roundToHundredths(centreVertical), r: roundToHundredths(radius), class: 'm26-limb' }));
    return out;
  }

  /** Draws the flat world map. */
  private drawWorld(): SVGElement[] {
    const width = this.width, height = this.height;
    const cx = width / 2, centreVertical = 7 + (height - 19) / 2, scale = this.worldScale();
    const centre = this.center;
    const out: SVGElement[] = [svg('rect', { x: 0, y: 0, width: width, height: height, class: 'm26-sea-flat' })];
    let graticule = '';
    for (let lat = -60; lat <= 60; lat += 30) graticule += `M 0 ${roundToHundredths(centreVertical - (lat - centre.lat) * scale)} H ${width} `;
    for (let lon = -180; lon < 180; lon += 30) { const horizontal = cx + wrapLon(lon - centre.lon) * scale; graticule += `M ${roundToHundredths(horizontal)} 0 V ${height} `; }
    out.push(svg('path', { d: graticule, class: 'm26-grat' }));
    let land = '';
    for (const ring of WORLD) {
      for (const wrap of [-1, 0, 1]) {
        const horizontals = ring.map(([lon]) => cx + (lon - centre.lon + 360 * wrap) * scale);
        if (Math.max(...horizontals) < 0 || Math.min(...horizontals) > width) continue;
        land += `M ${ring.map(([, lat], index) => `${roundToHundredths(horizontals[index])},${roundToHundredths(centreVertical - (lat - centre.lat) * scale)}`).join(' L ')} Z `;
      }
    }
    out.push(svg('path', { d: land, class: 'm26-land' }));
    return out;
  }

  /** Draws the great-circle talk arcs from this site to the live sites. */
  private drawArcs(): SVGElement[] {
    const me = this.points.find(point => point.self && point.kind === 'site');
    const out: SVGElement[] = [];
    if (!me?.coordinates) return out;
    const width = this.width, height = this.height;
    const cx = width / 2, centreVertical = 7 + (height - 19) / 2;
    for (const point of this.points) {
      if (point === me || !point.coordinates || !point.relation || point.relation === 'busy') continue;
      let path = '', pen = false, lastHorizontal = 0;
      for (const coordinates of greatCircle(me.coordinates, point.coordinates, 32)) {
        const projected = this.type === 'globe' ? ortho(coordinates, this.center, this.globeRadius(), cx, centreVertical) : equirect(coordinates, this.center, this.worldScale(), cx, centreVertical);
        if (!projected.visible) { pen = false; continue; }
        const jump = this.type === 'world' && pen && Math.abs(projected.horizontal - lastHorizontal) > width / 2;   // The line crossed the map edge.
        path += `${pen && !jump ? 'L' : 'M'} ${roundToHundredths(projected.horizontal)} ${roundToHundredths(projected.vertical)} `;
        pen = true; lastHorizontal = projected.horizontal;
      }
      if (path) out.push(svg('path', { d: path, class: `m26-arc r-${point.relation}` }));
    }
    return out;
  }

  /** Draws the floor plan or the room. */
  private drawPlan(): SVGElement[] {
    const out: SVGElement[] = [svg('rect', { x: 0, y: 0, width: this.width, height: this.height, class: 'm26-floor' })];
    const { scale, offsetHorizontal, offsetVertical } = this.planTransform;
    if (this.type === 'building') {
      for (const box of this.boxes) {
        out.push(svg('rect', { x: roundToHundredths(offsetHorizontal + box.horizontal * scale), y: roundToHundredths(offsetVertical + box.vertical * scale), width: roundToHundredths(box.width * scale), height: roundToHundredths(box.height * scale), rx: 0.8, class: 'm26-room' }),
          svg('text', { x: roundToHundredths(offsetHorizontal + box.horizontal * scale + 1), y: roundToHundredths(offsetVertical + box.vertical * scale + 3), class: 'm26-room-t' }, box.name.toUpperCase()));
      }
    } else {
      // Room view: walls around the plotted area, row bands; the row of this station is highlighted.
      const plotted = this.points.map(point => ({ horizontal: point.horizontal, vertical: point.vertical }));
      if (plotted.length) {
        const boundingBox = bounds(plotted, 6);
        out.push(svg('rect', { x: roundToHundredths(boundingBox.horizontal - 9), y: roundToHundredths(boundingBox.vertical - 8), width: roundToHundredths(boundingBox.width + 16), height: roundToHundredths(boundingBox.height + 13), rx: 1, class: 'm26-room' }),
          svg('text', { x: roundToHundredths(boundingBox.horizontal + boundingBox.width / 2), y: roundToHundredths(boundingBox.vertical - 5.2), class: 'm26-room-t', 'text-anchor': 'middle' }, '▲ FRONT'));
        const myRow = this.locationOf(this.self)?.room === this.room ? this.locationOf(this.self)?.row : undefined;
        const rows = new Map<number, number[]>();
        for (const point of this.points) if (point.row !== undefined) (rows.get(point.row) ?? rows.set(point.row, []).get(point.row)!).push(point.vertical);
        for (const [row, verticals] of rows) {
          const middle = verticals.reduce((total, value) => total + value, 0) / verticals.length;
          out.push(svg('rect', { x: roundToHundredths(boundingBox.horizontal - 8), y: roundToHundredths(middle - 3.6), width: roundToHundredths(boundingBox.width + 14), height: 7.2, rx: 1, class: `m26-row-band${row === myRow ? ' mine' : ''}` }),
            svg('text', { x: roundToHundredths(boundingBox.horizontal - 7.6), y: roundToHundredths(middle + 0.7), class: 'm26-row-l' }, `R${row}`));
        }
      }
    }
    return out;
  }

  /** Draws the header (level chips, map type) and the information lines of the selection, relative to this station. */
  private drawChrome(selected: PlotPoint | null): SVGElement[] {
    const width = this.width, height = this.height;
    const out: SVGElement[] = [svg('rect', { x: 0, y: 0, width: width, height: 6.2, class: 'm26-map-head' })];
    const chips: [Level, string, string][] = [['here', 'HERE', 'here'], ['there', 'THERE', 'there'], ['everywhere', 'EVERYWHERE', 'every']];
    let horizontal = 1.2;
    for (const [level, text, act] of chips) {
      const chipWidth = text.length * 1.62 + 2.2;
      out.push(svg('g', { 'data-act': act, class: `m26-chip${this.level === level ? ' on' : ''}` },
        svg('rect', { x: roundToHundredths(horizontal), y: 1, width: roundToHundredths(chipWidth), height: 4.4, rx: 0.8 }),
        svg('text', { x: roundToHundredths(horizontal + chipWidth / 2), y: 4.2, 'text-anchor': 'middle' }, text)));
      horizontal += chipWidth + 1;
    }
    const tname = { globe: 'GLOBE', world: 'WORLD MAP', building: 'FLOOR PLAN', room: (this.room ?? 'ROOM').toUpperCase() }[this.type];
    out.push(svg('g', { 'data-act': 'map', class: 'm26-chip type' },
      svg('text', { x: width - 1.2, y: 4.2, 'text-anchor': 'end' }, `${tname} ⟳`)));
    // Information.
    out.push(svg('rect', { x: 0, y: height - 11.5, width: width, height: 11.5, class: 'm26-map-info' }));
    const lines = this.describe(selected);
    out.push(svg('text', { x: 1.5, y: height - 6.8, class: 'm26-info1' }, clip(lines[0], 62)),
      svg('text', { x: 1.5, y: height - 2, class: `m26-info2${selected?.relation ? ` r-${selected.relation}` : ''}` }, clip(lines[1], 70)));
    return out;
  }

  /** Gives the two information lines: help or the people near, or (with a selection) what it is and where it is. */
  private describe(selected: PlotPoint | null): [string, string] {
    const near = this.nearSet();
    const names = (ports: number[]) => ports.map(globalPortId => (this.store.personOf(globalPortId).name ?? `#${globalPortId}`).split(' ')[0]).join(', ');
    if (!selected) {
      const facilityData = this.store.facilityMeta.get(this.facility);
      if (this.level === 'everywhere') return [`${this.points.filter(point => point.kind === 'site').length} sites · ← → ▲ ▼ to move, OK to open`, 'ZM+/ZM− zoom · MAP changes the map · ME = you'];
      const myRow = this.locationOf(this.self);
      const rowMates = this.points.filter(point => !point.self && point.room === myRow?.room && point.row === myRow?.row && point.globalPortId).map(point => point.globalPortId!);
      return [`${facilityData?.name ?? ''} · ${this.level === 'here' ? this.room ?? '' : `${facilityData?.building ?? ''} floor ${this.locationOf(this.store.globalPortId(this.facility, 1))?.floor ?? ''}`}`,
        this.level === 'here' && rowMates.length ? `Your row: ${names(rowMates)}` : near.size ? `Near you (heard): ${names([...near.keys()])}` : 'Arrows select · OK opens · ZM− zooms out'];
    }
    const relationText = (relation: Relation) => (relation === 'in' ? 'TALKING TO YOU' : relation === 'out' ? 'you are talking to them' : relation === 'both' ? 'TALKING WITH YOU'
      : relation === 'listen' ? 'you hear them' : relation === 'busy' ? 'on a call' : '');
    const firstLine = `${selected.emoji} ${selected.label} · ${selected.sub}`;
    const ownLocation = this.locationOf(this.self);
    let where = '';
    if (selected.self) {
      where = selected.kind === 'site' ? 'Your site' : `You are here${near.size ? ` · near: ${names([...near.keys()])}` : ''}`;
    } else if (selected.kind !== 'site' && selected.globalPortId && ownLocation?.room && ownLocation.room === this.locationOf(selected.globalPortId)?.room
      && ownLocation.x !== undefined && ownLocation.y !== undefined) {
      const other = this.locationOf(selected.globalPortId)!;
      const to = { horizontal: other.x ?? 0, vertical: other.y ?? 0 };
      where = `${formatMetres(planDistance({ horizontal: ownLocation.x, vertical: ownLocation.y! }, to))} at ${clockDirection(planBearing({ horizontal: ownLocation.x, vertical: ownLocation.y! }, to))}`;
      if (near.has(selected.globalPortId)) where += ` · heard ${near.get(selected.globalPortId)} dB`;
    } else if (selected.coordinates && ownLocation?.lat !== undefined && ownLocation.lon !== undefined) {
      const from = { lat: ownLocation.lat, lon: ownLocation.lon };
      const kilometres = distanceKm(from, selected.coordinates);
      where = kilometres < 0.5 ? (selected.kind === 'site' ? 'Your site' : `same site${selected.room ? `, ${selected.room}` : ''}`)
        : `${formatKilometres(kilometres)} ${compass(bearingDegrees(from, selected.coordinates))} (${Math.round(bearingDegrees(from, selected.coordinates))}°)`;
    }
    return [firstLine, [relationText(selected.relation), where].filter(Boolean).join(' · ')];
  }
}

/** Gives the sort rank of a room: control rooms, then studios, then others. */
const roomRank = (name: string) => (/control/i.test(name) ? 0 : /studio/i.test(name) ? 1 : 2);
/** Cuts a text to n characters with an ellipsis. */
const clip = (text: string, maximumLength: number) => (Array.from(text).length > maximumLength ? `${Array.from(text).slice(0, maximumLength - 1).join('')}…` : text);
