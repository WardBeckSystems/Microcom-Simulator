/**
 * The controller of the MicroCOM 2026 station and producer panels.
 *
 * - It owns the faceplate and its live parts: the 'recently said' screen, the map, the LED ticker, the production
 *   selector and the talent strip.
 * - It keeps them the same as the store.
 * - KeypanelView (src/matrix/keypanel.ts) embeds it for the panel models M2026 / M2026P and binds the paddle keys.
 *
 * Why a separate file: the 2026 panel is one job, apart from the classic key panels. `panel/main.ts` sets m2026Env.
 */
import { formatFacility } from '../matrix/dom';
import { roundToHundredths, svg } from '../matrix/panelSvg';
import type { Store, StoreTopic } from '../matrix/store';
import { vuSegments } from '../matrix/turret';
import { LISTEN_KINDS, TALK_KINDS, type SaidItem, type Station, type StationKey } from '../matrix/types';
import type { MatrixClient } from '../matrix/ws';
import { renderFace, updateLegend, type FaceHandles } from './face';
import { keyLegend, keyTarget } from './labels';
import { StationMap } from './map';
import { SaidScreen } from './screen';
import { clipSource } from '../local/mode';
import { askText } from '../ask-text';

/** The page hooks (the panel page sets them). `audioOn` gives true when the intercom audio of the station is live now. */
export const microcomEnvironment = {
  audioOn: (_globalPortId: number) => true,          // Unknown (matrix page): never mark items as missed.
};

/** The number of VU (Volume Unit) segments on a talent tile. */
const VU_SEGMENT_COUNT = 10;

/** The built panel: its SVG (Scalable Vector Graphics), its key elements, and extra elements to bind to key slots. */
export interface BuiltPanel { svg: SVGSVGElement; keys: Map<number, SVGGElement>; extra: [Element, number][] }

/** One MicroCOM 2026 panel. Why: the 2026 panels show people, places and history beside the keys. */
export class M2026View {
  readonly producer: boolean;
  facility: number;
  readonly screen: SaidScreen;
  readonly map: StationMap;
  private face: FaceHandles | null = null;
  private station: Station | null = null;
  private unsubscribe: () => void;
  private animationFrame = 0;
  private dirty = new Set<string>();
  private talentElements: { globalPortId: number; tile: SVGGElement; segments: SVGRectElement[]; slot: number | null; pad: SVGGElement }[] = [];
  private allButton: SVGGElement | null = null;
  private requested = new Set<number>();
  private highlightTimer: ReturnType<typeof setTimeout> | null = null;

  /** Makes the screen and the map of station `port`, subscribes to the store and asks for the history. */
  constructor(private store: Store, private client: MatrixClient, readonly globalPortId: number, model: string) {
    this.producer = model === 'M2026P';
    this.facility = store.facilityOf(globalPortId);
    const token = new URLSearchParams(location.search).get('k');
    this.screen = new SaidScreen(store, {
      globalPortId: globalPortId, producer: this.producer, facility: () => this.facility,
      clipUrl: id => clipSource(id, token),
    });
    this.map = new StationMap(store, globalPortId, this.facility, this.producer ? 'there' : 'here');
    this.map.onPick = port => this.highlightKeysFor(port);
    this.map.onFacility = facility => this.setFacility(facility, false);
    this.unsubscribe = store.subscribe((topic, data) => this.onStore(topic, data));
    this.requestHistory();
    if (store.role.admin) client.send({ t: 'near' });
  }

  /** Stops the subscriptions, the animation, the screen and the map. */
  dispose() {
    this.unsubscribe();
    cancelAnimationFrame(this.animationFrame);
    this.screen.dispose();
    this.map.dispose();
  }

  // ---- Data requests ---------------------------------------------------------------------------------
  /** Asks the engine for the history of this station (or of the whole production for an admin producer). */
  private requestHistory(force = false) {
    if (!this.store.connected) return;
    if (force) this.requested.clear();
    const ports = this.producer && this.store.role.admin
      ? this.store.facilityPorts(this.facility).filter(port => port.kind === 'panel' || port.kind === 'ifb' || port.kind === 'remote').map(port => port.gid)
      : [this.globalPortId];
    for (const port of ports) {
      if (this.requested.has(port)) continue;
      if (this.client.send({ t: 'history', gid: port })) this.requested.add(port);
    }
  }

