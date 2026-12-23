/**
 * The MicroCOM II configuration of one production (facility), decoded from serial uploads (specification 05 §6) or from MCOM (MicroCOM, the Ward-Beck intercom matrix and its assignment software)
 * files (specification 01-04). The port of mcommatrix/config.py.
 *
 * Why a separate file: the configuration and its decoders are one job (the configuration and how it gets in).
 * `engine.ts`, `routing.ts`, `demo.ts` and `link.ts` use it. rust/src/configuration.rs is the Rust copy.
 */

/** The highest bus number of a production. */
export const MAXBUS = 240;
/** The value of an empty entry in the MicroCOM tables. */
export const EMPTY = 0xff;

/** Terminal type -> [keys A, key offset K, blocks B, name] (specification 05 §6.10 and specification 02). Why: the decoders and panels need the key count. */
export const TERMINALS: Record<string, [number, number, number, string]> = {
  '0': [40, 6, 1, ''], '1': [10, 6, 1, 'M7880'], '2': [20, 6, 2, 'M7880/81'],
  '3': [6, 2, 1, 'M7880B'], '4': [16, 12, 2, 'M7880D'], '5': [36, 6, 4, 'M7880/F'],
  '6': [36, 12, 4, 'M7880D/F'], '7': [10, 6, 1, 'M7882/83'], '8': [12, 8, 1, 'M7884/85'],
  '9': [6, 2, 1, 'M7840'],
};
/** The labels of the 4 lettered keys. */
const AD = ['A', 'B', 'C', 'D'];
/** Gives the numbers a … b as text. */
const numberTexts = (first: number, last: number) => Array.from({ length: last - first + 1 }, (_, offset) => String(first + offset));
/** Slot -> physical key label for each terminal type (specification 04 §2.2). Why: the panels show the key labels. */
export const KEY_LABELS: Record<string, string[]> = {
  '1': [...numberTexts(1, 6), ...AD],
  '7': [...numberTexts(1, 6), ...AD],
  '2': [...numberTexts(1, 6), ...AD, ...numberTexts(7, 16)],
  '3': ['1', '2', ...AD],
  '9': ['#0', '#9', '#1', '#2', '#3', '#4'],
  '4': [...numberTexts(1, 12), ...AD],
  '8': [...numberTexts(1, 8), ...AD],
  '5': [...numberTexts(1, 6), ...AD, ...Array(10).fill(''), ...numberTexts(1, 16).map(index => `2:${index}`)],
  '6': [...numberTexts(1, 12), ...AD, ...Array(4).fill(''), ...numberTexts(1, 16).map(index => `2:${index}`)],
  '0': numberTexts(1, 40),
};
/** Phantom families: attribute byte -> [prefix, digits, name-table offset]. Why: keys to groups, arrays and events show these names. */
export const PHANTOMS: Record<number, [string, number, number]> = {
  0xc1: ['GRP', 1, 0], 0xc4: ['CA', 2, 4], 0xc3: ['CMA', 1, 16], 0xc5: ['CNF', 1, 24],
  0xc6: ['EV', 2, 32], 0xcb: ['IS', 2, 56],
};

/** Gives the name of a phantom code (for example `GRP1`), or null when `attribute` is not a phantom family. */
export function phantomName(attribute: number, code: number): string | null {
  const family = PHANTOMS[attribute];
  return family ? `${family[0]}${String(code).padStart(family[1], '0')}` : null;
}

