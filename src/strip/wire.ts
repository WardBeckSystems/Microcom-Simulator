/**
 * The version of the strip messages. A new field keeps it. A field that gets a new name, is removed or gets a new
 * shape increases it. Why: the frame can see a strip that it does not know.
 */
export const STRIP_WIRE = 1;

/**
 * The message from the strip to the frame: what the strip needs (its width) and shows (station, calling keys). `open`
 * asks the frame to open the panel. Why: the footer sizes the strip and opens panels.
 */
export interface StripToFrame {
  source: 'microcom-strip'; v: number;
  width: number; station: string | null; calling: number;
  open?: 'panel'; p?: string;
}

/**
 * The message from the frame to the strip: the room that the footer gives the strip, in px. `v` is optional: frames
 * from before STRIP_WIRE send none. Why: the strip shows fewer keys when the room is small.
 */
export interface FrameToStrip { source: 'apkos-footer'; v?: number; room: number }

/** Makes a strip-to-frame message. Why: the strip sends it after each change. */
export function stripMessage(width: number, station: string | null, calling: number, extra: Pick<StripToFrame, 'open' | 'p'> = {}): StripToFrame {
  return { source: 'microcom-strip', v: STRIP_WIRE, width, station, calling, ...extra };
}

/**
 * Tells if a message is a frame message that this strip understands: the footer's source tag, a finite room, and no
 * newer wire version. Why: other pages can post messages too.
 */
export function isFrameToStrip(d: unknown): d is FrameToStrip {
  const m = d as Partial<FrameToStrip> | null;
  return !!m && m.source === 'apkos-footer' && Number.isFinite(m.room) && (m.v === undefined || m.v === STRIP_WIRE);
}

/**
 * Gives the origin of the framing page: the browser's ancestor list, else the referrer (the referrer of a framed page
 * is its parent). Gives '*' only when neither tells.
 *
 * Why: the strip posts to the parent's origin, not to '*'.
 */
export function parentOrigin(ancestors: ArrayLike<string> | undefined, referrer: string): string {
  if (ancestors && ancestors.length && ancestors[0] !== 'null') return ancestors[0];
  try { const o = new URL(referrer).origin; if (o && o !== 'null') return o; } catch { /* No referrer. */ }
  return '*';
}