  /** Shows production f on the selector, the screen and (when `moveMap`) the map. */
  setFacility(facility: number, moveMap = true) {
    const count = this.store.facilityCount;
    this.facility = ((facility % count) + count) % count;
    if (moveMap) this.map.setFacility(this.facility);
    this.requestHistory();
    this.screen.refresh();
    this.drawProduction();
  }

  // ---- Build -------------------------------------------------------------------------------------------
  /** Draws the faceplate for `station` and mounts its screens. Why: KeypanelView calls it on each station change. */
  build(station: Station): BuiltPanel {
    this.station = station;
    this.screen.dispose();
    const legendOf = (key: StationKey, maximum: number) => {
      const target = keyTarget(key);
      return keyLegend(key, target ? this.store.meta.get(target) : undefined, maximum);
    };
    const titleOf = (key: StationKey) => {
      const target = keyTarget(key);
      const person = target ? this.store.meta.get(target) : undefined;
      const who = person?.name ? `${person.emoji ?? ''} ${person.name}${person.role ? ` — ${person.role}` : ''}` : '';
      const to = key.kind === 'bus' && target ? this.store.portName(target) : key.kind === 'ext' ? (key.targets ?? []).map(target => this.store.portName(target)).join(', ') : '';
      return [`${key.name.trim()} ${key.kind === 'bus' ? key.mode ?? '' : key.kind}`.trim(), who, to && `→ ${to}`].filter(Boolean).join('\n');
    };
    const handles = renderFace(station, this.producer, legendOf, titleOf);
    this.face = handles;
    this.screen.mount(handles.screen);
    this.map.mount(handles.map);
    this.screen.onChange = () => this.drawTicker();
    handles.ident.addEventListener('click', () => this.editIdentity());
    for (const [act, button] of handles.pad) {
      button.addEventListener('pointerdown', event => {
        event.preventDefault();
        button.classList.add('down');
        setTimeout(() => button.classList.remove('down'), 140);
        this.act(act);
      });
    }
    handles.productionSelector.addEventListener('pointerdown', event => {
      const action = (event.target as Element).closest('[data-act]')?.getAttribute('data-act');
      if (action === 'prev') this.setFacility(this.facility - 1);
      else if (action === 'next') this.setFacility(this.facility + 1);
      else if (action === 'home') this.setFacility(this.store.facilityOf(this.globalPortId));
    });
    const extra = this.drawTalent();
    this.drawIdent();
    this.drawProduction();
    this.drawTicker();
    this.updateCalling();
    return { svg: handles.svg, keys: handles.keys, extra };
  }

  /** Does the keypad and keyboard navigation (arrows move on the map, PgUp/PgDn step the screen). */
  act(action: string) {
    switch (action) {
      case 'prdprev': this.setFacility(this.facility - 1); break;
      case 'prdnext': this.setFacility(this.facility + 1); break;
      case 'ack': this.screen.acknowledgeAll(); break;
      case 'play': this.screen.togglePlay(); break;
      case 'older': this.screen.step(-1); break;
      case 'newer': this.screen.step(1); break;
      default: this.map.act(action);
    }
  }

  /** Keyboard: returns true when the key was a navigation key. */
  onKey(event: KeyboardEvent): boolean {
    const map: Record<string, string> = {
      ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', Enter: 'ok', '+': 'zin', '=': 'zin',
      '-': 'zout', h: 'here', t: 'there', w: 'every', m: 'map', e: 'me', p: 'play', k: 'ack', PageUp: 'older', PageDown: 'newer',
      '[': 'prdprev', ']': 'prdnext',
    };
    const action = map[event.key];
    if (!action) return false;
    this.act(action);
    return true;
  }

