/**
 * The 8250/16450 UART (Universal Asynchronous Receiver-Transmitter) with back-ends that plug in, and a traffic log of each byte (the port of mcomtui/uart.py).
 *
 * Why a separate file: the serial port is one job. `pc.ts` makes COM1 and COM2; `link.ts` and `sim.ts` give back-ends.
 */
import type { Clock, Machine } from './machine';

/** The register bits of the UART: line control [`LCR`] and line status [`LSR`]. */
const LINE_CONTROL_DIVISOR_LATCH = 0x80;
const LINE_STATUS_DATA_READY = 0x01, LINE_STATUS_HOLDING_EMPTY = 0x20, LINE_STATUS_TRANSMITTER_EMPTY = 0x40;
/** The modem status [`MSR`] bits. Why: the back-ends give these bits. */
export const MODEM_STATUS_CLEAR_TO_SEND = 0x10, MODEM_STATUS_DATA_SET_READY = 0x20, MODEM_STATUS_RING_INDICATOR = 0x40, MODEM_STATUS_CARRIER_DETECT = 0x80;
/** The line control parity bits -> letter. */
const PARITY: Record<number, string> = { 0: 'N', 1: 'O', 3: 'E', 5: 'M', 7: 'S' };

/** What is plugged into the serial port. Why: the UART does not know if it talks to the engine or the simulator. */
export interface Backend {
  name: string;
  write(data: Uint8Array): void;
  read(): Uint8Array;
  modem(): number;                 // The modem status bits (`CTS`/`DSR`/`DCD`/`RI`).
  configure?(baud: number, bits: number, parity: string, stop: number): void;
  close?(): void;
}

/** Gives a back-end with nothing plugged in. */
export const nullBackend = (): Backend => ({
  name: 'none', write() {}, read: () => new Uint8Array(0), modem: () => 0,
});

/** Writes the lines of serial.log: time, direction, up to 16 bytes as hexadecimal and text. Why: the page shows the serial traffic. */
export class TrafficLog {
  private direction: string | null = null;
  private line: number[] = [];
  readonly startTime: number;
  constructor(readonly clock: Clock, readonly out: (line: string) => void) { this.startTime = clock.now(); }

  /** Gives the time since the start, in seconds. */
  private stamp() { return (this.clock.now() - this.startTime).toFixed(3).padStart(10); }

  /** Adds bytes in one direction; a change of direction or 16 bytes ends the line. */
  add(direction: string, data: Uint8Array) {
    if (direction !== this.direction || this.line.length >= 16) {
      this.flush();
      this.direction = direction;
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
    const hexadecimalText = this.line.map(byte => byte.toString(16).padStart(2, '0')).join(' ');
    const text = this.line.map(byte => (byte >= 32 && byte < 127 ? String.fromCharCode(byte) : '.')).join('');
    this.out(`${this.stamp()}  ${this.direction}  ${hexadecimalText.padEnd(48)}  ${text}`);
    this.line = [];
  }
}

/** One UART (COM1 or COM2). */
export class Uart {
  private divisorLow = 12; private divisorHigh = 0;         // 9600 baud.
  private interruptEnable = 0; private lineControl = 0; private modemControl = 0; private scratch = 0;
  private readonly received: number[] = [];
  private lastModemStatus = 0;
  private holdingEmptyPending = false;
  private lineSettings = '';

  /** Connects the 8 registers at `base` to the machine's ports. */
  constructor(readonly machine: Machine, readonly base: number, readonly interruptRequestVector: number, public backend: Backend,
              readonly log: TrafficLog, readonly name: string) {
    for (let registerIndex = 0; registerIndex < 8; registerIndex++) {
      machine.portIn.set(base + registerIndex, () => this.readRegister(registerIndex));
      machine.portOut.set(base + registerIndex, value => this.writeRegister(registerIndex, value));
    }
  }

  /** Reads the register at `registerIndex`. */
  readRegister(registerIndex: number): number {
    switch (registerIndex) {
      case 0: {
        if (this.lineControl & LINE_CONTROL_DIVISOR_LATCH) return this.divisorLow;
        this.poll();
        const receivedByte = this.received.shift();
        if (receivedByte === undefined) return 0;
        this.log.add('RX', Uint8Array.of(receivedByte));
        return receivedByte;
      }
      case 1: return this.lineControl & LINE_CONTROL_DIVISOR_LATCH ? this.divisorHigh : this.interruptEnable;
      case 2:
        this.poll();
        if (this.interruptEnable & 1 && this.received.length) return 0x04;
        if (this.interruptEnable & 2 && this.holdingEmptyPending) { this.holdingEmptyPending = false; return 0x02; }
        if (this.interruptEnable & 8 && this.modemStatusChanged()) return 0x00;
        return 0x01;
      case 3: return this.lineControl;
      case 4: return this.modemControl;
      case 5: this.poll(); return LINE_STATUS_HOLDING_EMPTY | LINE_STATUS_TRANSMITTER_EMPTY | (this.received.length ? LINE_STATUS_DATA_READY : 0);
      case 6: return this.modemStatus();
      default: return this.scratch;
    }
  }

