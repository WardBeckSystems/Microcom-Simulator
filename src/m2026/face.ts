/**
 * The faceplate of MicroCOM 2026 (M2026 station, M2026P producer).
 *
 * - It has the 7800-series look: a brushed 19" plate, a gooseneck microphone, and paddle keys with red LED legends.
 * - The vent grille is a 'recently said' screen, and the speaker grille is a map.
 * - Each key has a 3-line LED window (emoji, name, role).
 * - The 4x4 keypad has new labels for the map and screen navigation.
 * - layoutM2026 holds the pure geometry; renderFace makes the DOM (Document Object Model).
 *
 * Why a separate file: the faceplate drawing is one job. `view.ts` builds the panel with it.
 */
import { definitions, keyMode, microphoneBlock, roundToHundredths, RACK_WIDTH, rackEars, svg, RACK_UNIT } from '../matrix/panelSvg';
import type { Station, StationKey } from '../matrix/types';
import { keyLegend, ledChars, type KeyLegend } from './labels';

/** A box in panel units. */
export interface Box { left: number; top: number; width: number; height: number }
/** One key: its slot, its key data, its LED window, its paddle, and its number 1-32. */
export interface KeyCell { slot: number; key: StationKey; ledWindow: Box; paddle: Box; number: number }
/** The boxes of all the parts of the faceplate. */
export interface M26Layout {
  producer: boolean; units: number; height: number;
  ident: Box; screen: Box; talent: Box | null; keys: KeyCell[]; ticker: Box;
  productionSelector: Box; map: Box; pad: Box; knobs: Box; microphoneTop: number;
}

/** The number of keys. */
export const KEYS = 32;
/** The keys in one row. */
export const PER_ROW = 16;
/** The x limits of the key and screen area. */
const KEYS_LEFT = 64, KEYS_RIGHT = 346;
/** The x limits of the right zone (map, keypad). */
const ZONE_LEFT = 349, ZONE_RIGHT = 470;
/** The font size of the LED legends. */
export const LED_FONT_SIZE = 3.1;

/** Gives the 32 keys in order: MCOM-programmed keys, then matrix keys, then blanks (as M7832). */
export function microcomKeys(station: Station): StationKey[] {
  const real = station.keys.filter(key => key.kind !== 'ext' && key.kind !== 'empty');
  const matrixKeys = station.keys.filter(key => key.kind === 'ext');
  const ordered = [...real, ...matrixKeys].slice(0, KEYS).map((key, index) => ({ ...key, label: String(index + 1) }));
  while (ordered.length < KEYS) ordered.push({ slot: -1 - ordered.length, label: String(ordered.length + 1), kind: 'empty', name: '', on: null });
  return ordered;
}

/** Gives the layout of the faceplate (pure geometry): 4 U for a station, 5 U for a producer (with a talent strip). */
export function layoutM2026(station: Station, producer: boolean): M26Layout {
  const units = producer ? 5 : 4;
  const faceHeight = units * RACK_UNIT;
  const talentOffset = producer ? 46 : 0;
  const pitch = (KEYS_RIGHT - KEYS_LEFT) / PER_ROW;
  const keyWidth = pitch - 1.6;
  const keys = microcomKeys(station).map((key, index) => {
    const row = Math.floor(index / PER_ROW), column = index % PER_ROW;
    const left = KEYS_LEFT + column * pitch + 0.8;
    const windowTop = 62 + talentOffset + row * 46;
    return { slot: key.slot, key, number: index + 1, ledWindow: { left: left, top: windowTop, width: keyWidth, height: 17 }, paddle: { left: left, top: windowTop + 19, width: keyWidth, height: 18 } };
  });
  return {
    producer, units, height: faceHeight,
    ident: { left: 13, top: 9, width: 47, height: faceHeight - 92 },
    screen: { left: KEYS_LEFT, top: 7, width: KEYS_RIGHT - KEYS_LEFT, height: 50 },
    talent: producer ? { left: KEYS_LEFT, top: 61, width: KEYS_RIGHT - KEYS_LEFT, height: 42 } : null,
    keys,
    ticker: { left: KEYS_LEFT, top: 155 + talentOffset, width: KEYS_RIGHT - KEYS_LEFT, height: 9 },
    productionSelector: { left: ZONE_LEFT, top: 7, width: ZONE_RIGHT - ZONE_LEFT, height: 10 },
    map: { left: ZONE_LEFT, top: 19, width: ZONE_RIGHT - ZONE_LEFT, height: faceHeight - 19 - 64 },
    pad: { left: ZONE_LEFT, top: faceHeight - 60, width: 47, height: 47 },
    knobs: { left: ZONE_LEFT + 52, top: faceHeight - 60, width: ZONE_RIGHT - ZONE_LEFT - 52, height: 47 },
    microphoneTop: faceHeight - 80,
  };
}

