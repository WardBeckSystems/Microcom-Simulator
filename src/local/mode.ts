/**
 * Selects the engine: the real engine or the local engine.
 *
 * The pages talk to mcommatrix/server.py when it serves them. On a static host (GitHub Pages, a plain web server,
 * file previews) they run the engine in the browser.
 *   `?ws=URL`       always a real engine at that URL (Uniform Resource Locator)
 *   ?engine=local  always the local engine;  ?engine=remote  always the page's own /ws
 *   *.github.io    local
 *   other hosts    probe /api/state: JSON (JavaScript Object Notation) for an operator, or 403 (panel link) = the Python server is here
 *
 * Why a separate file: the choice is one job, made once for each page load. Each page uses it before it connects.
 */
import { localClipUrl, openEngineSocket } from './socket';

/** Where the engine runs: in this browser, or on a server. */
export type EngineMode = 'local' | 'remote';
/** The decided mode, or null before `resolveEngine`. */
let mode: EngineMode | null = null;
/** The probe in progress. Why: all callers share one probe. */
let pending: Promise<EngineMode> | null = null;

/** Gives the query parameters of the page. */
const params = () => new URLSearchParams(location.search);

/** Decides the mode from the URL and, when needed, a probe of /api/state (2.5 s timeout). */
async function probe(): Promise<EngineMode> {
  const query = params();
  if (query.has('ws')) return 'remote';
  const forced = query.get('engine');
  if (forced === 'local' || forced === 'remote') return forced;
  if (/\.github\.io$/i.test(location.hostname) || location.protocol === 'file:') return 'local';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const response = await fetch(new URL('/api/state', location.href), { cache: 'no-store', signal: controller.signal });
    if (response.status === 403) return 'remote';
    if (response.ok && (response.headers.get('content-type') ?? '').includes('json')) return 'remote';
    return 'local';
  } catch {
    return 'local';
  } finally {
    clearTimeout(timer);
  }
}

/** Decides the mode once for each page load. Call it before you connect. Why: all the connections of a page use one engine. */
export function resolveEngine(): Promise<EngineMode> {
  return (pending ??= probe().then(resolved => (mode = resolved)));
}

/** Gives the mode that resolveEngine() decided ('remote' until then). Why: the pages make links and sockets from it. */
export function engineMode(): EngineMode { return mode ?? 'remote'; }
/** Gives true when the engine runs in this browser. */
export const isLocal = () => engineMode() === 'local';

/** Opens a WebSocket to the engine: the real one, or the look-alike of the local engine. Why: pages use one API (Application Programming Interface) for both. */
export function openSocket(url: string): WebSocket {
  return isLocal() ? openEngineSocket(url) : new WebSocket(url);
}

/** Gives the link to another page of the site. Python server: /, /panels, /mc3. Static site: the .html files beside this page. */
export function pageHref(page: 'matrix' | 'panels' | 'mc3'): string {
  if (!isLocal()) return { matrix: '/', panels: '/panels', mc3: '/mc3' }[page];
  return { matrix: 'matrix.html', panels: 'panel.html', mc3: 'mc3.html' }[page];
}

/** Gives the panel page of a station: /panel/PROD01/PNL01 (Python server) or panel.html?p=PROD01/PNL01 (static). */
export function panelHref(label: string, keep: URLSearchParams = new URLSearchParams()): string {
  const [facility, name] = label.split(' ');
  const path = `${encodeURIComponent(facility)}/${encodeURIComponent(name)}`;
  if (!isLocal()) {
    const query = keep.toString();
    return `/panel/${path}${query ? `?${query}` : ''}`;
  }
  const query = new URLSearchParams(keep);
  query.delete('p');
  const rest = query.toString();
  return `panel.html?p=${path}${rest ? `&${rest}` : ''}`;
}

/**
 * Gives the panel route of this page as a server path (/panel/..., /panels) for resolvePanel().
 * On a static host it reads panel.html?p=PROD01/PNL01 or panel.html#PROD01/PNL01. On the server it gives the path.
 * Why: the panel page has one route parser for both hosts.
 */
export function panelRoutePath(place: Pick<Location, 'pathname' | 'search' | 'hash'> = location): string {
  const isPage = /\/panel\.html$/i.test(place.pathname);
  const query = new URLSearchParams(place.search).get('p');
  const fragment = isPage && place.hash.length > 1 ? decodeURIComponent(place.hash.slice(1)) : null;
  const route = query ?? fragment;
  if (route) return `/panel/${route.replace(/^\/+/, '').replace(/^panel\//i, '')}`;
  return isPage ? '/panels' : place.pathname;
}

/** Gives the audio URL of a recorded talk segment. Why: the history list plays the clips. */
export function clipSource(id: number, token: string | null): string | Promise<string> {
  if (isLocal()) return localClipUrl(id, token);
  return `/api/clip/${id}.wav${token ? `?k=${encodeURIComponent(token)}` : ''}`;
}
