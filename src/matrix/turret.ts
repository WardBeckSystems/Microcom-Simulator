/**
 * The talent turret of an IFB (Interruptible Foldback)/Mic position, drawn after the Ward-Beck 97082 desk turret.
 *
 * The drawing follows the Energy 108/CING and Telemedia layouts (archive drawings 97082L01/L02/M01). It has a beige
 * box with a texture, a lamp strip, an LED bargraph VU (Volume Unit) in the long cut-out of the panel, microphone ON
 * and microphone OFF square buttons with a lamp, a COUGH button, a HEADSET level knob and a WBS (Ward-Beck Systems)
 * badge. The talent's microphone is a listen-only source. COUGH and microphone OFF mute it.
 *
 * Why a separate file: the turret is one view. main.ts (matrix page), panel/main.ts and m2026/view.ts show it.
 */
import { element } from './dom';
import type { Store } from './store';
import { TALK_KINDS } from './types';
import type { MatrixClient } from './ws';

const SVG = 'http://www.w3.org/2000/svg';
const TURRET_WIDTH = 192, TURRET_HEIGHT = 165;                 // 7.55 in × 6.5 in, in millimetres.
/** The number of segments of the VU bargraph. Why: the drawing and `vuSegments` use the same count. */
export const VU_SEGMENTS = 20;

/**
 * Makes an SVG (Scalable Vector Graphics) element with attributes and children. Why: the turret is drawn in SVG, and
 * `element` makes only HTML (HyperText Markup Language) elements.
 */
function svg<TagName extends keyof SVGElementTagNameMap>(tag: TagName, attributes: Record<string, string | number> = {},
  ...kids: (SVGElement | string | null)[]): SVGElementTagNameMap[TagName] {
  const node = document.createElementNS(SVG, tag);
  for (const [attributeName, value] of Object.entries(attributes)) node.setAttribute(attributeName, String(value));
  for (const child of kids) if (child != null) node.append(typeof child === 'string' ? document.createTextNode(child) : child);
  return node;
}

/**
 * Gives the number of lit VU segments for an RMS (Root Mean Square) level (scale −48 … 0 dBFS). Why: the turret's
 * bargraph and the tests use it.
 */
export function vuSegments(rms: number, segmentCount = VU_SEGMENTS): number {
  if (rms <= 0) return 0;
  const decibels = 20 * Math.log10(rms);
  return Math.max(0, Math.min(segmentCount, Math.round(((decibels + 48) / 48) * segmentCount)));
}

/**
 * The view of one talent turret: the SVG drawing, its buttons and its live lamps.
 *
 * Why: talent needs a microphone control (microphone ON, microphone OFF, COUGH) and a headset level. Space on the
 * focused turret is COUGH.
 */
export class TurretView {
  readonly root: HTMLElement;
  /** The level of the local IFB earpiece (0 … 1). The page's audio applies it. */
  headset = 0.8;
  onHeadset: ((value: number) => void) | null = null;
  private drawing: SVGSVGElement | null = null;
  private segments: SVGRectElement[] = [];
  private lamps: Record<string, SVGRectElement> = {};
  private microphoneLed: SVGCircleElement | null = null;
  private knobPointer: SVGLineElement | null = null;
  private globalPortId = 0;

  /** Makes the root and the Space key handler for COUGH. Why: `render` fills the root for a port. */
  constructor(private store: Store, private client: MatrixClient) {
    this.root = element('div', { class: 'turret', tabindex: '0', 'aria-label': 'Talent turret (space = cough)' });
    this.root.addEventListener('keydown', keyEvent => {
      if (keyEvent.code === 'Space' && !keyEvent.repeat) { this.cough(true); keyEvent.preventDefault(); }
    });
    this.root.addEventListener('keyup', keyEvent => { if (keyEvent.code === 'Space') { this.cough(false); keyEvent.preventDefault(); } });
  }

  /** Sends the COUGH state of the turret to the engine. Why: the engine mutes the microphone while COUGH is held. */
  private cough(down: boolean) { if (this.globalPortId) this.client.send({ t: 'talent', gid: this.globalPortId, cough: down }); }
  /** Sends microphone ON or microphone OFF to the engine. Why: the engine mutes the microphone until microphone ON. */
  private setMicrophone(on: boolean) { if (this.globalPortId) this.client.send({ t: 'talent', gid: this.globalPortId, mic: on }); }

