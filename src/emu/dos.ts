/**
 * INT 21h: the part of MS-DOS that MCOM.EXE uses, on drive C: in memory (the port of mcomtui/dos.py).
 *
 * Why a separate file: DOS is one job, apart from the BIOS (`bios.ts`) and the drive (`drive.ts`). `pc.ts` makes it.
 */
import { CARRY_FLAG, ZERO_FLAG } from './cpu';
import type { Printer } from './bios';
import { Drive, type FileNode, newDir, newFile } from './drive';
import { Exit, type Machine, PSP_SEG, TOP_SEG } from './machine';

/** The DOS error codes. */
const E_NOFUNC = 1, E_NOFILE = 2, E_NOPATH = 3, E_ACCESS = 5, E_BADHANDLE = 6, E_NOMEM = 8, E_NOMORE = 18;

/** An open file: its node and file pointer. */
interface Handle { file: FileNode; pos: number }
/** An open handle: a file, or the printer. */
type Open = Handle | 'printer';

/** Gives bytes as Latin-1 text. */
const latin1 = (b: Uint8Array) => Array.from(b, c => String.fromCharCode(c)).join('');
/** Gives the Latin-1 bytes of a string. */
const bytes = (s: string) => Uint8Array.from(s, c => c.charCodeAt(0) & 0xFF);

/** Gives the DOS packed time and date of a host time stamp (ms), in local time. Why: directory entries and AH=57h. */
export function dosTime(ms: number): [number, number] {
  const t = new Date(ms);
  const date = ((Math.max(t.getFullYear(), 1980) - 1980) << 9) | ((t.getMonth() + 1) << 5) | t.getDate();
  const time = (t.getHours() << 11) | (t.getMinutes() << 5) | Math.floor(t.getSeconds() / 2);
  return [time, date];
}

/** Matches one name part as fnmatch ('*', '?'). */
function globMatch(pat: string, name: string): boolean {
  const re = new RegExp('^' + pat.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 's');
  return re.test(name);
}

/** Matches an 8.3 name with a DOS wildcard ('*.*' also matches names without a dot). Why: find first and find next. */
export function dosMatch(pattern: string, name: string): boolean {
  const up = pattern.toUpperCase();
  const dot = up.indexOf('.');
  const pb = dot < 0 ? up : up.slice(0, dot), pe = dot < 0 ? '' : up.slice(dot + 1);
  const nd = name.indexOf('.');
  const nb = nd < 0 ? name : name.slice(0, nd), ne = nd < 0 ? '' : name.slice(nd + 1);
  return globMatch(pb || '*', nb) && (pattern.includes('.') ? globMatch(pe, ne) : ne === '' || pb.endsWith('*'));
}

/** The DOS of the emulated PC. Why: MCOM.EXE reads and writes its setup files through DOS. */
export class Dos {
  private readonly files = new Map<number, Open>();
  private dta: [number, number] = [PSP_SEG, 0x80];
  private readonly findState = new Map<string, [string, import('./drive').Node][]>();
  private readonly blocks = new Map<number, number>();     // Segment -> paragraphs.
  private programBlock: [number, number] = [PSP_SEG, TOP_SEG - PSP_SEG];
  private lastError = 0;
  trace = false;

  /** Registers INT 21h and INT 20h. */
  constructor(readonly m: Machine, readonly fs: Drive, readonly log: (s: string) => void,
              readonly printer: Printer, readonly shell: () => void) {
    m.intHandlers.set(0x21, () => this.int21());
    m.intHandlers.set(0x20, () => { throw new Exit(0); });
  }

  /** Ends a call with success (CF clear), and sets AX when given. */
  private ok(ax?: number) {
    if (ax !== undefined) this.m.set({ ax });
    this.m.setFlag(CARRY_FLAG, false);
  }
  /** Ends a call with an error (CF set, AX = code). */
  private err(code: number) {
    this.lastError = code;
    this.m.set({ ax: code });
    this.m.setFlag(CARRY_FLAG, true);
  }
  /** Gives the path at DS:DX. */
  private pathArg(seg = this.m.ds, off = this.m.dx): string { return latin1(this.m.asciiz(seg, off)); }
  /** Gives a new handle (5 or more) for an open file. */
  private newHandle(f: Open): number {
    let h = 5;
    while (this.files.has(h)) h++;
    this.files.set(h, f);
    return h;
  }
  /** Tells the drive that it changed. Why: the page saves the drive. */
  private changed() { this.fs.onChange(); }

