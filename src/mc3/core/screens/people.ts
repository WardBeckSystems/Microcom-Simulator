/**
 * Utilities ▸ People & Places (the person and the location of each port, engine `meta`) and Production Setup (the
 * name and the site of each production, engine `facmeta`). These are new in MicroCOM III, drawn in the MCOM (MicroCOM) style.
 *
 * Why a separate file: both screens edit the MicroCOM 2026 data, which the classic screens do not have. app.ts opens
 * them.
 */
import { padThree, loadProduction, refreshStatus, type ScreenContext } from '../ctx';
import type { FacilityMetadata, Location, Meta } from '../engine';
import { KEY } from '../keys';
import type { Production } from '../model';
import { cells, fit } from '../screen';
import { clearMessage, form, message, messageWait, NUMERIC, openWindow, type Field } from '../tcxl';

/** Gives a short text of a location (room, row, seat, or the site). Why: the list has one column for the place. */
const where = (location: Location | undefined): string => {
  if (!location) return '';
  const parts: string[] = [];
  if (location.room) parts.push(String(location.room));
  if (location.row !== undefined && location.row !== null && location.row !== '') parts.push(`R${location.row}`);
  if (location.seat !== undefined && location.seat !== null && location.seat !== '') parts.push(`S${location.seat}`);
  if (!parts.length && location.site) parts.push(String(location.site));
  return parts.join(' ');
};

/**
 * Gives a number for a typed number, the text for other text, or null for empty. Why: the location fields accept
 * both.
 */
const number = (typed: string): number | string | null => {
  const trimmed = typed.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : trimmed;
};
/** Gives a value as text ('' for undefined or null). Why: the fields start with the stored values. */
const text = (value: unknown) => (value === undefined || value === null ? '' : String(value));

/**
 * Shows the list of the ports with their person and place. Enter edits one. Why: the operator names the people at
 * the ports.
 */
export async function peoplePlaces(context: ScreenContext) {
  const { runtime, engine } = context;
  const production = await loadProduction(context);
  if (!production) return;
  const busCount = production.busCount;
  const window = openWindow(runtime, 3, 1, 18, 78, 0, 0x30, 0x30);
  window.prints(0, 0, 0x30, 'Bus│Code│  │ Name                   │ Role              │ Location');
  window.horizontalLine(1, 0, 76, 0, 0x30);
  for (const column of [3, 8, 11, 36, 56]) window.verticalLine(0, column, 14, 0, 0x30);
  window.title(` People & Places - ${engine.facilityName(production.facility)} ${engine.productionName(production.facility)} `.slice(0, 70), 2, 0x30);
  const meta = (metadataBus: number): Meta => engine.meta[String(production.globalPortId(metadataBus))] ?? {};
  const line = (attribute: number, row: number, lineBus: number) => {
    if (lineBus < 1 || lineBus > busCount) return;
    const metadata = meta(lineBus);
    window.prints(row, 0, attribute, padThree(lineBus));
    window.prints(row, 4, attribute, production.mnemonic(lineBus));
    const error = cells(metadata.emoji ?? '')[0] ?? ' ';
    window.prints(row, 9, attribute, error + ' ');   // An emoji is two columns wide in a terminal. Keep a blank after it.
    window.prints(row, 12, attribute, fit(metadata.name ?? '', 24));
    const kind = production.kind(lineBus);
    window.prints(row, 37, attribute, fit(metadata.role ?? (kind === 'ifb' ? 'Talent' : ''), 19));
    window.prints(row, 57, attribute, fit(where(metadata.location), 19));
  };
  let top = 1;
  let row = 2;
  const paint = () => { for (let index = 0; index < 12; index++) line(0x31, 2 + index, top + index); };
  paint();
  runtime.helpCategory = 5;
  for (;;) {
    const rowBus = top + row - 2;
    message(runtime, 6, 'ENTER..Edit Person & Place   F9..Production Setup   ESC/F10..Exit');
    line(0x1f, row, rowBus);
    runtime.screen.hideCursor();
    const key = await runtime.getKey();
    line(0x31, row, rowBus);
    if (key === KEY.ESCAPE || key === KEY.F10) { window.close(); return; }
    if (key === KEY.DOWN) { if (rowBus < busCount) { if (row < 13) row++; else { top++; paint(); } } }
    else if (key === KEY.UP) { if (rowBus > 1) { if (row > 2) row--; else { top--; paint(); } } }
    else if (key === KEY.HOME) { top = 1; row = 2; paint(); }
    else if (key === KEY.END) { top = Math.max(1, busCount - 11); row = 2 + busCount - top; paint(); }
    else if (key === KEY.PAGE_UP) { top = Math.max(1, top - 12); row = 2; paint(); }
    else if (key === KEY.PAGE_DOWN) { top = Math.min(Math.max(1, busCount - 11), top + 12); row = 2; paint(); }
    else if (key === KEY.ENTER) { await editPerson(context, production, rowBus); paint(); }
    else if (key === KEY.F9) { await productionSetup(context); window.title(` People & Places - ${engine.facilityName(production.facility)} ${engine.productionName(production.facility)} `.slice(0, 70), 2, 0x30); }
  }
}

