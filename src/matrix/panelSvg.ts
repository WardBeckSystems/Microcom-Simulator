/**
 * The SVG (Scalable Vector Graphics) emulation of the Ward-Beck 7800-series intercom stations, made from a product
 * photo of the period of a 2RU station.
 *
 * - A brushed light-grey faceplate with top vents.
 * - A green status LED over each key, and a red LED alphanumeric strip with the 4-character mnemonic of each key.
 * - Black paddle keys (numbered from 1) and grey function keys (A-D).
 * - At the left: a gooseneck microphone with red/white buttons. At the right: a 4x4 keypad, a WBS (Ward-Beck Systems) badge, a speaker grille,
 *   two level knobs and a headset jack.
 * - The key counts and the groups of each model come from the MCOM (MicroCOM (the Ward-Beck intercom matrix and its assignment software)) software (specs/04-terminals.md §2.2).
 *
 * Why a separate file: the panel drawing is one job. `keypanel.ts` draws with it; source/m2026/face.ts and turret.ts
 * use its parts.
 */
import type { Station, StationKey } from './types';

/** The SVG namespace. */
const SVG = 'http://www.w3.org/2000/svg';
/** The width of a 19" rack panel, in millimetres. */
export const RACK_WIDTH = 482.6;
/** One rack unit, in millimetres. */
export const RACK_UNIT = 44.45;

/** The box of one key on the panel. */
export interface KeyBox { slot: number; left: number; top: number; width: number; height: number; isFunctionKey: boolean; key: StationKey }
/** One unit of a station (main station or expansion): its parts, keys and key groups. */
export interface PanelUnit {
  model: string; units: number; top: number; style: 'rack' | 'desk' | 'expansion' | 'virtual';
  microphone: boolean; keypad: boolean; speaker: boolean; title: string;
  keys: KeyBox[]; groups: { left: number; width: number; isFunctionKey: boolean; top: number }[];
  keyAreaLeft: number; keyAreaRight: number;
}
/** The layout of a whole station. */
export interface PanelLayout { width: number; height: number; units: PanelUnit[] }

/** A group of keys: function keys or numbered keys. */
interface Section { isFunctionKey: boolean; keys: StationKey[] }
/** The specification of one unit before the layout. */
interface UnitSpecification {
  model: string; units: number; style: PanelUnit['style'];
  microphone: boolean; keypad: boolean; speaker: boolean; title: string;
  rows: Section[][];                  // Each row: key groups from left to right (maximum 16 keys in a row).
}

/** The matrix-only station models (PANEL_MODELS of the engine) and their key counts. */
export const PANEL_MODELS: Record<string, number> = { M7832: 32, M7864: 64, M2026: 32, M2026P: 32 };
/** The descriptions of the matrix-only models, for the picker. */
export const PANEL_MODEL_NAMES: Record<string, string> = {
  M7832: 'M7832 — 32 keys', M7864: 'M7864 — 64 keys',
  M2026: 'M2026 — MicroCOM 2026 station', M2026P: 'M2026P — MicroCOM 2026 producer',
};
/** Gives true for a MicroCOM 2026 model. source/m2026 draws these (screens, map), not renderPanel. */
export const isM2026 = (model: string | null | undefined) => model === 'M2026' || model === 'M2026P';
/** The key row spacing (millimetres). Each added row adds one rack unit. */
export const ROW_PITCH = 48;

/** Gives the model names of the units of a terminal type (main station + expansion). */
export function unitModels(type: string, typeName: string): [string, string | null] {
  switch (type) {
    case '2': return ['M7880', 'M7881'];
    case '5': return ['M7880/F', null];
    case '6': return ['M7880D/F', null];
    case '7': return ['M7882', null];
    case '8': return ['M7884', null];
    default: return [typeName || 'PORT', null];
  }
}

/** Cuts a list into parts of `size`. */
const chunk = <Item>(items: Item[], size: number): Item[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, index * size + size));