  // ---- Memory -----------------------------------------------------------------------------------
  /** Gives the used blocks as [segment, paragraphs], sorted. */
  private used(): [number, number][] {
    return [this.programBlock, ...this.blocks.entries()].sort((a, b) => a[0] - b[0]);
  }
  /** Allocates the first free block of `paras` paragraphs. Gives [segment, 0] or [0, largest free]. */
  private alloc(paras: number): [number, number] {
    const used = this.used();
    let largest = 0;
    for (let i = 0; i < used.length; i++) {
      const [seg, size] = used[i];
      const gapStart = seg + size + 1;
      const gapEnd = i + 1 < used.length ? used[i + 1][0] - 1 : TOP_SEG;
      const gap = gapEnd - gapStart;
      if (gap >= paras) { this.blocks.set(gapStart, paras); return [gapStart, gap]; }
      largest = Math.max(largest, gap);
    }
    return [0, Math.max(largest, 0)];
  }
  /** Resizes a block. Gives [ok, largest possible]. */
  private resize(seg: number, paras: number): [boolean, number] {
    const limitAbove = (cands: number[]) => {
      const others = cands.filter(s => s > seg);
      return (others.length ? Math.min(...others) - 1 : TOP_SEG) - seg;
    };
    if (seg === this.programBlock[0]) {
      const limit = limitAbove([...this.blocks.keys()]);
      if (paras <= limit) { this.programBlock = [seg, paras]; return [true, paras]; }
      return [false, limit];
    }
    if (this.blocks.has(seg)) {
      const limit = limitAbove([...this.blocks.keys(), this.programBlock[0]]);
      if (paras <= limit) { this.blocks.set(seg, paras); return [true, paras]; }
      return [false, limit];
    }
    return [false, 0];
  }

  // ---- Dispatcher ---------------------------------------------------------------------------------
  /** Handles INT 21h: calls the method fXX for AH = XX. */
  int21() {
    const m = this.m, ah = m.get8('ah');
    if (this.trace) this.log(`DOS AX=${m.ax.toString(16)} BX=${m.bx.toString(16)} CX=${m.cx.toString(16)} DX=${m.dx.toString(16)}`);
    const fn = (this as unknown as Record<string, (() => void) | undefined>)[`f${ah.toString(16).padStart(2, '0')}`];
    if (!fn) {
      this.log(`DOS: unimplemented AH=${ah.toString(16)} AX=${m.ax.toString(16)} at ${m.cs.toString(16)}:${m.ip.toString(16)}`);
      this.err(E_NOFUNC);
      return;
    }
    fn.call(this);
  }

  /** AH=02h: Display a character (ignored). */
  f02() {}
  /** AH=06h: Direct console I/O: no key. */
  f06() { this.m.setFlag(ZERO_FLAG, true); this.m.set8('al', 0); }
  /** AH=09h: Print a $-terminated string to the log. */
  f09() {
    const s = this.m.read(this.m.ds * 16 + this.m.dx, 512);
    const end = s.indexOf(0x24);
    this.log(`DOS print: ${latin1(end < 0 ? s : s.slice(0, end))}`);
  }
  /** AH=0Eh: Select the disk (gives 3 drives). */
  f0e() { this.m.set8('al', 3); }
  /** AH=19h: Get the current disk (C:). */
  f19() { this.m.set8('al', 2); }
  /** AH=1Ah: Set the DTA. */
  f1a() { this.dta = [this.m.ds, this.m.dx]; }
  /** AH=2Fh: Get the DTA. */
  f2f() { this.m.set({ es: this.dta[0], bx: this.dta[1] }); }
  /** AH=25h: Set an interrupt vector. */
  f25() { const n = this.m.get8('al'); this.m.w16(n * 4, this.m.dx); this.m.w16(n * 4 + 2, this.m.ds); }
  /** AH=35h: Get an interrupt vector. */
  f35() { const [seg, off] = this.m.vector(this.m.get8('al')); this.m.set({ es: seg, bx: off }); }
  /** AH=2Ah: Get the date. */
  f2a() {
    const t = this.m.clock.wall();
    this.m.set({ cx: t.getFullYear(), dx: ((t.getMonth() + 1) << 8) | t.getDate() });
    this.m.set8('al', t.getDay());
  }
  /** AH=2Ch: Get the time. */
  f2c() {
    const t = this.m.clock.wall();
    this.m.set({ cx: (t.getHours() << 8) | t.getMinutes(), dx: (t.getSeconds() << 8) | Math.floor(t.getMilliseconds() / 10) });
  }
  /** AH=2Bh: Set the date (ignored). */
  f2b() { this.m.set8('al', 0); }
  /** AH=2Dh: Set the time (ignored). */
  f2d() { this.m.set8('al', 0); }
  /** AH=30h: Get the DOS version. */
  f30() { this.m.set({ ax: 0x0005, bx: 0, cx: 0 }); }
  /** AH=33h: Ctrl-Break check. */
  f33() { this.m.set8('dl', 0); }
  /** AH=36h: Get the free disk space. */
  f36() { this.m.set({ ax: 64, bx: 0x7FFF, cx: 512, dx: 0xFFFF }); }

