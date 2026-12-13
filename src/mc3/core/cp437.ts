/**
 * IBM PC code page 437 (the VGA text-mode character set) to Unicode and back, and the CGA 16-colour palette.
 *
 * Why a separate file: this is the one CP437 table of mcom-web. MicroCOM III and the 8086 emulator (src/emu/) both
 * import it. (mcom-tui/mcomtui/terminal.py draws the same glyphs in Python.)
 */

/** The glyphs of the bytes 0x00 … 0x1F. Why: the VGA shows a glyph for each control byte. */
const LOW = ' ☺☻♥♦♣♠•◘○◙♂♀♪♫☼►◄↕‼¶§▬↨↑↓→←∟↔▲▼';
/** The glyphs of the bytes 0x80 … 0xFF. Why: CP437 puts accents, lines and blocks there. */
const HIGH = 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ';

/**
 * Gives the Unicode character of each CP437 byte (0x00 and 0xFF give a no-break space, as on the screen). Why:
 * screens hold Unicode.
 */
export const CP437: readonly string[] = Array.from({ length: 256 }, (_, i) =>
  i < 32 ? LOW[i] : i < 127 ? String.fromCharCode(i) : i === 127 ? '⌂' : HIGH[i - 128]);

/** Gives the CP437 byte of each character. The lowest byte wins, and a space is 0x20. Why: `toCp437` uses it. */
const REVERSE = new Map<string, number>();
for (let i = 255; i >= 0; i--) REVERSE.set(CP437[i], i);
REVERSE.set(' ', 32);

/** Gives the CP437 byte of a character, or −1 when CP437 has no glyph for it. Why: the emulator writes bytes. */
export function toCp437(ch: string): number {
  return REVERSE.get(ch) ?? -1;
}

/**
 * Gives the CP437 byte that a keyboard sends for a typed or pasted character.
 *
 * Why: only printable bytes are typed (nobody types the 0x01-0x1F glyphs). A no-break space is 0xFF, not NUL.
 */
export function typedCp437(ch: string): number | undefined {
  const b = ch === '\u00a0' ? 0xff : toCp437(ch);
  return b >= 32 ? b : undefined;
}

/** Changes CP437 bytes (for example, from MCOM.EXE) into Unicode. Why: the emulator reads text from memory. */
export function decodeCp437(bytes: ArrayLike<number>): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += CP437[bytes[i] & 0xff];
  return s;
}

/**
 * Changes Unicode into CP437 bytes. A character outside the code page becomes '?'. Why: the emulator writes text to
 * memory.
 */
export function encodeCp437(text: string): Uint8Array {
  const out: number[] = [];
  for (const ch of text) {
    const b = toCp437(ch);
    out.push(b < 0 ? 0x3f : b);
  }
  return Uint8Array.from(out);
}

/** The CGA / VGA text-mode palette. The index is the attribute nibble. Why: the renderers colour the cells with it. */
export const CGA: readonly string[] = [
  '#000000', '#0000aa', '#00aa00', '#00aaaa', '#aa0000', '#aa00aa', '#aa5500', '#aaaaaa',
  '#555555', '#5555ff', '#55ff55', '#55ffff', '#ff5555', '#ff55ff', '#ffff55', '#ffffff',
];

/** The CGA palette as RGB triplets. Why: the ANSI renderer sends truecolor numbers. */
export const CGA_RGB: readonly [number, number, number][] = CGA.map(h =>
  [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)]);

/** Gives the foreground palette index of a text attribute. Why: the renderers split each attribute. */
export const fgOf = (attr: number) => attr & 0x0f;
/**
 * Gives the background palette index of a text attribute (bit 7 = bright background, no blink). Why: the renderers
 * split each attribute.
 */
export const bgOf = (attr: number) => (attr >> 4) & 0x0f;
