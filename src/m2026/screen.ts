/**
 * The 'recently said' screen in the old vent grille.
 *
 * - It shows the focused segment: who, when, and the caption with the word highlight during the replay.
 * - It shows the latest items, and a 10-minute scrubber with unread and missed markers.
 *
 * Why a separate file: the screen is one job, apart from its pure mathematics (`history.ts`). `view.ts` mounts it.
 */
import { roundToHundredths, svg } from '../matrix/panelSvg';
import type { Store } from '../matrix/store';
import type { SaidItem } from '../matrix/types';
import {
  activeWord, agoLabel, counts, itemAt, itemKey, itemsFor, lanes, timeToPosition, wordLines, wrap, positionToTime,
  type ReadState,
} from './history';

/** The settings of a screen. */
export interface ScreenOptions {
  /** The station of this screen (said to it or by it). A producer screen shows the whole production. */
  globalPortId: number;
  producer: boolean;
  facility: () => number;
  /** Gives the WAV (Waveform Audio File Format) URL (Uniform Resource Locator) of a segment. */
  clipUrl: (id: number) => string | Promise<string>;
}

/** The width of the focus area, in screen units. */
const FOCUS_WIDTH = 190;
/** The number of scrubber rows. */
const LANES = 3;

/** The 'recently said' screen of one panel. Why: the panel lists and plays what was said to it. */
export class SaidScreen {
  private element: SVGSVGElement | null = null;
  private width = 282; private height = 50;
  items: SaidItem[] = [];
  /** The id of the focused item; null = follow the newest. */
  focus: number | null = null;
  /** The time of the scrub cursor; null = live (right edge). */
  cursor: number | null = null;
  readState: ReadState;
  private audio: HTMLAudioElement | null = null;
  playing: number | null = null;
  private animationFrame = 0;
  private seenTimer: ReturnType<typeof setTimeout> | null = null;
  private tick: ReturnType<typeof setInterval> | null = null;
  status = '';

  constructor(private store: Store, private options: ScreenOptions) {
    this.readState = { seen: new Set(this.loadSeen()), missed: new Set() };
  }

  /** The localStorage key of the seen set of this station. */
  private get storeKey() { return `m26-seen-${this.options.globalPortId}`; }
  /** Reads the seen set from localStorage. */
  private loadSeen(): string[] {
    try { return JSON.parse(localStorage.getItem(this.storeKey) ?? '[]'); } catch { return []; }
  }
  /** Writes the last 400 seen keys to localStorage. */
  private saveSeen() {
    try { localStorage.setItem(this.storeKey, JSON.stringify([...this.readState.seen].slice(-400))); } catch { /* Ignore the error. */ }
  }

  /** Attaches the screen to its SVG (Scalable Vector Graphics) element and starts the redraw timer. */
  mount(element: SVGSVGElement) {
    this.element = element;
    const viewBox = element.viewBox.baseVal;
    this.width = viewBox.width; this.height = viewBox.height;
    element.addEventListener('pointerdown', event => this.pointer(event));
    if (!this.tick) this.tick = setInterval(() => { if (!this.playing) this.render(); }, 5000);
    this.refresh();
  }

  /** Stops the timers and the audio. */
  dispose() {
    this.stop();
    if (this.tick) clearInterval(this.tick);
    if (this.seenTimer) clearTimeout(this.seenTimer);
    this.tick = null;
  }

  private now() { return Date.now() / 1000; }

  /** Gives true for an item of this screen. */
  private belongs = (it: SaidItem) => {
    if (!this.options.producer) return it.src === this.options.globalPortId || it.dsts.includes(this.options.globalPortId);
    const facility = this.options.facility();
    return this.store.facilityOf(it.src) === facility || it.dsts.some(destination => this.store.facilityOf(destination) === facility);
  };

  /** Reads the items from the store again (after history and said messages). */
  refresh() {
    this.items = itemsFor(this.store.said.values(), this.belongs, this.now());
    if (this.focus !== null && !this.items.some(item => item.id === this.focus)) this.focus = null;
    this.render();
  }

