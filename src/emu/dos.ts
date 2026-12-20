/**
 * `INT` [interrupt] 21h: the part of MS-DOS (Microsoft Disk Operating System) that MCOM.EXE uses, on drive C: in memory (the port of mcomtui/dos.py).
 *
 * Why a separate file: DOS is one job, apart from the BIOS (Basic Input/Output System, `bios.ts`) and the drive (`drive.ts`). `pc.ts` makes it.
 */
import { CARRY_FLAG, ZERO_FLAG } from './cpu';
import type { Printer } from './bios';
import { Drive, type FileNode, newDirectory, newFile } from './drive';
import { Exit, type Machine, PROGRAM_SEGMENT_PREFIX_SEGMENT, TOP_SEGMENT } from './machine';

/** The DOS error codes. */
const ERROR_INVALID_FUNCTION = 1, ERROR_FILE_NOT_FOUND = 2, ERROR_PATH_NOT_FOUND = 3, ERROR_ACCESS_DENIED = 5, ERROR_INVALID_HANDLE = 6, ERROR_NOT_ENOUGH_MEMORY = 8, ERROR_NO_MORE_FILES = 18;

/** An open file: its node and file pointer. */
interface Handle { file: FileNode; position: number }
/** An open handle: a file, or the printer. */
type Open = Handle | 'printer';

/** Gives bytes as Latin-1 text. */
const latin1 = (data: Uint8Array) => Array.from(data, characterCode => String.fromCharCode(characterCode)).join('');
/** Gives the Latin-1 bytes of a string. */
const latin1Bytes = (text: string) => Uint8Array.from(text, character => character.charCodeAt(0) & 0xFF);