  // ---- Store -------------------------------------------------------------------------------------------
  /** Handles a store change: marks the parts to draw again. */
  private onStore(topic: StoreTopic, data: unknown) {
    switch (topic) {
      case 'snapshot': this.requestHistory(true); this.schedule('legends', 'map', 'ident', 'prod', 'screen'); if (this.store.role.admin) this.client.send({ t: 'near' }); break;
      case 'conn': if (this.store.connected) this.requestHistory(true); break;
      case 'routes': this.schedule('map', 'ticker', 'talent', 'calling'); break;
      case 'levels': this.schedule('vu'); break;
      case 'meta': this.schedule('legends', 'map', 'ident', 'prod', 'screen', 'ticker', 'talentname'); break;
      case 'near': this.schedule('map'); break;
      case 'said': {
        if (data && typeof data === 'object' && 'id' in (data as SaidItem)) {
          const it = data as SaidItem;
          const mine = it.dsts.includes(this.globalPortId);
          this.screen.noteLive(it, mine ? microcomEnvironment.audioOn(this.globalPortId) : true);
        }
        this.screen.refresh();
        this.drawTicker();
        break;
      }
    }
  }

  /** Draws the marked parts in the next animation frame. */
  private schedule(...parts: string[]) {
    for (const part of parts) this.dirty.add(part);
    if (this.animationFrame) return;
    this.animationFrame = requestAnimationFrame(() => {
      this.animationFrame = 0;
      const dirty = this.dirty;
      this.dirty = new Set();
      if (dirty.has('legends')) this.updateLegends();
      if (dirty.has('map')) this.map.render();
      if (dirty.has('screen')) this.screen.refresh();
      if (dirty.has('ident')) this.drawIdent();
      if (dirty.has('prod')) this.drawProduction();
      if (dirty.has('ticker')) this.drawTicker();
      if (dirty.has('talentname') && this.station) this.drawTalent();
      if (dirty.has('talent') || dirty.has('vu')) this.updateTalent();
      if (dirty.has('calling')) this.updateCalling();
    });
  }

  /** Updates the LED legends of the keys. */
  private updateLegends() {
    const face = this.face, station = this.station;
    if (!face || !station) return;
    const maximum = Math.max(1, Math.floor((face.layout.keys[0].ledWindow.width - 1.2) / (3.1 * 0.6)));
    for (const cell of face.layout.keys) {
      const target = keyTarget(cell.key);
      updateLegend(face, cell.slot, keyLegend(cell.key, target ? this.store.meta.get(target) : undefined, maximum));
    }
  }

  /** Keys whose target is talking to this station get the 'calling' glow. */
  private updateCalling() {
    const face = this.face;
    if (!face) return;
    for (const cell of face.layout.keys) {
      const target = keyTarget(cell.key);
      const route = target ? this.store.route(target, this.globalPortId) : undefined;
      face.keys.get(cell.slot)?.classList.toggle('calling', !!route && route.gain > 0 && TALK_KINDS.has(route.kind));
    }
  }

  /** Highlights the keys that reach station g for 2.5 s. Why: a pick on the map shows its keys. */
  private highlightKeysFor(port: number) {
    const face = this.face;
    if (!face) return;
    if (this.highlightTimer) clearTimeout(this.highlightTimer);
    for (const cell of face.layout.keys) face.keys.get(cell.slot)?.classList.toggle('m26-hl', keyTarget(cell.key) === port || !!cell.key.targets?.includes(port));
    this.highlightTimer = setTimeout(() => { for (const keyElement of face.keys.values()) keyElement.classList.remove('m26-hl'); }, 2500);
  }

  /** Asks for the name and the emoji of this panel and sends them. */
  private async editIdentity() {
    const person = this.store.personOf(this.globalPortId);
    const name = await askText('Your name on this panel (shown on other stations’ keys and maps):', person.name ?? '');
    if (name === null) return;
    const emoji = await askText('Your emoji:', person.emoji ?? '🎧');
    if (emoji === null) return;
    this.client.send({ t: 'meta', gid: this.globalPortId, meta: { name: name.trim(), emoji: emoji.trim() } });
  }