  /** Notes a live segment that came in: it is missed when nobody listened. */
  noteLive(it: SaidItem, heardLive: boolean) {
    if (!heardLive && it.src !== this.options.globalPortId) this.readState.missed.add(itemKey(it));
  }

  /** Gives the focused item, or the newest. */
  private focused(): SaidItem | null {
    if (this.focus !== null) return this.items.find(item => item.id === this.focus) ?? null;
    for (let index = this.items.length - 1; index >= 0; index--) if (this.items[index].src !== this.options.globalPortId || this.options.producer) return this.items[index];
    return this.items[this.items.length - 1] ?? null;
  }

  /** Marks an item as seen after `delay` milliseconds. */
  private markSeen(it: SaidItem | null, delay = 1500) {
    if (this.seenTimer) clearTimeout(this.seenTimer);
    if (!it) return;
    this.seenTimer = setTimeout(() => {
      this.readState.seen.add(itemKey(it));
      this.saveSeen();
      this.onChange?.();
      this.render();
    }, delay);
  }

  onChange: (() => void) | null = null;

  /** Marks all the items as seen (acknowledge key). */
  acknowledgeAll() {
    for (const it of this.items) this.readState.seen.add(itemKey(it));
    this.saveSeen();
    this.render();
    this.onChange?.();
  }

  /** Focuses an item (null = follow the newest). */
  select(id: number | null) {
    this.focus = id;
    const it = this.focused();
    if (id !== null && it) this.cursor = (it.t0 + it.t1) / 2;
    if (id === null) this.cursor = null;
    this.markSeen(it);
    this.render();
  }

  /** Steps through the items (keypad or arrow); -1 = older. */
  step(direction: number) {
    if (!this.items.length) return;
    const current = this.focused();
    let index = current ? this.items.indexOf(current) + direction : this.items.length - 1;
    index = Math.max(0, Math.min(this.items.length - 1, index));
    this.select(this.items[index].id);
  }

  /** Plays the focused (or given) item, or stops it. */
  togglePlay(id?: number) {
    const it = id !== undefined ? this.items.find(item => item.id === id) : this.focused();
    if (!it) return;
    if (this.playing === it.id) { this.stop(); return; }
    this.stop();
    this.focus = it.id;
    this.cursor = it.t0;
    const player = new Audio();
    const source = this.options.clipUrl(it.id);
    this.audio = player;
    this.playing = it.id;
    this.status = 'loading…';
    player.addEventListener('playing', () => { this.status = ''; });
    player.addEventListener('ended', () => this.stop());
    player.addEventListener('error', () => { this.status = 'clip unavailable'; this.stop(true); });
    void Promise.resolve(source).then(url => {
      if (this.audio !== player) return;
      player.src = url;
      return player.play().catch(() => { this.status = 'playback blocked'; this.stop(true); });
    }, () => { this.status = 'clip unavailable'; this.stop(true); });
    this.readState.seen.add(itemKey(it));
    this.saveSeen();
    this.onChange?.();
    const loop = () => {
      if (!this.audio || this.playing !== it.id) return;
      this.cursor = it.t0 + this.audio.currentTime;
      this.render();
      this.animationFrame = requestAnimationFrame(loop);
    };
    this.animationFrame = requestAnimationFrame(loop);
    this.render();
  }

  /** Stops the replay. */
  stop(keepStatus = false) {
    cancelAnimationFrame(this.animationFrame);
    if (this.audio) { this.audio.pause(); this.audio.src = ''; }
    this.audio = null;
    this.playing = null;
    if (!keepStatus) this.status = '';
    this.render();
  }

  get playTime(): number { return this.audio?.currentTime ?? 0; }

  // ---- Interaction --------------------------------------------------------------------------------
  /** Gives the pointer position in screen units. */
  private toLocal(event: PointerEvent): { horizontal: number; vertical: number } {
    const matrix = this.element!.getScreenCTM();
    if (!matrix) return { horizontal: 0, vertical: 0 };
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    return { horizontal: point.x, vertical: point.y };
  }

