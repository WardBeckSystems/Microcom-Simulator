/**
 * The 8250/16450 UART with back-ends that plug in, and a traffic log of each byte (the port of mcomtui/uart.py).
 *
 * Why a separate file: the serial port is one job. `pc.ts` makes COM1 and COM2; `link.ts` and `sim.ts` give back-ends.
 */
import type { Clock, Machine } from './machine';

/** The register bits of the UART. */
const LCR_DLAB = 0x80;
const LSR_DR = 0x01, LSR_THRE = 0x20, LSR_TEMT = 0x40;
/** The modem status bits. Why: the back-ends give these bits. */
export const MSR_CTS = 0x10, MSR_DSR = 0x20, MSR_RI = 0x40, MSR_DCD = 0x80;
/** LCR parity bits -> letter. */
const PARITY: Record<number, string> = { 0: 'N', 1: 'O', 3: 'E', 5: 'M', 7: 'S' };

/** What is plugged into the serial port. Why: the UART does not know if it talks to the engine or the simulator. */
export interface Backend {
  name: string;
  write(data: Uint8Array): void;
  read(): Uint8Array;
  modem(): number;                 // The MSR status bits (CTS/DSR/DCD/RI).
  configure?(baud: number, bits: number, parity: string, stop: number): void;
  close?(): void;
}

/** Gives a back-end with nothing plugged in. */
export const nullBackend = (): Backend => ({
  name: 'none', write() {}, read: () => new Uint8Array(0), modem: () => 0,
});

/** Writes the lines of serial.log: time, direction, up to 16 bytes as hex and text. Why: the page shows the serial traffic. */
export class TrafficLog {
  private dir: string | null = null;
  private line: number[] = [];
  readonly t0: number;
  constructor(readonly clock: Clock, readonly out: (line: string) => void) { this.t0 = clock.now(); }

  /** Gives the time since the start, in s. */
  private stamp() { return (this.clock.now() - this.t0).toFixed(3).padStart(10); }

  /** Adds bytes in one direction; a change of direction or 16 bytes ends the line. */
  add(direction: string, data: Uint8Array) {
    if (direction !== this.dir || this.line.length >= 16) {
      this.flush();
      this.dir = direction;
    }
    this.line.push(...data);
  }
  /** Writes a note line. */
  note(text: string) {
    this.flush();
    this.out(`${this.stamp()}  --  ${text}`);
  }
  /** Writes the open line. */
  flush() {
    if (!this.line.length) return;
    const hexs = this.line.map(b => b.toString(16).padStart(2, '0')).join(' ');
    const text = this.line.map(b => (b >= 32 && b < 127 ? String.fromCharCode(b) : '.')).join('');
    this.out(`${this.stamp()}  ${this.dir}  ${hexs.padEnd(48)}  ${text}`);
    this.line = [];
  }
}

/** One UART (COM1 or COM2). */
export class Uart {
  private dll = 12; private dlm = 0;         // 9600 baud.
  private ier = 0; private lcr = 0; private mcr = 0; private scr = 0;
  private readonly rx: number[] = [];
  private lastMsr = 0;
  private thrEmptyPending = false;
  private config = '';

  /** Connects the 8 registers at `base` to the machine's ports. */
  constructor(readonly m: Machine, readonly base: number, readonly irqInt: number, public backend: Backend,
              readonly log: TrafficLog, readonly name: string) {
    for (let i = 0; i < 8; i++) {
      m.portIn.set(base + i, () => this.readReg(i));
      m.portOut.set(base + i, v => this.writeReg(i, v));
    }
  }

  /** Reads register r. */
  readReg(r: number): number {
    switch (r) {
      case 0: {
        if (this.lcr & LCR_DLAB) return this.dll;
        this.poll();
        const b = this.rx.shift();
        if (b === undefined) return 0;
        this.log.add('RX', Uint8Array.of(b));
        return b;
      }
      case 1: return this.lcr & LCR_DLAB ? this.dlm : this.ier;
      case 2:
        this.poll();
        if (this.ier & 1 && this.rx.length) return 0x04;
        if (this.ier & 2 && this.thrEmptyPending) { this.thrEmptyPending = false; return 0x02; }
        if (this.ier & 8 && this.msrChanged()) return 0x00;
        return 0x01;
      case 3: return this.lcr;
      case 4: return this.mcr;
      case 5: this.poll(); return LSR_THRE | LSR_TEMT | (this.rx.length ? LSR_DR : 0);
      case 6: return this.msr();
      default: return this.scr;
    }
  }

