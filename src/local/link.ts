/**
 * The matrix side of the MCOM (MicroCOM, the Ward-Beck intercom matrix and its assignment software) serial link (specification 05 §3, §4, §8), the port of mcommatrix/link.py.
 *
 * - The browser has no TCP (Transmission Control Protocol). A client (the 8086 in the browser that runs MCOM.EXE) attaches a byte stream.
 * - This side acts as a MicroCOM II frame: ENQ (Enquiry, control character 05) each 400 milliseconds while idle, acknowledge -> SYN (Synchronous Idle, control character 16), receive a 35-byte block,
 *   then acknowledge (06) or reject (CR).
 *
 * Why a separate file: the serial protocol is one job. `host.ts` attaches the links; the engine applies the blocks.
 */
import type { Engine } from './engine';
import type { Pending } from './config';
import { now } from './engine';

/** The control bytes of the protocol. */
export const ENQ = 0x05, ACKNOWLEDGE = 0x06, SYN = 0x16, SOH = 0x01, CR = 0x0d, EOT = 0x04, DC1 = 0x11;

/** The names of the block types, for the event log. */
const TYPE_NAMES: Record<number, string> = { 0x0f: 'Index', 0x0a: 'Keypad', 0x0d: 'Overlay', 0x50: 'Relay',
  0xa6: 'IFB/PGM', 0xa5: 'Camera/ISO', 0xa9: 'Call Array', 0xa0: 'EPC', 0xf0: 'Terminal', 0xaa: 'Link test' };

/** Gives the checksum of a block's data (specification 05). Why: a block with a bad checksum is rejected. */
export function checksum(data: ArrayLike<number>): number {
  let sum = 0;
  for (let index = 0; index < data.length; index++) sum += data[index];
  return sum === 0 ? 0 : ((sum - 1) % 128) + 1;
}

/** Gives a byte as 2 hexadecimal digits. */
const hexadecimalByte = (value: number) => value.toString(16).toUpperCase().padStart(2, '0');

/** The queue of incoming bytes with timed reads (as the asyncio StreamReader). Why: the protocol waits with timeouts. */
export class ByteReader {
  private queue: number[] = [];
  private waiter: (() => void) | null = null;
  ended = false;

  /** Adds bytes from the PC. */
  push(bytes: ArrayLike<number>) {
    for (let index = 0; index < bytes.length; index++) this.queue.push(bytes[index] & 0xff);
    this.wake();
  }

  /** Marks the end of the stream. */
  end() { this.ended = true; this.wake(); }

  /** Wakes the waiting read. */
  private wake() { const waiting = this.waiter; this.waiter = null; waiting?.(); }

  /** Waits for new bytes or for `milliseconds`. */
  private wait(milliseconds: number): Promise<void> {
    return new Promise(resolve => {
      const timer = setTimeout(() => { if (this.waiter === done) this.waiter = null; resolve(); }, milliseconds);
      const done = () => { clearTimeout(timer); resolve(); };
      this.waiter = done;
    });
  }

  /** Gives up to `maximum` bytes as soon as there are bytes (null on timeout). Throws LinkClosed at the end. */
  async read(maximum: number, timeoutSeconds: number): Promise<number[] | null> {
    const deadline = Date.now() + timeoutSeconds * 1000;
    while (!this.queue.length) {
      if (this.ended) throw new LinkClosed();
      const left = deadline - Date.now();
      if (left <= 0) return null;
      await this.wait(left);
    }
    return this.queue.splice(0, maximum);
  }

  /** Gives one byte, or null on timeout. */
  async read1(timeoutSeconds: number): Promise<number | null> {
    const data = await this.read(1, timeoutSeconds);
    return data ? data[0] : null;
  }

  /** Gives exactly `length` bytes, or null on timeout. Throws LinkClosed at the end. */
  async readn(length: number, timeoutSeconds: number): Promise<Uint8Array | null> {
    const deadline = Date.now() + timeoutSeconds * 1000;
    while (this.queue.length < length) {
      if (this.ended) throw new LinkClosed();
      const left = deadline - Date.now();
      if (left <= 0) return null;
      await this.wait(left);
    }
    return Uint8Array.from(this.queue.splice(0, length));
  }
}