/** Gives 0 for a wire or file 'empty' (0 or 0xFF), else the byte. */
const zeroWhenEmpty = (byte: number) => (byte === 0 || byte === EMPTY ? 0 : byte);
/** Gives bytes as Latin-1 text. */
export const latin1 = (bytes: ArrayLike<number>) => String.fromCharCode(...Array.from(bytes));
/** Gives bytes as text, with 0 as '.'. */
const printableText = (bytes: ArrayLike<number>) => latin1(Array.from(bytes, byte => (byte === 0 ? 0x2e : byte)));
/** Gives bytes as lower-case hexadecimal. */
export const hexadecimal = (bytes: ArrayLike<number>) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
/** Gives the bytes of a hexadecimal string. */
const fromHexadecimal = (text: string) => Uint8Array.from(text.match(/../g) ?? [], pair => parseInt(pair, 16));
/** Gives true when a byte is not 0. */
const any = (bytes: ArrayLike<number>) => Array.from(bytes).some(byte => byte !== 0);
/** Removes trailing white space, as Python rstrip(). */
const rstrip = (text: string, chars = ' \t\n\r\x0b\x0c') => { let end = text.length; while (end > 0 && chars.includes(text[end - 1])) end--; return text.slice(0, end); };
/** Gives true for a string of decimal digits only. */
const isDigits = (text: string) => /^\d+$/.test(text);
/** Reads an integer as Python the Python engine reads an integer: decimal digits with optional white space around them. */
const pythonInteger = (text: string) => { const trimmed = text.trim(); if (!/^[+-]?\d+$/.test(trimmed)) throw new Error(`invalid literal for int(): ${JSON.stringify(text)}`); return parseInt(trimmed, 10); };

/** One row of the EPC (Electronic Pegboard) table. */
export interface EpcItem { in: number; out: number; type: number; ext: number; comment: string }
/** The partial terminal uploads of one link, keyed 'term:<bus>'. Why: a terminal comes in 1 … 4 blocks. */
export type Pending = Map<string, unknown>;

/** The JSON (JavaScript Object Notation) form of a configuration. Why: the snapshot, MicroCOM III and the saved state use it. */
export interface FacilityJson {
  size: number; mnemonic: Record<string, string>; attr: Record<string, number>; term: Record<string, string>;
  desc: Record<string, string>; overlay: Record<string, string>; keypad: string[]; phantom: string[];
  relay_out: number[]; relay_mask: string[]; ifb_bus: number[]; ifb_pgm: number[]; ifb_mode: number;
  pgm_limit: number; cam: number[]; cam_flags: number[]; iso: number[]; call: number[][]; epc: EpcItem[];
  keys: Record<string, number[][]>; groups: Record<string, number[]>;
}

/** The fields of a configuration, in FacilityJson order. */
export const FIELDS = ['size', 'mnemonic', 'attr', 'term', 'desc', 'overlay', 'keypad', 'phantom', 'relay_out',
  'relay_mask', 'ifb_bus', 'ifb_pgm', 'ifb_mode', 'pgm_limit', 'cam', 'cam_flags', 'iso', 'call', 'epc',
  'keys', 'groups'] as const;
/** The fields that are maps {bus: value}. */
const MAPS = ['mnemonic', 'attr', 'term', 'desc', 'overlay', 'keys', 'groups'] as const;

/** The MCOM setup files of one production: .MTX, and optionally .OVA, .TMA and .EPC. */
export interface McomFiles { mtx: Uint8Array; ova?: Uint8Array; tma?: Uint8Array; epc?: Uint8Array }

/** The configuration of one production. Why: the engine keeps one for each production and routes from it. */
export class FacilityConfiguration {
  size = 0;
  mnemonic: Record<number, string> = {};
  attr: Record<number, number> = {};
  term: Record<number, string> = {};
  desc: Record<number, string> = {};
  overlay: Record<number, string> = {};
  keypad: string[] = Array(18).fill('....');
  phantom: string[] = Array(60).fill('');
  relay_out: number[] = Array(12).fill(0);
  relay_mask: string[] = Array(12).fill('ff'.repeat(30));
  ifb_bus: number[] = Array(48).fill(0);
  ifb_pgm: number[] = Array(48).fill(0);
  ifb_mode = 0;
  pgm_limit = 0;
  cam: number[] = Array(96).fill(0);
  cam_flags: number[] = Array(8).fill(0);
  iso: number[] = Array(24).fill(0);
  call: number[][] = Array.from({ length: 12 }, () => Array(24).fill(0));
  epc: EpcItem[] = [];
  keys: Record<number, number[][]> = {};
  groups: Record<number, number[]> = {};

