/**
 * The BIOS (Basic Input/Output System) services (`INT` [interrupt] 10h/11h/12h/15h/16h/17h/1Ah, mouse and EMS (Expanded
 * Memory Specification) stubs) and the BIOS data area (the port of
 * mcomtui/bios.py).
 *
 * Why a separate file: the BIOS is one job, apart from DOS (Disk Operating System, `dos.ts`) and the serial ports (`uart.ts`). `pc.ts`
 * makes it; `main.ts` reads the screen state from it.
 */
import { CARRY_FLAG, ZERO_FLAG } from './cpu';
import type { Machine } from './machine';

/** The address of the colour text VRAM (Video Random-Access Memory). */
export const VRAM = 0xB8000;
/** The address of the BIOS data area. */
export const BDA = 0x400;
/** The offsets of the keyboard ring buffer in the BDA (BIOS Data Area). */
const KEYBOARD_BUFFER_START = 0x1E, KEYBOARD_BUFFER_END = 0x3E;

/** Gives a number 0-99 as BCD (Binary-Coded Decimal). */
const binaryCodedDecimal = (value: number) => (Math.floor(value / 10) << 4) | (value % 10);

/** The printer on LPT1 (the first parallel printer port). */
export interface Printer { write(data: Uint8Array): void }

/** The BIOS of the emulated PC (personal computer). Why: MCOM.EXE uses the BIOS for the screen, the keyboard and the clock. */
export class Bios {
  cursor: [number, number] = [0, 0];             // Row, column.
  cursorShape: [number, number] = [6, 7];
  cursorHidden = false;
  blink = true;                                  // Attribute bit 7 = blink (false: bright background).
  private crtcIndex = 0;
  private readonly crtc = new Uint8Array(32);
  private retrace = 0;
  private readonly ticksStart: number;
  private startTicks: number | null = null;
  private idlePolls = 0;
  private interruptControllerMask = 0xB8;

  /** Registers the interrupt handlers and the ports, and fills the BIOS data area. */
  constructor(readonly machine: Machine, readonly log: (message: string) => void, readonly printer: Printer) {
    this.ticksStart = machine.clock.now();
    this.initialiseBiosDataArea();
    const handlers: [number, (machine: Machine) => void][] = [
      [0x10, caller => this.videoInterrupt(caller)], [0x11, caller => this.equipmentInterrupt(caller)],
      [0x12, caller => this.memorySizeInterrupt(caller)], [0x16, caller => this.keyboardInterrupt(caller)],
      [0x17, caller => this.printerInterrupt(caller)], [0x1A, caller => this.timeInterrupt(caller)],
      [0x33, caller => this.mouseInterrupt(caller)], [0x67, caller => this.expandedMemoryInterrupt(caller)],
      [0x2F, caller => this.multiplexInterrupt(caller)], [0x15, caller => this.waitInterrupt(caller)]];
    for (const [vectorNumber, handler] of handlers) machine.interruptHandlers.set(vectorNumber, handler);
    const portInputs = machine.portIn, portOutputs = machine.portOut;
    portInputs.set(0x3DA, () => this.status());
    portInputs.set(0x3BA, () => this.status());
    portOutputs.set(0x3D4, value => { this.crtcIndex = value; });
    portOutputs.set(0x3D5, value => this.crtcData(value));
    portInputs.set(0x3D5, () => this.crtc[this.crtcIndex & 31]);
    portOutputs.set(0x3D8, value => { this.blink = !!(value & 0x20); });
    portInputs.set(0x21, () => this.interruptControllerMask);
    portOutputs.set(0x21, value => { this.interruptControllerMask = value; });
    portOutputs.set(0x20, () => {});
    portInputs.set(0x20, () => 0);
    portInputs.set(0x61, () => 0x30);
    portOutputs.set(0x61, () => {});
    for (const port of [0x40, 0x41, 0x42, 0x43]) {
      portOutputs.set(port, () => {});
      portInputs.set(port, () => Math.floor(machine.clock.now() * 1193182) & 0xFF);
    }
    portInputs.set(0x379, () => 0xDF);                    // Printer port status: selected, not busy, no error.
    portOutputs.set(0x378, value => this.printer.write(Uint8Array.of(value)));
    portOutputs.set(0x37A, () => {});
    portInputs.set(0x37A, () => 0x0C);
  }

