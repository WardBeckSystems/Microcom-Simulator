/**
 * Utilities ▸ People & Places (the person and the location of each port, engine `meta`) and Production Setup (the
 * name and the site of each production, engine `facmeta`). These are new in MicroCOM III, drawn in the MCOM style.
 *
 * Why a separate file: both screens edit the MicroCOM 2026 data, which the classic screens do not have. app.ts opens
 * them.
 */
import { padThree, production, refreshStatus, type ScreenContext } from '../ctx';
import type { FacilityMetadata, Location, Meta } from '../engine';
import { KEY } from '../keys';
import type { Production } from '../model';
import { cells, fit } from '../screen';
import { clearMessage, form, message, messageWait, NUMERIC, openWindow, type Field } from '../tcxl';

/** Gives a short text of a location (room, row, seat, or the site). Why: the list has one column for the place. */
const where = (l: Location | undefined): string => {
  if (!l) return '';
  const parts: string[] = [];
  if (l.room) parts.push(String(l.room));
  if (l.row !== undefined && l.row !== null && l.row !== '') parts.push(`R${l.row}`);
  if (l.seat !== undefined && l.seat !== null && l.seat !== '') parts.push(`S${l.seat}`);
  if (!parts.length && l.site) parts.push(String(l.site));
  return parts.join(' ');
};

/**
 * Gives a number for a typed number, the text for other text, or null for empty. Why: the location fields accept
 * both.
 */
const num = (v: string): number | string | null => {
  const t = v.trim();
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : t;
};
/** Gives a value as text ('' for undefined or null). Why: the fields start with the stored values. */
const str = (v: unknown) => (v === undefined || v === null ? '' : String(v));

/**
 * Shows the list of the ports with their person and place. Enter edits one. Why: the operator names the people at
 * the ports.
 */
export async function peoplePlaces(ctx: ScreenContext) {
  const { runtime: rt, engine: eng } = ctx;
  const p = await production(ctx);
  if (!p) return;
  const N = p.busCount;
  const w = openWindow(rt, 3, 1, 18, 78, 0, 0x30, 0x30);
  w.prints(0, 0, 0x30, 'Bus│Code│  │ Name                   │ Role              │ Location');
  w.horizontalLine(1, 0, 76, 0, 0x30);
  for (const c of [3, 8, 11, 36, 56]) w.verticalLine(0, c, 14, 0, 0x30);
  w.title(` People & Places - ${eng.facilityName(p.facility)} ${eng.productionName(p.facility)} `.slice(0, 70), 2, 0x30);
  const meta = (b: number): Meta => eng.meta[String(p.globalPortId(b))] ?? {};
  const line = (attr: number, row: number, b: number) => {
    if (b < 1 || b > N) return;
    const m = meta(b);
    w.prints(row, 0, attr, padThree(b));
    w.prints(row, 4, attr, p.mnemonic(b));
    const e = cells(m.emoji ?? '')[0] ?? ' ';
    w.prints(row, 9, attr, e + ' ');   // An emoji is two columns wide in a terminal. Keep a blank after it.
    w.prints(row, 12, attr, fit(m.name ?? '', 24));
    const kind = p.kind(b);
    w.prints(row, 37, attr, fit(m.role ?? (kind === 'ifb' ? 'Talent' : ''), 19));
    w.prints(row, 57, attr, fit(where(m.location), 19));
  };
  let top = 1;
  let row = 2;
  const paint = () => { for (let i = 0; i < 12; i++) line(0x31, 2 + i, top + i); };
  paint();
  rt.helpCategory = 5;
  for (;;) {
    const b = top + row - 2;
    message(rt, 6, 'ENTER..Edit Person & Place   F9..Production Setup   ESC/F10..Exit');
    line(0x1f, row, b);
    rt.screen.hideCursor();
    const k = await rt.getKey();
    line(0x31, row, b);
    if (k === KEY.ESCAPE || k === KEY.F10) { w.close(); return; }
    if (k === KEY.DOWN) { if (b < N) { if (row < 13) row++; else { top++; paint(); } } }
    else if (k === KEY.UP) { if (b > 1) { if (row > 2) row--; else { top--; paint(); } } }
    else if (k === KEY.HOME) { top = 1; row = 2; paint(); }
    else if (k === KEY.END) { top = Math.max(1, N - 11); row = 2 + N - top; paint(); }
    else if (k === KEY.PAGE_UP) { top = Math.max(1, top - 12); row = 2; paint(); }
    else if (k === KEY.PAGE_DOWN) { top = Math.min(Math.max(1, N - 11), top + 12); row = 2; paint(); }
    else if (k === KEY.ENTER) { await editPerson(ctx, p, b); paint(); }
    else if (k === KEY.F9) { await productionSetup(ctx); w.title(` People & Places - ${eng.facilityName(p.facility)} ${eng.productionName(p.facility)} `.slice(0, 70), 2, 0x30); }
  }
}

