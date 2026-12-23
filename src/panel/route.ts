/**
 * The panel URLs: /panel/<global port id>, /panel/F01/PNL01 (the port label) and /panel/F01/DIR (the facility and the
 * mnemonic). /panels is the index.
 *
 * Why a separate file: the route has no DOM (Document Object Model), so that the tests (test/matrix/panelRoute.test.ts,
 * test/local-engine.test.ts) can test it. panel/main.ts uses it.
 */
import type { Port } from '../matrix/types';

/** The result of a route: the index, one panel, or an unknown path. Why: the panel page shows one of the three. */
export type PanelRoute = { kind: 'index' } | { kind: 'panel'; globalPortId: number } | { kind: 'unknown'; what: string };

/** Gives a name in upper case without blanks. Why: the URL (Uniform Resource Locator) match ignores case and blanks. */
const normalize = (text: string) => text.trim().toUpperCase().replace(/\s+/g, '');

/** Gives the standard URL path of a port that a person can read: /panel/F01/PNL01. Why: shared links name the port. */
export function panelPath(port: Pick<Port, 'label'>): string {
  const [facility, name] = port.label.split(' ');
  return `/panel/${encodeURIComponent(facility)}/${encodeURIComponent(name)}`;
}

/**
 * Finds the panel of a URL path in the ports of the matrix (the ports must be loaded). Why: a link can name a port by
 * global port id, label, mnemonic or local number.
 */
export function resolvePanel(pathname: string, ports: Port[]): PanelRoute {
  const parts = pathname.split('/').filter(Boolean).map(decodeURIComponent);
  if (parts[0] === 'panels' || (parts[0] === 'panel' && parts.length === 1)) return { kind: 'index' };
  if (parts[0] !== 'panel') return { kind: 'unknown', what: pathname };
  const rest = parts.slice(1);
  if (rest.length === 1 && /^\d+$/.test(rest[0])) {
    const globalPortId = Number(rest[0]);
    return ports.some(port => port.gid === globalPortId) ? { kind: 'panel', globalPortId } : { kind: 'unknown', what: rest[0] };
  }
  const facilityMatch = /^(?:PROD|F|P)?0*(\d+)$/i.exec(rest[0] ?? '');
  if (facilityMatch && rest.length === 2) {
    const facilityIndex = Number(facilityMatch[1]) - 1;
    const name = normalize(rest[1]);
    const facilityPorts = ports.filter(port => port.facility === facilityIndex);
    const byLabel = facilityPorts.find(port => normalize(port.label.split(' ')[1] ?? '') === name);
    const byMnemonic = facilityPorts.find(port => normalize(port.mnemonic) === name);
    const byLocal = /^\d+$/.test(name) ? facilityPorts.find(port => port.local === Number(name)) : undefined;
    const hit = byLabel ?? byMnemonic ?? byLocal;
    if (hit) return { kind: 'panel', globalPortId: hit.gid };
  }
  return { kind: 'unknown', what: rest.join('/') };
}
