/**
 * Drive C: as a directory tree in memory (the browser keeps it in IndexedDB; see store.ts).
 *
 * Names match without case, and new names are in upper case, as the host-directory drive of mcomtui/dos.py.
 *
 * Why a separate file: the file system is one job. `dos.ts`, `store.ts` and `main.ts` use it.
 */

/** A file: its bytes (the buffer can be larger than `size`), size and time. */
export interface FileNode { kind: 'file'; data: Uint8Array; size: number; modifiedTime: number }
/** A directory: its entries and time. */
export interface DirectoryNode { kind: 'dir'; entries: Map<string, Node>; modifiedTime: number }
/** A file or a directory. */
export type Node = FileNode | DirectoryNode;

/** Makes an empty directory. */
export const newDirectory = (modifiedTime = Date.now()): DirectoryNode => ({ kind: 'dir', entries: new Map(), modifiedTime });
/** Makes a file with the given bytes. */
export const newFile = (data: Uint8Array = new Uint8Array(0), modifiedTime = Date.now()): FileNode =>
  ({ kind: 'file', data, size: data.length, modifiedTime });

/** Gives the bytes of a file (its buffer can be larger than its size). */
export const fileBytes = (file: FileNode) => file.data.subarray(0, file.size);

/** Drive C:. Why: MCOM.EXE reads and writes its setup files on it. */
export class Drive {
  root: DirectoryNode = newDirectory();
  currentDirectory = '';                                  // The DOS path below C:\, in upper case, with no leading backslash.
  onChange: () => void = () => {};
  now: () => number = () => Date.now();

  /** Gives the parts of a DOS path, from the current directory, in upper case. */
  dosParts(path: string): string[] {
    path = path.replace(/\//g, '\\');
    if (path.length >= 2 && path[1] === ':') path = path.slice(2);
    let parts: string[];
    if (path.startsWith('\\')) { parts = []; path = path.slice(1); }
    else parts = this.currentDirectory.split('\\').filter(Boolean);
    for (const part of path.split('\\')) {
      if (part === '' || part === '.') continue;
      if (part === '..') parts.pop();
      else parts.push(part.toUpperCase());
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
  find(directory: DirectoryNode, name: string): [string, Node] | null {
    for (const [storedName, node] of directory.entries) if (storedName.toUpperCase() === name.toUpperCase()) return [storedName, node];
    return null;
  }

  /** Gives [parent directory, last name] of a path, or null. Why: create, rename and delete need the parent. */
  parentOf(parts: string[]): [DirectoryNode, string] | null {
    const parent = this.resolve(parts.slice(0, -1));
    if (!parent || parent.kind !== 'dir' || !parts.length) return null;
    return [parent, parts[parts.length - 1]];
  }

  // ---- Helpers for the page and the tests --------------------------------------------------
  /** Writes a file and makes the missing directories. */
  writeFile(path: string, data: Uint8Array, modifiedTime = this.now()) {
    const parts = this.dosParts(path.startsWith('\\') ? path : '\\' + path);
    let directory = this.root;
    for (const part of parts.slice(0, -1)) {
      const hit = this.find(directory, part);
      if (hit && hit[1].kind === 'dir') directory = hit[1];
      else { const created = newDirectory(modifiedTime); directory.entries.set(part, created); directory = created; }
    }
    const name = parts[parts.length - 1];
    const hit = this.find(directory, name);
    directory.entries.set(hit ? hit[0] : name, newFile(data.slice(), modifiedTime));
    this.onChange();
  }

  /** Gives the bytes of a file, or null. */
  readFile(path: string): Uint8Array | null {
    const node = this.resolve(this.dosParts(path.startsWith('\\') ? path : '\\' + path));
    return node && node.kind === 'file' ? fileBytes(node) : null;
  }

  /** Deletes a file or a directory. */
  remove(path: string) {
    const parentAndName = this.parentOf(this.dosParts(path.startsWith('\\') ? path : '\\' + path));
    const hit = parentAndName && this.find(parentAndName[0], parentAndName[1]);
    if (parentAndName && hit) { parentAndName[0].entries.delete(hit[0]); this.onChange(); }
  }

  /** Gives each file as [DOS path, node], sorted. Why: the page lists the files and saves them. */
  list(directory: DirectoryNode = this.root, prefix = ''): [string, FileNode][] {
    const out: [string, FileNode][] = [];
    for (const [name, node] of [...directory.entries].sort((first, second) => (first[0] < second[0] ? -1 : 1))) {
      const path = prefix ? `${prefix}\\${name}` : name;
      if (node.kind === 'file') out.push([path, node]);
      else out.push(...this.list(node, path));
    }
    return out;
  }
}
