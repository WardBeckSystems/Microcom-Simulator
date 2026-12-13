/**
 * Runs one Host and serves the pages over MessagePorts.
 *
 * Why a separate file: the SharedWorker (`worker.ts`) uses it, and so does the page itself when the browser has no
 * SharedWorker (`socket.ts`).
 */
import { Access, newSecret } from './access';
import { Host } from './host';
import { kvGet, kvSet } from './store';
import type { FromEngine, ToEngine } from './wire';

/** A page that sends nothing for this time (closed without 'bye') is dropped, in ms. */
const IDLE_MS = 150_000;

/** Starts the host with the saved secret and state. Why: the worker needs one host before it serves pages. */
export async function startHost(): Promise<Host> {
  let secret = await kvGet<Uint8Array>('secret');
  if (!(secret instanceof Uint8Array) || secret.length < 16) {
    secret = newSecret();
    await kvSet('secret', secret);
  }
  const state = await kvGet<unknown>('state');
  const profile = Host.profileFrom();
  const access = await Access.create(secret, profile.ports);
  let host: Host;
  try {
    host = new Host(access, profile, { save: s => void kvSet('state', s) }, state);
  } catch {                       // The saved state cannot be read: start again with the demo.
    host = new Host(access, profile, { save: s => void kvSet('state', s) }, null);
  }
  host.start();
  return host;
}

/** One page: its port, the time of its last message, its sockets and its frame links. */
interface Page {
  port: MessagePort;
  seen: number;
  socks: Map<number, ReturnType<Host['connect']>>;
  links: Map<number, { send(b: Uint8Array): void; close(): void }>;
}

/** Gives the function that attaches a page's MessagePort to the host. Why: each page connects through its own port. */
export function servePorts(hostP: Promise<Host>) {
  const pages = new Set<Page>();
  const post = (p: Page, m: FromEngine, transfer: Transferable[] = []) => { try { p.port.postMessage(m, transfer); } catch { /* The page is gone. */ } };
  const drop = (p: Page) => {
    for (const c of p.socks.values()) c.close();
    for (const l of p.links.values()) l.close();
    p.socks.clear();
    p.links.clear();
    pages.delete(p);
  };
  setInterval(() => { const t = Date.now(); for (const p of [...pages]) if (t - p.seen > IDLE_MS) drop(p); }, 10_000);

  return function attach(port: MessagePort) {
    const page: Page = { port, seen: Date.now(), socks: new Map(), links: new Map() };
    pages.add(page);
    port.onmessage = async ev => {
      const m = ev.data as ToEngine;
      page.seen = Date.now();
      let host: Host;
      try {
        host = await hostP;
      } catch (e) {                // The engine could not start: tell the page why.
        if ('id' in m) post(page, { k: 'closed', id: m.id, reason: `local engine failed: ${e instanceof Error ? e.stack ?? e.message : String(e)}` });
        return;
      }
      if (!pages.has(page) && m.k !== 'bye') pages.add(page);
      switch (m.k) {
        case 'open': {
          post(page, { k: 'open', id: m.id });          // Before hello/snapshot, as a WebSocket opens first.
          const conn = host.connect(m.token, m.page, {
            json: msg => post(page, { k: 'msg', id: m.id, data: JSON.stringify(msg) }),
            binary: b => post(page, { k: 'msg', id: m.id, data: b }, [b]),
          });
          page.socks.set(m.id, conn);
          break;
        }
        case 'msg':
          try { page.socks.get(m.id)?.message(m.data); } catch (e) { console.error('local engine:', e); }
          break;
        case 'close': page.socks.get(m.id)?.close(); page.socks.delete(m.id); break;
        case 'clip': {
          const wav = host.clip(m.token, m.clip);
          post(page, { k: 'clip', id: m.id, wav }, wav ? [wav] : []);
          break;
        }
        case 'link': {
          try {
            page.links.set(m.id, host.attachLink(m.facility, b => post(page, { k: 'lrx', id: m.id, bytes: b })));
          } catch (e) {
            post(page, { k: 'closed', id: m.id, reason: String(e) });
          }
          break;
        }
        case 'ltx': page.links.get(m.id)?.send(m.bytes); break;
        case 'lclose': page.links.get(m.id)?.close(); page.links.delete(m.id); break;
        case 'bye': drop(page); break;
        case 'ping': break;
      }
    };
    port.start();
  };
}
