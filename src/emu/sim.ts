/**
 * The simulated MicroCOM II frame, serial side (the port of mcomtui/matrix_sim.py; the protocol is in
 * specs/05-serial-protocol.md §8).
 *
 * - Idle: ENQ (Enquiry, 05h) about each 400 milliseconds.
 * - The PC (personal computer) answers `ACK` [acknowledge] (06h). The frame sends SYN (Synchronous Idle, 16h) and
 *   collects a 35-byte block `01 TYPE BLK ~BLK DATA[30] CHK` (type, block number, its complement, data, checksum).
 * - A valid block gets `ACK` [acknowledge] (06h); an invalid block gets a carriage return (0Dh).
 * - Type AAh is the Data Link Test: the frame answers with 33 bytes (the echo of block[1..33]) and expects EOT (End
 *   Of Transmission, 04h).
 *
 * Why a separate file: the simulated frame is one job. It lets MCOM.EXE upload without the matrix engine. `link.ts`
 * opens it.
 */
import type { Clock } from './machine';
import { type Backend, MODEM_STATUS_CLEAR_TO_SEND, MODEM_STATUS_CARRIER_DETECT, MODEM_STATUS_DATA_SET_READY } from './uart';

/** The control bytes of the protocol. */
const ENQUIRY = 0x05, ACKNOWLEDGE = 0x06, SYNCHRONOUS_IDLE = 0x16, START_OF_HEADING = 0x01, CARRIAGE_RETURN = 0x0D, END_OF_TRANSMISSION = 0x04;

/** The names of the block types, for the log. */
export const BLOCK_TYPES: Record<number, string> = {
  0x0F: 'Index', 0x0A: 'Keypad', 0x0D: 'Overlay', 0x50: 'Relay', 0xA6: 'IFB/PGM',
  0xA5: 'Camera/ISO', 0xA9: 'Call Array', 0xA0: 'EPC', 0xF0: 'Terminal', 0xAA: 'Link test',
};

/** Gives the checksum of a block's 30 data bytes. */
export function checksum(data: Uint8Array): number {
  let sum = 0;
  for (const dataByte of data) sum += dataByte;
  return sum === 0 ? 0 : ((sum - 1) % 128) + 1;
}

/** Gives bytes as hexadecimal, with spaces. */
const hexadecimalText = (bytes: Uint8Array) => Array.from(bytes, dataByte => dataByte.toString(16).padStart(2, '0')).join(' ');

/** The simulated frame. Options (comma separated): offline, `nak=N` (reject each Nth block with a negative acknowledge), busy. */
export class MatrixSim implements Backend {
  name = 'simulated matrix';
  offline: boolean;
  private readonly rejectEvery: number;
  private readonly busy: boolean;
  private out: number[] = [];
  private state: 'idle' | 'recv' | 'eot' = 'idle';
  private block: number[] = [];
  private nextEnquiry = 0;
  private deadline = 0;
  private blocksSeen = 0;
  readonly received: Uint8Array[] = [];

  constructor(readonly clock: Clock, options = '', readonly log: (line: string) => void = () => {}) {
    const optionValues = new Map(options.split(',').filter(Boolean).map(option => [option.split('=')[0], option.split('=')[1] ?? ''] as const));
    this.offline = optionValues.has('offline');
    this.rejectEvery = Number(optionValues.get('nak') || 0);
    this.busy = optionValues.has('busy');
    this.note('simulator started' + (options ? ` (${options})` : ''));
  }

  /** Writes a log line with the time. */
  private note(text: string) {
    const wallTime = this.clock.wall();
    const twoDigits = (value: number) => String(value).padStart(2, '0');
    this.log(`${twoDigits(wallTime.getHours())}:${twoDigits(wallTime.getMinutes())}:${twoDigits(wallTime.getSeconds())} ${text}`);
  }

  /** Gives the modem status: CTS (Clear To Send), DSR (Data Set Ready) and DCD (Data Carrier Detect) on, or nothing when offline. */
  modem() { return this.offline ? 0 : MODEM_STATUS_CLEAR_TO_SEND | MODEM_STATUS_DATA_SET_READY | MODEM_STATUS_CARRIER_DETECT; }

  /** Gives the bytes from the frame (an enquiry when idle) and ends a timed-out block. */
  read(): Uint8Array {
    const now = this.clock.now();
    if (this.offline) return new Uint8Array(0);
    if (this.state !== 'idle' && now > this.deadline) {
      this.note(`timeout in state ${this.state} (${this.block.length} bytes)`);
      this.state = 'idle';
      this.block = [];
    }
    if (this.state === 'idle' && now >= this.nextEnquiry) {
      this.out.push(this.busy ? 0x11 : ENQUIRY);
      this.nextEnquiry = now + 0.4;
    }
    const data = Uint8Array.from(this.out);
    this.out = [];
    return data;
  }

  /** Takes the bytes from the PC. */
  write(data: Uint8Array) {
    if (this.offline) return;
    for (const dataByte of data) this.receiveByte(dataByte);
  }

  /** Handles one byte from the PC in the current state. */
  private receiveByte(dataByte: number) {
    const now = this.clock.now();
    if (this.state === 'idle') {
      if (dataByte === ACKNOWLEDGE) {
        this.out.push(SYNCHRONOUS_IDLE);
        this.state = 'recv';
        this.block = [];
        this.deadline = now + 2;
      }
    } else if (this.state === 'recv') {
      this.block.push(dataByte);
      this.deadline = now + 2;
      if (this.block.length === 35) this.blockDone(Uint8Array.from(this.block));
    } else {
      if (dataByte === END_OF_TRANSMISSION) this.note('link test round complete (EOT)');
      this.state = 'idle';
      this.nextEnquiry = now + 0.2;
    }
  }

  /** Checks a whole block, logs it and answers `ACK` [acknowledge] or a carriage return (or the link-test echo). */
  private blockDone(block: Uint8Array) {
    this.blocksSeen++;
    const blockType = block[1], blockNumber = block[2], complement = block[3], data = block.subarray(4, 34), checkByte = block[34];
    const name = BLOCK_TYPES[blockType] ?? `type ${blockType.toString(16).toUpperCase().padStart(2, '0')}`;
    if (blockType === 0xAA) {
      this.note(`link test block: ${hexadecimalText(block)}`);
      this.out.push(...Array.from(block.subarray(1, 34), dataByte => (dataByte === ENQUIRY ? 0 : dataByte)));
      this.state = 'eot';
      this.deadline = this.clock.now() + 5;
      return;
    }
    const ok = block[0] === START_OF_HEADING && complement === 0xFF - blockNumber && checkByte === checksum(data);
    const forced = this.rejectEvery > 0 && this.blocksSeen % this.rejectEvery === 0;
    const verdict = ok && !forced ? 'ACK' : ok ? 'NAK (forced)' : 'NAK (bad block)';
    this.note(`${name.padEnd(11)} blk ${String(blockNumber).padStart(3)}  ${hexadecimalText(data)}  chk ${checkByte.toString(16).toUpperCase().padStart(2, '0')}  -> ${verdict}`);
    if (verdict === 'ACK') this.received.push(block);
    this.out.push(verdict === 'ACK' ? ACKNOWLEDGE : CARRIAGE_RETURN);
    this.state = 'idle';
    this.nextEnquiry = this.clock.now() + 0.2;
  }
}