/** The keypad legends (row by row) and the action of each key. */
export const PAD: [string, string][] = [
  ['HERE', 'here'], ['▲', 'up'], ['THERE', 'there'], ['ZM+', 'zin'],
  ['◀', 'left'], ['OK', 'ok'], ['▶', 'right'], ['ZM−', 'zout'],
  ['WORLD', 'every'], ['▼', 'down'], ['ME', 'me'], ['MAP', 'map'],
  ['◀PRD', 'prdprev'], ['ACK', 'ack'], ['PRD▶', 'prdnext'], ['PLAY', 'play'],
];

/** The elements of a drawn faceplate that `view.ts` updates. */
export interface FaceHandles {
  svg: SVGSVGElement;
  layout: M26Layout;
  keys: Map<number, SVGGElement>;
  legends: Map<number, SVGGElement>;
  screen: SVGSVGElement;
  map: SVGSVGElement;
  productionSelector: SVGGElement;
  ticker: SVGGElement;
  talent: SVGGElement | null;
  ident: SVGGElement;
  pad: Map<string, SVGGElement>;
}

/** The counter for unique clip-path ids. */
let clipSequence = 0;

/** Gives a line of LED text. It scrolls back and forth when it does not fit (a CSS (Cascading Style Sheets) marquee on the text). */
export function ledLine(text: string, left: number, top: number, width: number, fontSize: number, className: string, scroll: boolean, anchor: 'start' | 'middle' | 'end' = 'middle'): SVGElement {
  if (!scroll) {
    const anchorHorizontal = anchor === 'middle' ? left + width / 2 : anchor === 'end' ? left + width : left;
    return svg('text', { x: roundToHundredths(anchorHorizontal), y: roundToHundredths(top), class: className, 'font-size': fontSize, 'text-anchor': anchor }, text);
  }
  const id = `m26c${++clipSequence}`;
  const textWidth = Array.from(text).length * fontSize * 0.6;
  const group = svg('g', { 'clip-path': `url(#${id})` },
    svg('clipPath', { id }, svg('rect', { x: roundToHundredths(left), y: roundToHundredths(top - fontSize), width: roundToHundredths(width), height: roundToHundredths(fontSize * 1.4) })));
  const textElement = svg('text', { x: roundToHundredths(left), y: roundToHundredths(top), class: `${className} m26-mq`, 'font-size': fontSize, 'text-anchor': 'start',
    style: `--dx:${roundToHundredths(-(textWidth - width + 0.6))}px;--dur:${roundToHundredths(Math.max(3, textWidth / 4))}s` }, text);
  group.append(textElement);
  return group;
}

/** Gives the 3-line LED window of one key: status LED + emoji + mnemonic / name / role. */
export function legendGroup(cell: KeyCell, legendText: KeyLegend): SVGGElement {
  const { left: left, top: top, width: width } = cell.ledWindow;
  const fontSize = LED_FONT_SIZE;
  const group = svg('g', { class: 'm26-legend' });
  group.append(
    ledLine(legendText.top, left + 1, top + 5, width - 2, fontSize * 0.92, 'm26-led m26-mn', false, 'end'),
    ...(legendText.emoji ? [svg('text', { x: roundToHundredths(left + 3.4), y: roundToHundredths(top + 5.1), class: 'm26-emoji', 'font-size': 3.4 }, legendText.emoji)] : []),
    ledLine(legendText.name, left + 0.6, top + 10.4, width - 1.2, fontSize, 'm26-led m26-name', legendText.scrollName),
    ledLine(legendText.role, left + 0.6, top + 15.3, width - 1.2, fontSize * 0.84, 'm26-led m26-role', legendText.scrollRole));
  return group;
}

