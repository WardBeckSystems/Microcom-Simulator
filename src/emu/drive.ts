/**
 * Drive C: as a directory tree in memory (the browser keeps it in IndexedDB; see store.ts).
 *
 * Names match without case, and new names are in upper case, as the host-directory drive of mcomtui/dos.py.
 *
 * Why a separate file: the file system is one job. `dos.ts`, `store.ts` and `main.ts` use it.
 */

/** A file: its bytes (the buffer can be larger than `size`), size and time. */
export interface FileNode { kind: 'file'; data: Uint8Array; size: number; mtime: number }
/** A directory: its entries and time. */
export interface DirNode { kind: 'dir'; entries: Map<string, Node>; mtime: number }
/** A file or a directory. */
export type Node = FileNode | DirNode;

/** Makes an empty directory. */
export const newDir = (mtime = Date.now()): DirNode => ({ kind: 'dir', entries: new Map(), mtime });
/** Makes a file with the given bytes. */
export const newFile = (data: Uint8Array = new Uint8Array(0), mtime = Date.now()): FileNode =>
  ({ kind: 'file', data, size: data.length, mtime });

/** Gives the bytes of a file (its buffer can be larger than its size). */
export const fileBytes = (f: FileNode) => f.data.subarray(0, f.size);

/** Drive C:. Why: MCOM.EXE reads and writes its setup files on it. */
export class Drive {
  root: DirNode = newDir();
  cwd = '';                                  // The DOS path below C:\, in upper case, with no leading backslash.
  onChange: () => void = () => {};
  now: () => number = () => Date.now();

  /** Gives the parts of a DOS path, from the current directory, in upper case. */
  dosParts(path: string): string[] {
    path = path.replace(/\//g, '\\');
    if (path.length >= 2 && path[1] === ':') path = path.slice(2);
    let parts: string[];
    if (path.startsWith('\\')) { parts = []; path = path.slice(1); }
    else parts = this.cwd.split('\\').filter(Boolean);
    for (const p of path.split('\\')) {
      if (p === '' || p === '.') continue;
      if (p === '..') parts.pop();
      else parts.push(p.toUpperCase());
    }
    return parts;
  }

  /** Gives the node at these parts, or null. */
  resolve(parts: string[]): Node | null {
    let node: Node = this.root;
    for (const part of parts) {
      if (node.kind !== 'dir') return null;
      const hit = this.find(node, part);
      if (!hit) return null;
      node = hit[1];
    }
    return node;
  }

  /** Gives [stored name, node] of a name in a directory (no case), or null. */
  find(dir: DirNode, name: string): [string, Node] | null {
    for (const [n, node] of dir.entries) if (n.toUpperCase() === name.toUpperCase()) return [n, node];
    return null;
  }

  /** Gives [parent directory, last name] of a path, or null. Why: create, rename and delete need the parent. */
  parentOf(parts: string[]): [DirNode, string] | null {
    const parent = this.resolve(parts.slice(0, -1));
    if (!parent || parent.kind !== 'dir' || !parts.length) return null;
    return [parent, parts[parts.length - 1]];
  }

  // ---- Helpers for the page and the tests --------------------------------------------------
  /** Writes a file and makes the missing directories. */
  writeFile(path: string, data: Uint8Array, mtime = this.now()) {
    const parts = this.dosParts(path.startsWith('\\') ? path : '\\' + path);
    let dir = this.root;
    for (const p of parts.slice(0, -1)) {
      const hit = this.find(dir, p);
      if (hit && hit[1].kind === 'dir') dir = hit[1];
      else { const d = newDir(mtime); dir.entries.set(p, d); dir = d; }
    }
    const name = parts[parts.length - 1];
    const hit = this.find(dir, name);
    dir.entries.set(hit ? hit[0] : name, newFile(data.slice(), mtime));
    this.onChange();
  }

  /** Gives the bytes of a file, or null. */
  readFile(path: string): Uint8Array | null {
    const n = this.resolve(this.dosParts(path.startsWith('\\') ? path : '\\' + path));
    return n && n.kind === 'file' ? fileBytes(n) : null;
  }

  /** Deletes a file or a directory. */
  remove(path: string) {
    const pp = this.parentOf(this.dosParts(path.startsWith('\\') ? path : '\\' + path));
    const hit = pp && this.find(pp[0], pp[1]);
    if (pp && hit) { pp[0].entries.delete(hit[0]); this.onChange(); }
  }

  /** Gives each file as [DOS path, node], sorted. Why: the page lists the files and saves them. */
  list(dir: DirNode = this.root, prefix = ''): [string, FileNode][] {
    const out: [string, FileNode][] = [];
    for (const [name, node] of [...dir.entries].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
      const p = prefix ? `${prefix}\\${name}` : name;
      if (node.kind === 'file') out.push([p, node]);
      else out.push(...this.list(node, p));
    }
    return out;
  }
}