/**
 * Edits the person and the location of one port and sends them with F10. Why: People & Places calls it for the port
 * under the cursor.
 */
async function editPerson(ctx: ScreenContext, p: Production, bus: number) {
  const { runtime: rt, engine: eng } = ctx;
  const gid = p.globalPortId(bus);
  const m: Meta = eng.meta[String(gid)] ?? {};
  const l: Location = m.location ?? {};
  const w = openWindow(rt, 5, 9, 19, 70, 0, 0x2f, 0x2f);
  const kind = p.kind(bus);
  w.title(` ${eng.facilityName(p.facility)} Bus ${padThree(bus)} ${p.mnemonic(bus).trim()} (${kind === 'ifb' ? 'talent' : kind}) `, 2, 0x2f);
  const labels: [number, number, string][] = [
    [0, 1, 'Name:'], [1, 1, 'Role:'], [2, 1, 'Emoji:'], [4, 1, 'Site:'], [5, 1, 'Building:'],
    [6, 1, 'Floor:'], [6, 26, 'Room:'], [7, 1, 'Row:'], [7, 26, 'Seat:'], [8, 1, 'X (m):'], [8, 26, 'Y (m):'],
    [9, 1, 'Latitude:'], [9, 26, 'Longitude:'],
  ];
  for (const [r, c, t] of labels) w.prints(r, c, 0x2f, t);
  w.prints(3, 1, 0x2e, 'Location');
  if (kind === 'ifb') w.prints(11, 1, 0x2e, 'Talent position: IFB earpiece, listen-only mic.');
  const at = (r: number, c: number) => ({ row: w.top + r, column: w.left + c });
  const fields: Field[] = [
    { ...at(0, 12), width: 40, value: m.name ?? '' },
    { ...at(1, 12), width: 40, value: m.role ?? '' },
    { ...at(2, 12), width: 2, value: m.emoji ?? '' },
    { ...at(4, 12), width: 30, value: str(l.site) },
    { ...at(5, 12), width: 30, value: str(l.building) },
    { ...at(6, 12), width: 8, value: str(l.floor) },
    { ...at(6, 37), width: 20, value: str(l.room) },
    { ...at(7, 12), width: 8, value: str(l.row) },
    { ...at(7, 37), width: 8, value: str(l.seat) },
    { ...at(8, 12), width: 10, value: str(l.x), charOk: NUMERIC },
    { ...at(8, 37), width: 10, value: str(l.y), charOk: NUMERIC },
    { ...at(9, 12), width: 11, value: str(l.lat), charOk: NUMERIC },
    { ...at(9, 37), width: 11, value: str(l.lon), charOk: NUMERIC },
  ];
  // The emoji is one grapheme, shown in one cell.
  fields[2].value = cells(fields[2].value)[0] ?? '';
  message(rt, 6, 'Editing Person & Place!  <F10> saves to Matrix, <ESC> aborts.');
  const res = await form(rt, fields, 0x20, 0x2f);
  clearMessage(rt);
  if (res.key === KEY.ESCAPE) { w.close(); return; }
  const v = res.values;
  const emoji = cells(v[2].trim())[0] ?? '';
  const meta = {
    name: v[0].trim(), role: v[1].trim(), emoji,
    location: {
      site: v[3].trim() || null, building: v[4].trim() || null, floor: num(v[5]), room: v[6].trim() || null,
      row: num(v[7]), seat: num(v[8]), x: num(v[9]), y: num(v[10]), lat: num(v[11]), lon: num(v[12]),
    },
  };
  message(rt, 18, 'Saving Person & Place, please wait!', 0x47);
  try {
    await eng.transact(p.facility, [{ t: 'meta', gid, meta }]);
    const loc: Location = {};
    for (const [k, val] of Object.entries(meta.location)) if (val !== null) (loc as Record<string, unknown>)[k] = val;
    const nm: Meta = { location: { ...(m.location ?? {}), ...loc } };
    if (meta.name) nm.name = meta.name;
    if (meta.role) nm.role = meta.role;
    if (meta.emoji) nm.emoji = meta.emoji;
    eng.meta[String(gid)] = nm;
    clearMessage(rt);
  } catch (e) {
    await messageWait(rt, 4, `Matrix Engine error: ${(e as Error).message}`.slice(0, 72));
  }
  w.close();
}