/** Draws one key: its LED window, its paddle and its title. */
function keyCell(cell: KeyCell, legendText: KeyLegend, title: string): { group: SVGGElement; legend: SVGGElement } {
  const key = cell.key;
  const group = svg('g', { class: `wb-key m26-key k-${key.kind}`, 'data-slot': cell.slot, role: 'button',
    'aria-label': `${cell.number} ${legendText.full}`.trim() });
  const { left: left, top: top, width: width, height: height } = cell.ledWindow;
  const paddle = cell.paddle;
  const legend = legendGroup(cell, legendText);
  group.append(svg('title', {}, title),
    svg('rect', { x: roundToHundredths(left - 0.4), y: roundToHundredths(top - 0.4), width: roundToHundredths(width + 0.8), height: roundToHundredths(height + 0.8), rx: 1, class: 'm26-bezel' }),
    svg('rect', { x: roundToHundredths(left), y: roundToHundredths(top), width: roundToHundredths(width), height: roundToHundredths(height), rx: 0.7, class: 'm26-win' }),
    svg('rect', { x: roundToHundredths(left + 0.9), y: roundToHundredths(top + 1.2), width: 2, height: 2, class: 'wb-sled' }),
    legend,
    svg('rect', { x: roundToHundredths(paddle.left - 0.6), y: roundToHundredths(paddle.top - 0.6), width: roundToHundredths(paddle.width + 1.2), height: roundToHundredths(paddle.height + 1.2), rx: 0.8, fill: '#0b0b0c' }),
    svg('path', { class: 'wb-paddle', d: `M ${roundToHundredths(paddle.left)} ${roundToHundredths(paddle.top + 2)} L ${roundToHundredths(paddle.left + paddle.width)} ${roundToHundredths(paddle.top + 2)} ` +
      `L ${roundToHundredths(paddle.left + paddle.width - 0.8)} ${roundToHundredths(paddle.top + paddle.height)} L ${roundToHundredths(paddle.left + 0.8)} ${roundToHundredths(paddle.top + paddle.height)} Z` }),
    svg('rect', { class: 'wb-paddle-top', x: roundToHundredths(paddle.left), y: roundToHundredths(paddle.top), width: roundToHundredths(paddle.width), height: 4, rx: 0.6 }),
    svg('text', { x: roundToHundredths(paddle.left + paddle.width / 2), y: roundToHundredths(paddle.top + paddle.height + 4.2), class: 'wb-silk wb-num', 'text-anchor': 'middle' },
      String(cell.number), svg('tspan', { class: 'wb-fn', dx: 0.8 }, keyMode(key))));
  return { group: group, legend };
}

/** Draws one knob with its label. */
function knob(group: SVGGElement, centreHorizontal: number, ky: number, label: string) {
  group.append(svg('text', { x: centreHorizontal, y: ky - 7, class: 'wb-silk', 'text-anchor': 'middle' }, label));
  for (let index = 0; index <= 10; index++) {
    const angle = (-135 + index * 27) * Math.PI / 180;
    group.append(svg('line', { x1: roundToHundredths(centreHorizontal + Math.sin(angle) * 5.6), y1: roundToHundredths(ky - Math.cos(angle) * 5.6),
      x2: roundToHundredths(centreHorizontal + Math.sin(angle) * 6.6), y2: roundToHundredths(ky - Math.cos(angle) * 6.6), stroke: '#2a2c2f', 'stroke-width': 0.35 }));
  }
  group.append(svg('circle', { cx: centreHorizontal, cy: ky, r: 4.6, fill: 'url(#wb-knob)', stroke: '#070707', 'stroke-width': 0.5 }),
    svg('line', { x1: centreHorizontal, y1: ky - 3.8, x2: centreHorizontal + 1.2, y2: ky - 1.9, stroke: '#eee', 'stroke-width': 0.7, 'stroke-linecap': 'round' }));
}

