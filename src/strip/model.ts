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
 * The width of one key on the strip with its gap, in pixels (style.css: 40 pixels and 3 pixels). Why: `keysThatFit`
 * counts with it.
 */
export const KEY_PIXELS = 43;

/**
 * Gives how many keys fit in `room` pixels after the rest of the strip (`chrome` pixels): minimum 1, maximum `maximum`.
 * Why: the strip shows fewer keys and is not cut.
 */
export function keysThatFit(room: number | null, chrome: number, maximum: number): number {
  if (!room || room <= 0) return maximum;
  return Math.max(1, Math.min(maximum, Math.floor((room - chrome) / KEY_PIXELS)));
}

/**
 * Gives the ports that are key panels: they have keys, or an MCOM (MicroCOM (the Ward-Beck intercom matrix and its
 * assignment software)) terminal type. Talent positions (IFB (Interruptible Foldback)) have no keys.
 * Why: the station picker lists only panels.
 */
export function panelPorts(ports: Port[]): Port[] {
  return ports.filter(port => port.kind !== 'ifb' && (port.hasKeys || (!!port.termType && port.termType !== '0')));
}

/**
 * One key on the strip: its slot, its 4-character LED legend, its target and its tooltip. Why: the strip draws keys
 * from it.
 */
export interface StripKey { slot: number; legend: string; target: number | null; title: string }

/**
 * Gives the first `maximum` keys that are not empty, in slot order, with the LED legends of the panel. Why: the strip
 * shows the keys that do something.
 */
export function stripKeys(station: Pick<Station, 'keys'>, maximum: number, nameOf: (globalPortId: number) => string = String): StripKey[] {
  return station.keys
    .filter(key => key.kind !== 'empty')
    .sort((first, second) => first.slot - second.slot)
    .slice(0, Math.max(0, maximum))
    .map(key => ({ slot: key.slot, legend: legendOf(key), target: keyTarget(key), title: titleOf(key, nameOf) }));
}

/** Gives the 4-character legend of a key (a phantom without its number). Why: the LED legend has 4 characters. */
function legendOf(key: StationKey): string {
  const name = key.kind === 'phantom' ? key.name.replace(/\d+$/, '') : key.name;
  return name.trim().slice(0, 4).toUpperCase() || key.label;
}

/**
 * Gives the tooltip of a key: its label, its name and its targets. Why: the legend is short; the tooltip tells the
 * full target.
 */
function titleOf(key: StationKey, nameOf: (globalPortId: number) => string): string {
  const target = keyTarget(key);
  if (key.kind === 'bus' && target !== null) return `${key.label}: ${key.name.trim()} → ${nameOf(target)}${key.mode ? ` (${key.mode})` : ''}`;
  if (key.kind === 'ext') return `${key.label}: extended → ${(key.targets ?? []).map(nameOf).join(', ')}`;
  return `${key.label}: ${key.name.trim()}`;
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
    return panels.find(port => port.label.toUpperCase() === want);
  };
  return byLabel(asked) ?? byLabel(remembered) ?? panels[0] ?? null;
}

/**
 * Gives the name of a station on the strip: its mnemonic and its port (PRD · PNL02), or the port alone. Why: the
 * station picker shows it.
 */
export function stationName(station: Pick<Port, 'label' | 'mnemonic'>): string {
  const port = station.label.split(' ')[1] ?? station.label;
  const mnemonic = station.mnemonic.trim();
  return mnemonic ? `${mnemonic} · ${port}` : port;
}