/** Gives the DOS packed time and date of a host time stamp (milliseconds), in local time. Why: directory entries and AH=57h. */
export function packedDosTime(timestampMilliseconds: number): [number, number] {
  const when = new Date(timestampMilliseconds);
  const date = ((Math.max(when.getFullYear(), 1980) - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate();
  const time = (when.getHours() << 11) | (when.getMinutes() << 5) | Math.floor(when.getSeconds() / 2);
  return [time, date];
}

/** Matches one name part as fnmatch ('*', '?'). */
function globMatch(pattern: string, name: string): boolean {
  const expression = new RegExp('^' + pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 's');
  return expression.test(name);
}

/** Matches an 8.3 name with a DOS wildcard ('*.*' also matches names without a dot). Why: find first and find next. */
export function dosMatch(pattern: string, name: string): boolean {
  const upperPattern = pattern.toUpperCase();
  const dot = upperPattern.indexOf('.');
  const patternBase = dot < 0 ? upperPattern : upperPattern.slice(0, dot), patternExtension = dot < 0 ? '' : upperPattern.slice(dot + 1);
  const nameDot = name.indexOf('.');
  const nameBase = nameDot < 0 ? name : name.slice(0, nameDot), nameExtension = nameDot < 0 ? '' : name.slice(nameDot + 1);
  return globMatch(patternBase || '*', nameBase) && (pattern.includes('.') ? globMatch(patternExtension, nameExtension) : nameExtension === '' || patternBase.endsWith('*'));
}

/** The DOS of the emulated PC. Why: MCOM.EXE reads and writes its setup files through DOS. */
export class Dos {
  private readonly files = new Map<number, Open>();
  private diskTransferArea: [number, number] = [PROGRAM_SEGMENT_PREFIX_SEGMENT, 0x80];
  private readonly findState = new Map<string, [string, import('./drive').Node][]>();
  private readonly blocks = new Map<number, number>();     // Segment -> paragraphs.
  private programBlock: [number, number] = [PROGRAM_SEGMENT_PREFIX_SEGMENT, TOP_SEGMENT - PROGRAM_SEGMENT_PREFIX_SEGMENT];
  private lastError = 0;
  trace = false;

  /** Registers `INT` 21h and `INT` 20h. */
  constructor(readonly machine: Machine, readonly drive: Drive, readonly log: (message: string) => void,
              readonly printer: Printer, readonly shell: () => void) {
    machine.interruptHandlers.set(0x21, () => this.dosInterrupt());
    machine.interruptHandlers.set(0x20, () => { throw new Exit(0); });
  }

  /** Ends a call with success (`CF` clear), and sets `AX` when given. */
  private ok(result?: number) {
    if (result !== undefined) this.machine.set({ ax: result });
    this.machine.setFlag(CARRY_FLAG, false);
  }
  /** Ends a call with an error (`CF` set, `AX` = code). */
  private fail(code: number) {
    this.lastError = code;
    this.machine.set({ ax: code });
    this.machine.setFlag(CARRY_FLAG, true);
  }
  /** Gives the path at `DS`:`DX`. */
  private pathArgument(segment = this.machine.ds, offset = this.machine.dx): string { return latin1(this.machine.zeroTerminated(segment, offset)); }
  /** Gives a new handle (5 or more) for an open file. */
  private newHandle(openEntry: Open): number {
    let handle = 5;
    while (this.files.has(handle)) handle++;
    this.files.set(handle, openEntry);
    return handle;
  }
  /** Tells the drive that it changed. Why: the page saves the drive. */
  private changed() { this.drive.onChange(); }

  // ---- Memory -----------------------------------------------------------------------------------
  /** Gives the used blocks as [segment, paragraphs], sorted. */
  private used(): [number, number][] {
    return [this.programBlock, ...this.blocks.entries()].sort((first, second) => first[0] - second[0]);
  }
  /** Allocates the first free block of `paras` paragraphs. Gives [segment, 0] or [0, largest free]. */
  private allocate(paragraphs: number): [number, number] {
    const used = this.used();
    let largest = 0;
    for (let blockIndex = 0; blockIndex < used.length; blockIndex++) {
      const [segment, size] = used[blockIndex];
      const gapStart = segment + size + 1;
      const gapEnd = blockIndex + 1 < used.length ? used[blockIndex + 1][0] - 1 : TOP_SEGMENT;
      const gap = gapEnd - gapStart;
      if (gap >= paragraphs) { this.blocks.set(gapStart, paragraphs); return [gapStart, gap]; }
      largest = Math.max(largest, gap);
    }
    return [0, Math.max(largest, 0)];
  }
  /** Resizes a block. Gives [ok, largest possible]. */
  private resize(segment: number, paragraphs: number): [boolean, number] {
    const limitAbove = (candidates: number[]) => {
      const others = candidates.filter(start => start > segment);
      return (others.length ? Math.min(...others) - 1 : TOP_SEGMENT) - segment;
    };
    if (segment === this.programBlock[0]) {
      const limit = limitAbove([...this.blocks.keys()]);
      if (paragraphs <= limit) { this.programBlock = [segment, paragraphs]; return [true, paragraphs]; }
      return [false, limit];
    }
    if (this.blocks.has(segment)) {
      const limit = limitAbove([...this.blocks.keys(), this.programBlock[0]]);
      if (paragraphs <= limit) { this.blocks.set(segment, paragraphs); return [true, paragraphs]; }
      return [false, limit];
    }
    return [false, 0];
  }

  // ---- Dispatcher ---------------------------------------------------------------------------------
  /** The service of each `AH` function number. Why: `INT` 21h picks its service by `AH`. */
  private readonly services: Record<number, () => void> = {
    0x02: () => this.displayCharacter(), 0x06: () => this.directConsole(), 0x09: () => this.printString(),
    0x0E: () => this.selectDisk(), 0x19: () => this.currentDisk(), 0x1A: () => this.setDiskTransferArea(),
    0x2F: () => this.getDiskTransferArea(), 0x25: () => this.setVector(), 0x35: () => this.getVector(),
    0x2A: () => this.getDate(), 0x2C: () => this.getTime(), 0x2B: () => this.setDate(), 0x2D: () => this.setTime(),
    0x30: () => this.getVersion(), 0x33: () => this.breakCheck(), 0x36: () => this.freeDiskSpace(),
    0x3B: () => this.changeDirectory(), 0x39: () => this.makeDirectory(), 0x3A: () => this.removeDirectory(),
    0x47: () => this.currentDirectory(), 0x3C: () => this.createFile(), 0x5B: () => this.createNewFile(),
    0x3D: () => this.openFile(), 0x3E: () => this.closeHandle(), 0x3F: () => this.readHandle(),
    0x40: () => this.writeHandle(), 0x41: () => this.deleteFile(), 0x42: () => this.moveFilePointer(),
    0x43: () => this.fileAttributes(), 0x44: () => this.inputOutputControl(), 0x45: () => this.duplicateHandle(),
    0x48: () => this.allocateMemory(), 0x49: () => this.freeMemory(), 0x4A: () => this.resizeMemory(),
    0x4B: () => this.runProgram(), 0x4D: () => this.returnCode(), 0x4C: () => this.exitProgram(),
    0x4E: () => this.findFirst(), 0x4F: () => this.findNextFile(), 0x56: () => this.renameFile(),
    0x57: () => this.fileDateTime(), 0x59: () => this.extendedError(), 0x62: () => this.programSegmentPrefix(),
    0x51: () => this.programSegmentPrefix(),
  };

  /** Handles `INT` 21h: calls the service of the function number in `AH`. */
  dosInterrupt() {
    const machine = this.machine, ah = machine.getByteRegister('ah');
    if (this.trace) this.log(`DOS AX=${machine.ax.toString(16)} BX=${machine.bx.toString(16)} CX=${machine.cx.toString(16)} DX=${machine.dx.toString(16)}`);
    const service = this.services[ah];
    if (!service) {
      this.log(`DOS: unimplemented AH=${ah.toString(16)} AX=${machine.ax.toString(16)} at ${machine.cs.toString(16)}:${machine.ip.toString(16)}`);
      this.fail(ERROR_INVALID_FUNCTION);
      return;
    }
    service();
  }

  /** AH=02h: Display a character (ignored). */
  displayCharacter() {}
  /** AH=06h: Direct console input and output: no key. */
  directConsole() { this.machine.setFlag(ZERO_FLAG, true); this.machine.setByteRegister('al', 0); }
  /** AH=09h: Print a $-terminated string to the log. */
  printString() {
    const memoryBytes = this.machine.read(this.machine.ds * 16 + this.machine.dx, 512);
    const end = memoryBytes.indexOf(0x24);
    this.log(`DOS print: ${latin1(end < 0 ? memoryBytes : memoryBytes.slice(0, end))}`);
  }
  /** AH=0Eh: Select the disk (gives 3 drives). */
  selectDisk() { this.machine.setByteRegister('al', 3); }
  /** AH=19h: Get the current disk (C:). */
  currentDisk() { this.machine.setByteRegister('al', 2); }
  /** AH=1Ah: Set the DTA (Disk Transfer Area). */
  setDiskTransferArea() { this.diskTransferArea = [this.machine.ds, this.machine.dx]; }
  /** AH=2Fh: Get the DTA. */
  getDiskTransferArea() { this.machine.set({ es: this.diskTransferArea[0], bx: this.diskTransferArea[1] }); }
  /** AH=25h: Set an interrupt vector. */
  setVector() { const vectorNumber = this.machine.getByteRegister('al'); this.machine.writeWord(vectorNumber * 4, this.machine.dx); this.machine.writeWord(vectorNumber * 4 + 2, this.machine.ds); }
  /** AH=35h: Get an interrupt vector. */
  getVector() { const [segment, offset] = this.machine.vector(this.machine.getByteRegister('al')); this.machine.set({ es: segment, bx: offset }); }
  /** AH=2Ah: Get the date. */
  getDate() {
    const wallTime = this.machine.clock.wall();
    this.machine.set({ cx: wallTime.getFullYear(), dx: ((wallTime.getMonth() + 1) << 8) | wallTime.getDate() });
    this.machine.setByteRegister('al', wallTime.getDay());
  }
  /** AH=2Ch: Get the time. */
  getTime() {
    const wallTime = this.machine.clock.wall();
    this.machine.set({ cx: (wallTime.getHours() << 8) | wallTime.getMinutes(), dx: (wallTime.getSeconds() << 8) | Math.floor(wallTime.getMilliseconds() / 10) });
  }
  /** AH=2Bh: Set the date (ignored). */
  setDate() { this.machine.setByteRegister('al', 0); }
  /** AH=2Dh: Set the time (ignored). */
  setTime() { this.machine.setByteRegister('al', 0); }
  /** AH=30h: Get the DOS version. */
  getVersion() { this.machine.set({ ax: 0x0005, bx: 0, cx: 0 }); }
  /** AH=33h: Control-Break check. */
  breakCheck() { this.machine.setByteRegister('dl', 0); }
  /** AH=36h: Get the free disk space. */
  freeDiskSpace() { this.machine.set({ ax: 64, bx: 0x7FFF, cx: 512, dx: 0xFFFF }); }

  /** AH=3Bh: Change the directory. */
  changeDirectory() {
    const parts = this.drive.dosParts(this.pathArgument());
    const node = this.drive.resolve(parts);
    if (node && node.kind === 'dir') { this.drive.currentDirectory = parts.join('\\'); this.ok(); } else this.fail(ERROR_PATH_NOT_FOUND);
  }
  /** AH=39h: Make a directory. */
  makeDirectory() {
    const parentAndName = this.drive.parentOf(this.drive.dosParts(this.pathArgument()));
    if (!parentAndName || this.drive.find(parentAndName[0], parentAndName[1])) return this.fail(ERROR_ACCESS_DENIED);
    parentAndName[0].entries.set(parentAndName[1].toUpperCase(), newDirectory(this.drive.now()));
    this.changed();
    this.ok();
  }
  /** AH=3Ah: Remove a directory. */
  removeDirectory() {
    const parentAndName = this.drive.parentOf(this.drive.dosParts(this.pathArgument()));
    const hit = parentAndName && this.drive.find(parentAndName[0], parentAndName[1]);
    if (!parentAndName || !hit || hit[1].kind !== 'dir' || hit[1].entries.size) return this.fail(ERROR_PATH_NOT_FOUND);
    parentAndName[0].entries.delete(hit[0]);
    this.changed();
    this.ok();
  }
  /** AH=47h: Get the current directory. */
  currentDirectory() {
    const machine = this.machine;
    machine.write(machine.ds * 16 + machine.si, [...latin1Bytes(this.drive.currentDirectory), 0]);
    this.ok(0x0100);
  }

  /** AH=3Ch: Create a file. */
  createFile(exclusive = false) {
    const parentAndName = this.drive.parentOf(this.drive.dosParts(this.pathArgument()));
    if (!parentAndName) return this.fail(ERROR_PATH_NOT_FOUND);
    const hit = this.drive.find(parentAndName[0], parentAndName[1]);
    if (exclusive && hit) return this.fail(80);
    if (hit && hit[1].kind === 'dir') return this.fail(ERROR_ACCESS_DENIED);
    const newNode = newFile(new Uint8Array(0), this.drive.now());
    parentAndName[0].entries.set(hit ? hit[0] : parentAndName[1].toUpperCase(), newNode);
    this.changed();
    this.ok(this.newHandle({ file: newNode, position: 0 }));
  }
  /** AH=5Bh: Create a new file (fails when it exists). */
  createNewFile() { this.createFile(true); }

  /** AH=3Dh: Open a file. */
  openFile() {
    const path = this.pathArgument();
    if (['PRN', 'LPT1', 'PRN:', 'LPT1:'].includes(path.toUpperCase())) return this.ok(this.newHandle('printer'));
    const node = this.drive.resolve(this.drive.dosParts(path));
    if (!node || node.kind !== 'file') return this.fail(ERROR_FILE_NOT_FOUND);
    this.ok(this.newHandle({ file: node, position: 0 }));
  }
  /** AH=3Eh: Close a handle. */
  closeHandle() {
    const handle = this.machine.bx;
    const openEntry = this.files.get(handle);
    this.files.delete(handle);
    if (openEntry === undefined && handle > 4) return this.fail(ERROR_INVALID_HANDLE);
    this.ok();
  }
  /** AH=3Fh: Read from a handle. */
  readHandle() {
    const machine = this.machine, handle = machine.bx, byteCount = machine.cx;
    const openEntry = this.files.get(handle);
    if (openEntry === undefined) return handle === 0 || handle === 3 ? this.ok(0) : this.fail(ERROR_INVALID_HANDLE);
    if (openEntry === 'printer') return this.ok(0);
    const data = openEntry.file.data.subarray(openEntry.position, Math.min(openEntry.file.size, openEntry.position + byteCount));
    machine.write(machine.ds * 16 + machine.dx, data);
    openEntry.position += data.length;
    this.ok(data.length);
  }
  /** AH=40h: Write to a handle. */
  writeHandle() {
    const machine = this.machine, handle = machine.bx, byteCount = machine.cx;
    const data = machine.read(machine.ds * 16 + machine.dx, byteCount);
    if (handle === 1 || handle === 2) {
      const text = latin1(data);
      if (text.trim()) this.log(`stdout: ${text}`);
      return this.ok(byteCount);
    }
    if (handle === 4) { this.printer.write(data); return this.ok(byteCount); }
    const openEntry = this.files.get(handle);
    if (openEntry === undefined) return this.fail(ERROR_INVALID_HANDLE);
    if (openEntry === 'printer') { this.printer.write(data); return this.ok(byteCount); }
    const file = openEntry.file;
    if (byteCount === 0) file.size = openEntry.position;                        // Truncate at the file pointer.
    else {
      const end = openEntry.position + byteCount;
      if (end > file.data.length) {
        const grown = new Uint8Array(Math.max(end, file.data.length * 2, 64));
        grown.set(file.data.subarray(0, file.size));
        file.data = grown;
      }
      if (openEntry.position > file.size) file.data.fill(0, file.size, openEntry.position);
      file.data.set(data, openEntry.position);
      openEntry.position = end;
      file.size = Math.max(file.size, end);
    }
    file.modifiedTime = this.drive.now();
    this.changed();
    this.ok(byteCount);
  }
  /** AH=41h: Delete a file. */
  deleteFile() {
    const parentAndName = this.drive.parentOf(this.drive.dosParts(this.pathArgument()));
    const hit = parentAndName && this.drive.find(parentAndName[0], parentAndName[1]);
    if (!parentAndName || !hit || hit[1].kind !== 'file') return this.fail(ERROR_FILE_NOT_FOUND);
    parentAndName[0].entries.delete(hit[0]);
    this.changed();
    this.ok();
  }
  /** AH=42h: Move the file pointer. */
  moveFilePointer() {
    const machine = this.machine;
    const openEntry = this.files.get(machine.bx);
    if (openEntry === undefined) return this.fail(ERROR_INVALID_HANDLE);
    let offset = machine.cx * 0x10000 + machine.dx;
    if (offset >= 0x80000000) offset -= 0x100000000;
    const origin = machine.getByteRegister('al');
    let position = 0;
    if (openEntry !== 'printer') {
      position = Math.max(0, (origin === 0 ? 0 : origin === 1 ? openEntry.position : openEntry.file.size) + offset);
      openEntry.position = position;
    }
    machine.set({ dx: Math.floor(position / 0x10000), ax: position & 0xFFFF });
    machine.setFlag(CARRY_FLAG, false);
  }
  /** AH=43h: Get or set the file attributes. */
  fileAttributes() {
    const node = this.drive.resolve(this.drive.dosParts(this.pathArgument()));
    if (!node) return this.fail(ERROR_FILE_NOT_FOUND);
    this.machine.set({ cx: node.kind === 'dir' ? 0x10 : 0x20 });
    this.ok(this.machine.ax);
  }
  /** AH=44h: input and output control [`IOCTL`]. */
  inputOutputControl() {
    const machine = this.machine, subfunction = machine.getByteRegister('al'), handle = machine.bx;
    if (subfunction === 0) {
      let deviceInformation = ({ 0: 0x80D3, 1: 0x80D3, 2: 0x80D3, 3: 0x80C0, 4: 0xA0C0 } as Record<number, number>)[handle];
      if (deviceInformation === undefined) {
        if (!this.files.has(handle)) return this.fail(ERROR_INVALID_HANDLE);
        deviceInformation = this.files.get(handle) === 'printer' ? 0x80A0 : 0x0002;
      }
      machine.set({ dx: deviceInformation });
      return this.ok(deviceInformation);
    }
    if (subfunction === 6 || subfunction === 7) { machine.setByteRegister('al', 0xFF); return this.ok(machine.ax); }
    if (subfunction === 8) return this.ok(1);
    this.ok(0);
  }
  /** AH=45h: Duplicate a handle. */
  duplicateHandle() {
    const openEntry = this.files.get(this.machine.bx);
    if (openEntry === undefined) return this.fail(ERROR_INVALID_HANDLE);
    this.ok(this.newHandle(openEntry));
  }
  /** AH=48h: Allocate memory. */
  allocateMemory() {
    const [segment, largest] = this.allocate(this.machine.bx);
    if (segment) this.ok(segment);
    else { this.machine.set({ bx: largest }); this.fail(ERROR_NOT_ENOUGH_MEMORY); }
  }
  /** AH=49h: Free memory. */
  freeMemory() { this.blocks.delete(this.machine.es); this.ok(); }
  /** AH=4Ah: Resize a memory block. */
  resizeMemory() {
    const [good, available] = this.resize(this.machine.es, this.machine.bx);
    if (good) this.ok();
    else { this.machine.set({ bx: available }); this.fail(ERROR_NOT_ENOUGH_MEMORY); }
  }
  /** AH=4Bh: Run a program (the shell). */
  runProgram() { this.shell(); this.ok(0); }
  /** AH=4Dh: Get the return code. */
  returnCode() { this.ok(0); }
  /** AH=4Ch: Exit with a return code. */
  exitProgram() { throw new Exit(this.machine.getByteRegister('al')); }

  /** AH=4Eh: Find the first file. */
  findFirst() {
    const machine = this.machine, attributeMask = machine.cx;
    const parts = this.drive.dosParts(this.pathArgument());
    const pattern = parts.length ? parts[parts.length - 1] : '*.*';
    const directory = this.drive.resolve(parts.slice(0, -1));
    const results: [string, import('./drive').Node][] = [];
    if (directory && directory.kind === 'dir') {
      for (const name of [...directory.entries.keys()].sort()) {
        const upperName = name.toUpperCase();
        if (upperName.length > 12 || upperName.startsWith('.')) continue;
        const node = directory.entries.get(name)!;
        if (node.kind === 'dir' && !(attributeMask & 0x10)) continue;
        if (dosMatch(pattern, upperName)) results.push([upperName, node]);
      }
    }
    this.findState.set(this.diskTransferArea.join(':'), results);
    this.findNext();
  }
  /** AH=4Fh: Find the next file. */
  findNextFile() { this.findNext(); }
  /** Writes the next match into the DTA, or gives an error when there is none. */
  private findNext() {
    const machine = this.machine;
    const results = this.findState.get(this.diskTransferArea.join(':')) ?? [];
    const next = results.shift();
    if (!next) return this.fail(ERROR_NO_MORE_FILES);
    const [name, node] = next;
    const [time, date] = packedDosTime(node.modifiedTime);
    const record = new Uint8Array(43);
    const recordView = new DataView(record.buffer);
    record[0x15] = node.kind === 'dir' ? 0x10 : 0x20;
    recordView.setUint16(0x16, time, true);
    recordView.setUint16(0x18, date, true);
    recordView.setUint32(0x1A, node.kind === 'dir' ? 0 : node.size, true);
    record.set([...latin1Bytes(name), 0], 0x1E);
    machine.write(this.diskTransferArea[0] * 16 + this.diskTransferArea[1], record);
    this.ok(0);
  }
  /** AH=56h: Rename a file. */
  renameFile() {
    const machine = this.machine;
    const source = this.drive.parentOf(this.drive.dosParts(this.pathArgument()));
    const destination = this.drive.parentOf(this.drive.dosParts(latin1(machine.zeroTerminated(machine.es, machine.di))));
    const hit = source && this.drive.find(source[0], source[1]);
    if (!source || !destination || !hit) return this.fail(ERROR_ACCESS_DENIED);
    const old = this.drive.find(destination[0], destination[1]);               // As Python os.rename: it replaces a file.
    source[0].entries.delete(hit[0]);
    if (old) destination[0].entries.delete(old[0]);
    destination[0].entries.set(old ? old[0] : destination[1].toUpperCase(), hit[1]);
    this.changed();
    this.ok();
  }
  /** AH=57h: Get or set the file date and time. */
  fileDateTime() {
    const openEntry = this.files.get(this.machine.bx);
    if (openEntry === undefined) return this.fail(ERROR_INVALID_HANDLE);
    if (this.machine.getByteRegister('al') === 0) {
      const [time, date] = openEntry === 'printer' ? [0, 0] : packedDosTime(openEntry.file.modifiedTime);
      this.machine.set({ cx: time, dx: date });
    }
    this.ok();
  }
  /** AH=59h: Get the extended error. */
  extendedError() { this.machine.set({ ax: this.lastError, bx: 0x0101, cx: 0 }); }
  /** AH=62h and AH=51h: Get the PSP (Program Segment Prefix). */
  programSegmentPrefix() { this.machine.set({ bx: PROGRAM_SEGMENT_PREFIX_SEGMENT }); }
}

/** Re-export of Drive. Why: callers that make a Dos can take Drive from here. */
export { Drive };