/**
 * Edits the person and the location of one port and sends them with F10. Why: People & Places calls it for the port
 * under the cursor.
 */
async function editPerson(context: ScreenContext, production: Production, bus: number) {
  const { runtime, engine } = context;
  const globalPortId = production.globalPortId(bus);
  const metadata: Meta = engine.meta[String(globalPortId)] ?? {};
  const location: Location = metadata.location ?? {};
  const window = openWindow(runtime, 5, 9, 19, 70, 0, 0x2f, 0x2f);
  const kind = production.kind(bus);
  window.title(` ${engine.facilityName(production.facility)} Bus ${padThree(bus)} ${production.mnemonic(bus).trim()} (${kind === 'ifb' ? 'talent' : kind}) `, 2, 0x2f);
  const labels: [number, number, string][] = [
    [0, 1, 'Name:'], [1, 1, 'Role:'], [2, 1, 'Emoji:'], [4, 1, 'Site:'], [5, 1, 'Building:'],
    [6, 1, 'Floor:'], [6, 26, 'Room:'], [7, 1, 'Row:'], [7, 26, 'Seat:'], [8, 1, 'X (m):'], [8, 26, 'Y (m):'],
    [9, 1, 'Latitude:'], [9, 26, 'Longitude:'],
  ];
  for (const [labelRow, labelColumn, labelText] of labels) window.prints(labelRow, labelColumn, 0x2f, labelText);
  window.prints(3, 1, 0x2e, 'Location');
  if (kind === 'ifb') window.prints(11, 1, 0x2e, 'Talent position: IFB earpiece, listen-only mic.');
  const at = (fieldRow: number, fieldColumn: number) => ({ row: window.top + fieldRow, column: window.left + fieldColumn });
  const fields: Field[] = [
    { ...at(0, 12), width: 40, value: metadata.name ?? '' },
    { ...at(1, 12), width: 40, value: metadata.role ?? '' },
    { ...at(2, 12), width: 2, value: metadata.emoji ?? '' },
    { ...at(4, 12), width: 30, value: text(location.site) },
    { ...at(5, 12), width: 30, value: text(location.building) },
    { ...at(6, 12), width: 8, value: text(location.floor) },
    { ...at(6, 37), width: 20, value: text(location.room) },
    { ...at(7, 12), width: 8, value: text(location.row) },
    { ...at(7, 37), width: 8, value: text(location.seat) },
    { ...at(8, 12), width: 10, value: text(location.x), charOk: NUMERIC },
    { ...at(8, 37), width: 10, value: text(location.y), charOk: NUMERIC },
    { ...at(9, 12), width: 11, value: text(location.lat), charOk: NUMERIC },
    { ...at(9, 37), width: 11, value: text(location.lon), charOk: NUMERIC },
  ];
  // The emoji is one grapheme, shown in one cell.
  fields[2].value = cells(fields[2].value)[0] ?? '';
  message(runtime, 6, 'Editing Person & Place!  <F10> saves to Matrix, <ESC> aborts.');
  const result = await form(runtime, fields, 0x20, 0x2f);
  clearMessage(runtime);
  if (result.key === KEY.ESCAPE) { window.close(); return; }
  const values = result.values;
  const emoji = cells(values[2].trim())[0] ?? '';
  const meta = {
    name: values[0].trim(), role: values[1].trim(), emoji,
    location: {
      site: values[3].trim() || null, building: values[4].trim() || null, floor: number(values[5]), room: values[6].trim() || null,
      row: number(values[7]), seat: number(values[8]), x: number(values[9]), y: number(values[10]), lat: number(values[11]), lon: number(values[12]),
    },
  };
  message(runtime, 18, 'Saving Person & Place, please wait!', 0x47);
  try {
    await engine.transact(production.facility, [{ t: 'meta', gid: globalPortId, meta }]);
    const location: Location = {};
    for (const [key, value] of Object.entries(meta.location)) if (value !== null) (location as Record<string, unknown>)[key] = value;
    const newMetadata: Meta = { location: { ...(metadata.location ?? {}), ...location } };
    if (meta.name) newMetadata.name = meta.name;
    if (meta.role) newMetadata.role = meta.role;
    if (meta.emoji) newMetadata.emoji = meta.emoji;
    engine.meta[String(globalPortId)] = newMetadata;
    clearMessage(runtime);
  } catch (error) {
    await messageWait(runtime, 4, `Matrix Engine error: ${(error as Error).message}`.slice(0, 72));
  }
  window.close();
}