  /** Writes the register at `registerIndex`. */
  writeRegister(registerIndex: number, value: number) {
    if (registerIndex === 0) {
      if (this.lineControl & LINE_CONTROL_DIVISOR_LATCH) { this.divisorLow = value; this.reconfigure(); return; }
      this.log.add('TX', Uint8Array.of(value));
      if (this.modemControl & 0x10) this.received.push(value);              // Loopback mode.
      else this.backend.write(Uint8Array.of(value));
      this.holdingEmptyPending = true;
      if (this.interruptEnable & 2) this.machine.raiseInterruptRequest(this.interruptRequestVector);
    } else if (registerIndex === 1) {
      if (this.lineControl & LINE_CONTROL_DIVISOR_LATCH) { this.divisorHigh = value; this.reconfigure(); }
      else { this.interruptEnable = value & 0x0F; if (value & 2) this.holdingEmptyPending = true; }
    } else if (registerIndex === 3) { this.lineControl = value; this.reconfigure(); }
    else if (registerIndex === 4) this.modemControl = value;
    else if (registerIndex === 7) this.scratch = value;
  }

  /** Gives the modem status (from the back-end, or the loopback). */
  private modemStatus(): number {
    let status: number;
    // Loopback: RTS (Request To Send) -> CTS (Clear To Send), DTR (Data Terminal Ready) -> DSR (Data Set Ready),
    // OUT1 -> RI (Ring Indicator), OUT2 -> DCD (Data Carrier Detect).
    if (this.modemControl & 0x10) {
      status = (this.modemControl & 2 ? MODEM_STATUS_CLEAR_TO_SEND : 0) | (this.modemControl & 1 ? MODEM_STATUS_DATA_SET_READY : 0) | (this.modemControl & 4 ? MODEM_STATUS_RING_INDICATOR : 0) | (this.modemControl & 8 ? MODEM_STATUS_CARRIER_DETECT : 0);
    } else status = this.backend.modem();
    const delta = ((status ^ this.lastModemStatus) >> 4) & 0x0F;
    this.lastModemStatus = status;
    return status | delta;
  }
  /** Gives true when a delta bit of the modem status is set. */
  private modemStatusChanged() { return !!(this.modemStatus() & 0x0F); }

  /** Tells the back-end and the log the new line settings. */
  private reconfigure() {
    const divisor = (this.divisorHigh << 8) | this.divisorLow;
    if (!divisor) return;
    const baud = Math.round(115200 / divisor);
    const bits = 5 + (this.lineControl & 3);
    const parity = PARITY[(this.lineControl >> 3) & 7] ?? 'N';
    const stop = this.lineControl & 4 ? 2 : 1;
    const settings = `${baud} ${bits}${parity}${stop}`;
    if (settings !== this.lineSettings && !(this.lineControl & LINE_CONTROL_DIVISOR_LATCH)) {
      this.lineSettings = settings;
      this.log.note(`${this.name} configured ${settings}`);
      this.backend.configure?.(baud, bits, parity, stop);
    }
  }

  // ---- BIOS (Basic Input/Output System) `INT` 14h (MCOM.EXE uses this, through _bios_serialcom) ---------------
  /** The baud rates of `INT` 14h, by code. */
  private static readonly BIOS_BAUD_RATES = [110, 150, 300, 600, 1200, 2400, 4800, 9600];

  /** Handles `INT` 14h for this port. Why: MCOM.EXE uses the BIOS, not the registers. */
  serialInterrupt(machine: Machine) {
    const ah = machine.getByteRegister('ah'), al = machine.getByteRegister('al');
    if (ah === 0) {                                        // Initialise: `AL` = baud<<5 | parity<<3 | stop<<2 | length.
      const divisor = Math.floor(115200 / Uart.BIOS_BAUD_RATES[al >> 5]);
      this.lineControl = 0x80;
      this.writeRegister(0, divisor & 0xFF);
      this.writeRegister(1, divisor >> 8);
      this.writeRegister(3, al & 0x1F);
      this.writeRegister(4, 0x03);
    } else if (ah === 1) {
      this.writeRegister(0, al);
      machine.setByteRegister('ah', this.readRegister(5));
      machine.setByteRegister('al', al);
      return;
    } else if (ah === 2) {
      this.poll();
      if (this.received.length) {
        machine.setByteRegister('al', this.readRegister(0));
        machine.setByteRegister('ah', this.readRegister(5) & 0x1E);
      } else machine.setByteRegister('ah', 0x80);
      return;
    }
    machine.setByteRegister('ah', this.readRegister(5));
    machine.setByteRegister('al', this.modemStatus());
  }

  /** Reads the back-end and raises the interrupt request when bytes came. Why: the host loop calls it each step. */
  poll() {
    const data = this.backend.read();
    if (data.length) {
      this.received.push(...data);
      if (this.interruptEnable & 1) this.machine.raiseInterruptRequest(this.interruptRequestVector);
    }
  }
}