  // ---- Small displays ------------------------------------------------------------------------------------
  /** Draws the identity area: emoji, name, role and production. */
  private drawIdent() {
    const face = this.face, station = this.station;
    if (!face || !station) return;
    const { left: left, top: top, width: width } = face.layout.ident;
    const person = this.store.personOf(this.globalPortId);
    const facilityData = this.store.facilityMeta.get(station.facility);
    const name = person.name ?? (station.mnemonic.trim() || station.label);
    face.ident.replaceChildren(
      svg('rect', { x: left, y: top, width: width, height: 42, rx: 1.4, class: 'm26-ident-bg' }),
      svg('text', { x: left + 2, y: top + 10, class: 'm26-ident-emoji' }, person.emoji ?? '🎧'),
      svg('text', { x: left + 2, y: top + 17.5, class: 'm26-ident-name' }, clip(name, 15)),
      svg('text', { x: left + 2, y: top + 22.5, class: 'm26-ident-role' }, clip(person.role ?? '', 20)),
      svg('text', { x: left + 2, y: top + 28, class: 'm26-ident-sub' }, `${station.label} · ${station.mnemonic.trim()}`),
      svg('text', { x: left + 2, y: top + 32.5, class: 'm26-ident-sub' }, clip(facilityData?.name ?? formatFacility(station.facility), 22)),
      svg('text', { x: left + 2, y: top + 37, class: 'm26-ident-sub' }, clip([person.location?.room, person.location?.row !== undefined ? `row ${person.location.row}` : '', person.location?.seat !== undefined ? `seat ${person.location.seat}` : ''].filter(Boolean).join(' · '), 24)),
      svg('text', { x: left + width - 1.5, y: top + 5, class: 'm26-ident-edit', 'text-anchor': 'end' }, '✎'));
  }

  /** Draws the production selector. */
  private drawProduction() {
    const face = this.face;
    if (!face) return;
    const { left: left, top: top, width: width, height: height } = face.layout.productionSelector;
    const facilityData = this.store.facilityMeta.get(this.facility);
    const home = this.facility === this.store.facilityOf(this.globalPortId);
    const text = `${formatFacility(this.facility)} · ${facilityData?.name ?? ''}${facilityData?.site ? ` · ${facilityData.site}` : ''}`;
    face.productionSelector.replaceChildren(
      svg('rect', { x: left - 0.5, y: top - 0.5, width: width + 1, height: height + 1, rx: 1.2, class: 'm26-frame' }),
      svg('rect', { x: left, y: top, width: width, height: height, rx: 0.8, class: 'm26-win' }),
      svg('g', { 'data-act': 'prev', class: 'm26-btn' }, svg('rect', { x: left, y: top, width: 9, height: height, class: 'm26-hit' }),
        svg('text', { x: left + 4.5, y: top + height / 2 + 1.5, class: 'm26-led m26-prod-arrow', 'text-anchor': 'middle' }, '◀')),
      svg('g', { 'data-act': 'next', class: 'm26-btn' }, svg('rect', { x: left + width - 9, y: top, width: 9, height: height, class: 'm26-hit' }),
        svg('text', { x: left + width - 4.5, y: top + height / 2 + 1.5, class: 'm26-led m26-prod-arrow', 'text-anchor': 'middle' }, '▶')),
      svg('g', { 'data-act': 'home', class: 'm26-btn' },
        svg('text', { x: left + width / 2, y: top + height / 2 + 1.3, class: `m26-led m26-prod-t${home ? '' : ' away'}`, 'text-anchor': 'middle' }, clip(text, 34))));
  }

  /** Draws the LED ticker: who this station talks to, who it hears, and the count of items. */
  private drawTicker() {
    const face = this.face;
    if (!face) return;
    const { left: left, top: top, width: width, height: height } = face.layout.ticker;
    const store = this.store, port = this.globalPortId;
    const nameOf = (other: number) => {
      const person = store.personOf(other);
      const mnemonic = store.port(other)?.mnemonic.trim();
      return person.name ? `${person.emoji ?? ''}${person.name.split(' ')[0]}${mnemonic ? ` (${mnemonic})` : ''}` : store.portName(other);
    };
    const outgoing = (store.routesBySource.get(port) ?? []).filter(route => route.gain > 0 && TALK_KINDS.has(route.kind) && route.destination !== port).map(route => route.destination);
    const incoming = (store.routesByDestination.get(port) ?? []).filter(route => route.gain > 0 && (TALK_KINDS.has(route.kind) || LISTEN_KINDS.has(route.kind) || route.kind === 'pgm') && route.source !== port).map(route => route.source);
    const itemCount = this.screen.items.length;
    const parts = [
      outgoing.length ? `▶ TALKING TO ${outgoing.map(nameOf).join(', ')}` : '▶ TALK: no key on',
      incoming.length ? `◀ HEARING ${incoming.map(nameOf).join(', ')}` : '◀ HEARING: nobody',
      `${itemCount} said in 10 min`,
    ];
    const text = parts.join('   ·   ');
    const fontSize = 3.6;
    const scroll = Array.from(text).length * fontSize * 0.6 > width - 2;
    const lineElement = scroll
      ? (() => {
        const id = `m26tk${this.globalPortId}`;
        const textWidth = Array.from(text).length * fontSize * 0.6;
        return svg('g', { 'clip-path': `url(#${id})` }, svg('clipPath', { id }, svg('rect', { x: left + 1, y: top, width: width - 2, height: height })),
          svg('text', { x: left + 1, y: top + height / 2 + 1.3, class: 'm26-led m26-ticker-t m26-mq', 'font-size': fontSize,
            style: `--dx:${roundToHundredths(-(textWidth - width + 3))}px;--dur:${roundToHundredths(Math.max(4, textWidth / 6))}s` }, text));
      })()
      : svg('text', { x: left + 1.5, y: top + height / 2 + 1.3, class: 'm26-led m26-ticker-t', 'font-size': fontSize }, text);
    face.ticker.replaceChildren(lineElement);
    face.ticker.classList.toggle('live', outgoing.length > 0);
  }

