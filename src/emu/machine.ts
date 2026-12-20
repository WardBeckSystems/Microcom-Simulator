/**
 * The real-mode PC (personal computer) around the CPU (Central Processing Unit): the MZ (MZ executable, the DOS .EXE
 * header) loader, the dispatch of interrupts and ports, and the IRQs (Interrupt Requests) (the port of
 * mcomtui/machine.py).
 *
 * Why a separate file: the machine is one job, apart from the instruction set (`cpu.ts`) and the services
 * (`bios.ts`, `dos.ts`, `uart.ts`), which register their handlers on it. `pc.ts` makes it.
 */
import {
  ACCUMULATOR, BASE_POINTER, BASE_REGISTER, CODE_SEGMENT, COUNTER, Cpu, DATA_REGISTER, DATA_SEGMENT, DESTINATION_INDEX,
  EXTRA_SEGMENT, INTERRUPT_FLAG, SOURCE_INDEX, STACK_POINTER, STACK_SEGMENT,
} from './cpu';

/** The segment of the default vectors: they point at F000:number*4 (an IRET (Interrupt Return) each). */
export const BIOS_SEGMENT = 0xF000;
/** The segment of the PSP (Program Segment Prefix). Thus the program loads at 1000:0000, as the Ghidra addresses. */
export const PROGRAM_SEGMENT_PREFIX_SEGMENT = 0x0FF0;
/** The segment of the environment. */
export const ENVIRONMENT_SEGMENT = 0x0F00;
/** The segment after the end of conventional memory. */
export const TOP_SEGMENT = 0xA000;

/** The host clock: monotonic seconds and the local wall time. Why: the tests give their own clock to stop the time. */
export interface Clock {
  now(): number;
  wall(): Date;
  sleep?(seconds: number): void;
}

/** The clock of the browser. */
export const realClock: Clock = {
  now: () => performance.now() / 1000,
  wall: () => new Date(),
};

/** Thrown when the program exits. Why: it stops the run from any depth. */
export class Exit extends Error {
  constructor(readonly code: number) { super(`program exited with code ${code}`); }
}

/** A handler of a software interrupt. */
type Handler = (machine: Machine) => void;
/** The 16-bit registers by name. */
const WORD_REGISTERS = {
  ax: ACCUMULATOR, bx: BASE_REGISTER, cx: COUNTER, dx: DATA_REGISTER,
  si: SOURCE_INDEX, di: DESTINATION_INDEX, bp: BASE_POINTER, sp: STACK_POINTER,
} as const;
/** The segment registers by name. */
const SEGMENT_REGISTERS = { cs: CODE_SEGMENT, ds: DATA_SEGMENT, es: EXTRA_SEGMENT, ss: STACK_SEGMENT } as const;
/** The name of a 16-bit register. */
export type Register = keyof typeof WORD_REGISTERS | keyof typeof SEGMENT_REGISTERS | 'ip' | 'flags';
/** The name of an 8-bit register. */
export type ByteRegister = 'al' | 'ah' | 'bl' | 'bh' | 'cl' | 'ch' | 'dl' | 'dh';
/** The 8-bit registers by name -> CPU index. */
const BYTE_REGISTERS: Record<ByteRegister, number> = { al: 0, cl: 1, dl: 2, bl: 3, ah: 4, ch: 5, dh: 6, bh: 7 };

/** The emulated machine. Why: BIOS (Basic Input/Output System), DOS (Disk Operating System) and the UARTs (Universal
 * Asynchronous Receiver-Transmitters) need one place for memory, ports and interrupts. */
export class Machine {
  readonly cpu = new Cpu();
  readonly interruptHandlers = new Map<number, Handler>();
  readonly portIn = new Map<number, () => number>();
  readonly portOut = new Map<number, (value: number) => void>();
  pendingInterruptRequests: number[] = [];
  waitRequested = false;
  exitCode: number | null = null;

