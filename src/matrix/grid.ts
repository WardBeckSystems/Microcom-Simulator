/**
 * The canvas crosspoint view of the full matrix: rows = sources (inputs), columns = destinations (outputs).
 *
 * The view draws only the routes (never the 4M cells), and a production boundary each `slice` ports.
 *
 * Why a separate file: the grid is one view of the matrix page (`main.ts`). Its pure viewport mathematics is in
 * `gridMath.ts`.
 */
import { cellAt, fitRange, hitRoute, pan, visibleRange, zoomAt, type Rectangle, type Viewport } from './gridMath';
import type { Store } from './store';
import { ROUTE_KINDS, type Route, type RouteKind } from './types';
import { element, formatFacility } from './dom';

/** The width of the left gutter and the height of the top gutter, in pixels. */
const GUTTER_LEFT = 96;
const GUTTER_TOP = 84;

/** Gives the CSS (Cascading Style Sheets) colour of a route kind (a theme variable). */
export function kindColor(kind: RouteKind): string {
  return `var(--rk-${kind})`;
}

/** The crosspoint grid. Why: the operator sees all the routes of the matrix at once. */
export class GridView {
  readonly root: HTMLElement;
  private canvas: HTMLCanvasElement;
  private context: CanvasRenderingContext2D;
  private tip: HTMLElement;
  private information: HTMLElement;
  private viewport: Viewport = { scale: 1, originLeft: GUTTER_LEFT, originTop: GUTTER_TOP };
  private width = 0;
  private height = 0;
  private devicePixelRatio = 1;
  private pending = false;
  private hover: { source: number; destination: number } | null = null;
  private colors: Record<string, string> = {};
  private fitted = false;
  /** The focused production (-1 = all). */
  facility = -1;
  selected: number | null = null;
  onSelect: (globalPortId: number) => void = () => {};