  // ---- Producer talent strip --------------------------------------------------------------------------
  /** Gives the IFB (Interruptible Foldback) ports (at most 8) of this production. */
  private talentPorts(): number[] {
    return this.store.facilityPorts(this.store.facilityOf(this.globalPortId)).filter(port => port.kind === 'ifb').map(port => port.gid).slice(0, 8);
  }

  /** Gives the key slot of this station that talks to talent t, or null. */
  private ifbSlot(talent: number): number | null {
    const key = this.station?.keys.find(key => (key.kind === 'bus' && key.target === talent && (key.mode ?? '').includes('T'))
      || (key.kind === 'ext' && key.targets?.length === 1 && key.targets[0] === talent));
    return key ? key.slot : null;
  }

  /** Draws the talent strip and gives the elements to bind to key slots. */
  private drawTalent(): [Element, number][] {
    const face = this.face;
    if (!face?.talent) return [];
    const box = face.layout.talent!;
    const ports = this.talentPorts();
    const allWidth = 18;
    const textWidth = (box.width - allWidth - 2) / 8;
    this.talentElements = [];
    const kids: SVGElement[] = [];
    ports.forEach((port, index) => {
      const left = box.left + 1 + index * textWidth, tileTop = box.top + 1;
      const person = this.store.personOf(port);
      const portInformation = this.store.port(port);
      const slot = this.ifbSlot(port);
      const tile = svg('g', { class: 'm26-tal', 'data-gid': port });
      tile.append(svg('title', {}, `${person.emoji ?? ''} ${person.name ?? portInformation?.mnemonic ?? ''} — ${person.role ?? ''} (${portInformation?.label ?? ''})${slot === null ? '\nNo key on this panel talks to this IFB' : ''}`),
        svg('rect', { x: left + 0.3, y: tileTop, width: textWidth - 0.6, height: box.height - 2, rx: 1, class: 'm26-tal-bg' }),
        svg('text', { x: left + 1.5, y: tileTop + 5, class: 'm26-tal-emoji' }, person.emoji ?? '🎤'),
        svg('text', { x: left + 6, y: tileTop + 5, class: 'm26-led m26-tal-name' }, clip((person.name ?? portInformation?.mnemonic ?? '').split(' ')[0], 9)),
        svg('text', { x: left + 1.5, y: tileTop + 9.2, class: 'm26-tal-sub' }, `${portInformation?.mnemonic.trim() ?? ''} · ${clip(person.role ?? '', 10)}`));
      const segments: SVGRectElement[] = [];
      const segmentWidth = (textWidth - 3) / VU_SEGMENT_COUNT;
      for (let segment = 0; segment < VU_SEGMENT_COUNT; segment++) {
        const zone = segment >= VU_SEGMENT_COUNT - 2 ? 'r' : segment >= VU_SEGMENT_COUNT - 4 ? 'y' : 'g';
        const bar = svg('rect', { x: roundToHundredths(left + 1.5 + segment * segmentWidth), y: tileTop + 11, width: roundToHundredths(segmentWidth - 0.5), height: 3.2, class: `tu-seg ${zone}` });
        segments.push(bar);
        tile.append(bar);
      }
      const lamps = ['MIC', 'CGH', 'IFB', 'PGM'];
      const lampWidth = (textWidth - 3) / 4;
      lamps.forEach((lamp, lampNumber) => {
        tile.append(svg('rect', { x: roundToHundredths(left + 1.5 + lampNumber * lampWidth), y: tileTop + 16, width: roundToHundredths(lampWidth - 0.6), height: 2.6, rx: 0.4, class: `m26-lamp l-${lamp.toLowerCase()}` }),
          svg('text', { x: roundToHundredths(left + 1.5 + lampNumber * lampWidth + (lampWidth - 0.6) / 2), y: tileTop + 21.4, class: 'm26-tal-l', 'text-anchor': 'middle' }, lamp));
      });
      // The IFB talk paddle. The keypanel binds it to the key of this station for the IFB, if there is one.
      const paddleLeft = left + 3, paddleTop = tileTop + 23.5, paddleWidth = textWidth - 6, paddleHeight = 12.5;
      const pad = svg('g', { class: `wb-key m26-talk${slot === null ? ' k-empty' : ''}`, role: 'button', 'aria-label': `Talk to ${person.name ?? portInformation?.label}` },
        svg('rect', { x: roundToHundredths(paddleLeft - 0.5), y: roundToHundredths(paddleTop - 0.5), width: roundToHundredths(paddleWidth + 1), height: paddleHeight + 1, rx: 0.8, fill: '#0b0b0c' }),
        svg('path', { class: 'wb-paddle', d: `M ${roundToHundredths(paddleLeft)} ${roundToHundredths(paddleTop + 1.5)} L ${roundToHundredths(paddleLeft + paddleWidth)} ${roundToHundredths(paddleTop + 1.5)} L ${roundToHundredths(paddleLeft + paddleWidth - 0.8)} ${roundToHundredths(paddleTop + paddleHeight)} L ${roundToHundredths(paddleLeft + 0.8)} ${roundToHundredths(paddleTop + paddleHeight)} Z` }),
        svg('rect', { class: 'wb-paddle-top', x: roundToHundredths(paddleLeft), y: roundToHundredths(paddleTop), width: roundToHundredths(paddleWidth), height: 3, rx: 0.5 }),
        svg('rect', { x: roundToHundredths(paddleLeft + paddleWidth / 2 - 1), y: roundToHundredths(paddleTop + 4.5), width: 2, height: 2, class: 'wb-sled' }),
        svg('text', { x: roundToHundredths(paddleLeft + paddleWidth / 2), y: roundToHundredths(paddleTop + 10.6), class: 'm26-talk-t', 'text-anchor': 'middle' }, slot === null ? '—' : 'TALK'));
      tile.append(pad);
      if (slot !== null) this.bindAll(pad, [slot]);
      kids.push(tile);
      this.talentElements.push({ globalPortId: port, tile, segments: segments, slot, pad });
    });
    // ALL TALENT: hold to talk to each talent for which this panel has an IFB key.
    const allLeft = box.left + box.width - allWidth - 0.5, allTop = box.top + 1;
    const slots = this.talentElements.map(tile => tile.slot).filter((slot): slot is number => slot !== null);
    const all = svg('g', { class: `wb-key m26-all${slots.length ? '' : ' k-empty'}`, role: 'button', 'aria-label': 'Talk to all talent (hold)' },
      svg('title', {}, `Hold: talk to all ${slots.length} talent IFBs this panel has keys for. Click: latch / unlatch all.`),
      svg('rect', { x: allLeft, y: allTop, width: allWidth, height: box.height - 2, rx: 1, class: 'm26-tal-bg' }),
      svg('text', { x: allLeft + allWidth / 2, y: allTop + 6, class: 'm26-led m26-all-t', 'text-anchor': 'middle' }, 'ALL'),
      svg('text', { x: allLeft + allWidth / 2, y: allTop + 10.5, class: 'm26-led m26-all-t', 'text-anchor': 'middle' }, 'TALENT'),
      svg('rect', { x: allLeft + allWidth / 2 - 1, y: allTop + 13, width: 2, height: 2, class: 'wb-sled' }),
      svg('rect', { x: allLeft + 2.5, y: allTop + 17.5, width: allWidth - 5, height: 20, rx: 0.8, fill: '#0b0b0c' }),
      svg('path', { class: 'wb-paddle', d: `M ${allLeft + 3} ${allTop + 19.5} L ${allLeft + allWidth - 3} ${allTop + 19.5} L ${allLeft + allWidth - 3.8} ${allTop + 37} L ${allLeft + 3.8} ${allTop + 37} Z` }),
      svg('rect', { class: 'wb-paddle-top', x: allLeft + 3, y: allTop + 18, width: allWidth - 6, height: 3.5, rx: 0.5 }),
      svg('text', { x: allLeft + allWidth / 2, y: allTop + 31, class: 'm26-talk-t', 'text-anchor': 'middle' }, 'IFB'));
    this.bindAll(all, slots);
    kids.push(all);
    this.allButton = all;
    face.talent.replaceChildren(...kids);
    this.updateTalent();
    return [];
  }

