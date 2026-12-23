/**
 * The LED key legends of the MicroCOM 2026 station (pure functions): who a key reaches, and how the name, role and
 * emoji fit a 3-line red LED window. The fallback is the 4-character MCOM (MicroCOM, the Ward-Beck intercom matrix and its assignment software) mnemonic.
 *
 * Why a separate file: pure functions can be tested without a DOM (Document Object Model) (test/m2026/labels.test.ts). `view.ts` and
 * `face.ts` use it.
 */
import type { PersonMeta, StationKey } from '../matrix/types';

/** The legend of one key, line by line. */
export interface KeyLegend {
  emoji: string;
  /** Line 1: the mnemonic (always fits). */
  top: string;
  /** Line 2: the name of the person (shortened to fit, or scrolled). */
  name: string;
  /** Line 3: the role. */
  role: string;
  scrollName: boolean;
  scrollRole: boolean;
  /** The full text for tooltips and screen readers. */
  full: string;
}

/** Gives the length in characters (not UTF-16 units). */
const characterLength = (text: string) => Array.from(text).length;

/** Role word -> abbreviation. */
const ROLE_ABBR: Record<string, string> = {
  'Technical Director': 'Tech Dir', 'Floor Manager': 'Floor Mgr', 'Floor Manager 2': 'Floor Mgr2',
  Transmission: 'TX', Engineer: 'Eng', Graphics: 'Graphics', Captions: 'Captions', Producer: 'Producer',
  Director: 'Director',
};

/** Shortens the name of a person to `maximum` characters: full, "First L.", "First", initials; else null (scroll). */
export function fitName(name: string, maximum: number): string | null {
  const tidy = name.trim().replace(/\s+/g, ' ');
  if (characterLength(tidy) <= maximum) return tidy;
  const parts = tidy.split(' ');
  const first = parts[0], last = parts.length > 1 ? parts[parts.length - 1] : '';
  if (last && characterLength(first) + 3 <= maximum) return `${first} ${Array.from(last)[0]}.`;
  if (characterLength(first) <= maximum) return first;
  const initials = parts.map(part => Array.from(part)[0]).join('');
  return parts.length > 1 && characterLength(initials) <= maximum ? initials : null;
}

/** Fits a role to `maximum` characters with known abbreviations ('Camera 3' → 'Cam 3'); null = scroll. */
export function fitRole(role: string, maximum: number): string | null {
  const trimmed = role.trim();
  if (characterLength(trimmed) <= maximum) return trimmed;
  const abbreviated = ROLE_ABBR[trimmed] ?? trimmed.replace(/^Camera\b/, 'Cam').replace(/^Talent\b/, 'Tal').replace(/^Remote\b/, 'Rem')
    .replace(/^Utility\b/, 'Util');
  return characterLength(abbreviated) <= maximum ? abbreviated : null;
}

/** Gives the legend of a key; `meta` describes its target (if known). */
export function keyLegend(key: StationKey, meta: PersonMeta | undefined, maximum: number): KeyLegend {
  const mnemonic = key.kind === 'empty' ? '' : key.name.trim().toUpperCase();
  const blank: KeyLegend = { emoji: '', top: mnemonic, name: '', role: '', scrollName: false, scrollRole: false, full: mnemonic };
  if (key.kind === 'empty') return blank;
  if (key.kind === 'phantom') {
    const family = mnemonic.replace(/\d+$/, '');
    const description = ({ GRP: 'Group', CA: 'Call', CMA: 'Cams', CNF: 'Conf', EV: 'Event', IS: 'ISO' } as Record<string, string>)[family] ?? 'Phantom';
    return { ...blank, emoji: family === 'GRP' ? '👥' : family === 'CNF' ? '☎️' : '', name: description, full: `${mnemonic} ${description}` };
  }
  if (!meta?.name) {
    const role = meta?.role ?? (key.kind === 'ext' ? 'Matrix key' : '');
    const trimmed = fitRole(role, maximum);
    return { ...blank, emoji: meta?.emoji ?? '', role: trimmed ?? role, scrollRole: trimmed === null, full: `${mnemonic} ${role}`.trim() };
  }
  const fitted = fitName(meta.name, maximum);
  const role = meta.role ?? '';
  const trimmed = fitRole(role, maximum);
  return {
    emoji: meta.emoji ?? '', top: mnemonic.slice(0, maximum), name: fitted ?? meta.name, role: trimmed ?? role,
    scrollName: fitted === null, scrollRole: trimmed === null,
    full: [meta.emoji, meta.name, role && `· ${role}`, mnemonic && `(${mnemonic})`].filter(Boolean).join(' '),
  };
}

/** Gives the station that a key reaches (single-target keys only), or null. */
export function keyTarget(key: StationKey): number | null {
  if (key.kind === 'bus') return key.target ?? null;
  if (key.kind === 'ext' && key.targets?.length === 1) return key.targets[0];
  return null;
}

/** Gives the characters of an LED line for a window `width` units wide at font size `fontSize` (monospace ≈ 0.6 em). */
export const ledChars = (width: number, fontSize: number) => Math.max(1, Math.floor(width / (fontSize * 0.6)));