/** Gives the unit specifications of a station from its terminal type or panel model. */
function unitSpecifications(station: Station): UnitSpecification[] {
  const real = station.keys.filter(key => key.kind !== 'ext');
  const external = station.keys.filter(key => key.kind === 'ext');
  const title = station.mnemonic.trim() || station.label;
  const capacity = station.panelModel ? PANEL_MODELS[station.panelModel] ?? 0 : 0;
  if (capacity) {
    // M7832 / M7864: the MCOM-programmed keys first, then the matrix keys, then blank keys; rows of 16.
    const sequence: StationKey[] = [...real.filter(key => key.kind !== 'empty'), ...external].slice(0, capacity)
      .map((key, index) => ({ ...key, label: String(index + 1) }));
    while (sequence.length < capacity) sequence.push({ slot: -1 - sequence.length, label: String(sequence.length + 1), kind: 'empty', name: '', on: null });
    const rows = chunk(sequence, 16).map(row => [{ isFunctionKey: false, keys: row }]);
    return [{ model: station.panelModel!, units: 2 + rows.length - 1, style: 'rack', microphone: true, keypad: true,
      speaker: true, title, rows }];
  }
  const isLettered = (key: StationKey) => /^[A-D]$/.test(key.label);
  const isExpansion = (key: StationKey) => key.label.startsWith('2:') || (station.type === '2' && Number(key.label) >= 7);
  const main = real.filter(key => !isLettered(key) && !isExpansion(key));
  const lettered = real.filter(isLettered);
  const expansion = real.filter(isExpansion);
  const [mainModel, expansionModel] = unitModels(station.type, station.typeName);
  const out: UnitSpecification[] = [];
  const first: Section[] = [{ isFunctionKey: false, keys: main }, { isFunctionKey: true, keys: lettered }];
  if (station.type === '5' || station.type === '6') {
    // M7880/F, M7880D/F: one 3RU station; the second key row = the 16 "F" keys.
    out.push({ model: mainModel, units: 3, style: 'rack', microphone: true, keypad: true, speaker: true, title,
      rows: [first, [{ isFunctionKey: false, keys: expansion }]] });
  } else if (station.type === '7' || station.type === '8') {
    out.push({ model: mainModel, units: 2, style: 'desk', microphone: true, keypad: true, speaker: true, title, rows: [first] });
  } else if (station.type && station.type !== '0') {
    out.push({ model: mainModel, units: 2, style: 'rack', microphone: true, keypad: true, speaker: true, title, rows: [first] });
    if (expansion.length && expansionModel) {
      out.push({ model: expansionModel, units: 2, style: 'expansion', microphone: false, keypad: false, speaker: false,
        title: 'EXPANSION', rows: [[{ isFunctionKey: false, keys: expansion }]] });
    }
  } else if (real.some(key => key.kind !== 'empty')) {
    out.push({ model: 'PORT', units: 2, style: 'rack', microphone: false, keypad: false, speaker: false, title,
      rows: [[{ isFunctionKey: false, keys: real.filter(key => key.kind !== 'empty') }]] });
  }
  if (external.length) {
    const rows = chunk(external, 16).map(row => [{ isFunctionKey: false, keys: row }]);
    out.push({ model: 'MATRIX EXT', units: 2 + rows.length - 1, style: 'virtual', microphone: false, keypad: false,
      speaker: false, title: 'CROSS-FACILITY', rows });
  }
  return out;
}

/** Gives the pure geometry (millimetres, 19" rack coordinates): the position of each unit and key. */
export function layoutPanel(station: Station): PanelLayout {
  const units: PanelUnit[] = [];
  let top = 0;
  for (const specification of unitSpecifications(station)) {
    const height = specification.units * RACK_UNIT;
    const keyAreaLeft = specification.microphone ? 66 : 30;
    const keyAreaRight = specification.keypad ? 340 : RACK_WIDTH - 30;
    const gap = 7;
    // One pitch for the whole unit, so that the rows align.
    const tightest = Math.min(...specification.rows.map(row => {
      const sections = row.filter(section => section.keys.length);
      return { n: sections.reduce((total, section) => total + section.keys.length, 0), g: Math.max(0, sections.length - 1) };
    }).map(({ n: size, g: gapCount }) => (size ? (keyAreaRight - keyAreaLeft - gap * gapCount) / size : 22)));
    const pitch = Math.min(22, tightest);
    const keyWidth = pitch - 2.4;
    const keyHeight = 21;
    const keys: KeyBox[] = [];
    const groups: PanelUnit['groups'] = [];
    specification.rows.forEach((row, rowIndex) => {
      const sections = row.filter(section => section.keys.length);
      const keyCount = sections.reduce((total, section) => total + section.keys.length, 0);
      const rowTop = top + 44 + rowIndex * ROW_PITCH;
      const used = pitch * keyCount + gap * Math.max(0, sections.length - 1);
      let left = keyAreaLeft + (keyAreaRight - keyAreaLeft - used) / 2;
      for (const section of sections) {
        const groupLeft = left;
        for (const key of section.keys) {
          keys.push({ slot: key.slot, left: left + 1.2, top: rowTop, width: keyWidth, height: keyHeight, isFunctionKey: section.isFunctionKey, key });
          left += pitch;
        }
        groups.push({ left: groupLeft, width: left - groupLeft, isFunctionKey: section.isFunctionKey, top: rowTop });
        left += gap;
      }
    });
    units.push({ model: specification.model, units: specification.units, top, style: specification.style, microphone: specification.microphone, keypad: specification.keypad,
      speaker: specification.speaker, title: specification.title, keys, groups, keyAreaLeft, keyAreaRight });
    top += height + 3;
  }
  return { width: RACK_WIDTH, height: Math.max(top - 3, 2 * RACK_UNIT), units };
}