  /** AH=3Bh: Change the directory. */
  f3b() {
    const parts = this.fs.dosParts(this.pathArg());
    const n = this.fs.resolve(parts);
    if (n && n.kind === 'dir') { this.fs.cwd = parts.join('\\'); this.ok(); } else this.err(E_NOPATH);
  }
  /** AH=39h: Make a directory. */
  f39() {
    const pp = this.fs.parentOf(this.fs.dosParts(this.pathArg()));
    if (!pp || this.fs.find(pp[0], pp[1])) return this.err(E_ACCESS);
    pp[0].entries.set(pp[1].toUpperCase(), newDir(this.fs.now()));
    this.changed();
    this.ok();
  }
  /** AH=3Ah: Remove a directory. */
  f3a() {
    const pp = this.fs.parentOf(this.fs.dosParts(this.pathArg()));
    const hit = pp && this.fs.find(pp[0], pp[1]);
    if (!pp || !hit || hit[1].kind !== 'dir' || hit[1].entries.size) return this.err(E_NOPATH);
    pp[0].entries.delete(hit[0]);
    this.changed();
    this.ok();
  }
  /** AH=47h: Get the current directory. */
  f47() {
    const m = this.m;
    m.write(m.ds * 16 + m.si, [...bytes(this.fs.cwd), 0]);
    this.ok(0x0100);
  }

  /** AH=3Ch: Create a file. */
  f3c(exclusive = false) {
    const pp = this.fs.parentOf(this.fs.dosParts(this.pathArg()));
    if (!pp) return this.err(E_NOPATH);
    const hit = this.fs.find(pp[0], pp[1]);
    if (exclusive && hit) return this.err(80);
    if (hit && hit[1].kind === 'dir') return this.err(E_ACCESS);
    const f = newFile(new Uint8Array(0), this.fs.now());
    pp[0].entries.set(hit ? hit[0] : pp[1].toUpperCase(), f);
    this.changed();
    this.ok(this.newHandle({ file: f, pos: 0 }));
  }
  /** AH=5Bh: Create a new file (fails when it exists). */
  f5b() { this.f3c(true); }