  /** Makes the canvas, its tool bar and its input bindings. */
  constructor(private store: Store) {
    this.canvas = element('canvas', { class: 'grid-canvas', tabindex: '0', 'aria-label': 'Crosspoint matrix' });
    this.context = this.canvas.getContext('2d')!;
    this.tip = element('div', { class: 'grid-tip', hidden: '' });
    this.information = element('span', { class: 'grid-info muted' });
    const legend = element('div', { class: 'legend' },
      ...ROUTE_KINDS.map(kind => element('span', { class: 'lg' },
        element('i', { style: `background:${kindColor(kind)}` }), kind)));
    const toolbarButton = (label: string, title: string, onClick: () => void) => {
      const control = element('button', { class: 'btn sm', title }, label);
      control.addEventListener('click', onClick);
      return control;
    };
    const toolbar = element('div', { class: 'grid-toolbar' },
      toolbarButton('Fit', 'Fit selected facility (or whole matrix)', () => this.fit()),
      toolbarButton('All', 'Show all 2048 × 2048', () => { this.fitAll(); }),
      toolbarButton('+', 'Zoom in', () => this.zoomCenter(1.5)),
      toolbarButton('−', 'Zoom out', () => this.zoomCenter(1 / 1.5)),
      this.information);
    const wrap = element('div', { class: 'grid-wrap' }, this.canvas, this.tip);
    this.root = element('div', { class: 'grid-view' }, toolbar, wrap, legend);
    this.bind(wrap);
    new ResizeObserver(() => this.resize(wrap)).observe(wrap);
    matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => { this.readColors(); this.draw(); });
  }

  private get portCount() { return this.store.portCount || 2048; }
  private get plot(): Rectangle { return { left: GUTTER_LEFT, top: GUTTER_TOP, width: this.width - GUTTER_LEFT - 4, height: this.height - GUTTER_TOP - 4 }; }

  /** Reads the route colours from the theme. */
  private readColors() {
    const style = getComputedStyle(this.root);
    const get = (name: string) => style.getPropertyValue(name).trim() || '#888';
    for (const kind of ROUTE_KINDS) this.colors[kind] = get(`--rk-${kind}`);
    for (const name of ['--grid-bg', '--grid-area', '--grid-fac', '--grid-line', '--grid-sel', '--grid-hover',
      '--text', '--muted', '--accent']) this.colors[name] = get(name);
  }

  /** Sizes the canvas to its box (device pixels). */
  private resize(wrap: HTMLElement) {
    const bounds = wrap.getBoundingClientRect();
    if (bounds.width < 10 || bounds.height < 10) return;
    this.devicePixelRatio = window.devicePixelRatio || 1;
    this.width = bounds.width; this.height = bounds.height;
    this.canvas.width = Math.round(bounds.width * this.devicePixelRatio);
    this.canvas.height = Math.round(bounds.height * this.devicePixelRatio);
    this.canvas.style.width = `${bounds.width}px`;
    this.canvas.style.height = `${bounds.height}px`;
    if (!this.fitted && this.store.ports.length) this.fit();
    this.readColors();
    this.drawNow();
  }

  /** Gives the view that fits the focused production, or the whole matrix. */
  private fitView(): Viewport {
    const slice = this.store.slice;
    return this.facility >= 0 ? fitRange(this.plot, this.facility * slice + 1, (this.facility + 1) * slice)
      : fitRange(this.plot, 1, this.portCount);
  }

  /** Fits the view to the focused production. */
  fit() {
    if (!this.width) return;
    if (this.store.ports.length) this.fitted = true;
    this.viewport = this.fitView();
    this.draw();
  }

  /** Fits the view to the whole matrix. */
  fitAll() {
    this.viewport = fitRange(this.plot, 1, this.portCount);
    this.draw();
  }

  /** Zooms about the centre of the plot. */
  private zoomCenter(factor: number) {
    const plot = this.plot;
    this.viewport = zoomAt(this.viewport, plot.left + plot.width / 2, plot.top + plot.height / 2, factor);
    this.draw();
  }

  /** Focuses production `facilityIndex` (-1 = all). */
  setFacility(facilityIndex: number) {
    this.facility = facilityIndex;
    this.fit();
  }

  /** Marks the selected station. */
  setSelected(globalPortId: number | null) {
    this.selected = globalPortId;
    this.draw();
  }

  /** Binds the pointer, wheel, touch and keyboard input. */
  private bind(wrap: HTMLElement) {
    const canvas = this.canvas;
    canvas.addEventListener('wheel', wheelEvent => {
      wheelEvent.preventDefault();
      const bounds = canvas.getBoundingClientRect();
      this.viewport = zoomAt(this.viewport, wheelEvent.clientX - bounds.left, wheelEvent.clientY - bounds.top, Math.exp(-wheelEvent.deltaY * 0.0015));
      this.draw();
      this.updateHover(wheelEvent.clientX - bounds.left, wheelEvent.clientY - bounds.top);
    }, { passive: false });
    let drag: { pointerLeft: number; pointerTop: number; moved: boolean; id: number } | null = null;
    canvas.addEventListener('pointerdown', pointerEvent => {
      if (pointerEvent.button !== 0) return;
      drag = { pointerLeft: pointerEvent.clientX, pointerTop: pointerEvent.clientY, moved: false, id: pointerEvent.pointerId };
      canvas.setPointerCapture(pointerEvent.pointerId);
    });
    canvas.addEventListener('pointermove', pointerEvent => {
      const bounds = canvas.getBoundingClientRect();
      if (drag) {
        const horizontalDelta = pointerEvent.clientX - drag.pointerLeft, verticalDelta = pointerEvent.clientY - drag.pointerTop;
        if (drag.moved || Math.abs(horizontalDelta) + Math.abs(verticalDelta) > 3) {
          drag.moved = true;
          this.viewport = pan(this.viewport, horizontalDelta, verticalDelta);
          drag.pointerLeft = pointerEvent.clientX; drag.pointerTop = pointerEvent.clientY;
          canvas.classList.add('panning');
          this.tip.hidden = true;
          this.draw();
          return;
        }
      }
      this.updateHover(pointerEvent.clientX - bounds.left, pointerEvent.clientY - bounds.top);
    });
    canvas.addEventListener('pointerup', pointerEvent => {
      if (!drag) return;
      const wasDrag = drag.moved;
      drag = null;
      canvas.classList.remove('panning');
      if (wasDrag) return;
      const bounds = canvas.getBoundingClientRect();
      const pointerLeft = pointerEvent.clientX - bounds.left, pointerTop = pointerEvent.clientY - bounds.top;
      const hit = hitRoute(this.viewport, pointerLeft, pointerTop, this.portCount, this.store.routeIndex);
      const cell = hit ? { source: hit.source } : cellAt(this.viewport, pointerLeft, pointerTop, this.portCount);
      if (cell) this.onSelect(cell.source);
    });
    canvas.addEventListener('pointerleave', () => { this.hover = null; this.tip.hidden = true; this.draw(); });
    canvas.addEventListener('keydown', keyEvent => {
      const step = 40;
      const moves: Record<string, [number, number]> = {
        ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
      if (moves[keyEvent.key]) { this.viewport = pan(this.viewport, ...moves[keyEvent.key]); this.draw(); keyEvent.preventDefault(); }
      else if (keyEvent.key === '+' || keyEvent.key === '=') this.zoomCenter(1.25);
      else if (keyEvent.key === '-') this.zoomCenter(0.8);
      else if (keyEvent.key === 'f') this.fit();
    });
    void wrap;
  }

  /** Finds the route or cell under the pointer and shows its tooltip. */
  private updateHover(pointerLeft: number, pointerTop: number) {
    const hit = hitRoute(this.viewport, pointerLeft, pointerTop, this.portCount, this.store.routeIndex);
    const cell = cellAt(this.viewport, pointerLeft, pointerTop, this.portCount);
    this.hover = hit ? { source: hit.source, destination: hit.destination } : cell;
    if (!this.hover) { this.tip.hidden = true; this.draw(); return; }
    const store = this.store;
    const { source, destination } = this.hover;
    this.tip.replaceChildren();
    this.tip.append(element('div', { class: 'tip-head' }, `${store.portName(source)} → ${store.portName(destination)}`));
    if (hit) {
      this.tip.append(element('div', {},
        element('i', { class: 'sw', style: `background:${kindColor(hit.kind)}` }), ` ${hit.kind}`,
        element('span', { class: 'muted' }, `  gain ${hit.gain}`)));
      this.tip.append(element('div', { class: 'muted' }, `via ${hit.via}`));
    } else {
      this.tip.append(element('div', { class: 'muted' }, 'no route'));
    }
    this.tip.hidden = false;
    const tipWidth = this.tip.offsetWidth, tipHeight = this.tip.offsetHeight;
    this.tip.style.left = `${Math.min(pointerLeft + 14, this.width - tipWidth - 4)}px`;
    this.tip.style.top = `${pointerTop + 16 + tipHeight > this.height ? pointerTop - tipHeight - 8 : pointerTop + 16}px`;
    this.draw();
  }

  /** Draws in the next animation frame (once). */
  draw() {
    if (this.pending) return;
    this.pending = true;
    requestAnimationFrame(() => { this.pending = false; this.drawNow(); });
  }

  /** Draws the grid now. */
  drawNow() {
    const { context, viewport, width, height, colors: palette } = this;
    if (!width) return;
    if (!this.fitted && this.store.ports.length) { this.fitted = true; this.viewport = this.fitView(); }
    const portCount = this.portCount, slice = this.store.slice, scale = viewport.scale;
    context.setTransform(this.devicePixelRatio, 0, 0, this.devicePixelRatio, 0, 0);
    context.fillStyle = palette['--grid-bg'];
    context.fillRect(0, 0, width, height);
    const plot = this.plot;
    context.save();
    context.beginPath(); context.rect(plot.left, plot.top, plot.width, plot.height); context.clip();
    // Matrix area.
    context.fillStyle = palette['--grid-area'];
    context.fillRect(viewport.originLeft, viewport.originTop, portCount * scale, portCount * scale);
    const [firstColumn, lastColumn] = visibleRange(viewport, plot, portCount, 'x');
    const [firstRow, lastRow] = visibleRange(viewport, plot, portCount, 'y');
    // Fine port lines when zoomed in.
    if (scale >= 6) {
      context.strokeStyle = palette['--grid-line']; context.lineWidth = 1; context.beginPath();
      for (let line = firstColumn - 1; line <= lastColumn; line++) { const left = Math.round(viewport.originLeft + line * scale) + 0.5; context.moveTo(left, viewport.originTop + (firstRow - 1) * scale); context.lineTo(left, viewport.originTop + lastRow * scale); }
      for (let line = firstRow - 1; line <= lastRow; line++) { const top = Math.round(viewport.originTop + line * scale) + 0.5; context.moveTo(viewport.originLeft + (firstColumn - 1) * scale, top); context.lineTo(viewport.originLeft + lastColumn * scale, top); }
      context.stroke();
    }
    // Section boundaries in the productions (panels | IFB (Interruptible Foldback) | remotes | utility) when a production is large.
    if (scale * slice > 260 && this.store.profile) {
      const cuts: number[] = []; let boundary = 0;
      for (const section of this.store.profile.sections) { boundary += section.count; if (boundary < slice) cuts.push(boundary); }
      context.strokeStyle = palette['--grid-line']; context.setLineDash([3, 3]); context.beginPath();
      for (let facilityIndex = Math.floor((firstColumn - 1) / slice); facilityIndex <= Math.floor((lastColumn - 1) / slice); facilityIndex++)
        for (const cut of cuts) { const left = Math.round(viewport.originLeft + (facilityIndex * slice + cut) * scale) + 0.5; context.moveTo(left, plot.top); context.lineTo(left, plot.top + plot.height); }
      for (let facilityIndex = Math.floor((firstRow - 1) / slice); facilityIndex <= Math.floor((lastRow - 1) / slice); facilityIndex++)
        for (const cut of cuts) { const top = Math.round(viewport.originTop + (facilityIndex * slice + cut) * scale) + 0.5; context.moveTo(plot.left, top); context.lineTo(plot.left + plot.width, top); }
      context.stroke(); context.setLineDash([]);
    }
    // Production boundaries.
    context.strokeStyle = palette['--grid-fac']; context.lineWidth = 1; context.beginPath();
    for (let facilityIndex = 0; facilityIndex <= portCount / slice; facilityIndex++) {
      const left = Math.round(viewport.originLeft + facilityIndex * slice * scale) + 0.5, top = Math.round(viewport.originTop + facilityIndex * slice * scale) + 0.5;
      context.moveTo(left, viewport.originTop); context.lineTo(left, viewport.originTop + portCount * scale);
      context.moveTo(viewport.originLeft, top); context.lineTo(viewport.originLeft + portCount * scale, top);
    }
    context.stroke();
    // Focused production block.
    if (this.facility >= 0) {
      context.strokeStyle = palette['--accent']; context.lineWidth = 1.5;
      const offset = this.facility * slice * scale;
      context.strokeRect(viewport.originLeft + offset, viewport.originTop + offset, slice * scale, slice * scale);
    }
    // Selected station: row + column.
    const band = (globalPortId: number, color: string) => {
      const thickness = Math.max(scale, 2), off = (thickness - scale) / 2;
      context.fillStyle = color;
      context.fillRect(viewport.originLeft, viewport.originTop + (globalPortId - 1) * scale - off, portCount * scale, thickness);
      context.fillRect(viewport.originLeft + (globalPortId - 1) * scale - off, viewport.originTop, thickness, portCount * scale);
    };
    if (this.selected) band(this.selected, palette['--grid-sel']);
    if (this.hover) {
      context.fillStyle = palette['--grid-hover'];
      const thickness = Math.max(scale, 1);
      context.fillRect(viewport.originLeft, viewport.originTop + (this.hover.source - 1) * scale, portCount * scale, thickness);
      context.fillRect(viewport.originLeft + (this.hover.destination - 1) * scale, viewport.originTop, thickness, portCount * scale);
    }
    // Routes, in batches by kind.
    const size = Math.max(scale * (scale >= 6 ? 0.76 : 1), 2.2);
    const off = (scale - size) / 2;
    const groups = new Map<string, Route[]>();
    for (const route of this.store.routes) {
      if (route.destination < firstColumn || route.destination > lastColumn || route.source < firstRow || route.source > lastRow) continue;
      let members = groups.get(route.kind); if (!members) groups.set(route.kind, members = []); members.push(route);
    }
    for (const kind of ROUTE_KINDS) {
      const members = groups.get(kind);
      if (!members) continue;
      context.fillStyle = context.strokeStyle = palette[kind];
      for (const route of members) {
        const left = viewport.originLeft + (route.destination - 1) * scale + off, top = viewport.originTop + (route.source - 1) * scale + off;
        if (route.gain <= 0) {             // Muted (listen/mute while talking): hollow.
          context.globalAlpha = 0.9; context.lineWidth = 1;
          context.strokeRect(left + 0.5, top + 0.5, Math.max(size - 1, 1.5), Math.max(size - 1, 1.5));
        } else {
          context.globalAlpha = route.gain >= 1 ? 1 : 0.35 + 0.6 * route.gain;
          context.fillRect(left, top, size, size);
        }
      }
    }
    context.globalAlpha = 1;
    context.restore();
    this.drawGutters(firstColumn, lastColumn, firstRow, lastRow);
    this.information.textContent = `${Math.round(scale * 100) / 100} px/port · ${lastColumn - firstColumn + 1}×${lastRow - firstRow + 1} visible`;
  }

  /** Gives the connections of the selected station: the ports it feeds (by destination) and the ports that feed it. */
  private connections(): { out: Map<number, string>; incoming: Map<number, string> } {
    const out = new Map<number, string>(), incoming = new Map<number, string>();
    const selected = this.selected;
    if (selected) {
      for (const route of this.store.routes) {
        if (route.gain <= 0) continue;
        if (route.source === selected && !out.has(route.destination)) out.set(route.destination, route.kind);
        if (route.destination === selected && !incoming.has(route.source)) incoming.set(route.source, route.kind);
      }
    }
    return { out, incoming };
  }

  /** Gives the label of a port for the gutters. */
  private portText(globalPortId: number): string {
    const port = this.store.port(globalPortId);
    if (!port) return '';
    const mnemonic = port.mnemonic.trim();
    return `${port.label.split(' ').slice(1).join(' ')}${mnemonic ? ' ' + mnemonic : ''}`;
  }

  /** Draws the gutters: production labels, port labels or sash ticks. */
  private drawGutters(firstColumn: number, lastColumn: number, firstRow: number, lastRow: number) {
    const { context, viewport, colors: palette } = this;
    const slice = this.store.slice, scale = viewport.scale, plot = this.plot;
    const mono = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    const { out, incoming } = this.connections();
    const selected = this.selected, hovered = this.hover;
    const labelColor = (globalPortId: number, link: Map<number, string>, isHovered: boolean) =>
      globalPortId === selected ? palette['--accent'] : link.has(globalPortId) ? palette[link.get(globalPortId)!] : isHovered ? palette['--text'] : palette['--muted'];
    context.font = `10px ${mono}`;
    context.textBaseline = 'middle';
    // ---- Top gutter: production labels, destination labels or sash ticks -------------------------
    const facilitySize = slice * scale;
    const every = facilitySize >= 30 ? 1 : facilitySize >= 14 ? 2 : facilitySize >= 7 ? 4 : 8;
    context.save();
    context.beginPath(); context.rect(plot.left, 0, plot.width, GUTTER_TOP); context.clip();
    context.textAlign = 'left';
    for (let facilityIndex = Math.floor((firstColumn - 1) / slice); facilityIndex <= Math.floor((lastColumn - 1) / slice); facilityIndex++) {
      if (facilityIndex % every) continue;
      const left = viewport.originLeft + facilityIndex * facilitySize;
      context.fillStyle = facilityIndex === this.facility ? palette['--accent'] : palette['--muted'];
      context.fillText(formatFacility(facilityIndex), Math.max(left + 2, plot.left + 2), 8);
    }
    if (scale >= 9) {                       // Rotated destination labels (one for each column).
      context.font = `${Math.min(10, Math.floor(scale))}px ${mono}`;
      context.textAlign = 'left';            // Rotated -90°: the text goes up from the matrix edge.
      for (let globalPortId = firstColumn; globalPortId <= lastColumn; globalPortId++) {
        const text = this.portText(globalPortId);
        if (!text) continue;
        context.save();
        context.translate(viewport.originLeft + (globalPortId - 0.5) * scale, GUTTER_TOP - 3);
        context.rotate(-Math.PI / 2);
        context.fillStyle = labelColor(globalPortId, out, hovered?.destination === globalPortId);
        context.font = `${globalPortId === selected || out.has(globalPortId) ? 'bold ' : ''}${Math.min(10, Math.floor(scale))}px ${mono}`;
        context.fillText(text, 0, 0);
        context.restore();
      }
    } else {                            // Zoomed out: sash ticks where the selected station connects.
      for (const [globalPortId, kind] of out) {
        if (globalPortId < firstColumn || globalPortId > lastColumn) continue;
        context.fillStyle = palette[kind];
        context.fillRect(viewport.originLeft + (globalPortId - 1) * scale + scale / 2 - 1.5, GUTTER_TOP - 14, 3, 12);
      }
      if (selected && selected >= firstColumn && selected <= lastColumn) {
        context.fillStyle = palette['--accent'];
        context.fillRect(viewport.originLeft + (selected - 1) * scale + scale / 2 - 1.5, GUTTER_TOP - 20, 3, 18);
      }
    }
    context.restore();
    // ---- Left gutter: production labels, source labels or sash ticks -----------------------------
    context.save();
    context.beginPath(); context.rect(0, plot.top, GUTTER_LEFT, plot.height); context.clip();
    context.textAlign = 'left';
    for (let facilityIndex = Math.floor((firstRow - 1) / slice); facilityIndex <= Math.floor((lastRow - 1) / slice); facilityIndex++) {
      if (facilityIndex % every || scale >= 9) continue;
      const top = viewport.originTop + facilityIndex * facilitySize;
      context.fillStyle = facilityIndex === this.facility ? palette['--accent'] : palette['--muted'];
      context.fillText(formatFacility(facilityIndex), 3, Math.max(top + 7, plot.top + 7));
    }
    if (scale >= 9) {
      for (let globalPortId = firstRow; globalPortId <= lastRow; globalPortId++) {
        const text = this.portText(globalPortId);
        if (!text) continue;
        context.fillStyle = labelColor(globalPortId, incoming, hovered?.source === globalPortId);
        context.font = `${globalPortId === selected || incoming.has(globalPortId) ? 'bold ' : ''}${Math.min(10, Math.floor(scale))}px ${mono}`;
        context.fillText(text, 2, viewport.originTop + (globalPortId - 0.5) * scale);
      }
    } else {
      for (const [globalPortId, kind] of incoming) {
        if (globalPortId < firstRow || globalPortId > lastRow) continue;
        context.fillStyle = palette[kind];
        context.fillRect(GUTTER_LEFT - 14, viewport.originTop + (globalPortId - 1) * scale + scale / 2 - 1.5, 12, 3);
      }
      if (selected && selected >= firstRow && selected <= lastRow) {
        context.fillStyle = palette['--accent'];
        context.fillRect(GUTTER_LEFT - 20, viewport.originTop + (selected - 1) * scale + scale / 2 - 1.5, 18, 3);
      }
    }
    context.restore();
    context.fillStyle = palette['--muted'];
    context.font = `10px ${mono}`;
    context.textAlign = 'left';
    context.fillText('src↓ dst→', 2, 8);
  }
}