  /** Makes the machine with an IRET at each default vector and connects the CPU's interrupts and ports. */
  constructor(readonly log: (message: string) => void, readonly clock: Clock = realClock) {
    const cpu = this.cpu;
    for (let vectorNumber = 0; vectorNumber < 256; vectorNumber++) {
      cpu.memory[BIOS_SEGMENT * 16 + vectorNumber * 4] = 0xCF;         // IRET
      this.writeWord(vectorNumber * 4, vectorNumber * 4);
      this.writeWord(vectorNumber * 4 + 2, BIOS_SEGMENT);
    }
    cpu.onInterrupt = interruptNumber => this.onInterrupt(interruptNumber);
    cpu.portIn = (portNumber, accessSize) => {
      const handler = this.portIn.get(portNumber);
      const value = handler ? handler() : 0xFF;
      return accessSize === 1 ? value & 0xFF : handler ? (value | 0xFF00) & 0xFFFF : 0xFFFF;
    };
    cpu.portOut = (portNumber, accessSize, value) => {
      const handler = this.portOut.get(portNumber);
      if (handler) {
        handler(value & 0xFF);
        const highPortHandler = this.portOut.get(portNumber + 1);
        if (accessSize === 2 && highPortHandler) highPortHandler((value >> 8) & 0xFF);
      }
    };
  }

  // ---- Registers and memory ----------------------------------------------------------------
  /** Gives a register by name. */
  get(registerName: Register): number {
    const cpu = this.cpu;
    if (registerName === 'ip') return cpu.instructionPointer;
    if (registerName === 'flags') return cpu.flags;
    if (registerName in WORD_REGISTERS) return cpu.registers[WORD_REGISTERS[registerName as keyof typeof WORD_REGISTERS]];
    return cpu.segments[SEGMENT_REGISTERS[registerName as keyof typeof SEGMENT_REGISTERS]];
  }
  get ax() { return this.cpu.registers[ACCUMULATOR]; } get bx() { return this.cpu.registers[BASE_REGISTER]; }
  get cx() { return this.cpu.registers[COUNTER]; } get dx() { return this.cpu.registers[DATA_REGISTER]; }
  get si() { return this.cpu.registers[SOURCE_INDEX]; } get di() { return this.cpu.registers[DESTINATION_INDEX]; }
  get sp() { return this.cpu.registers[STACK_POINTER]; } get bp() { return this.cpu.registers[BASE_POINTER]; }
  get cs() { return this.cpu.segments[CODE_SEGMENT]; } get ds() { return this.cpu.segments[DATA_SEGMENT]; }
  get es() { return this.cpu.segments[EXTRA_SEGMENT]; } get ss() { return this.cpu.segments[STACK_SEGMENT]; }
  get ip() { return this.cpu.instructionPointer; } get flags() { return this.cpu.flags; }

  /** Sets registers by name (16 bits). */
  set(registerValues: Partial<Record<Register, number>>) {
    const cpu = this.cpu;
    for (const [registerName, givenValue] of Object.entries(registerValues) as [Register, number][]) {
      const value = givenValue & 0xFFFF;
      if (registerName === 'ip') cpu.instructionPointer = value;
      else if (registerName === 'flags') cpu.flags = value;
      else if (registerName in WORD_REGISTERS) cpu.registers[WORD_REGISTERS[registerName as keyof typeof WORD_REGISTERS]] = value;
      else cpu.segments[SEGMENT_REGISTERS[registerName as keyof typeof SEGMENT_REGISTERS]] = value;
    }
  }
  /** Gives an 8-bit register. */
  getByteRegister(registerName: ByteRegister): number { return this.cpu.get8(BYTE_REGISTERS[registerName]); }
  /** Sets an 8-bit register. */
  setByteRegister(registerName: ByteRegister, value: number) { this.cpu.set8(BYTE_REGISTERS[registerName], value); }
  /** Sets or clears a flag. */
  setFlag(mask: number, on: boolean) { this.cpu.setFlag(mask, on); }