  /** Writes register r. */
  writeReg(r: number, v: number) {
    if (r === 0) {
      if (this.lcr & LCR_DLAB) { this.dll = v; this.reconfigure(); return; }
      this.log.add('TX', Uint8Array.of(v));
      if (this.mcr & 0x10) this.rx.push(v);              // Loopback mode.
      else this.backend.write(Uint8Array.of(v));
      this.thrEmptyPending = true;
      if (this.ier & 2) this.m.raiseIrq(this.irqInt);
    } else if (r === 1) {
      if (this.lcr & LCR_DLAB) { this.dlm = v; this.reconfigure(); }
      else { this.ier = v & 0x0F; if (v & 2) this.thrEmptyPending = true; }
    } else if (r === 3) { this.lcr = v; this.reconfigure(); }
    else if (r === 4) this.mcr = v;
    else if (r === 7) this.scr = v;
  }

  /** Gives the modem status (from the back-end, or the loopback). */
  private msr(): number {
    let cur: number;
    if (this.mcr & 0x10) {                                 // Loopback: RTS->CTS, DTR->DSR, OUT1->RI, OUT2->DCD.
      cur = (this.mcr & 2 ? MSR_CTS : 0) | (this.mcr & 1 ? MSR_DSR : 0) | (this.mcr & 4 ? MSR_RI : 0) | (this.mcr & 8 ? MSR_DCD : 0);
    } else cur = this.backend.modem();
    const delta = ((cur ^ this.lastMsr) >> 4) & 0x0F;
    this.lastMsr = cur;
    return cur | delta;
  }
  /** Gives true when a delta bit of the modem status is set. */
  private msrChanged() { return !!(this.msr() & 0x0F); }

  /** Tells the back-end and the log the new line settings. */
  private reconfigure() {
    const div = (this.dlm << 8) | this.dll;
    if (!div) return;
    const baud = Math.round(115200 / div);
    const bits = 5 + (this.lcr & 3);
    const parity = PARITY[(this.lcr >> 3) & 7] ?? 'N';
    const stop = this.lcr & 4 ? 2 : 1;
    const cfg = `${baud} ${bits}${parity}${stop}`;
    if (cfg !== this.config && !(this.lcr & LCR_DLAB)) {
      this.config = cfg;
      this.log.note(`${this.name} configured ${cfg}`);
      this.backend.configure?.(baud, bits, parity, stop);
    }
  }

  // ---- BIOS INT 14h (MCOM.EXE uses this, through _bios_serialcom) ----------------------
  /** The baud rates of INT 14h, by code. */
  private static readonly BIOS_BAUDS = [110, 150, 300, 600, 1200, 2400, 4800, 9600];

  /** Handles INT 14h for this port. Why: MCOM.EXE uses the BIOS, not the registers. */
  bios(m: Machine) {
    const ah = m.get8('ah'), al = m.get8('al');
    if (ah === 0) {                                        // Init: AL = baud<<5 | parity<<3 | stop<<2 | len.
      const div = Math.floor(115200 / Uart.BIOS_BAUDS[al >> 5]);
      this.lcr = 0x80;
      this.writeReg(0, div & 0xFF);
      this.writeReg(1, div >> 8);
      this.writeReg(3, al & 0x1F);
      this.writeReg(4, 0x03);
    } else if (ah === 1) {
      this.writeReg(0, al);
      m.set8('ah', this.readReg(5));
      m.set8('al', al);
      return;
    } else if (ah === 2) {
      this.poll();
      if (this.rx.length) {
        m.set8('al', this.readReg(0));
        m.set8('ah', this.readReg(5) & 0x1E);
      } else m.set8('ah', 0x80);
      return;
    }
    m.set8('ah', this.readReg(5));
    m.set8('al', this.msr());
  }

  /** Reads the back-end and raises the IRQ when bytes came. Why: the host loop calls it each step. */
  poll() {
    const data = this.backend.read();
    if (data.length) {
      this.rx.push(...data);
      if (this.ier & 1) this.m.raiseIrq(this.irqInt);
    }
  }
}