  // ---- Persistence -------------------------------------------------------------
  /** Gives a deep copy as JSON. Why: the snapshot and the saved state. */
  toJson(): FacilityJson {
    return JSON.parse(JSON.stringify(Object.fromEntries(FIELDS.map(field => [field, this[field]])))) as FacilityJson;
  }

  /** Makes a configuration from JSON. Fields that are not there keep their defaults. */
  static fromJson(bytes: Partial<FacilityJson>): FacilityConfiguration {
    const configuration = new FacilityConfiguration();
    const target = configuration as unknown as Record<string, unknown>;
    for (const field of FIELDS) if (field in bytes) target[field] = JSON.parse(JSON.stringify((bytes as Record<string, unknown>)[field]));
    for (const mapName of MAPS) target[mapName] = { ...(target[mapName] as object) };
    return configuration;
  }

  // ---- Helpers -------------------------------------------------------------------
  /** Gives the 40 key pairs of terminal `bus`, made empty on first use. */
  keyset(bus: number): number[][] {
    return (this.keys[bus] ??= Array.from({ length: 40 }, () => [0, 0]));
  }

  /** Gives true when bus `bus` is set in the input mask of relay `relay`. Why: a relay closes only for selected inputs. */
  maskBit(relay: number, bus: number): boolean {
    if (!(bus >= 1 && bus <= 240)) return false;
    const mask = fromHexadecimal(this.relay_mask[relay]);
    return !!(((mask[(bus - 1) >> 3] ?? 0) >> ((bus - 1) & 7)) & 1);
  }

  /** Gives the IFB (Interruptible Foldback) number from an 'IFnn' mnemonic (specification 03), else 0. */
  ifbNumberOf(bus: number): number {
    const mnemonicText = this.mnemonic[bus] ?? '';
    const digits = mnemonicText.slice(2, 4).trim();
    if (mnemonicText.slice(0, 2).toUpperCase() === 'IF' && isDigits(digits)) {
      const ifbNumber = parseInt(digits, 10);
      return ifbNumber >= 1 && ifbNumber <= 48 ? ifbNumber : 0;
    }
    return 0;
  }