  /** Reads or writes memory by linear address (byte, word, read, write). */
  readByte(address: number) { return this.cpu.readByte(address); }
  readWord(address: number) { return this.cpu.readWord(address); }
  writeByte(address: number, value: number) { this.cpu.writeByte(address, value); }
  writeWord(address: number, value: number) { this.cpu.writeWord(address, value); }
  read(address: number, byteCount: number): Uint8Array { return this.cpu.memory.slice(address, address + byteCount); }
  write(address: number, data: ArrayLike<number>) { this.cpu.memory.set(data, address); }
  /** Gives a zero-terminated string at segment:offset (at most `limit` bytes). */
  zeroTerminated(segment: number, offset: number, limit = 256): Uint8Array {
    const bytes = this.read(segment * 16 + offset, limit);
    const zeroIndex = bytes.indexOf(0);
    return zeroIndex < 0 ? bytes : bytes.slice(0, zeroIndex);
  }
  push(value: number) { this.cpu.push(value); }

  // ---- Loading -------------------------------------------------------------------------------
  /** Loads an MZ executable with its PSP and environment, and sets the registers. Gives the first free segment. */
  loadExecutable(data: Uint8Array, dosPath: string, commandTail: string, environment: Record<string, string>): number {
    const signature = String.fromCharCode(data[0], data[1]);
    if (signature !== 'MZ' && signature !== 'ZM') throw new Error('not an MZ executable');
    const headerView = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const headerWord = (wordIndex: number) => headerView.getUint16(2 + wordIndex * 2, true);
    const [lastPageBytes, pageCount, relocationCount, headerParagraphs, minimumParagraphs, , stackSegment, stackPointer, , entryPointer, codeSegment, relocationTableOffset] = Array.from({ length: 12 }, (_, wordIndex) => headerWord(wordIndex));
    const size = (pageCount - 1) * 512 + (lastPageBytes || 512);
    const image = data.subarray(headerParagraphs * 16, size);
    const loadSegment = PROGRAM_SEGMENT_PREFIX_SEGMENT + 0x10;
    this.write(loadSegment * 16, image);
    for (let relocationIndex = 0; relocationIndex < relocationCount; relocationIndex++) {
      const relocationOffset = headerView.getUint16(relocationTableOffset + relocationIndex * 4, true), relocationSegment = headerView.getUint16(relocationTableOffset + relocationIndex * 4 + 2, true);
      const address = (loadSegment + relocationSegment) * 16 + relocationOffset;
      this.writeWord(address, this.readWord(address) + loadSegment);
    }
    const latin1Bytes = (text: string) => Array.from(text, character => character.charCodeAt(0) & 0xFF);
    const blob: number[] = [];
    for (const [variableName, variableValue] of Object.entries(environment)) blob.push(...latin1Bytes(`${variableName}=${variableValue}`), 0);
    blob.push(0, 1, 0, ...latin1Bytes(dosPath), 0);
    this.write(ENVIRONMENT_SEGMENT * 16, blob);
    const prefixAddress = PROGRAM_SEGMENT_PREFIX_SEGMENT * 16;
    this.write(prefixAddress, [0xCD, 0x20]);
    this.writeWord(prefixAddress + 2, TOP_SEGMENT);
    this.write(prefixAddress + 0x18, [1, 1, 1, 0, 2, ...new Array(15).fill(0xFF)]);
    this.writeWord(prefixAddress + 0x2C, ENVIRONMENT_SEGMENT);
    this.write(prefixAddress + 0x50, [0xCD, 0x21, 0xCB]);
    const tail = latin1Bytes(commandTail ? ' ' + commandTail : '').slice(0, 126);
    this.writeByte(prefixAddress + 0x80, tail.length);
    this.write(prefixAddress + 0x81, [...tail, 0x0D]);
    const endSegment = loadSegment + Math.floor((image.length + 15) / 16) + minimumParagraphs;
    this.set({ cs: loadSegment + codeSegment, ip: entryPointer, ss: loadSegment + stackSegment, sp: stackPointer, ds: PROGRAM_SEGMENT_PREFIX_SEGMENT, es: PROGRAM_SEGMENT_PREFIX_SEGMENT,
      ax: 0, bx: 0, cx: 0, dx: 0, si: 0, di: 0, bp: 0, flags: 0x0202 });
    this.log(`loaded image ${image.length} bytes at ${hexadecimal(loadSegment)}:0000, entry ${hexadecimal(loadSegment + codeSegment)}:${hexadecimal(entryPointer)}, ${relocationCount} relocs`);
    return endSegment;
  }

