/**
 * The decisions of the key strip, apart from the page so that the tests can test them: which ports are panels, which
 * keys a strip of N keys shows, what each key says, and which station is "mine".
 *
 * Why a separate file: strip/main.ts uses it, and test/strip/model.test.ts tests it without a page.
 */
import { keyTarget } from '../m2026/labels';
import type { Port, Station, StationKey } from '../matrix/types';

/**
 * The localStorage key of the last station of the strip (one for each browser, as the read state of a panel). Why:
 * the strip opens on the same station next time.
 */
export const STATION_KEY = 'microcom.strip.station';

/**
 * The number of keys that a strip shows when the page asks for no other number (?keys=N). Why: 12 keys fit a taskbar.
 */
export const DEFAULT_KEYS = 12;

/**
 * The width of one key on the strip with its gap, in px (style.css: 40 px and 3 px). Why: `keysThatFit` counts with
 * it.
 */
export const KEY_PX = 43;

/**
 * Gives how many keys fit in `room` px after the rest of the strip (`chrome` px): min. 1, max. `max`. Why: the strip
 * shows fewer keys and is not cut.
 */
export function keysThatFit(room: number | null, chrome: number, max: number): number {
  if (!room || room <= 0) return max;
  return Math.max(1, Math.min(max, Math.floor((room - chrome) / KEY_PX)));
}

/**
 * Gives the ports that are key panels: they have keys, or an MCOM terminal type. Talent positions (IFB) have no keys.
 * Why: the station picker lists only panels.
 */
export function panelPorts(ports: Port[]): Port[] {
  return ports.filter(p => p.kind !== 'ifb' && (p.hasKeys || (!!p.termType && p.termType !== '0')));
}

/**
 * One key on the strip: its slot, its 4-character LED legend, its target and its tooltip. Why: the strip draws keys
 * from it.
 */
export interface StripKey { slot: number; legend: string; target: number | null; title: string }

/**
 * Gives the first `max` keys that are not empty, in slot order, with the LED legends of the panel. Why: the strip
 * shows the keys that do something.
 */
export function stripKeys(st: Pick<Station, 'keys'>, max: number, nameOf: (gid: number) => string = String): StripKey[] {
  return st.keys
    .filter(k => k.kind !== 'empty')
    .sort((a, b) => a.slot - b.slot)
    .slice(0, Math.max(0, max))
    .map(k => ({ slot: k.slot, legend: legendOf(k), target: keyTarget(k), title: titleOf(k, nameOf) }));
}

/** Gives the 4-character legend of a key (a phantom without its number). Why: the LED legend has 4 characters. */
function legendOf(k: StationKey): string {
  const name = k.kind === 'phantom' ? k.name.replace(/\d+$/, '') : k.name;
  return name.trim().slice(0, 4).toUpperCase() || k.label;
}

/**
 * Gives the tooltip of a key: its label, its name and its targets. Why: the legend is short; the tooltip tells the
 * full target.
 */
function titleOf(k: StationKey, nameOf: (gid: number) => string): string {
  const t = keyTarget(k);
  if (k.kind === 'bus' && t !== null) return `${k.label}: ${k.name.trim()} → ${nameOf(t)}${k.mode ? ` (${k.mode})` : ''}`;
  if (k.kind === 'ext') return `${k.label}: extended → ${(k.targets ?? []).map(nameOf).join(', ')}`;
  return `${k.label}: ${k.name.trim()}`;
}

/**
 * Gives my station: the page's ?p= (PROD01/PNL02), else the remembered station, else the first panel. Why: the strip
 * needs a station at the start.
 */
export function chooseStation(ports: Port[], asked: string | null, remembered: string | null): Port | null {
  const panels = panelPorts(ports);
  const byLabel = (label: string | null) => {
    if (!label) return undefined;
    const want = label.replace('/', ' ').trim().toUpperCase();
    return panels.find(p => p.label.toUpperCase() === want);
  };
  return byLabel(asked) ?? byLabel(remembered) ?? panels[0] ?? null;
}

/**
 * Gives the name of a station on the strip: its mnemonic and its port (PRD · PNL02), or the port alone. Why: the
 * station picker shows it.
 */
export function stationName(p: Pick<Port, 'label' | 'mnemonic'>): string {
  const port = p.label.split(' ')[1] ?? p.label;
  const mn = p.mnemonic.trim();
  return mn ? `${mn} · ${port}` : port;
}