  // ---- Serial upload decoding (specification 05 §6) ------------------------------------------
  /** Applies one validated block. Gives a short text for the log (null = partial). Why: `link.ts` passes each block. */
  applyBlock(blockType: number, blockNumber: number, bytes: Uint8Array, pending: Pending): string | null {
    if (blockType === 0x0f) {                                      // Index: 6 x (mnemonic4, attribute).
      for (let entry = 0; entry < 6; entry++) {
        const bus = (blockNumber - 1) * 6 + entry + 1;
        const record = bytes.subarray(entry * 5, entry * 5 + 5);
        if (any(record) && bus <= MAXBUS) {
          this.mnemonic[bus] = latin1(record.subarray(0, 4));
          this.attr[bus] = record[4];
          this.size = Math.max(this.size, bus);
        }
      }
      return `index buses ${(blockNumber - 1) * 6 + 1}-${blockNumber * 6}`;
    }
    if (blockType === 0x0a) {                                      // Keypad prefix codes.
      for (let entry = 0; entry < 6; entry++) {
        const keyIndex = (blockNumber - 1) * 6 + entry;
        if (keyIndex >= 0 && keyIndex < 18) this.keypad[keyIndex] = printableText(bytes.subarray(entry * 4, entry * 4 + 4));
      }
      return `keypad codes block ${blockNumber}`;
    }
    if (blockType === 0x0d) {
      if (blockNumber >= 0x31 && blockNumber <= 0x3a) {                      // Phantom overlay.
        for (let entry = 0; entry < 6; entry++) {
          const index = (blockNumber - 0x31) * 6 + entry;
          if (index < 60) this.phantom[index] = rstrip(latin1(bytes.subarray(entry * 5, entry * 5 + 4)), '\0');
        }
        return `phantom overlay block ${blockNumber - 0x30}`;
      }
      for (let entry = 0; entry < 6; entry++) {                          // Index overlay.
        const bus = (blockNumber - 1) * 6 + entry + 1;
        const overlayText = bytes.subarray(entry * 5, entry * 5 + 4);
        if (any(overlayText) && bus <= MAXBUS) this.overlay[bus] = latin1(overlayText);
      }
      return `overlay buses ${(blockNumber - 1) * 6 + 1}-${blockNumber * 6}`;
    }
    if (blockType === 0x50) {                                      // Relays.
      if (blockNumber === 1) {
        this.relay_out = Array.from(bytes.subarray(0, 12), zeroWhenEmpty);
        return 'relay output map';
      }
      const relay = blockNumber - 2;
      if (relay >= 0 && relay < 12) this.relay_mask[relay] = hexadecimal(bytes);
      return `relay ${relay + 1} input mask`;
    }
    if (blockType === 0xa6) {                                      // IFB / program sound.
      for (let entry = 0; entry < 12; entry++) {
        const index = (blockNumber - 1) * 12 + entry;
        if (index >= 0 && index < 48) { this.ifb_bus[index] = bytes[2 * entry]; this.ifb_pgm[index] = bytes[2 * entry + 1]; }
      }
      this.ifb_mode = bytes[28];
      this.pgm_limit = bytes[29];
      return `IFB block ${blockNumber}/${bytes[27]} (mode ${bytes[28]}, PGM limit ${bytes[29]})`;
    }
    if (blockType === 0xa5) {                                      // Camera arrays + isolated camera feeds.
      if (blockNumber === 5) {
        this.iso = Array.from(bytes.subarray(0, 24));
        return 'ISO assignments';
      }
      const firstPosition = (blockNumber - 1) * 24;
      const group = 2 * (blockNumber - 1);
      if (group >= 0 && group < 8) {
        this.cam.splice(firstPosition, 12, ...bytes.subarray(0, 12));
        this.cam_flags[group] = bytes[12];
        this.cam.splice(firstPosition + 12, 12, ...bytes.subarray(13, 25));
        this.cam_flags[group + 1] = bytes[25];
      }
      return `camera arrays ${group + 1}-${group + 2}`;
    }
    if (blockType === 0xa9) {                                      // Call arrays.
      if (blockNumber >= 1 && blockNumber <= 12) this.call[blockNumber - 1] = Array.from(bytes.subarray(0, 24));
      return `call array CA${String(blockNumber).padStart(2, '0')}`;
    }
    if (blockType === 0xa0) {                                      // EPC (bytes 2/3 swapped on the wire).
      const blockCount = bytes[28], entryCount = bytes[29];
      let items = pending.get('epc') as EpcItem[] | undefined;
      if (!items) pending.set('epc', items = []);
      for (let itemNumber = 0; itemNumber < 6; itemNumber++) {
        const entry = bytes.subarray(4 * itemNumber, 4 * itemNumber + 4);
        items.push({ in: entry[0], out: entry[1], type: entry[3], ext: entry[2], comment: '' });
      }
      if (blockNumber >= blockCount) {
        this.epc = items.slice(0, Math.max(entryCount - 1, 0)).filter(item => item.in);
        pending.delete('epc');
        return this.epc.length ? `EPC table (${this.epc.length} entries)` : 'EPC off';
      }
      return null;
    }
    if (blockType === 0xf0) return this.terminalBlock(blockNumber, bytes, pending);
    return `unknown block type ${blockType.toString(16).toUpperCase().padStart(2, '0')}`;
  }