  /** AH=3Dh: Open a file. */
  f3d() {
    const path = this.pathArg();
    if (['PRN', 'LPT1', 'PRN:', 'LPT1:'].includes(path.toUpperCase())) return this.ok(this.newHandle('printer'));
    const n = this.fs.resolve(this.fs.dosParts(path));
    if (!n || n.kind !== 'file') return this.err(E_NOFILE);
    this.ok(this.newHandle({ file: n, pos: 0 }));
  }
  /** AH=3Eh: Close a handle. */
  f3e() {
    const h = this.m.bx;
    const f = this.files.get(h);
    this.files.delete(h);
    if (f === undefined && h > 4) return this.err(E_BADHANDLE);
    this.ok();
  }
  /** AH=3Fh: Read from a handle. */
  f3f() {
    const m = this.m, h = m.bx, n = m.cx;
    const f = this.files.get(h);
    if (f === undefined) return h === 0 || h === 3 ? this.ok(0) : this.err(E_BADHANDLE);
    if (f === 'printer') return this.ok(0);
    const data = f.file.data.subarray(f.pos, Math.min(f.file.size, f.pos + n));
    m.write(m.ds * 16 + m.dx, data);
    f.pos += data.length;
    this.ok(data.length);
  }
  /** AH=40h: Write to a handle. */
  f40() {
    const m = this.m, h = m.bx, n = m.cx;
    const data = m.read(m.ds * 16 + m.dx, n);
    if (h === 1 || h === 2) {
      const s = latin1(data);
      if (s.trim()) this.log(`stdout: ${s}`);
      return this.ok(n);
    }
    if (h === 4) { this.printer.write(data); return this.ok(n); }
    const f = this.files.get(h);
    if (f === undefined) return this.err(E_BADHANDLE);
    if (f === 'printer') { this.printer.write(data); return this.ok(n); }
    const file = f.file;
    if (n === 0) file.size = f.pos;                        // Truncate at the file pointer.
    else {
      const end = f.pos + n;
      if (end > file.data.length) {
        const grown = new Uint8Array(Math.max(end, file.data.length * 2, 64));
        grown.set(file.data.subarray(0, file.size));
        file.data = grown;
      }
      if (f.pos > file.size) file.data.fill(0, file.size, f.pos);
      file.data.set(data, f.pos);
      f.pos = end;
      file.size = Math.max(file.size, end);
    }
    file.mtime = this.fs.now();
    this.changed();
    this.ok(n);
  }
  /** AH=41h: Delete a file. */
  f41() {
    const pp = this.fs.parentOf(this.fs.dosParts(this.pathArg()));
    const hit = pp && this.fs.find(pp[0], pp[1]);
    if (!pp || !hit || hit[1].kind !== 'file') return this.err(E_NOFILE);
    pp[0].entries.delete(hit[0]);
    this.changed();
    this.ok();
  }
  /** AH=42h: Move the file pointer. */
  f42() {
    const m = this.m;
    const f = this.files.get(m.bx);
    if (f === undefined) return this.err(E_BADHANDLE);
    let off = m.cx * 0x10000 + m.dx;
    if (off >= 0x80000000) off -= 0x100000000;
    const whence = m.get8('al');
    let pos = 0;
    if (f !== 'printer') {
      pos = Math.max(0, (whence === 0 ? 0 : whence === 1 ? f.pos : f.file.size) + off);
      f.pos = pos;
    }
    m.set({ dx: Math.floor(pos / 0x10000), ax: pos & 0xFFFF });
    m.setFlag(CARRY_FLAG, false);
  }
  /** AH=43h: Get or set the file attributes. */
  f43() {
    const n = this.fs.resolve(this.fs.dosParts(this.pathArg()));
    if (!n) return this.err(E_NOFILE);
    this.m.set({ cx: n.kind === 'dir' ? 0x10 : 0x20 });
    this.ok(this.m.ax);
  }
  /** AH=44h: IOCTL. */
  f44() {
    const m = this.m, al = m.get8('al'), h = m.bx;
    if (al === 0) {
      let info = ({ 0: 0x80D3, 1: 0x80D3, 2: 0x80D3, 3: 0x80C0, 4: 0xA0C0 } as Record<number, number>)[h];
      if (info === undefined) {
        if (!this.files.has(h)) return this.err(E_BADHANDLE);
        info = this.files.get(h) === 'printer' ? 0x80A0 : 0x0002;
      }
      m.set({ dx: info });
      return this.ok(info);
    }
    if (al === 6 || al === 7) { m.set8('al', 0xFF); return this.ok(m.ax); }
    if (al === 8) return this.ok(1);
    this.ok(0);
  }
  /** AH=45h: Duplicate a handle. */
  f45() {
    const f = this.files.get(this.m.bx);
    if (f === undefined) return this.err(E_BADHANDLE);
    this.ok(this.newHandle(f));
  }
  /** AH=48h: Allocate memory. */
  f48() {
    const [seg, largest] = this.alloc(this.m.bx);
    if (seg) this.ok(seg);
    else { this.m.set({ bx: largest }); this.err(E_NOMEM); }
  }
  /** AH=49h: Free memory. */
  f49() { this.blocks.delete(this.m.es); this.ok(); }
  /** AH=4Ah: Resize a memory block. */
  f4a() {
    const [good, avail] = this.resize(this.m.es, this.m.bx);
    if (good) this.ok();
    else { this.m.set({ bx: avail }); this.err(E_NOMEM); }
  }
  /** AH=4Bh: Run a program (the shell). */
  f4b() { this.shell(); this.ok(0); }
  /** AH=4Dh: Get the return code. */
  f4d() { this.ok(0); }
  /** AH=4Ch: Exit with a return code. */
  f4c() { throw new Exit(this.m.get8('al')); }

