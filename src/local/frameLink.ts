/**
 * The byte stream that replaces the TCP (Transmission Control Protocol) 7000+f frame link (mcommatrix/link.py).
 *
 * - It is the frame side of the MicroCOM II serial protocol, in the local engine of the browser (SharedWorker).
 * - The 8086 in the browser (src/emu) connects its COM1 to it.
 * - The bytes that the PC transmits go to send().
 * - The answers of the frame (ENQ (Enquiry, control character 05) each 400 milliseconds while idle, SYN (Synchronous Idle, control character 16), acknowledge, CR, link-test echo) go to the onData callbacks.
 * - The bytes come as they are sent. The caller sets the serial speed (1200 baud).
 *
 * Why a separate file: the emulator needs only this small API (Application Programming Interface), not the whole socket module.
 */
import { openFrameLinkImplementation } from './socket';

/** The connection of one PC to one frame. Why: the emulator's UART (Universal Asynchronous Receiver-Transmitter) uses it as its COM1 line. */
export interface FrameLink {
  /** Bytes from the PC (MCOM.EXE's COM1 transmit) to the frame. */
  send(bytes: Uint8Array): void;
  /** Bytes from the frame (ENQ, SYN, acknowledge, CR) to the PC. */
  onData(callback: (bytes: Uint8Array) => void): void;
  /** Closes the link. */
  close(): void;
}

/** Connects to the frame of production `facility` (0-based: PROD01 = 0). Why: the emulator's COM1 goes to one frame. */
export function openFrameLink(facility: number): FrameLink {
  return openFrameLinkImplementation(facility);
}