  /** Collects the blocks of one terminal upload and applies the keys when all are there (null = partial). */
  private terminalBlock(blockNumber: number, bytes: Uint8Array, pending: Pending): string | null {
    const bus = bytes[0];
    if (blockNumber === 5) {                                         // Group upload.
      this.groups[bus] = Array.from(bytes.subarray(1, 25));
      return `groups for bus ${String(bus).padStart(3, '0')}`;
    }
    const key = `term:${bus}`;
    let blockMap = pending.get(key) as Map<number, Uint8Array> | undefined;
    if (!blockMap) pending.set(key, blockMap = new Map());
    blockMap.set(blockNumber, Uint8Array.from(bytes));
    const first = blockMap.get(1);
    if (!first) return null;
    const blockCount = first[27];
    for (let blockIndex = 1; blockIndex <= blockCount; blockIndex++) if (!blockMap.has(blockIndex)) return null;
    pending.delete(key);
    const terminalType = this.inferTerminal(bus, first[29], blockCount, blockMap);
    const [, keyOffset, , name] = TERMINALS[terminalType];
    const pairs = Array.from({ length: 40 }, () => [0, 0]);
    const put = (slots: number[], data: Uint8Array) => slots.forEach((slot, index) => { pairs[slot] = [data[2 * index], data[2 * index + 1]]; });
    const range = (low: number, high: number) => Array.from({ length: Math.max(0, high - low) }, (_, index) => low + index);
    const order = [...range(keyOffset, keyOffset + 4), ...(keyOffset < 8 ? [...range(0, keyOffset), ...range(keyOffset + 4, 12)] : range(0, 8))];
    put(order, first.subarray(1, 25));
    if (blockCount > 1) {
      const secondBlock = blockMap.get(2)!;
      if (keyOffset === 12) put(range(8, 12), secondBlock.subarray(1, 9));
      else put(range(12, 20), secondBlock.subarray(1, 17));
    }
    if (blockCount === 4) {
      put(range(32, 36), blockMap.get(3)!.subarray(1, 9));
      put(range(20, 28), blockMap.get(3)!.subarray(9, 25));
      put(range(28, 32), blockMap.get(4)!.subarray(1, 9));
    }
    this.keys[bus] = pairs;
    if (!(bus in this.term)) this.term[bus] = terminalType;
    return `terminal ${String(bus).padStart(3, '0')} keys (${name || 'type ' + terminalType})`;
  }

  /** Gives the terminal type of an upload from its key count and block count (the known type first). */
  private inferTerminal(bus: number, keyCount: number, blockCount: number, blockMap: Map<number, Uint8Array>): string {
    const known = this.term[bus];
    if (known in TERMINALS && TERMINALS[known][0] === keyCount && TERMINALS[known][2] === blockCount) return known;
    if (keyCount === 36 && blockCount === 4) {                     // '5' and '6' differ only in the layout of block 2.
      const secondBlock = blockMap.get(2) ?? new Uint8Array(30);
      return any(secondBlock.subarray(9, 17)) || !any(secondBlock.subarray(1, 9)) ? '5' : '6';
    }
    for (const candidate of ['1', '2', '3', '4', '8', '0', '7', '9']) {
      const [keys, , blocks] = TERMINALS[candidate];
      if (keys === keyCount && blocks === blockCount) return candidate;
    }
    return '0';
  }

