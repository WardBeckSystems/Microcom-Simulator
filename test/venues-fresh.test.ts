/**
 * Tests that data/venues.json is in step with the placements (tools/venues.mjs --check), and that a new placement goes
 * at the end, so the production numbers of the others stay. It runs when Placements.WBSps.ca is beside the clone
 * (XTM.WBSps.ca/Placements.WBSps.ca, or PLACEMENTS=<folder>); it is skipped otherwise. CI checks it out.
 *
 * Why (Microcom-Simulator#2): nothing re-runs tools/venues.mjs when a placement is added, renamed or its intercom show
 * changes.
 */
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const tool = resolve(import.meta.dirname, '../tools/venues.mjs');
const data = resolve(import.meta.dirname, '../data/venues.json');
/** The placements: PLACEMENTS, or the XTM (Ward-Beck XTM console) clone of Placements.WBSps.ca (this clone is in Tap modules/ or XTM COMS/). */
const placements = [process.env.PLACEMENTS, '../../../../XTM.WBSps.ca/Placements.WBSps.ca', '../../../Placements.WBSps.ca']
  .filter((folder): folder is string => !!folder).map(folder => resolve(import.meta.dirname, folder)).find(folder => existsSync(join(folder, 'index.json')));
/** Runs the tool; gives true for exit 0. Why: execFileSync throws on another exit code. */
const run = (...commandArguments: string[]) => {
  try { execFileSync('node', [tool, '--placements', placements!, ...commandArguments], { stdio: 'pipe' }); return true; } catch { return false; }
};

describe.skipIf(!placements)('data/venues.json against the placements', () => {
  it('is up to date (tools/venues.mjs --check)', () => {
    expect(run('--check')).toBe(true);
  });

  it('puts a new placement at the end, and --check sees it first', () => {
    const temporary = mkdtempSync(join(tmpdir(), 'venues-'));
    cpSync(join(placements!, 'Places'), join(temporary, 'Places'), { recursive: true });
    const index = JSON.parse(readFileSync(join(placements!, 'index.json'), 'utf8'));
    const first = index.sports.order[0];
    index.sports.order.unshift('zznew');
    const place = JSON.parse(readFileSync(join(temporary, 'Places', first.toUpperCase(), `sports.${first}.json`), 'utf8'));
    mkdirSync(join(temporary, 'Places', 'ZZNEW'));
    writeFileSync(join(temporary, 'Places', 'ZZNEW', 'sports.zznew.json'), JSON.stringify({ ...place, name: 'NEW PLACE' }));
    writeFileSync(join(temporary, 'index.json'), JSON.stringify(index));
    const out = join(temporary, 'venues.json');
    writeFileSync(out, readFileSync(data, 'utf8'));
    const runCopy = (...commandArguments: string[]) => {
      try { execFileSync('node', [tool, '--placements', temporary, '--out', out, ...commandArguments], { stdio: 'pipe' }); return true; } catch { return false; }
    };
    expect(runCopy('--check')).toBe(false);
    expect(runCopy()).toBe(true);
    const before = JSON.parse(readFileSync(data, 'utf8')) as { key: string }[];
    const after = JSON.parse(readFileSync(out, 'utf8')) as { key: string; name: string }[];
    expect(after.slice(0, before.length).map(venue => venue.key)).toEqual(before.map(venue => venue.key));
    expect(after.at(-1)).toMatchObject({ key: 'zznew', name: 'NEW PLACE' });
    expect(runCopy('--check')).toBe(true);
  });
});
