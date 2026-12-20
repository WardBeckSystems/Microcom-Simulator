/**
 * Keeps drive C: in the IndexedDB of this browser. The visitor's own MCOM.EXE and setup files then stay after a
 * reload. Nothing leaves the browser.
 *
 * Why a separate file: storage is one job, apart from the drive (`drive.ts`). `main.ts` uses it.
 */
import { type DirectoryNode, Drive, type Node, newDirectory, newFile } from './drive';

/**
 * One stored file or directory, by DOS (Disk Operating System) path. Its keys (`dir` for directory, `mtime` for the
 * modified time) are the stored format in IndexedDB: they keep their spelling.
 */
interface Entry { path: string; dir: boolean; mtime: number; data?: ArrayBuffer }

/** The database, the store and the key of drive C:. */
const DATABASE_NAME = 'mcom-emu', STORE_NAME = 'drive', DRIVE_KEY = 'C';

/** Opens the database and makes the store on the first open. */
function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** Gives the tree as a flat list of entries. */
function flatten(directory: DirectoryNode, prefix = ''): Entry[] {
  const out: Entry[] = [];
  for (const [name, node] of directory.entries) {
    const path = prefix ? `${prefix}\\${name}` : name;
    if (node.kind === 'dir') out.push({ path, dir: true, mtime: node.modifiedTime }, ...flatten(node, path));
    else out.push({ path, dir: false, mtime: node.modifiedTime, data: node.data.slice(0, node.size).buffer });
  }
  return out;
}

/** Loads drive C:, or null when nothing is stored or storage is blocked. Why: the page starts with the saved drive. */
export async function loadDrive(): Promise<Drive | null> {
  try {
    const database = await open();
    const entries = await new Promise<Entry[] | undefined>((resolve, reject) => {
      const request = database.transaction(STORE_NAME).objectStore(STORE_NAME).get(DRIVE_KEY);
      request.onsuccess = () => resolve(request.result as Entry[] | undefined);
      request.onerror = () => reject(request.error);
    });
    if (!entries) return null;
    const drive = new Drive();
    for (const entry of entries) {
      const parts = entry.path.split('\\');
      let directory = drive.root;
      for (const part of parts.slice(0, -1)) {
        let next = directory.entries.get(part) as Node | undefined;
        if (!next || next.kind !== 'dir') { next = newDirectory(entry.mtime); directory.entries.set(part, next); }
        directory = next;
      }
      const name = parts[parts.length - 1];
      if (entry.dir) { if (!directory.entries.has(name)) directory.entries.set(name, newDirectory(entry.mtime)); }
      else directory.entries.set(name, newFile(new Uint8Array(entry.data ?? new ArrayBuffer(0)), entry.mtime));
    }
    return drive;
  } catch {
    return null;                                 // No storage (private window, blocked).
  }
}

/** Saves drive C: (null deletes it). Gives false when storage is blocked. */
export async function saveDrive(drive: Drive | null): Promise<boolean> {
  try {
    const database = await open();
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readwrite');
      if (drive) transaction.objectStore(STORE_NAME).put(flatten(drive.root), DRIVE_KEY);
      else transaction.objectStore(STORE_NAME).delete(DRIVE_KEY);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
    return true;
  } catch {
    return false;
  }
}

/** Calls saveDrive at most once each `delayMilliseconds` while the drive changes. Why: each write of MCOM.EXE must not save at once. */
export function autosave(drive: Drive, delayMilliseconds = 600, onSaved: (ok: boolean) => void = () => {}) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  drive.onChange = () => {
    if (timer) return;
    timer = setTimeout(async () => { timer = null; onSaved(await saveDrive(drive)); }, delayMilliseconds);
  };
}
