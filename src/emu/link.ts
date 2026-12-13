/**
 * The COM1 back-ends of the emulator page: nothing, the simple simulated frame (sim.ts), or a production of the
 * engine in the browser through src/local/frameLink.ts (when this build has it).
 *
 * Why a separate file: the choice of the back-end is one job. `main.ts` calls `openBackend`.
 */
import type { Clock } from './machine';
import { MatrixSim } from './sim';
import { type Backend, MSR_CTS, MSR_DCD, MSR_DSR, nullBackend } from './uart';

/** The API of src/local/frameLink.ts that this file uses. */
interface FrameLink { send(bytes: Uint8Array): void; onData(cb: (b: Uint8Array) => void): void; close(): void }
/** The module src/local/frameLink.ts. */
type FrameLinkModule = { openFrameLink(facility: number): FrameLink };

// Resolved at build time: empty when src/local/frameLink.ts is not in this build.
const linkModules = import.meta.glob<FrameLinkModule>('../local/frameLink.ts');
/** The loader of src/local/frameLink.ts, or undefined. */
const linkLoader = Object.values(linkModules)[0];

/** True when this build can connect COM1 to the engine. Why: the page shows the engine choice only then. */
export const hasEngineLink = !!linkLoader;

/** The choice of COM1 back-end: none, the simulated frame (with options), or a production of the engine. */
export type LinkChoice = { kind: 'none' } | { kind: 'sim'; options?: string } | { kind: 'engine'; facility: number };

/** A UART back-end on a frame link of the engine. Why: MCOM.EXE talks to the matrix engine through it. */
class EngineBackend implements Backend {
  name: string;
  private rx: number[] = [];
  constructor(private readonly link: FrameLink, facility: number) {
    this.name = `frame PROD${String(facility + 1).padStart(2, '0')}`;
    link.onData(b => { this.rx.push(...b); });
  }
  /** Sends bytes from the PC to the frame. */
  write(data: Uint8Array) { this.link.send(data); }
  /** Gives the bytes that came from the frame since the last read. */
  read() { const d = Uint8Array.from(this.rx); this.rx = []; return d; }
  /** Gives the modem status: CTS, DSR and DCD on. */
  modem() { return MSR_CTS | MSR_DSR | MSR_DCD; }
  /** Closes the link. */
  close() { this.link.close(); }
}

/** Opens the COM1 back-end for a choice. Why: `main.ts` connects the UART to it. */
export async function openBackend(choice: LinkChoice, clock: Clock, log: (line: string) => void): Promise<Backend> {
  if (choice.kind === 'sim') return new MatrixSim(clock, choice.options ?? '', log);
  if (choice.kind === 'engine' && linkLoader) {
    const mod = await linkLoader();
    return new EngineBackend(mod.openFrameLink(choice.facility), choice.facility);
  }
  return nullBackend();
}