  /**
   * Draws the turret of port `globalPortId` and connects its buttons and knob. Why: the page calls it when a turret
   * port is selected.
   */
  render(globalPortId: number) {
    this.globalPortId = globalPortId;
    const port = this.store.port(globalPortId);
    const station = this.store.station?.gid === globalPortId ? this.store.station : null;
    const talent = station?.talent;
    const root = svg('svg', { viewBox: `0 0 ${TURRET_WIDTH} ${TURRET_HEIGHT}`, class: 'tu-svg', role: 'group', 'aria-label': `Turret ${port?.label ?? ''}` },
      svg('defs', {},
        svg('filter', { id: 'tu-tex', x: 0, y: 0, width: 1, height: 1 },
          svg('feTurbulence', { type: 'fractalNoise', baseFrequency: 1.4, numOctaves: 2, seed: 7, result: 'n' }),
          svg('feColorMatrix', { in: 'n', type: 'matrix', values: '0 0 0 0 0.25  0 0 0 0 0.2  0 0 0 0 0.12  0 0 0 .22 0', result: 'g' }),
          svg('feComposite', { in: 'g', in2: 'SourceGraphic', operator: 'in', result: 'gt' }),
          svg('feMerge', {}, svg('feMergeNode', { in: 'SourceGraphic' }), svg('feMergeNode', { in: 'gt' }))),
        svg('radialGradient', { id: 'tu-knob', cx: 0.4, cy: 0.35, r: 0.75 },
          svg('stop', { offset: 0, 'stop-color': '#5d5a54' }), svg('stop', { offset: 1, 'stop-color': '#121110' })),
        svg('radialGradient', { id: 'tu-cap', cx: 0.4, cy: 0.35, r: 0.8 },
          svg('stop', { offset: 0, 'stop-color': '#4a4743' }), svg('stop', { offset: 1, 'stop-color': '#151413' })),
        svg('filter', { id: 'tu-glow', x: -1, y: -1, width: 3, height: 3 },
          svg('feGaussianBlur', { stdDeviation: 0.8, result: 'b' }),
          svg('feMerge', {}, svg('feMergeNode', { in: 'b' }), svg('feMergeNode', { in: 'SourceGraphic' })))));
    // The case: side lips, a beige top with a texture, a darker top band (as in the top view drawings).
    root.append(
      svg('rect', { x: 0, y: 0, width: TURRET_WIDTH, height: TURRET_HEIGHT, rx: 2, fill: '#a99f8d' }),
      svg('rect', { x: 3, y: 0, width: TURRET_WIDTH - 6, height: TURRET_HEIGHT, fill: '#d8ceb9', filter: 'url(#tu-tex)' }),
      svg('rect', { x: 3, y: 0, width: TURRET_WIDTH - 6, height: 32, fill: '#cbc0a9', filter: 'url(#tu-tex)' }),
      svg('line', { x1: 3, y1: 32, x2: TURRET_WIDTH - 3, y2: 32, stroke: '#8f8573', 'stroke-width': 0.6 }),
      svg('rect', { x: 60, y: TURRET_HEIGHT - 1, width: 14, height: 2, fill: '#6f675a' }),
      svg('rect', { x: 128, y: TURRET_HEIGHT - 1, width: 14, height: 2, fill: '#6f675a' }));
    // The name of the position in the top band.
    root.append(
      svg('text', { x: 10, y: 14, class: 'tu-name' }, (port?.mnemonic || 'IFB').toUpperCase()),
      svg('text', { x: 10, y: 24, class: 'tu-silk' }, `${port?.label ?? ''}${talent?.ifb ? ` · IFB ${talent.ifb}` : ''}`),
      svg('text', { x: TURRET_WIDTH - 10, y: 24, class: 'tu-silk', 'text-anchor': 'end' },
        talent?.pgm ? `PGM ${this.store.portName(talent.pgm)}` : 'PGM —'));
    // The lamp strip (windows 1-4 in the drawing): IFB, programme, microphone, COUGH.
    const lampNames = ['IFB', 'PGM', 'MIC', 'COUGH'];
    const lampsLeft = 62, lampWidth = 17.5;
    root.append(svg('rect', { x: lampsLeft - 2, y: 40, width: lampWidth * 4 + 4, height: 7.5, fill: 'none', stroke: '#2b2824', 'stroke-width': 0.5 }));
    lampNames.forEach((name, index) => {
      root.append(svg('text', { x: lampsLeft + lampWidth * index + lampWidth / 2, y: 45.6, class: 'tu-silk', 'text-anchor': 'middle' }, name));
      const lamp = svg('rect', { x: lampsLeft + lampWidth * index + 1, y: 50, width: lampWidth - 2, height: 6.5, class: `tu-lamp l-${name.toLowerCase()}` });
      root.append(svg('rect', { x: lampsLeft + lampWidth * index, y: 49, width: lampWidth, height: 8.5, fill: '#2b2824' }), lamp);
      this.lamps[name] = lamp;
    });
    // The VU bargraph in the long cut-out (the 0.360 × 2.767 in punch of 97082M01).
    const barLeft = 40, barTop = 64, barWidth = 112, barHeight = 8.5;
    root.append(svg('rect', { x: barLeft - 1.5, y: barTop - 1.5, width: barWidth + 3, height: barHeight + 3, rx: 0.8, fill: '#151413' }),
      svg('text', { x: barLeft - 4, y: barTop + 6.2, class: 'tu-silk', 'text-anchor': 'end' }, 'VU'));
    this.segments = [];
    const segmentWidth = barWidth / VU_SEGMENTS;
    for (let index = 0; index < VU_SEGMENTS; index++) {
      const zone = index >= VU_SEGMENTS - 3 ? 'r' : index >= VU_SEGMENTS - 7 ? 'y' : 'g';
      const bar = svg('rect', { x: barLeft + index * segmentWidth + 0.5, y: barTop + 0.6, width: segmentWidth - 1, height: barHeight - 1.2, class: `tu-seg ${zone}` });
      root.append(bar);
      this.segments.push(bar);
    }
    ['-40', '-20', '-10', '-3', '0'].forEach(label => {
      const decibels = Number(label);
      root.append(svg('text', { x: barLeft + ((decibels + 48) / 48) * barWidth, y: barTop + barHeight + 6, class: 'tu-silk tu-scale', 'text-anchor': 'middle' }, label));
    });
    // microphone ON and microphone OFF square buttons with a lamp, COUGH in the TALKBACK position, the HEADSET knob and the badge.
    const squareButton = (left: number, top: number, label: string, className: string, above?: string) => {
      const group = svg('g', { class: `tu-btn ${className}`, role: 'button', 'aria-label': label });
      group.append(svg('rect', { x: left, y: top, width: 25, height: 25, fill: '#e2d9c6', stroke: '#2b2824', 'stroke-width': 0.7 }),
        svg('circle', { cx: left + 12.5, cy: top + 12.5, r: 9.2, class: 'tu-cap' }),
        svg('text', { x: left + 12.5, y: top + 32, class: 'tu-lbl', 'text-anchor': 'middle' }, label));
      if (above) group.append(svg('text', { x: left + 12.5, y: top - 3, class: 'tu-lbl', 'text-anchor': 'middle' }, above));
      root.append(group);
      return group;
    };
    const on = squareButton(30, 92, '', 'b-on', 'ON');
    const off = squareButton(30, 127, 'MIC', 'b-off', 'OFF');
    const cough = squareButton(78, 127, 'COUGH', 'b-cough');
    this.microphoneLed = svg('circle', { cx: 66, cy: 104.5, r: 2.6, class: 'tu-led' });
    root.append(svg('line', { x1: 55, y1: 104.5, x2: 63.4, y2: 104.5, stroke: '#2b2824', 'stroke-width': 0.5 }), this.microphoneLed);
    on.addEventListener('click', () => this.setMicrophone(true));
    off.addEventListener('click', () => this.setMicrophone(false));
    cough.addEventListener('pointerdown', pointerEvent => { pointerEvent.preventDefault(); (cough as Element).setPointerCapture(pointerEvent.pointerId); this.cough(true); });
    for (const eventName of ['pointerup', 'pointercancel'] as const) cough.addEventListener(eventName, () => this.cough(false));
    // The HEADSET knob (the local earpiece level): drag up or down, or use the wheel.
    const knobLeft = 152, knobTop = 104;
    for (let index = 0; index <= 10; index++) {
      const angle = (-135 + index * 27) * Math.PI / 180;
      root.append(svg('line', { x1: knobLeft + Math.sin(angle) * 9.5, y1: knobTop - Math.cos(angle) * 9.5, x2: knobLeft + Math.sin(angle) * 11.2,
        y2: knobTop - Math.cos(angle) * 11.2, stroke: '#2b2824', 'stroke-width': 0.4 }));
    }
    const knob = svg('g', { class: 'tu-knob', role: 'slider', 'aria-label': 'Headset level' },
      svg('circle', { cx: knobLeft, cy: knobTop, r: 8, fill: 'url(#tu-knob)', stroke: '#0b0b0a', 'stroke-width': 0.6 }));
    this.knobPointer = svg('line', { x1: knobLeft, y1: knobTop, x2: knobLeft, y2: knobTop - 7, stroke: '#eee', 'stroke-width': 1, 'stroke-linecap': 'round' });
    knob.append(this.knobPointer);
    root.append(knob, svg('text', { x: knobLeft, y: knobTop + 17, class: 'tu-lbl', 'text-anchor': 'middle' }, 'HEADSET'));
    let dragStartTop: number | null = null;
    const setLevel = (value: number) => { this.headset = Math.max(0, Math.min(1, value)); this.drawKnob(); this.onHeadset?.(this.headset); };
    knob.addEventListener('pointerdown', pointerEvent => { dragStartTop = pointerEvent.clientY; (knob as Element).setPointerCapture(pointerEvent.pointerId); });
    knob.addEventListener('pointermove', pointerEvent => { if (dragStartTop !== null) { setLevel(this.headset + (dragStartTop - pointerEvent.clientY) / 120); dragStartTop = pointerEvent.clientY; } });
    knob.addEventListener('pointerup', () => { dragStartTop = null; });
    knob.addEventListener('wheel', wheelEvent => { wheelEvent.preventDefault(); setLevel(this.headset - Math.sign(wheelEvent.deltaY) * 0.05); }, { passive: false });
    // The WBS badge (bottom right, as on the drawings).
    root.append(svg('rect', { x: 140, y: 133, width: 26, height: 9, rx: 2.5, fill: 'none', stroke: '#1d1b18', 'stroke-width': 1.2 }),
      svg('text', { x: 153, y: 140.2, class: 'tu-badge', 'text-anchor': 'middle' }, 'WBS'),
      svg('text', { x: 153, y: 148, class: 'tu-lbl', 'text-anchor': 'middle' }, 'WARD-BECK'),
      svg('text', { x: 153, y: 152.6, class: 'tu-lbl', 'text-anchor': 'middle' }, 'SYSTEMS LTD.'));
    this.drawing = root;
    this.root.replaceChildren(root, element('p', { class: 'muted small' },
      'Talent turret: the mic is a listen-only source. Hold COUGH (or Space) to mute it; MIC OFF mutes until MIC ON.'));
    this.drawKnob();
    this.updateLive();
  }