  /** Fills the BIOS data area. */
  private initialiseBiosDataArea() {
    const machine = this.machine;
    machine.writeWord(BDA + 0x00, 0x3F8);
    machine.writeWord(BDA + 0x02, 0x2F8);
    machine.writeWord(BDA + 0x08, 0x378);
    machine.writeWord(BDA + 0x10, 0x4427);                   // Equipment: 1 printer port, 2 serial ports, 80x25 colour, floating-point unit, floppy.
    machine.writeWord(BDA + 0x13, 640);
    machine.writeWord(BDA + 0x1A, KEYBOARD_BUFFER_START);
    machine.writeWord(BDA + 0x1C, KEYBOARD_BUFFER_START);
    machine.writeWord(BDA + 0x80, KEYBOARD_BUFFER_START);
    machine.writeWord(BDA + 0x82, KEYBOARD_BUFFER_END);
    machine.writeByte(BDA + 0x49, 3);
    machine.writeWord(BDA + 0x4A, 80);
    machine.writeWord(BDA + 0x4C, 4096);
    machine.writeWord(BDA + 0x4E, 0);
    machine.writeWord(BDA + 0x60, 0x0607);
    machine.writeByte(BDA + 0x62, 0);
    machine.writeWord(BDA + 0x63, 0x3D4);
    machine.writeByte(BDA + 0x65, 0x29);
    machine.writeByte(BDA + 0x84, 24);
    machine.writeWord(BDA + 0x85, 16);
    machine.writeByte(BDA + 0x87, 0x60);
    machine.writeByte(BDA + 0x88, 0x09);
    machine.writeByte(BDA + 0x89, 0x11);
    this.clearScreen();
    machine.writeByte(0xFFFFE, 0xFC);                         // BIOS model byte and date: the detection code then sees an AT (the IBM PC AT, Advanced Technology).
    machine.write(0xFFFF5, Array.from('01/01/92', character => character.charCodeAt(0)));
  }

  /** Fills the screen with spaces in white on black. */
  private clearScreen() {
    for (let cellIndex = 0; cellIndex < 2000; cellIndex++) { this.machine.writeByte(VRAM + cellIndex * 2, 0x20); this.machine.writeByte(VRAM + cellIndex * 2 + 1, 0x07); }
  }

  // ---- Timer ---------------------------------------------------------------------------------
  /** Moves the BIOS tick counter to the wall-clock time (18.2 hertz). Gives the number of ticks added. */
  tick(): number {
    const machine = this.machine;
    const now = Math.floor((machine.clock.now() - this.ticksStart) * 1193182 / 65536);
    const old = machine.readWord(BDA + 0x6C) + machine.readWord(BDA + 0x6E) * 0x10000;
    const midnight = this.ticksAtStart() + now;
    const added = midnight - old;
    if (added > 0) {
      machine.writeWord(BDA + 0x6C, midnight & 0xFFFF);
      machine.writeWord(BDA + 0x6E, Math.floor(midnight / 0x10000) & 0xFFFF);
    }
    return Math.max(added, 0);
  }

  /** Gives the ticks since midnight at the start. */
  private ticksAtStart(): number {
    if (this.startTicks === null) {
      const wallTime = this.machine.clock.wall();
      const seconds = wallTime.getHours() * 3600 + wallTime.getMinutes() * 60 + wallTime.getSeconds() + wallTime.getMilliseconds() / 1000;
      this.startTicks = Math.floor(seconds * 18.2065) - Math.floor((this.machine.clock.now() - this.ticksStart) * 18.2065);
    }
    return this.startTicks;
  }