// ---- Rendering --------------------------------------------------------------------------------------

/** Makes an SVG element with attributes and children. */
export function svg<TagName extends keyof SVGElementTagNameMap>(tag: TagName, attributes: Record<string, string | number> = {},
  ...children: (SVGElement | string | null)[]): SVGElementTagNameMap[TagName] {
  const node = document.createElementNS(SVG, tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
  for (const child of children) if (child != null) node.append(typeof child === 'string' ? document.createTextNode(child) : child);
  return node;
}

/** Rounds to 0.01. Why: shorter SVG attributes. */
export const roundToHundredths = (value: number) => Math.round(value * 100) / 100;

/** Gives the shared gradients, the pattern and the glow filter of the panels. */
export function definitions(): SVGDefsElement {
  const gradient = (id: string, startColor: string, middleColor: string, endColor?: string) => svg('linearGradient', { id, x1: 0, y1: 0, x2: 0, y2: 1 },
    svg('stop', { offset: 0, 'stop-color': startColor }), ...(endColor ? [svg('stop', { offset: 0.55, 'stop-color': middleColor })] : []),
    svg('stop', { offset: 1, 'stop-color': endColor ?? middleColor }));
  return svg('defs', {},
    gradient('wb-face', '#d9dcde', '#c4c8cb', '#aeb2b6'),
    gradient('wb-face-desk', '#c9ccce', '#a3a7ab'),
    gradient('wb-face-virtual', '#b8c6d4', '#8ea2b6'),
    gradient('wb-paddle', '#4a4d52', '#1f2124', '#0b0c0d'),
    gradient('wb-paddle-fn', '#e3e5e7', '#b3b7bb', '#8d9196'),
    gradient('wb-pad', '#f1f2f3', '#c9cdd0'),
    svg('linearGradient', { id: 'wb-brush', x1: 0, y1: 0, x2: 1, y2: 0 },
      svg('stop', { offset: 0, 'stop-color': '#fff', 'stop-opacity': 0.0 }),
      svg('stop', { offset: 0.5, 'stop-color': '#fff', 'stop-opacity': 0.18 }),
      svg('stop', { offset: 1, 'stop-color': '#fff', 'stop-opacity': 0.0 })),
    svg('radialGradient', { id: 'wb-knob', cx: 0.4, cy: 0.35, r: 0.75 },
      svg('stop', { offset: 0, 'stop-color': '#6a6e73' }), svg('stop', { offset: 1, 'stop-color': '#121315' })),
    svg('pattern', { id: 'wb-grille', width: 2.6, height: 2.6, patternUnits: 'userSpaceOnUse' },
      svg('rect', { width: 2.6, height: 2.6, fill: '#1c1d1f' }),
      svg('circle', { cx: 1.3, cy: 1.3, r: 0.75, fill: '#050505' })),
    svg('filter', { id: 'wb-glow', x: -1, y: -1, width: 3, height: 3 },
      svg('feGaussianBlur', { stdDeviation: 0.9, result: 'b' }),
      svg('feMerge', {}, svg('feMergeNode', { in: 'b' }), svg('feMergeNode', { in: 'SourceGraphic' }))));
}

/** Draws the 4 rack-ear mounting holes. */
export function rackEars(group: SVGGElement, top: number, height: number) {
  for (const left of [7.5, RACK_WIDTH - 7.5]) {
    for (const holeTop of [top + 7.5, top + height - 7.5]) {
      group.append(svg('circle', { cx: left, cy: holeTop, r: 3.2, fill: '#3a3c3f', stroke: '#8f9397', 'stroke-width': 0.5 }),
        svg('circle', { cx: left - 0.4, cy: holeTop - 0.4, r: 2.4, fill: '#16171a' }));
    }
  }
}

/** Draws the top vents. */
function vents(group: SVGGElement, first: number, last: number, top: number) {
  for (let row = 0; row < 3; row++) {
    for (let left = first; left < last - 7; left += 9) {
      group.append(svg('rect', { x: roundToHundredths(left + (row % 2) * 4.5), y: roundToHundredths(top + row * 4.2), width: 7, height: 2.2, rx: 1.1,
        fill: '#3d4044', opacity: 0.85 }));
    }
  }
}

/** Draws the gooseneck microphone block. */
export function microphoneBlock(group: SVGGElement, top: number) {
  // Gooseneck: a socket at the lower left, a flexible shaft that curves out and down to the left (as in the photo).
  const socketLeft = 22, socketTop = top + 62;
  group.append(svg('circle', { cx: socketLeft, cy: socketTop, r: 6.5, fill: '#2b2d30', stroke: '#e5e7e9', 'stroke-width': 0.8 }),
    svg('path', { d: `M ${socketLeft} ${socketTop} C ${socketLeft - 2} ${socketTop - 18}, ${socketLeft - 12} ${socketTop - 22}, ${socketLeft - 16} ${socketTop - 4}`,
      stroke: '#6b6f74', 'stroke-width': 3.2, fill: 'none', 'stroke-linecap': 'round' }),
    svg('path', { d: `M ${socketLeft} ${socketTop} C ${socketLeft - 2} ${socketTop - 18}, ${socketLeft - 12} ${socketTop - 22}, ${socketLeft - 16} ${socketTop - 4}`,
      stroke: '#b9bdc1', 'stroke-width': 1.1, fill: 'none', 'stroke-dasharray': '0.6 0.9' }),
    svg('rect', { x: socketLeft - 21, y: socketTop - 6, width: 9, height: 18, rx: 3, fill: '#9a9ea3', stroke: '#45484c',
      'stroke-width': 0.6, transform: `rotate(-12 ${socketLeft - 16} ${socketTop})` }),
    svg('text', { x: socketLeft, y: socketTop + 11, class: 'wb-silk', 'text-anchor': 'middle' }, 'MIC'));
  // Status LED, red TALK button over a white button.
  const blockLeft = 40;
  group.append(svg('rect', { x: blockLeft + 3.2, y: top + 25.5, width: 2.6, height: 2.6, class: 'wb-sled' }),
    svg('rect', { x: blockLeft - 1, y: top + 33, width: 11, height: 11, rx: 1, fill: '#121315' }),
    svg('rect', { x: blockLeft, y: top + 34, width: 9, height: 9, rx: 0.8, fill: '#e3261b' }),
    svg('rect', { x: blockLeft + 1, y: top + 35, width: 7, height: 3, rx: 0.6, fill: '#ff6a5c', opacity: 0.6 }),
    svg('rect', { x: blockLeft - 1, y: top + 46, width: 11, height: 18, rx: 1, fill: '#121315' }),
    svg('rect', { x: blockLeft, y: top + 47, width: 9, height: 16, rx: 0.8, fill: '#f4f4f2' }),
    svg('text', { x: blockLeft + 4.5, y: top + 69.5, class: 'wb-silk', 'text-anchor': 'middle' }, 'TALK'));
}

/** Draws the 4x4 keypad. */
function keypadBlock(group: SVGGElement, left: number, top: number) {
  group.append(svg('rect', { x: left - 3, y: top + 21, width: 2.6, height: 2.6, class: 'wb-sled on' }));
  const labels = ['1', '2', '3', 'A', '4', '5', '6', 'B', '7', '8', '9', 'C', '*', '0', '#', 'D'];
  labels.forEach((label, index) => {
    const centreLeft = left + 4 + (index % 4) * 8.6, centreTop = top + 30 + Math.floor(index / 4) * 9.4;
    group.append(svg('rect', { x: centreLeft - 0.5, y: centreTop - 0.5, width: 8, height: 8.4, rx: 0.8, fill: '#2c2e31' }),
      svg('rect', { x: centreLeft, y: centreTop, width: 7, height: 7.4, rx: 0.7, fill: 'url(#wb-pad)' }),
      svg('text', { x: centreLeft + 3.5, y: centreTop + 5.2, class: 'wb-pad', 'text-anchor': 'middle' }, label));
  });
}

/** Draws the right block: badge, model, speaker, knobs and headset jack. */
function rightBlock(group: SVGGElement, top: number, model: string) {
  // WBS badge + model above the speaker.
  const blockLeft = 386;
  group.append(svg('rect', { x: blockLeft, y: top + 21, width: 14, height: 6, rx: 0.8, fill: 'none', stroke: '#2a2c2f', 'stroke-width': 0.6 }),
    svg('text', { x: blockLeft + 7, y: top + 25.4, class: 'wb-badge', 'text-anchor': 'middle' }, 'WBS'),
    svg('text', { x: blockLeft + 17, y: top + 25.6, class: 'wb-modeltxt' }, model));
  // Speaker grille.
  group.append(svg('rect', { x: blockLeft - 1, y: top + 30, width: 46, height: 40, rx: 4, fill: '#2a2c2f' }),
    svg('rect', { x: blockLeft + 1, y: top + 32, width: 42, height: 36, rx: 3, fill: 'url(#wb-grille)' }));
  // Two knobs and the headset jack.
  const knobLeft = 455;
  for (const [rowTop, label] of [[top + 25, 'SPEAKER'], [top + 47, 'MIC']] as [number, string][]) {
    group.append(svg('text', { x: knobLeft, y: rowTop - 6.5, class: 'wb-silk', 'text-anchor': 'middle' }, label));
    for (let index = 0; index <= 10; index++) {
      const angle = (-135 + index * 27) * Math.PI / 180;
      group.append(svg('line', { x1: roundToHundredths(knobLeft + Math.sin(angle) * 6.3), y1: roundToHundredths(rowTop - Math.cos(angle) * 6.3),
        x2: roundToHundredths(knobLeft + Math.sin(angle) * 7.4), y2: roundToHundredths(rowTop - Math.cos(angle) * 7.4), stroke: '#2a2c2f', 'stroke-width': 0.35 }));
    }
    group.append(svg('circle', { cx: knobLeft, cy: rowTop, r: 5.2, fill: 'url(#wb-knob)', stroke: '#070707', 'stroke-width': 0.5 }),
      svg('line', { x1: knobLeft, y1: rowTop - 4.4, x2: knobLeft + 1.4, y2: rowTop - 2.2, stroke: '#eee', 'stroke-width': 0.8, 'stroke-linecap': 'round' }));
  }
  group.append(svg('circle', { cx: knobLeft, cy: top + 70, r: 3.6, fill: '#1a1b1d', stroke: '#e0e2e4', 'stroke-width': 0.7 }),
    svg('circle', { cx: knobLeft, cy: top + 70, r: 1.6, fill: '#000' }),
    svg('text', { x: knobLeft, y: top + 78.5, class: 'wb-silk', 'text-anchor': 'middle' }, 'HEADSET'));
}

/** Gives the mode text of a key (T/L/M, TL for extended keys, the phantom prefix). */
export function keyMode(key: StationKey): string {
  if (key.kind === 'bus') return key.mode ?? '';
  if (key.kind === 'ext') return 'TL';
  if (key.kind === 'phantom') return key.name.replace(/\d+$/, '');
  return '';
}

/** Draws one key: LED, legend, paddle and number. */
function keyGroup(box: KeyBox, title: string): SVGGElement {
  const key = box.key;
  const group = svg('g', { class: `wb-key k-${key.kind}${box.isFunctionKey ? ' fn' : ''}`, 'data-slot': box.slot, role: 'button',
    'aria-label': `${key.label} ${key.name.trim()}`.trim() });
  const centreLeft = box.left + box.width / 2;
  const legend = key.kind === 'empty' ? '' : key.name.trim().slice(0, 4).toUpperCase();
  const fontSize = Math.min(4.6, box.width / 3.2);
  const top = box.top;
  group.append(svg('title', {}, title),
    // Green status LED (lit while the key is on).
    svg('rect', { x: roundToHundredths(centreLeft - 1.4), y: top - 18.5, width: 2.8, height: 2.8, class: 'wb-sled' }),
    // Red LED alphanumeric legend of this key (on the common display strip).
    svg('text', { x: roundToHundredths(centreLeft), y: roundToHundredths(top - 6.6), class: 'wb-alnum', 'text-anchor': 'middle', 'font-size': roundToHundredths(fontSize),
      textLength: legend ? roundToHundredths(Math.min(box.width - 1.5, fontSize * 3.4)) : 0, lengthAdjust: 'spacingAndGlyphs' }, legend),
    // Paddle key: dark slot, sloped paddle face, highlight edge.
    svg('rect', { x: box.left - 0.6, y: top - 0.6, width: box.width + 1.2, height: box.height + 1.2, rx: 0.8, fill: '#0b0b0c' }),
    svg('path', { class: 'wb-paddle', d: `M ${roundToHundredths(box.left)} ${roundToHundredths(top + 2)} L ${roundToHundredths(box.left + box.width)} ${roundToHundredths(top + 2)} ` +
      `L ${roundToHundredths(box.left + box.width - 0.8)} ${roundToHundredths(top + box.height)} L ${roundToHundredths(box.left + 0.8)} ${roundToHundredths(top + box.height)} Z` }),
    svg('rect', { class: 'wb-paddle-top', x: roundToHundredths(box.left), y: roundToHundredths(top), width: roundToHundredths(box.width), height: 4, rx: 0.6 }),
    // The number under the key, then the key function in small print.
    svg('text', { x: roundToHundredths(centreLeft), y: roundToHundredths(top + box.height + 4.8), class: 'wb-silk wb-num', 'text-anchor': 'middle' },
      key.label.replace(/^2:/, ''), svg('tspan', { class: 'wb-fn', dx: 0.8 }, keyMode(key))));
  return group;
}

/** Draws the whole station as one SVG. `titleOf` gives the tooltip of each key. */
export function renderPanel(station: Station, titleOf: (key: StationKey) => string): { svg: SVGSVGElement; keys: Map<number, SVGGElement> } {
  const layout = layoutPanel(station);
  const root = svg('svg', { viewBox: `0 0 ${RACK_WIDTH} ${roundToHundredths(layout.height)}`, class: 'wb-panel', role: 'group',
    'aria-label': `${station.typeName || 'port'} ${station.mnemonic}`, preserveAspectRatio: 'xMidYMin meet' }, definitions());
  const keys = new Map<number, SVGGElement>();
  for (const unit of layout.units) {
    const height = unit.units * RACK_UNIT;
    const group = svg('g', { class: `wb-unit wb-${unit.style}` });
    const desk = unit.style === 'desk';
    const fill = desk ? 'url(#wb-face-desk)' : unit.style === 'virtual' ? 'url(#wb-face-virtual)' : 'url(#wb-face)';
    const faceLeft = desk ? 14 : 0, faceWidth = desk ? RACK_WIDTH - 28 : RACK_WIDTH;
    if (desk) group.append(svg('path', { d: `M ${faceLeft - 6} ${unit.top + height} L ${faceLeft} ${unit.top + 3} L ${faceLeft + faceWidth} ${unit.top + 3} L ${faceLeft + faceWidth + 6} ${unit.top + height} Z`, fill: '#5a5e62' }));
    group.append(svg('rect', { x: faceLeft, y: unit.top + (desk ? 3 : 0), width: faceWidth, height: height - (desk ? 3 : 0), rx: 1.6, fill,
      stroke: '#7d8185', 'stroke-width': 0.7 }),
      svg('rect', { x: faceLeft, y: unit.top, width: faceWidth, height, fill: 'url(#wb-brush)', opacity: 0.5 }));
    if (!desk) rackEars(group, unit.top, height);
    vents(group, unit.keyAreaLeft - 4, unit.keyAreaRight + (unit.keypad ? -2 : 0), unit.top + 6);
    if (unit.microphone) microphoneBlock(group, unit.top);
    if (unit.keypad) keypadBlock(group, 346, unit.top);
    if (unit.speaker) rightBlock(group, unit.top, unit.model);
    else {
      group.append(svg('text', { x: RACK_WIDTH - 30, y: unit.top + 22, class: 'wb-modeltxt', 'text-anchor': 'end' }, unit.model),
        svg('text', { x: RACK_WIDTH - 30, y: unit.top + 27, class: 'wb-silk', 'text-anchor': 'end' }, unit.title));
    }
    // The station identity on the faceplate (an engraved label strip above the right end of the vents).
    if (unit.speaker) group.append(svg('text', { x: unit.keyAreaLeft, y: unit.top + 22.6, class: 'wb-ident' }, unit.title.slice(0, 22)));
    // The red LED display strip across each key group.
    for (const keyGroupBox of unit.groups) {
      group.append(svg('rect', { x: roundToHundredths(keyGroupBox.left + 0.4), y: roundToHundredths(keyGroupBox.top - 13), width: roundToHundredths(keyGroupBox.width - 0.8), height: 8.6, rx: 0.8,
        class: 'wb-strip' }));
    }
    for (const box of unit.keys) {
      const keyElement = keyGroup(box, titleOf(box.key));
      keys.set(box.slot, keyElement);
      group.append(keyElement);
    }
    root.append(group);
  }
  return { svg: root, keys };
}
