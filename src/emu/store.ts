/**
 * Keeps drive C: in the IndexedDB of this browser. The visitor's own MCOM.EXE and setup files then stay after a
 * reload. Nothing leaves the browser.
 *
 * Why a separate file: storage is one job, apart from the drive (`drive.ts`). `main.ts` uses it.
 */
import { type DirNode, Drive, type Node, newDir, newFile } from './drive';

/** One stored file or directory, by DOS path. */
interface Entry { path: string; dir: boolean; mtime: number; data?: ArrayBuffer }

/** The database, the store and the key of drive C:. */
const DB = 'mcom-emu', STORE = 'drive', KEY = 'C';

/** Opens the database and makes the store on the first open. */
function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** Gives the tree as a flat list of entries. */
function flatten(dir: DirNode, prefix = ''): Entry[] {
  const out: Entry[] = [];
  for (const [name, node] of dir.entries) {
    const path = prefix ? `${prefix}\\${name}` : name;
    if (node.kind === 'dir') out.push({ path, dir: true, mtime: node.mtime }, ...flatten(node, path));
    else out.push({ path, dir: false, mtime: node.mtime, data: node.data.slice(0, node.size).buffer });
  }
  return out;
}

/** Loads drive C:, or null when nothing is stored or storage is blocked. Why: the page starts with the saved drive. */
export async function loadDrive(): Promise<Drive | null> {
  try {
    const db = await open();
    const entries = await new Promise<Entry[] | undefined>((resolve, reject) => {
      const req = db.transaction(STORE).objectStore(STORE).get(KEY);
      req.onsuccess = () => resolve(req.result as Entry[] | undefined);
      req.onerror = () => reject(req.error);
    });
    if (!entries) return null;
    const drive = new Drive();
    for (const e of entries) {
      const parts = e.path.split('\\');
      let dir = drive.root;
      for (const p of parts.slice(0, -1)) {
        let next = dir.entries.get(p) as Node | undefined;
        if (!next || next.kind !== 'dir') { next = newDir(e.mtime); dir.entries.set(p, next); }
        dir = next;
      }
      const name = parts[parts.length - 1];
      if (e.dir) { if (!dir.entries.has(name)) dir.entries.set(name, newDir(e.mtime)); }
      else dir.entries.set(name, newFile(new Uint8Array(e.data ?? new ArrayBuffer(0)), e.mtime));
    }
    return drive;
  } catch {
    return null;                                 // No storage (private window, blocked).
  }
}

/** Saves drive C: (null deletes it). Gives false when storage is blocked. */
export async function saveDrive(drive: Drive | null): Promise<boolean> {
  try {
    const db = await open();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      if (drive) tx.objectStore(STORE).put(flatten(drive.root), KEY);
      else tx.objectStore(STORE).delete(KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return true;
  } catch {
    return false;
  }
}

/** Calls saveDrive at most once each `ms` while the drive changes. Why: each write of MCOM.EXE must not save at once. */
export function autosave(drive: Drive, ms = 600, onSaved: (ok: boolean) => void = () => {}) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  drive.onChange = () => {
    if (timer) return;
    timer = setTimeout(async () => { timer = null; onSaved(await saveDrive(drive)); }, ms);
  };
}