  /** Handles a pointer on the screen: scrub, or click a bar to play it. */
  private pointer(event: PointerEvent) {
    if (!this.element) return;
    const point = this.toLocal(event);
    const target = (event.target as Element).closest('[data-act]');
    const act = target?.getAttribute('data-act');
    if (act) {
      event.stopPropagation();
      const id = Number(target!.getAttribute('data-id'));
      if (act === 'play') this.togglePlay(id || undefined);
      else if (act === 'row') { this.select(id); }
      else if (act === 'ack') this.acknowledgeAll();
      else if (act === 'live') this.select(null);
      return;
    }
    if (point.vertical < this.height - 15) return;
    // Scrubber: drag to scrub, click a bar to play it.
    event.preventDefault();
    this.element.setPointerCapture(event.pointerId);
    const left = 6, width = this.width - 12;
    let moved = false;
    const start = point.horizontal;
    const at = (pointerHorizontal: number) => {
      const now = this.now();
      if (pointerHorizontal >= left + width - 2) { this.select(null); return; }
      const time = positionToTime(pointerHorizontal, now, left, width);
      const index = itemAt(this.items, time, 30);
      this.focus = index >= 0 ? this.items[index].id : this.focus;
      this.cursor = time;
      this.markSeen(index >= 0 ? this.items[index] : null);
      this.render();
    };
    at(point.horizontal);
    const move = (moveEvent: PointerEvent) => { const position = this.toLocal(moveEvent); if (Math.abs(position.horizontal - start) > 1) moved = true; at(position.horizontal); };
    const up = () => {
      this.element?.removeEventListener('pointermove', move);
      this.element?.removeEventListener('pointerup', up);
      const hit = (event.target as Element).closest('[data-bar]');
      if (!moved && hit) this.togglePlay(Number(hit.getAttribute('data-bar')));
    };
    this.element.addEventListener('pointermove', move);
    this.element.addEventListener('pointerup', up);
  }

  // ---- Drawing ------------------------------------------------------------------------------------
  /** Gives the emoji, name, role and mnemonic of a station. */
  private who(globalPortId: number): { emoji: string; name: string; role: string; mn: string } {
    const person = this.store.personOf(globalPortId);
    const point = this.store.port(globalPortId);
    return { emoji: person.emoji ?? '', name: person.name ?? (point?.mnemonic.trim() || point?.label || `#${globalPortId}`), role: person.role ?? '', mn: point?.mnemonic.trim() ?? '' };
  }

  /** Gives a short name of a station. */
  private short(globalPortId: number): string {
    const speaker = this.who(globalPortId);
    return speaker.name.split(' ')[0];
  }