  /**
   * Turns the knob's pointer to the headset level (−135° … +135°). Why: the knob shows the level after each change.
   */
  private drawKnob() {
    if (!this.knobPointer) return;
    const angle = (-135 + this.headset * 270) * Math.PI / 180;
    const knobLeft = 152, knobTop = 104;
    this.knobPointer.setAttribute('x2', String(knobLeft + Math.sin(angle) * 7));
    this.knobPointer.setAttribute('y2', String(knobTop - Math.cos(angle) * 7));
  }

  /**
   * Sets the lamps and the VU from the live state: the talent flags, the routes into the position and the microphone
   * level.
   *
   * Why: the page calls it on each routes and levels message. It does not draw the turret again.
   */
  updateLive() {
    if (!this.drawing || !this.globalPortId) return;
    const globalPortId = this.globalPortId;
    const talent = this.store.talentOf(globalPortId);
    const into = this.store.routesByDestination.get(globalPortId) ?? [];
    const interrupted = into.some(interruptRoute => TALK_KINDS.has(interruptRoute.kind) && interruptRoute.gain > 0);
    const program = into.some(route => route.kind === 'pgm' && route.gain > 0);
    const microphoneLive = talent.mic && !talent.cough;
    this.lamps.IFB?.classList.toggle('on', interrupted);
    this.lamps.PGM?.classList.toggle('on', program);
    this.lamps.MIC?.classList.toggle('on', microphoneLive);
    this.lamps.COUGH?.classList.toggle('on', talent.cough);
    this.microphoneLed?.classList.toggle('on', talent.mic);
    this.drawing.classList.toggle('coughing', talent.cough);
    const lit = vuSegments(this.store.levels.get(globalPortId) ?? 0);
    this.segments.forEach((segment, index) => segment.classList.toggle('on', index < lit));
  }
}