/**
 * Runs Utilities ▸ Production Setup: the name, the site, the building and the coordinates of the production
 * (facmeta). Why: the status panel and MicroCOM 2026 show them.
 */
export async function productionSetup(context: ScreenContext) {
  const { runtime, engine, workspace } = context;
  const facility = workspace.current;
  const fm: FacilityMetadata = engine.facilityMetadata[String(facility)] ?? {};
  const window = openWindow(runtime, 8, 14, 18, 66, 0, 0x2f, 0x2f);
  window.centers(0, 0x2f, `Production Setup  ${engine.facilityName(facility)}`);
  const rows: [string, string, number][] = [
    ['Name:', fm.name ?? '', 28], ['Site:', fm.site ?? '', 28], ['Building:', fm.building ?? '', 28],
    ['Latitude:', text(fm.lat), 11], ['Longitude:', text(fm.lon), 11],
  ];
  rows.forEach(([label], index) => window.prints(2 + index, 1, 0x2f, label));
  const prof = engine.profile;
  const sections = prof?.sections.map(section => `${section.count} ${section.label}`).join(', ') ?? '';
  window.prints(8, 1, 0x2e, `Ports: ${padThree(engine.slice)}  ${sections}`.slice(0, window.width - 1));
  const fields: Field[] = rows.map(([, value, width], index) => ({ row: window.top + 2 + index, column: window.left + 13, width, value,
    charOk: index >= 3 ? NUMERIC : undefined }));
  message(runtime, 10, 'Please Enter Production Name and Site!  <F10> saves, <ESC> aborts.');
  const result = await form(runtime, fields, 0x20, 0x2f);
  clearMessage(runtime);
  if (result.key !== KEY.ESCAPE) {
    const values = result.values.map(value => value.trim());
    const meta: FacilityMetadata = { name: values[0], site: values[1], building: values[2] };
    const lat = number(values[3]); const lon = number(values[4]);
    if (lat !== null) meta.lat = lat as number;
    if (lon !== null) meta.lon = lon as number;
    try {
      await engine.transact(facility, [{ t: 'facmeta', facility, meta }]);
      engine.facilityMetadata[String(facility)] = { ...fm, ...meta };
      message(runtime, 16, '       *** Saving Production Setup! ***         ');
      await runtime.waitKey(600);
    } catch (error) {
      await messageWait(runtime, 4, `Matrix Engine error: ${(error as Error).message}`.slice(0, 72));
    }
    clearMessage(runtime);
  }
  window.close();
  refreshStatus(context);
}

