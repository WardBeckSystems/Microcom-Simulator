/**
 * The messages between the pages and the engine worker. Each page has one MessagePort; the `id` multiplexes the
 * connections on it.
 *
 * Why a separate file: the page side (`socket.ts`) and the worker side (`serve.ts`) must use the same types.
 */
/** A message from a page to the engine. Why: `socket.ts` sends it and `serve.ts` handles it. */
export type ToEngine =
  | { k: 'open'; id: number; token: string | null; page: string }
  | { k: 'msg'; id: number; data: string | ArrayBuffer }
  | { k: 'close'; id: number }
  | { k: 'clip'; id: number; token: string | null; clip: number }
  | { k: 'link'; id: number; facility: number }
  | { k: 'ltx'; id: number; bytes: Uint8Array }
  | { k: 'lclose'; id: number }
  | { k: 'crew'; crew: [string, string][] | null }
  | { k: 'ping' }
  | { k: 'bye' };

/** A message from the engine to a page. Why: `serve.ts` sends it and `socket.ts` handles it. */
export type FromEngine =
  | { k: 'open'; id: number }
  | { k: 'msg'; id: number; data: string | ArrayBuffer }
  | { k: 'closed'; id: number; reason?: string }
  | { k: 'clip'; id: number; wav: ArrayBuffer | null }
  | { k: 'lrx'; id: number; bytes: Uint8Array };