/** Screen bezel: dark glass framed by the old vent slots (a nod to the grille it replaces). */
/** Draws a screen bezel. */
function bezel(group: SVGGElement, box: Box, className: string) {
  group.append(svg('rect', { x: roundToHundredths(box.left - 1.6), y: roundToHundredths(box.top - 1.6), width: roundToHundredths(box.width + 3.2), height: roundToHundredths(box.height + 3.2), rx: 2.2, class: 'm26-frame' }),
    svg('rect', { x: roundToHundredths(box.left - 0.5), y: roundToHundredths(box.top - 0.5), width: roundToHundredths(box.width + 1), height: roundToHundredths(box.height + 1), rx: 1.2, class: `m26-glass ${className}` }));
}

/** Draws the faceplate and gives the elements to update. Why: `view.ts` builds the panel with it. */
export function renderFace(station: Station, producer: boolean, legendOf: (key: StationKey, maximumCharacters: number) => KeyLegend,
  titleOf: (key: StationKey) => string): FaceHandles {
  const layout = layoutM2026(station, producer);
  const faceHeight = layout.height;
  const model = producer ? 'M2026P' : 'M2026';
  const root = svg('svg', { viewBox: `0 0 ${RACK_WIDTH} ${roundToHundredths(faceHeight)}`, class: `wb-panel m26-panel${producer ? ' m26-producer' : ''}`,
    role: 'group', 'aria-label': `${model} ${station.mnemonic}`, preserveAspectRatio: 'xMidYMin meet' }, definitions());
  root.querySelector('defs')!.append(
    svg('pattern', { id: 'm26-slots', width: 9, height: 4.2, patternUnits: 'userSpaceOnUse' },
      svg('rect', { x: 1, y: 1, width: 7, height: 2.2, rx: 1.1, fill: '#3d4044', opacity: 0.55 })),
    svg('radialGradient', { id: 'm26-sea', cx: 0.42, cy: 0.38, r: 0.7 },
      svg('stop', { offset: 0, 'stop-color': '#0f2c3a' }), svg('stop', { offset: 1, 'stop-color': '#04121a' })));
  const group = svg('g', { class: 'wb-unit wb-rack' });
  group.append(svg('rect', { x: 0, y: 0, width: RACK_WIDTH, height: faceHeight, rx: 1.6, fill: 'url(#wb-face)', stroke: '#7d8185', 'stroke-width': 0.7 }),
    svg('rect', { x: 0, y: 0, width: RACK_WIDTH, height: faceHeight, fill: 'url(#wb-brush)', opacity: 0.5 }));
  rackEars(group, 0, faceHeight);
  // The vent-slot texture around the screen (the grille that it replaced).
  group.append(svg('rect', { x: layout.screen.left - 4, y: 2.5, width: layout.screen.width + 8, height: layout.screen.height + 9, fill: 'url(#m26-slots)', opacity: 0.6 }));
  bezel(group, layout.screen, 'm26-said-glass');
  if (layout.talent) bezel(group, layout.talent, 'm26-talent-glass');
  bezel(group, layout.map, 'm26-map-glass');
  bezel(group, layout.ticker, 'm26-ticker-glass');
  // The nested screens (with their own coordinate systems).
  const screen = svg('svg', { x: layout.screen.left, y: layout.screen.top, width: layout.screen.width, height: layout.screen.height,
    viewBox: `0 0 ${layout.screen.width} ${layout.screen.height}`, class: 'm26-screen', overflow: 'hidden' });
  const map = svg('svg', { x: layout.map.left, y: layout.map.top, width: layout.map.width, height: layout.map.height,
    viewBox: `0 0 ${layout.map.width} ${roundToHundredths(layout.map.height)}`, class: 'm26-map', overflow: 'hidden' });
  const talent = layout.talent ? svg('g', { class: 'm26-talent' }) : null;
  const ticker = svg('g', { class: 'm26-ticker' });
  const productionSelector = svg('g', { class: 'm26-prod' });
  const ident = svg('g', { class: 'm26-ident', role: 'button', 'aria-label': 'Station name (click to set your name and emoji)' });
  group.append(screen, map, ticker, productionSelector, ident);
  if (talent) group.append(talent);
  // Identity, microphone, keypad, knobs, badge.
  microphoneBlock(group, layout.microphoneTop);
  const pad = new Map<string, SVGGElement>();
  PAD.forEach(([label, act], index) => {
    const left = layout.pad.left + (index % 4) * 11.8, top = layout.pad.top + Math.floor(index / 4) * 11.8;
    const button = svg('g', { class: `m26-pad a-${act}`, role: 'button', 'aria-label': label, 'data-act': act },
      svg('rect', { x: left - 0.5, y: top - 0.5, width: 11, height: 11, rx: 1, fill: '#2c2e31' }),
      svg('rect', { x: left, y: top, width: 10, height: 10, rx: 0.9, class: 'm26-padcap' }),
      svg('text', { x: left + 5, y: top + 6.3, class: 'm26-padtxt', 'text-anchor': 'middle',
        'font-size': Array.from(label).length > 3 ? 2.3 : label.length > 1 ? 2.8 : 4 }, label));
    pad.set(act, button);
    group.append(button);
  });
  const knobsLeft = layout.knobs.left;
  knob(group, knobsLeft + 7, layout.knobs.top + 10, 'SPEAKER');
  knob(group, knobsLeft + 26, layout.knobs.top + 10, 'MIC');
  group.append(svg('circle', { cx: knobsLeft + 45, cy: layout.knobs.top + 10, r: 3.4, fill: '#1a1b1d', stroke: '#e0e2e4', 'stroke-width': 0.7 }),
    svg('circle', { cx: knobsLeft + 45, cy: layout.knobs.top + 10, r: 1.5, fill: '#000' }),
    svg('text', { x: knobsLeft + 45, y: layout.knobs.top + 3, class: 'wb-silk', 'text-anchor': 'middle' }, 'HEADSET'),
    svg('rect', { x: knobsLeft + 2, y: layout.knobs.top + 26, width: 14, height: 6, rx: 0.8, fill: 'none', stroke: '#2a2c2f', 'stroke-width': 0.6 }),
    svg('text', { x: knobsLeft + 9, y: layout.knobs.top + 30.4, class: 'wb-badge', 'text-anchor': 'middle' }, 'WBS'),
    svg('text', { x: knobsLeft + 19, y: layout.knobs.top + 30.6, class: 'wb-modeltxt' }, model),
    svg('text', { x: knobsLeft + 2, y: layout.knobs.top + 37, class: 'wb-silk' }, producer ? 'MICROCOM 2026 PRODUCER' : 'MICROCOM 2026'));
  // Keys.
  const keys = new Map<number, SVGGElement>();
  const legends = new Map<number, SVGGElement>();
  const maximumCharacters = ledChars(layout.keys[0].ledWindow.width - 1.2, LED_FONT_SIZE);
  for (const cell of layout.keys) {
    const { group: keyGroup, legend } = keyCell(cell, legendOf(cell.key, maximumCharacters), titleOf(cell.key));
    keys.set(cell.slot, keyGroup);
    legends.set(cell.slot, legend);
    group.append(keyGroup);
  }
  root.append(group);
  return { svg: root, layout: layout, keys, legends, screen, map, productionSelector: productionSelector, ticker, talent, ident, pad };
}

/** Replace a key's legend in place (people metadata changed). */
export function updateLegend(handles: FaceHandles, slot: number, legendText: KeyLegend) {
  const old = handles.legends.get(slot);
  const cell = handles.layout.keys.find(key => key.slot === slot);
  if (!old || !cell) return;
  const replacement = legendGroup(cell, legendText);
  old.replaceWith(replacement);
  handles.legends.set(slot, replacement);
  handles.keys.get(slot)?.setAttribute('aria-label', `${cell.number} ${legendText.full}`.trim());
}

export { keyLegend };
