/**
 * The whole emulated PC (personal computer): CPU (Central Processing Unit) + BIOS (Basic Input/Output System) + DOS
 * (Disk Operating System) + the serial ports COM1/COM2 + the printer port LPT1, and one step of the host loop (the body of the main
 * loop of mcomtui/__main__.py).
 *
 * Why a separate file: the assembly of the PC is one job. The page (`main.ts`) and the node tests use it.
 */
import { Bios, VRAM } from './bios';
import { Dos } from './dos';
import { Drive } from './drive';
import { type Clock, Exit, Machine, realClock } from './machine';
import { type Backend, nullBackend, TrafficLog, Uart } from './uart';
import { CP437 } from '../mc3/core/cp437';

/** The parts of a PC: the drive, MCOM.EXE, its arguments, the clock, the serial back-ends and the callbacks. */
export interface PcOptions {
  drive: Drive;
  executable: Uint8Array;
  commandArguments?: string;
  clock?: Clock;
  com1?: Backend;
  com2?: Backend;
  log?: (message: string) => void;
  serialLog?: (line: string) => void;
  printer?: (data: Uint8Array) => void;
  shell?: () => void;
}

/** The emulated PC that runs MCOM.EXE. */
export class Pc {
  readonly machine: Machine;
  readonly bios: Bios;
  readonly dos: Dos;
  readonly uarts: Uart[];
  readonly traffic: TrafficLog;
  exitCode: number | null = null;

  /** Assembles the PC and loads MCOM.EXE from C:\MICROCOM. */
  constructor(options: PcOptions) {
    const clock = options.clock ?? realClock;
    const log = options.log ?? (() => {});
    this.machine = new Machine(log, clock);
    const printer = { write: options.printer ?? (() => {}) };
    options.drive.currentDirectory = 'MICROCOM';
    this.dos = new Dos(this.machine, options.drive, log, printer, options.shell ?? (() => {}));
    this.bios = new Bios(this.machine, log, printer);
    this.traffic = new TrafficLog(clock, options.serialLog ?? (() => {}));
    this.uarts = [
      new Uart(this.machine, 0x3F8, 0x0C, options.com1 ?? nullBackend(), this.traffic, 'COM1'),
      new Uart(this.machine, 0x2F8, 0x0B, options.com2 ?? nullBackend(), this.traffic, 'COM2'),
    ];
    this.machine.interruptHandlers.set(0x14, caller => {
      if (caller.dx < this.uarts.length) this.uarts[caller.dx].serialInterrupt(caller);
      else caller.set({ ax: 0x8000 });
    });
    this.machine.loadExecutable(options.executable, 'C:\\MICROCOM\\MCOM.EXE', options.commandArguments ?? '',
      { COMSPEC: 'C:\\COMMAND.COM', PATH: 'C:\\;C:\\MICROCOM', PROMPT: '$p$g' });
  }

  /** Runs one host-loop step: a slice of instructions, the timer ticks, and a poll of the serial ports.
   *  Gives false after the program has exited. */
  step(count = 200_000): boolean {
    if (this.exitCode !== null) return false;
    try {
      this.machine.runSlice(count);
    } catch (error) {
      if (error instanceof Exit) { this.exitCode = error.code; this.traffic.flush(); return false; }
      throw error;
    }
    for (let tickIndex = 0; tickIndex < Math.min(this.bios.tick(), 1); tickIndex++) {
      for (const vectorNumber of [0x08, 0x1C]) {
        if (this.machine.programOwns(vectorNumber)) { this.machine.raiseInterruptRequest(vectorNumber); break; }
      }
    }
    for (const uart of this.uarts) uart.poll();
    return true;
  }

  /** True when the program waits for a key (the host can sleep). */
  get waiting() { return this.machine.waitRequested; }

  /** Gives the 4000 bytes of the text screen (character, attribute). */
  vram(): Uint8Array { return this.machine.read(VRAM, 4000); }

  /** Gives the screen as 25 lines of text. Why: the tests read the screen. */
  screenText(): string {
    const screenBytes = this.vram();
    const rows: string[] = [];
    for (let row = 0; row < 25; row++) {
      let line = '';
      for (let column = 0; column < 80; column++) line += CP437[screenBytes[(row * 80 + column) * 2]];
      rows.push(line.trimEnd());
    }
    return rows.join('\n');
  }
}