  /** Talk paddles (one IFB, or ALL TALENT): hold > 300 milliseconds = momentary; click = latch (all on → all off). */
  /** Makes the ALL TALENT button press all the given key slots while it is held. */
  private bindAll(button: SVGGElement, slots: number[]) {
    if (!slots.length) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let held = false;
    button.addEventListener('pointerdown', event => {
      event.preventDefault();
      (button as Element).setPointerCapture(event.pointerId);
      button.classList.add('down');
      held = false;
      timer = setTimeout(() => { held = true; for (const slot of slots) this.client.key(this.globalPortId, slot, 'press'); button.classList.add('press'); }, 300);
    });
    const end = (cancel: boolean) => {
      if (!button.classList.contains('down')) return;
      button.classList.remove('down');
      if (timer) clearTimeout(timer);
      if (held) { for (const slot of slots) this.client.key(this.globalPortId, slot, 'release'); button.classList.remove('press'); }
      else if (!cancel) {
        const allOn = slots.every(slot => this.store.isActive(this.globalPortId, slot));
        for (const slot of slots) if (allOn || !this.store.isActive(this.globalPortId, slot)) this.client.key(this.globalPortId, slot, 'toggle');
      }
    };
    button.addEventListener('pointerup', () => end(false));
    button.addEventListener('pointercancel', () => end(true));
  }