/**
 * Runs Utilities ▸ Production Setup: the name, the site, the building and the coordinates of the production
 * (facmeta). Why: the status panel and MicroCOM 2026 show them.
 */
export async function productionSetup(ctx: ScreenContext) {
  const { runtime: rt, engine: eng, workspace: ws } = ctx;
  const f = ws.current;
  const fm: FacilityMetadata = eng.facilityMetadata[String(f)] ?? {};
  const w = openWindow(rt, 8, 14, 18, 66, 0, 0x2f, 0x2f);
  w.centers(0, 0x2f, `Production Setup  ${eng.facilityName(f)}`);
  const rows: [string, string, number][] = [
    ['Name:', fm.name ?? '', 28], ['Site:', fm.site ?? '', 28], ['Building:', fm.building ?? '', 28],
    ['Latitude:', str(fm.lat), 11], ['Longitude:', str(fm.lon), 11],
  ];
  rows.forEach(([l], i) => w.prints(2 + i, 1, 0x2f, l));
  const prof = eng.profile;
  const secs = prof?.sections.map(s => `${s.count} ${s.label}`).join(', ') ?? '';
  w.prints(8, 1, 0x2e, `Ports: ${padThree(eng.slice)}  ${secs}`.slice(0, w.width - 1));
  const fields: Field[] = rows.map(([, v, width], i) => ({ row: w.top + 2 + i, column: w.left + 13, width, value: v,
    charOk: i >= 3 ? NUMERIC : undefined }));
  message(rt, 10, 'Please Enter Production Name and Site!  <F10> saves, <ESC> aborts.');
  const res = await form(rt, fields, 0x20, 0x2f);
  clearMessage(rt);
  if (res.key !== KEY.ESCAPE) {
    const v = res.values.map(s => s.trim());
    const meta: FacilityMetadata = { name: v[0], site: v[1], building: v[2] };
    const lat = num(v[3]); const lon = num(v[4]);
    if (lat !== null) meta.lat = lat as number;
    if (lon !== null) meta.lon = lon as number;
    try {
      await eng.transact(f, [{ t: 'facmeta', facility: f, meta }]);
      eng.facilityMetadata[String(f)] = { ...fm, ...meta };
      message(rt, 16, '       *** Saving Production Setup! ***         ');
      await rt.waitKey(600);
    } catch (e) {
      await messageWait(rt, 4, `Matrix Engine error: ${(e as Error).message}`.slice(0, 72));
    }
    clearMessage(rt);
  }
  w.close();
  refreshStatus(ctx);
}