  /** AH=4Eh: Find the first file. */
  f4e() {
    const m = this.m, attrs = m.cx;
    const parts = this.fs.dosParts(this.pathArg());
    const pattern = parts.length ? parts[parts.length - 1] : '*.*';
    const dir = this.fs.resolve(parts.slice(0, -1));
    const results: [string, import('./drive').Node][] = [];
    if (dir && dir.kind === 'dir') {
      for (const name of [...dir.entries.keys()].sort()) {
        const up = name.toUpperCase();
        if (up.length > 12 || up.startsWith('.')) continue;
        const node = dir.entries.get(name)!;
        if (node.kind === 'dir' && !(attrs & 0x10)) continue;
        if (dosMatch(pattern, up)) results.push([up, node]);
      }
    }
    this.findState.set(this.dta.join(':'), results);
    this.findNext();
  }
  /** AH=4Fh: Find the next file. */
  f4f() { this.findNext(); }
  /** Writes the next match into the DTA, or gives an error when there is none. */
  private findNext() {
    const m = this.m;
    const results = this.findState.get(this.dta.join(':')) ?? [];
    const next = results.shift();
    if (!next) return this.err(E_NOMORE);
    const [name, node] = next;
    const [t, d] = dosTime(node.mtime);
    const rec = new Uint8Array(43);
    const dv = new DataView(rec.buffer);
    rec[0x15] = node.kind === 'dir' ? 0x10 : 0x20;
    dv.setUint16(0x16, t, true);
    dv.setUint16(0x18, d, true);
    dv.setUint32(0x1A, node.kind === 'dir' ? 0 : node.size, true);
    rec.set([...bytes(name), 0], 0x1E);
    m.write(this.dta[0] * 16 + this.dta[1], rec);
    this.ok(0);
  }
  /** AH=56h: Rename a file. */
  f56() {
    const m = this.m;
    const src = this.fs.parentOf(this.fs.dosParts(this.pathArg()));
    const dst = this.fs.parentOf(this.fs.dosParts(latin1(m.asciiz(m.es, m.di))));
    const hit = src && this.fs.find(src[0], src[1]);
    if (!src || !dst || !hit) return this.err(E_ACCESS);
    const old = this.fs.find(dst[0], dst[1]);               // As os.rename: it replaces a file.
    src[0].entries.delete(hit[0]);
    if (old) dst[0].entries.delete(old[0]);
    dst[0].entries.set(old ? old[0] : dst[1].toUpperCase(), hit[1]);
    this.changed();
    this.ok();
  }
  /** AH=57h: Get or set the file date and time. */
  f57() {
    const f = this.files.get(this.m.bx);
    if (f === undefined) return this.err(E_BADHANDLE);
    if (this.m.get8('al') === 0) {
      const [t, d] = f === 'printer' ? [0, 0] : dosTime(f.file.mtime);
      this.m.set({ cx: t, dx: d });
    }
    this.ok();
  }
  /** AH=59h: Get the extended error. */
  f59() { this.m.set({ ax: this.lastError, bx: 0x0101, cx: 0 }); }
  /** AH=62h: Get the PSP. */
  f62() { this.m.set({ bx: PSP_SEG }); }
  /** AH=51h: Get the PSP. */
  f51() { this.m.set({ bx: PSP_SEG }); }
}

/** Re-export of Drive. Why: callers that make a Dos can take Drive from here. */
export { Drive };