  /** Updates the talent tiles (microphone, cough, VU). */
  private updateTalent() {
    if (!this.talentElements.length) return;
    const store = this.store;
    for (const talent of this.talentElements) {
      const talentState = store.talentOf(talent.globalPortId);
      const into = store.routesByDestination.get(talent.globalPortId) ?? [];
      const ifb = into.some(route => TALK_KINDS.has(route.kind) && route.gain > 0);
      const program = into.some(route => route.kind === 'pgm' && route.gain > 0);
      const lit = vuSegments(store.levels.get(talent.globalPortId) ?? 0, VU_SEGMENT_COUNT);
      talent.segments.forEach((bar, index) => bar.classList.toggle('on', index < lit));
      const lamp = (className: string, on: boolean) => talent.tile.querySelector(`.l-${className}`)?.classList.toggle('on', on);
      lamp('mic', talentState.mic && !talentState.cough);
      lamp('cgh', talentState.cough);
      lamp('ifb', ifb);
      lamp('pgm', program);
      talent.tile.classList.toggle('talking', lit > 2 && talentState.mic && !talentState.cough);
      talent.pad.classList.toggle('latch', talent.slot !== null && store.isActive(this.globalPortId, talent.slot) === 'latch');
      talent.pad.classList.toggle('press', talent.slot !== null && store.isActive(this.globalPortId, talent.slot) === 'press');
    }
    if (this.allButton) {
      const slots = this.talentElements.map(tile => tile.slot).filter((slot): slot is number => slot !== null);
      this.allButton.classList.toggle('latch', slots.length > 0 && slots.every(slot => store.isActive(this.globalPortId, slot)));
    }
  }
}

/** Cuts a text to n characters with an ellipsis. */
const clip = (text: string, maximumLength: number) => (Array.from(text).length > maximumLength ? `${Array.from(text).slice(0, maximumLength - 1).join('')}…` : text);