  /** Draws the screen. */
  render() {
    const element = this.element;
    if (!element) return;
    const now = this.now();
    const width = this.width, height = this.height;
    const kids: SVGElement[] = [svg('rect', { x: 0, y: 0, width: width, height: height, class: 'm26-scr-bg' })];
    const tally = counts(this.items, this.readState, this.options.producer ? undefined : this.options.globalPortId);
    // Header.
    kids.push(svg('text', { x: 3, y: 5, class: 'm26-scr-h' }, this.options.producer ? 'PRODUCTION · EVERYTHING SAID' : 'RECENTLY SAID TO YOU'));
    let badgeLeft = this.options.producer ? 62 : 50;
    const badge = (text: string, className: string, act?: string) => {
      const badgeWidth = text.length * 1.75 + 3;
      kids.push(svg('g', act ? { 'data-act': act, class: 'm26-btn' } : {},
        svg('rect', { x: badgeLeft, y: 1.3, width: roundToHundredths(badgeWidth), height: 4.8, rx: 1, class: `m26-badge ${className}` }),
        svg('text', { x: roundToHundredths(badgeLeft + badgeWidth / 2), y: 4.8, class: 'm26-badge-t', 'text-anchor': 'middle' }, text)));
      badgeLeft += badgeWidth + 1.5;
    };
    if (tally.unread) badge(`${tally.unread} NEW`, 'new', 'ack');
    if (tally.missed) badge(`${tally.missed} MISSED`, 'missed', 'ack');
    if (tally.unread) badge('ACK', 'ack', 'ack');
    const live = this.cursor === null && this.focus === null;
    kids.push(svg('g', { 'data-act': 'live', class: 'm26-btn' },
      svg('text', { x: width - 3, y: 5, class: `m26-scr-h ${live ? 'm26-live' : ''}`, 'text-anchor': 'end' },
        this.playing ? `▶ REPLAY ${this.status}` : live ? '● LIVE' : `◀ ${agoLabel(now - (this.cursor ?? now))} · LIVE ▸`)));
    // Focused item.
    const facility = this.focused();
    if (!facility) {
      kids.push(svg('text', { x: 3, y: 17, class: 'm26-cap dim' }, this.options.producer
        ? 'Nothing said in this production in the last 10 minutes.'
        : 'Nothing said to this station in the last 10 minutes.'),
      svg('text', { x: 3, y: 23.5, class: 'm26-cap dim small' }, 'Talk segments appear here when panels have intercom audio joined.'));
    } else {
      const speaker = this.who(facility.src);
      const destinationText = this.options.producer ? ` → ${facility.dsts.slice(0, 3).map(destination => this.short(destination)).join(', ')}${facility.dsts.length > 3 ? '…' : ''}` : '';
      const unread = !this.readState.seen.has(itemKey(facility)) && facility.src !== this.options.globalPortId;
      kids.push(svg('text', { x: 3, y: 12, class: 'm26-who' },
        svg('tspan', { class: 'm26-emoji' }, speaker.emoji ? `${speaker.emoji} ` : ''),
        `${speaker.name}`, svg('tspan', { class: 'm26-role', dx: 1.5 }, `${speaker.role}${speaker.mn ? ` (${speaker.mn})` : ''}${destinationText}`),
        svg('tspan', { class: 'm26-ago', dx: 2 }, `${agoLabel(now - facility.t1)} · ${(facility.t1 - facility.t0).toFixed(1)} s`),
        ...(unread ? [svg('tspan', { class: 'm26-newtag', dx: 1.5 }, this.readState.missed.has(itemKey(facility)) ? 'MISSED' : 'NEW')] : [])));
      // Play button.
      const playingThis = this.playing === facility.id;
      kids.push(svg('g', { 'data-act': 'play', 'data-id': facility.id, class: 'm26-btn' },
        svg('circle', { cx: FOCUS_WIDTH - 4, cy: 10.3, r: 3.2, class: 'm26-play' }),
        svg('text', { x: FOCUS_WIDTH - 4, y: 11.6, class: 'm26-play-t', 'text-anchor': 'middle' }, playingThis ? '■' : '▶')));
      const captionColumns = Math.floor((FOCUS_WIDTH - 6) / (3.6 * 0.56));
      if (facility.words?.length) {
        const current = playingThis ? activeWord(facility.words, this.playTime) : -1;
        const lines = wordLines(facility.words.map(timedWord => timedWord[2]), captionColumns, 3, Math.max(0, current));
        lines.forEach((line, lineNumber) => {
          const textElement = svg('text', { x: 3, y: roundToHundredths(19 + lineNumber * 5.6), class: 'm26-cap' });
          line.forEach((placed, wordNumber) => textElement.append(svg('tspan', { class: placed.index === current ? 'm26-word on' : placed.index < current ? 'm26-word past' : 'm26-word' }, `${wordNumber ? ' ' : ''}${placed.word}`)));
          kids.push(textElement);
        });
      } else {
        const text = facility.text ?? (now - facility.t1 < 90 ? 'Captioning…' : '(no caption — press ▶ to listen)');
        wrap(text, captionColumns, 3).forEach((line, lineNumber) => kids.push(svg('text', { x: 3, y: roundToHundredths(19 + lineNumber * 5.6), class: `m26-cap${facility.text ? '' : ' dim'}` }, line)));
      }
    }
    // Latest list (right column).
    kids.push(svg('line', { x1: FOCUS_WIDTH + 1, y1: 7.5, x2: FOCUS_WIDTH + 1, y2: height - 16, class: 'm26-rule' }));
    const recent = this.items.slice(-5).reverse();
    const listColumns = Math.floor((width - FOCUS_WIDTH - 5) / (2.8 * 0.56));
    recent.forEach((it, index) => {
      const speaker = this.who(it.src);
      const key = itemKey(it);
      const unread = !this.readState.seen.has(key) && it.src !== this.options.globalPortId;
      const missed = unread && this.readState.missed.has(key);
      const body = `${agoLabel(now - it.t1).replace(' ago', '')} ${speaker.name.split(' ')[0]}: ${it.text ?? '…'}`;
      const text = Array.from(body).length > listColumns ? `${Array.from(body).slice(0, listColumns - 1).join('')}…` : body;
      kids.push(svg('g', { 'data-act': 'row', 'data-id': it.id, class: `m26-btn m26-row${facility?.id === it.id ? ' sel' : ''}${unread ? ' unread' : ''}${missed ? ' missed' : ''}` },
        svg('rect', { x: FOCUS_WIDTH + 2.5, y: roundToHundredths(8 + index * 5.3), width: width - FOCUS_WIDTH - 4, height: 5, rx: 0.8, class: 'm26-row-bg' }),
        svg('text', { x: FOCUS_WIDTH + 4, y: roundToHundredths(11.8 + index * 5.3), class: 'm26-row-t' }, `${missed ? '! ' : unread ? '• ' : ''}${speaker.emoji} ${text}`)));
    });
    // Scrubber.
    const left = 6, scrubberWidth = width - 12, scrubberTop = height - 14;
    kids.push(svg('rect', { x: left - 1, y: scrubberTop - 0.5, width: scrubberWidth + 2, height: 9.5, rx: 1, class: 'm26-scrub-bg' }));
    for (let minute = 0; minute <= 10; minute++) {
      const horizontal = timeToPosition(now - minute * 60, now, left, scrubberWidth);
      kids.push(svg('line', { x1: roundToHundredths(horizontal), y1: scrubberTop, x2: roundToHundredths(horizontal), y2: scrubberTop + 9, class: 'm26-tick' }));
      if (minute % 2 === 0) kids.push(svg('text', { x: roundToHundredths(horizontal), y: height - 0.8, class: 'm26-tick-t', 'text-anchor': minute === 0 ? 'end' : 'middle' }, minute === 0 ? 'now' : `-${minute}m`));
    }
    const laneOf = lanes(this.items, LANES);
    this.items.forEach((it, index) => {
      const startHorizontal = timeToPosition(it.t0, now, left, scrubberWidth), endHorizontal = Math.max(startHorizontal + 0.9, timeToPosition(it.t1, now, left, scrubberWidth));
      const key = itemKey(it);
      const unread = !this.readState.seen.has(key) && it.src !== this.options.globalPortId;
      const missed = unread && this.readState.missed.has(key);
      const top = scrubberTop + 0.8 + laneOf[index] * 2.7;
      kids.push(svg('rect', { x: roundToHundredths(startHorizontal), y: roundToHundredths(top), width: roundToHundredths(endHorizontal - startHorizontal), height: 2.2, rx: 0.4, 'data-bar': it.id,
        class: `m26-bar${it.src === this.options.globalPortId ? ' own' : ''}${facility?.id === it.id ? ' sel' : ''}${missed ? ' missed' : unread ? ' unread' : ''}` }));
      if (unread) kids.push(svg('circle', { cx: roundToHundredths(startHorizontal), cy: scrubberTop - 1.4, r: 0.9, class: `m26-mark${missed ? ' missed' : ''}` }));
    });
    const cx = timeToPosition(this.cursor ?? now, now, left, scrubberWidth);
    kids.push(svg('line', { x1: roundToHundredths(cx), y1: scrubberTop - 2.5, x2: roundToHundredths(cx), y2: scrubberTop + 9, class: 'm26-cursor' }),
      svg('path', { d: `M ${roundToHundredths(cx - 1.4)} ${scrubberTop - 3} L ${roundToHundredths(cx + 1.4)} ${scrubberTop - 3} L ${roundToHundredths(cx)} ${scrubberTop - 1} Z`, class: 'm26-cursor-h' }));
    element.replaceChildren(...kids);
  }
}
