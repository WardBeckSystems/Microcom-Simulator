/**
 * The storage of the engine in IndexedDB (key/value): the engine state (state.json in Python) and the panel-link
 * secret.
 *
 * Each call catches its errors. In a private window or with blocked storage, the engine runs without storage.
 *
 * Why a separate file: storage is one job. `host.ts` and `history.ts` use it.
 */

/** The name of the database and of its one object store. */
const DATABASE_NAME = 'mcom-engine', STORE = 'kv';

/** Opens the database and makes the store on the first open. */
function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** The open database, made on the first call. */
let database: Promise<IDBDatabase> | null = null;
/** Gives the database. Why: all the calls share one open. */
const getDatabase = () => (database ??= open());

/** Gives the value of `key`, or null. Why: the host loads its state and secret at start. */
export async function keyValueGet<Value>(key: string): Promise<Value | null> {
  try {
    const database = await getDatabase();
    return await new Promise<Value | null>((resolve, reject) => {
      const request = database.transaction(STORE).objectStore(STORE).get(key);
      request.onsuccess = () => resolve((request.result as Value) ?? null);
      request.onerror = () => reject(request.error);
    });
  } catch {
    return null;
  }
}

/** Sets the value of `key`. Why: the host saves its state after a change. */
export async function keyValueSet(key: string, value: unknown): Promise<void> {
  try {
    const database = await getDatabase();
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE, 'readwrite');
      transaction.objectStore(STORE).put(value, key);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
  } catch { /* No storage. */ }
}

/** Deletes `key`. Why: a reset removes the saved state. */
export async function keyValueDelete(key: string): Promise<void> {
  try {
    const database = await getDatabase();
    await new Promise<void>(resolve => {
      const transaction = database.transaction(STORE, 'readwrite');
      transaction.objectStore(STORE).delete(key);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => resolve();
    });
  } catch { /* Ignore the error. */ }
}