  // ---- Keyboard --------------------------------------------------------------------------------
  /** Puts a key into the BIOS keyboard buffer. Why: the page and key scripts type into MCOM.EXE. */
  pushKey(code: number, shiftFlags = 0) {
    const machine = this.machine;
    const head = machine.readWord(BDA + 0x1A), tail = machine.readWord(BDA + 0x1C);
    const nextTail = tail + 2 < KEYBOARD_BUFFER_END ? tail + 2 : KEYBOARD_BUFFER_START;
    if (nextTail === head) return;
    machine.writeWord(BDA + tail, code);
    machine.writeWord(BDA + 0x1C, nextTail);
    machine.writeByte(BDA + 0x17, shiftFlags);
  }

  keysPending(): boolean { return this.machine.readWord(BDA + 0x1A) !== this.machine.readWord(BDA + 0x1C); }

  /** Gives the next key in the buffer, or null. */
  private peekKey(): [number, number] | null {
    const machine = this.machine;
    const head = machine.readWord(BDA + 0x1A), tail = machine.readWord(BDA + 0x1C);
    return head === tail ? null : [head, machine.readWord(BDA + head)];
  }

  /** Handles `INT` 16h (keyboard). */
  keyboardInterrupt(machine: Machine) {
    const ah = machine.getByteRegister('ah');
    if (ah === 0x00 || ah === 0x10) {
      const key = this.peekKey();
      if (!key) {                                  // No key yet: run the `INT` again when the host has input.
        machine.set({ ip: machine.ip - 2 });
        machine.waitRequested = true;
        return;
      }
      const [head, code] = key;
      machine.writeWord(BDA + 0x1A, head + 2 < KEYBOARD_BUFFER_END ? head + 2 : KEYBOARD_BUFFER_START);
      machine.set({ ax: code });
      this.idlePolls = 0;
    } else if (ah === 0x01 || ah === 0x11) {
      const key = this.peekKey();
      if (!key) {
        machine.setFlag(ZERO_FLAG, true);
        this.idlePolls++;
        if (this.idlePolls > 50) {               // The program polls "key pressed?" in a loop: let the host sleep.
          this.idlePolls = 0;
          machine.waitRequested = true;
        }
      } else {
        machine.setFlag(ZERO_FLAG, false);
        machine.set({ ax: key[1] });
      }
    } else if (ah === 0x02 || ah === 0x12) {
      machine.setByteRegister('al', machine.readByte(BDA + 0x17));
      if (ah === 0x12) machine.setByteRegister('ah', 0);
    } else if (ah === 0x05) {
      this.pushKey(machine.cx);
      machine.setByteRegister('al', 0);
    } else this.log(`INT 16 AH=${ah.toString(16)} unhandled`);
  }

  // ---- Video -------------------------------------------------------------------------------------
  /** Gives the video status port (retrace toggles). */
  private status(): number {
    this.retrace = (this.retrace + 1) & 0xFF;
    return this.retrace & 2 ? 0x09 : 0x00;
  }

  /** Writes a CRTC (Cathode-Ray Tube Controller) register (cursor shape and position). */
  private crtcData(value: number) {
    const registerIndex = this.crtcIndex & 31;
    this.crtc[registerIndex] = value;
    if (registerIndex === 0x0E || registerIndex === 0x0F) {
      const position = ((this.crtc[0x0E] << 8) | this.crtc[0x0F]) % 2000;
      this.cursor = [Math.floor(position / 80), position % 80];
    } else if (registerIndex === 0x0A) this.cursorHidden = !!(value & 0x20);
  }

  /** Sets the cursor and its BDA copy. */
  setCursor(row: number, column: number) {
    this.cursor = [row, column];
    this.machine.writeByte(BDA + 0x50, column);
    this.machine.writeByte(BDA + 0x51, row);
  }

