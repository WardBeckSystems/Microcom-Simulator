/**
 * Runs one Host and serves the pages over MessagePorts.
 *
 * Why a separate file: the SharedWorker (`worker.ts`) uses it, and so does the page itself when the browser has no
 * SharedWorker (`socket.ts`).
 */
import { Access, newSecret } from './access';
import { Host } from './host';
import { keyValueGet, keyValueSet } from './store';
import type { FromEngine, ToEngine } from './wire';

/** A page that sends nothing for this time (closed without 'bye') is dropped, in milliseconds. */
const IDLE_MILLISECONDS = 150_000;

/** Starts the host with the saved secret and state. Why: the worker needs one host before it serves pages. */
export async function startHost(): Promise<Host> {
  let secret = await keyValueGet<Uint8Array>('secret');
  if (!(secret instanceof Uint8Array) || secret.length < 16) {
    secret = newSecret();
    await keyValueSet('secret', secret);
  }
  const state = await keyValueGet<unknown>('state');
  const profile = Host.profileFrom();
  const access = await Access.create(secret, profile.ports);
  let host: Host;
  try {
    host = new Host(access, profile, { save: savedState => void keyValueSet('state', savedState) }, state);
  } catch {                       // The saved state cannot be read: start again with the demo.
    host = new Host(access, profile, { save: savedState => void keyValueSet('state', savedState) }, null);
  }
  host.start();
  return host;
}

/** One page: its port, the time of its last message, its sockets and its frame links. */
interface Page {
  port: MessagePort;
  seen: number;
  socks: Map<number, ReturnType<Host['connect']>>;
  links: Map<number, { send(bytes: Uint8Array): void; close(): void }>;
}

/** Gives the function that attaches a page's MessagePort to the host. Why: each page connects through its own port. */
export function servePorts(hostPromise: Promise<Host>) {
  const pages = new Set<Page>();
  const post = (page: Page, message: FromEngine, transfer: Transferable[] = []) => { try { page.port.postMessage(message, transfer); } catch { /* The page is gone. */ } };
  const drop = (page: Page) => {
    for (const connection of page.socks.values()) connection.close();
    for (const link of page.links.values()) link.close();
    page.socks.clear();
    page.links.clear();
    pages.delete(page);
  };
  setInterval(() => { const time = Date.now(); for (const page of [...pages]) if (time - page.seen > IDLE_MILLISECONDS) drop(page); }, 10_000);

  return function attach(port: MessagePort) {
    const page: Page = { port, seen: Date.now(), socks: new Map(), links: new Map() };
    pages.add(page);
    port.onmessage = async event => {
      const message = event.data as ToEngine;
      page.seen = Date.now();
      let host: Host;
      try {
        host = await hostPromise;
      } catch (error) {                // The engine could not start: tell the page why.
        if ('id' in message) post(page, { k: 'closed', id: message.id, reason: `local engine failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}` });
        return;
      }
      if (!pages.has(page) && message.k !== 'bye') pages.add(page);
      switch (message.k) {
        case 'open': {
          post(page, { k: 'open', id: message.id });          // Before hello/snapshot, as a WebSocket opens first.
          const connection = host.connect(message.token, message.page, {
            json: text => post(page, { k: 'msg', id: message.id, data: JSON.stringify(text) }),
            binary: bytes => post(page, { k: 'msg', id: message.id, data: bytes }, [bytes]),
          });
          page.socks.set(message.id, connection);
          break;
        }
        case 'msg':
          try { page.socks.get(message.id)?.message(message.data); } catch (error) { console.error('local engine:', error); }
          break;
        case 'close': page.socks.get(message.id)?.close(); page.socks.delete(message.id); break;
        case 'clip': {
          const wav = host.clip(message.token, message.clip);
          post(page, { k: 'clip', id: message.id, wav }, wav ? [wav] : []);
          break;
        }
        case 'link': {
          try {
            page.links.set(message.id, host.attachLink(message.facility, bytes => post(page, { k: 'lrx', id: message.id, bytes: bytes })));
          } catch (error) {
            post(page, { k: 'closed', id: message.id, reason: String(error) });
          }
          break;
        }
        case 'ltx': page.links.get(message.id)?.send(message.bytes); break;
        case 'lclose': page.links.get(message.id)?.close(); page.links.delete(message.id); break;
        case 'crew': host.engine.setCrew(message.crew); break;
        case 'bye': drop(page); break;
        case 'ping': break;
      }
    };
    port.start();
  };
}
