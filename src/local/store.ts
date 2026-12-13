/**
 * The storage of the engine in IndexedDB (key/value): the engine state (state.json in Python) and the panel-link
 * secret.
 *
 * Each call catches its errors. In a private window or with blocked storage, the engine runs without storage.
 *
 * Why a separate file: storage is one job. `host.ts` and `history.ts` use it.
 */

/** The name of the database and of its one object store. */
const DB = 'mcom-engine', STORE = 'kv';

/** Opens the database and makes the store on the first open. */
function open(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

/** The open database, made on the first call. */
let db: Promise<IDBDatabase> | null = null;
/** Gives the database. Why: all the calls share one open. */
const getDb = () => (db ??= open());

/** Gives the value of `key`, or null. Why: the host loads its state and secret at start. */
export async function kvGet<T>(key: string): Promise<T | null> {
  try {
    const d = await getDb();
    return await new Promise<T | null>((res, rej) => {
      const r = d.transaction(STORE).objectStore(STORE).get(key);
      r.onsuccess = () => res((r.result as T) ?? null);
      r.onerror = () => rej(r.error);
    });
  } catch {
    return null;
  }
}

/** Sets the value of `key`. Why: the host saves its state after a change. */
export async function kvSet(key: string, value: unknown): Promise<void> {
  try {
    const d = await getDb();
    await new Promise<void>((res, rej) => {
      const tx = d.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(value, key);
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
  } catch { /* No storage. */ }
}

/** Deletes `key`. Why: a reset removes the saved state. */
export async function kvDelete(key: string): Promise<void> {
  try {
    const d = await getDb();
    await new Promise<void>(res => {
      const tx = d.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).delete(key);
      tx.oncomplete = () => res();
      tx.onerror = () => res();
    });
  } catch { /* Ignore the error. */ }
}