  /** Handles `INT` 10h (video). */
  videoInterrupt(machine: Machine) {
    const ah = machine.getByteRegister('ah');
    switch (ah) {
      case 0x00: this.clearScreen(); break;
      case 0x01: {
        const cursorStartLine = machine.getByteRegister('ch'), cursorEndLine = machine.getByteRegister('cl');
        this.cursorHidden = !!(cursorStartLine & 0x20) || (cursorStartLine > cursorEndLine && cursorStartLine >= 0x10);
        this.cursorShape = [cursorStartLine, cursorEndLine];
        machine.writeWord(BDA + 0x60, machine.cx);
        break;
      }
      case 0x02: this.setCursor(machine.getByteRegister('dh'), machine.getByteRegister('dl')); break;
      case 0x03: { const [row, column] = this.cursor; machine.set({ dx: (row << 8) | column, cx: machine.readWord(BDA + 0x60) }); break; }
      case 0x05: break;
      case 0x06: case 0x07: this.scroll(machine, ah === 0x06); break;
      case 0x08: { const [row, column] = this.cursor; machine.set({ ax: machine.readWord(VRAM + (row * 80 + column) * 2) }); break; }
      case 0x09: case 0x0A: {
        const [row, column] = this.cursor;
        const character = machine.getByteRegister('al'), attribute = machine.getByteRegister('bl'), repeatCount = machine.cx;
        const position = row * 80 + column;
        for (let cellIndex = 0; cellIndex < Math.min(repeatCount, 2000 - position); cellIndex++) {
          machine.writeByte(VRAM + (position + cellIndex) * 2, character);
          if (ah === 0x09) machine.writeByte(VRAM + (position + cellIndex) * 2 + 1, attribute);
        }
        break;
      }
      case 0x0E: this.teletype(machine.getByteRegister('al')); break;
      case 0x0F: machine.set({ ax: 0x5003, bx: machine.bx & 0x00FF }); break;
      case 0x10: if (machine.getByteRegister('al') === 0x03) this.blink = !!machine.getByteRegister('bl'); break;
      case 0x11: if (machine.getByteRegister('al') === 0x30) machine.set({ cx: 16, dx: 24 }); break;
      case 0x12: if (machine.getByteRegister('bl') === 0x10) machine.set({ bx: 0x0003, cx: 0x0009 }); break;
      case 0x1A: if (machine.getByteRegister('al') === 0) machine.set({ ax: 0x001A, bx: 0x0008 }); break;
      case 0x1B: case 0xFE: case 0xFF: case 0xCD: case 0xCC: break;
      default: this.log(`INT 10 AH=${ah.toString(16)} unhandled`);
    }
  }

  /** Scrolls a window up or down (`INT` 10h `AH`=06h/07h). */
  private scroll(machine: Machine, up: boolean) {
    let lineCount = machine.getByteRegister('al');
    const attribute = machine.getByteRegister('bh');
    const topRow = machine.getByteRegister('ch'), leftColumn = machine.getByteRegister('cl');
    const bottomRow = Math.min(machine.getByteRegister('dh'), 24), rightColumn = Math.min(machine.getByteRegister('dl'), 79);
    const height = bottomRow - topRow + 1;
    if (lineCount === 0 || lineCount >= height) lineCount = height;
    const rows: number[] = [];
    for (let row = topRow; row <= bottomRow; row++) rows.push(row);
    if (!up) rows.reverse();
    rows.forEach((row, rowIndex) => {
      const sourceRow = up ? row + lineCount : row - lineCount;
      for (let column = leftColumn; column <= rightColumn; column++) {
        const address = VRAM + (row * 80 + column) * 2;
        if (rowIndex + lineCount < height) machine.write(address, machine.read(VRAM + (sourceRow * 80 + column) * 2, 2));
        else { machine.writeByte(address, 0x20); machine.writeByte(address + 1, attribute); }
      }
    });
  }