  // ---- Interrupts ------------------------------------------------------------------------------
  /** Gives [segment, offset] of a vector. */
  vector(vectorNumber: number): [number, number] { return [this.readWord(vectorNumber * 4 + 2), this.readWord(vectorNumber * 4)]; }

  /** Gives true when the program has set a vector. Why: the program's own handler then runs, not the host's. */
  programOwns(vectorNumber: number): boolean {
    const [segment, offset] = this.vector(vectorNumber);
    return !(segment === BIOS_SEGMENT && offset === vectorNumber * 4);
  }

  /** Does what the CPU does for `INT` [interrupt]: push `FLAGS`/`CS`/`IP`, clear `IF`/`TF`, jump. */
  enterVector(vectorNumber: number) {
    const [segment, offset] = this.vector(vectorNumber);
    this.push(this.flags);
    this.push(this.cs);
    this.push(this.ip);
    this.set({ flags: this.flags & ~0x0300, cs: segment, ip: offset });
  }

  /** Runs an `INT` [interrupt]: the host handler, the program's vector, or a log line. */
  private onInterrupt(interruptNumber: number) {
    try {
      const handler = this.interruptHandlers.get(interruptNumber);
      if (handler && !(interruptNumber >= 0x20 && this.programOwns(interruptNumber) && ![0x21, 0x2F, 0x67, 0x33].includes(interruptNumber))) handler(this);
      else if (this.programOwns(interruptNumber)) this.enterVector(interruptNumber);
      else if (![0x1B, 0x23, 0x24, 0x28, 0x1C, 0x08].includes(interruptNumber))
        this.log(`unhandled INT ${hexadecimal(interruptNumber, 2)} AX=${hexadecimal(this.ax)} at ${hexadecimal(this.cs)}:${hexadecimal(this.ip)}`);
    } catch (error) {
      if (!(error instanceof Exit)) throw error;
      this.exitCode = error.code;
      this.cpu.stopRequested = true;
    }
    if (this.waitRequested) this.cpu.stopRequested = true;
  }

  /** Queues a hardware interrupt. */
  raiseInterruptRequest(requestNumber: number) { if (!this.pendingInterruptRequests.includes(requestNumber)) this.pendingInterruptRequests.push(requestNumber); }

  /** Delivers one queued interrupt request when interrupts are on. */
  deliverInterruptRequests() {
    if (this.pendingInterruptRequests.length && this.flags & INTERRUPT_FLAG) {
      const requestNumber = this.pendingInterruptRequests.shift()!;
      if (this.programOwns(requestNumber)) this.enterVector(requestNumber);
    }
  }

  /** Runs up to `count` instructions. Throws Exit when the program exits. */
  runSlice(count = 200_000): number {
    this.waitRequested = false;
    this.deliverInterruptRequests();
    const instructionsRun = this.cpu.run(count);
    if (this.exitCode !== null) throw new Exit(this.exitCode);
    return instructionsRun;
  }
}

/** Gives a number as hexadecimal with `digitCount` digits. */
export const hexadecimal = (value: number, digitCount = 4) => value.toString(16).padStart(digitCount, '0');