/** Thrown when the stream ends. Why: it stops `serve` from any wait. */
export class LinkClosed extends Error {}

/** The faults that a test can inject: no answer, a reject each n blocks, busy (DC1). */
export interface Faults { offline: boolean; nak_every: number; busy: boolean }

/** The frame link of one production. Why: MCOM.EXE uploads the configuration of a production through it. */
export class FacilityLink {
  clients = 0;
  faults: Faults = { offline: false, nak_every: 0, busy: false };
  blocks = 0;
  lastReceivedTime = 0;

  constructor(private engine: Engine, readonly facility: number, readonly port: number) {}

  /** Gives the state of the link. Why: the snapshot and the `links` broadcast show it. */
  status() {
    return { facility: this.facility, port: this.port, connected: this.clients > 0, faults: this.faults,
      blocks: this.blocks, lastRx: this.lastReceivedTime };
  }

  /** Runs the frame side for an attached PC until the reader ends. write() sends bytes to the PC. */
  async serve(reader: ByteReader, write: (bytes: Uint8Array) => void, peer = 'this browser') {
    this.clients += 1;
    const facility = this.facility;
    this.engine.log('link', `MCOM connected from ${peer}`, facility);
    this.engine.changed('links');
    const pending: Pending = new Map();
    const upload = { name: null as string | null, count: 0 };
    try {
      while (!reader.ended) {
        if (this.faults.offline) { await reader.read(256, 0.4); continue; }
        write(Uint8Array.of(this.faults.busy ? DC1 : ENQ));
        const answer = await reader.read1(0.4);
        if (answer !== ACKNOWLEDGE) {
          if (upload.name && now() - this.lastReceivedTime > 2.5) this.flush(upload);
          continue;
        }
        write(Uint8Array.of(SYN));
        const block = await reader.readn(35, 2.0);
        if (!block) { this.engine.log('link', 'block timeout (incomplete block)', facility); continue; }
        this.lastReceivedTime = now();
        if (block[1] === 0xaa) {                             // Data Link Test: echo 33 bytes.
          write(block.slice(1, 34).map(byte => (byte === ENQ ? 0 : byte)));
          await reader.read1(5.0);                           // EOT (End Of Transmission, control character 04)
          this.engine.log('link', 'Data Link Test round OK', facility);
          continue;
        }
        let ok: boolean | null = FacilityLink.valid(block);
        this.blocks += 1;
        if (ok && this.faults.nak_every && this.blocks % this.faults.nak_every === 0) ok = null;
        write(Uint8Array.of(ok ? ACKNOWLEDGE : CR));
        if (!ok) {
          this.engine.log('link', `block ${hexadecimalByte(block[1])}/${block[2]} rejected (${ok === null ? 'fault injection' : 'bad block'})`, facility);
          continue;
        }
        const name = TYPE_NAMES[block[1]] ?? `type ${hexadecimalByte(block[1])}`;
        if (upload.name !== null && upload.name !== name) this.flush(upload);
        upload.name = name;
        upload.count += 1;
        this.engine.applyBlock(facility, block[1], block[2], block.subarray(4, 34), pending);
      }
    } catch (error) {
      if (!(error instanceof LinkClosed)) throw error;
    } finally {
      this.flush(upload);
      this.clients -= 1;
      this.engine.log('link', 'MCOM disconnected', facility);
      this.engine.changed('links');
    }
  }

  /** Logs the end of an upload (its type and number of blocks). */
  private flush(upload: { name: string | null; count: number }) {
    if (upload.name) {
      this.engine.log('upload', `${upload.name} upload received (${upload.count} blocks)`, this.facility);
      upload.name = null;
      upload.count = 0;
    }
  }

  /** Gives true when a 35-byte block has a correct frame and checksum. */
  static valid(bytes: Uint8Array): boolean {
    return bytes[0] === SOH && bytes[3] === 0xff - bytes[2] && bytes[34] === checksum(bytes.subarray(4, 34));
  }
}