  // ---- Import of MCOM setup files (specification 01) -----------------------------------------
  /** Makes a configuration from the MCOM setup files. Why: the `import` request of the matrix page. */
  static fromMcomFiles(files: McomFiles): FacilityConfiguration {
    const configuration = new FacilityConfiguration();
    const matrixFile = files.mtx;
    const count = pythonInteger(latin1(matrixFile.subarray(0x1d, 0x20)));
    configuration.size = count;
    for (let keyIndex = 0; keyIndex < 18; keyIndex++) configuration.keypad[keyIndex] = latin1(matrixFile.subarray(0x22 + keyIndex * 4, 0x26 + keyIndex * 4));
    for (let bus = 1; bus <= count; bus++) {
      const relay = matrixFile.subarray(0x6c + (bus - 1) * 28, 0x6c + bus * 28);
      configuration.mnemonic[bus] = latin1(relay.subarray(0, 4));
      configuration.attr[bus] = relay[4];
      const typeCharacter = String.fromCharCode(relay[5]);
      configuration.term[bus] = typeCharacter in TERMINALS ? typeCharacter : '0';
      configuration.desc[bus] = rstrip(latin1(relay.subarray(6, 28)));
    }
    const tableOffset = count * 28;
    for (let relay = 0; relay < 12; relay++) {
      const record = matrixFile.subarray(tableOffset + 0x70 + relay * 31, tableOffset + 0x70 + (relay + 1) * 31);
      configuration.relay_out[relay] = zeroWhenEmpty(record[0]);
      configuration.relay_mask[relay] = hexadecimal(record.subarray(1, 31));
    }
    for (let array = 0; array < 12; array++) configuration.call[array] = Array.from(matrixFile.subarray(tableOffset + 0x1e8 + array * 24, tableOffset + 0x1e8 + (array + 1) * 24), zeroWhenEmpty);
    const cam = matrixFile.subarray(tableOffset + 0x30c, tableOffset + 0x30c + 24 + 8 * 13);
    configuration.iso = Array.from(cam.subarray(0, 24), zeroWhenEmpty);
    for (let array = 0; array < 8; array++) {
      const cameraGroup = cam.subarray(24 + array * 13, 24 + (array + 1) * 13);
      configuration.cam_flags[array] = cameraGroup[0] === EMPTY ? 0 : cameraGroup[0];
      configuration.cam.splice(array * 12, 12, ...Array.from(cameraGroup.subarray(1, 13), zeroWhenEmpty));
    }
    const ifb = matrixFile.subarray(tableOffset + 0x390, tableOffset + 0x390 + 52);
    const modeCharacter = String.fromCharCode(ifb[0]);
    configuration.ifb_mode = /^\d$/.test(modeCharacter) ? parseInt(modeCharacter, 10) : 0;
    const limitText = latin1(ifb.subarray(1, 4));
    configuration.pgm_limit = isDigits(limitText) ? parseInt(limitText, 10) : 0;
    configuration.ifb_pgm = Array.from(ifb.subarray(4, 52), zeroWhenEmpty);
    for (let bus = 1; bus <= count; bus++) {
      const ifbNumber = configuration.ifbNumberOf(bus);
      if (ifbNumber) configuration.ifb_bus[ifbNumber - 1] = bus;
    }
    if (files.ova) {
      const bytes = files.ova;
      for (let index = 0; index < 56; index++) configuration.phantom[index] = latin1(bytes.subarray(0x26 + index * 4, 0x2a + index * 4));
      for (let bus = 1; bus <= count; bus++) {
        const overlayText = latin1(bytes.subarray(0x107 + (bus - 1) * 4, 0x10b + (bus - 1) * 4));
        if (overlayText.trim()) configuration.overlay[bus] = overlayText;
      }
    }
    if (files.tma) {
      const bytes = files.tma;
      for (let bus = 1; bus <= count; bus++) {
        const record = bytes.subarray(0x26 + (bus - 1) * 105, 0x26 + bus * 105);
        if (record.length < 105) break;
        configuration.keys[bus] = Array.from({ length: 40 }, (_, slot) => [zeroWhenEmpty(record[1 + 2 * slot]), zeroWhenEmpty(record[2 + 2 * slot])]);
        configuration.groups[bus] = Array.from(record.subarray(81, 105), zeroWhenEmpty);
      }
    }
    if (files.epc) {
      const bytes = files.epc;
      let offset = 0x26;
      while (offset + 20 <= bytes.length && bytes[offset] !== 0 && bytes[offset] !== EMPTY) {
        configuration.epc.push({ in: bytes[offset], out: bytes[offset + 1], type: bytes[offset + 2], ext: bytes[offset + 3], comment: rstrip(latin1(bytes.subarray(offset + 4, offset + 20))) });
        offset += 20;
      }
    }
    return configuration;
  }
}
