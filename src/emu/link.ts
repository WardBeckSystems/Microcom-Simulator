/**
 * The COM1 back-ends of the emulator page: nothing, the simple simulated frame (sim.ts), or a production of the
 * engine in the browser through src/local/frameLink.ts (when this build has it).
 *
 * Why a separate file: the choice of the back-end is one job. `main.ts` calls `openBackend`.
 */
import type { Clock } from './machine';
import { MatrixSim } from './sim';
import { type Backend, MODEM_STATUS_CLEAR_TO_SEND, MODEM_STATUS_CARRIER_DETECT, MODEM_STATUS_DATA_SET_READY, nullBackend } from './uart';

/** The API (Application Programming Interface) of src/local/frameLink.ts that this file uses. */
interface FrameLink { send(bytes: Uint8Array): void; onData(callback: (chunk: Uint8Array) => void): void; close(): void }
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

/** A UART (Universal Asynchronous Receiver-Transmitter) back-end on a frame link of the engine. Why: MCOM.EXE talks to the matrix engine through it. */
class EngineBackend implements Backend {
  name: string;
  private received: number[] = [];
  constructor(private readonly link: FrameLink, facility: number) {
    this.name = `frame PROD${String(facility + 1).padStart(2, '0')}`;
    link.onData(chunk => { this.received.push(...chunk); });
  }
  /** Sends bytes from the PC to the frame. */
  write(data: Uint8Array) { this.link.send(data); }
  /** Gives the bytes that came from the frame since the last read. */
  read() { const bytes = Uint8Array.from(this.received); this.received = []; return bytes; }
  /** Gives the modem status: CTS (Clear To Send), DSR (Data Set Ready) and DCD (Data Carrier Detect) on. */
  modem() { return MODEM_STATUS_CLEAR_TO_SEND | MODEM_STATUS_DATA_SET_READY | MODEM_STATUS_CARRIER_DETECT; }
  /** Closes the link. */
  close() { this.link.close(); }
}

/** Opens the COM1 back-end for a choice. Why: `main.ts` connects the UART to it. */
export async function openBackend(choice: LinkChoice, clock: Clock, log: (line: string) => void): Promise<Backend> {
  if (choice.kind === 'sim') return new MatrixSim(clock, choice.options ?? '', log);
  if (choice.kind === 'engine' && linkLoader) {
    const frameLinkModule = await linkLoader();
    return new EngineBackend(frameLinkModule.openFrameLink(choice.facility), choice.facility);
  }
  return nullBackend();
}