  /** Writes a character as teletype (`INT` 10h `AH`=0Eh). */
  private teletype(character: number) {
    let [row, column] = this.cursor;
    const machine = this.machine;
    if (character === 0x0D) column = 0;
    else if (character === 0x0A) row++;
    else if (character === 0x08) column = Math.max(0, column - 1);
    else if (character !== 0x07) {
      machine.writeByte(VRAM + (row * 80 + column) * 2, character);
      column++;
      if (column >= 80) { column = 0; row++; }
    }
    if (row >= 25) {
      machine.write(VRAM, machine.read(VRAM + 160, 160 * 24));
      for (let column = 0; column < 80; column++) { machine.writeByte(VRAM + 160 * 24 + column * 2, 0x20); machine.writeByte(VRAM + 160 * 24 + column * 2 + 1, 0x07); }
      row = 24;
    }
    this.setCursor(row, column);
  }

  // ---- Other services ------------------------------------------------------------------------------------------
  /** Handles `INT` 11h (equipment list). */
  equipmentInterrupt(machine: Machine) { machine.set({ ax: machine.readWord(BDA + 0x10) }); }
  /** Handles `INT` 12h (memory size: 640 kilobytes). */
  memorySizeInterrupt(machine: Machine) { machine.set({ ax: 640 }); }

  /** Handles `INT` 15h (wait). */
  waitInterrupt(machine: Machine) {
    if (machine.getByteRegister('ah') === 0x86) {                 // Wait `CX`:`DX` microseconds.
      machine.clock.sleep?.(Math.min((machine.cx * 0x10000 + machine.dx) / 1e6, 1.0));
      machine.setFlag(CARRY_FLAG, false);
    } else {
      machine.setByteRegister('ah', 0x86);
      machine.setFlag(CARRY_FLAG, true);
    }
  }

  /** Handles `INT` 17h (printer). */
  printerInterrupt(machine: Machine) {
    if (machine.getByteRegister('ah') === 0x00) this.printer.write(Uint8Array.of(machine.getByteRegister('al')));
    machine.setByteRegister('ah', 0x90);                          // Selected, not busy.
  }

  /** Handles `INT` 1Ah (time and date). */
  timeInterrupt(machine: Machine) {
    const ah = machine.getByteRegister('ah');
    if (ah === 0x00) {
      this.tick();
      machine.set({ cx: machine.readWord(BDA + 0x6E), dx: machine.readWord(BDA + 0x6C) });
      machine.setByteRegister('al', 0);
    } else if (ah === 0x02) {
      const wallTime = machine.clock.wall();
      machine.set({ cx: (binaryCodedDecimal(wallTime.getHours()) << 8) | binaryCodedDecimal(wallTime.getMinutes()), dx: binaryCodedDecimal(wallTime.getSeconds()) << 8 });
      machine.setFlag(CARRY_FLAG, false);
    } else if (ah === 0x04) {
      const wallTime = machine.clock.wall(), year = wallTime.getFullYear();
      machine.set({ cx: (binaryCodedDecimal(Math.floor(year / 100)) << 8) | binaryCodedDecimal(year % 100), dx: (binaryCodedDecimal(wallTime.getMonth() + 1) << 8) | binaryCodedDecimal(wallTime.getDate()) });
      machine.setFlag(CARRY_FLAG, false);
    } else machine.setFlag(CARRY_FLAG, false);
  }

  /** Handles `INT` 33h: no mouse driver. */
  mouseInterrupt(machine: Machine) { if (machine.ax === 0) machine.set({ ax: 0, bx: 0 }); }
  /** Handles `INT` 67h: expanded memory function not supported. */
  expandedMemoryInterrupt(machine: Machine) { machine.setByteRegister('ah', 0x84); }
  /** Handles `INT` 2Fh (multiplex): no Windows, no extended memory driver. */
  multiplexInterrupt(machine: Machine) { if ([0x1600, 0x4300, 0x4A00].includes(machine.ax)) machine.setByteRegister('al', 0); }
}
