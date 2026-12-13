/**
 * Tests that data/venues.json is in step with the placements (tools/venues.mjs --check), and that a new placement goes
 * at the end, so the production numbers of the others stay. It runs when Placements.WBSps.ca is beside the clone
 * (XTM.WBSps.ca/Placements.WBSps.ca, or PLACEMENTS=<dir>); it is skipped otherwise. CI checks it out.
 *
 * Why (Microcom-Simulator#2): nothing re-runs tools/venues.mjs when a placement is added, renamed or its intercom show
 * changes.
 */
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const tool = resolve(import.meta.dirname, '../tools/venues.mjs');
const data = resolve(import.meta.dirname, '../data/venues.json');
/** The placements: PLACEMENTS, or the XTM clone of Placements.WBSps.ca (this clone is in Tap modules/ or XTM COMS/). */
const dir = [process.env.PLACEMENTS, '../../../../XTM.WBSps.ca/Placements.WBSps.ca', '../../../Placements.WBSps.ca']
  .filter((d): d is string => !!d).map(d => resolve(import.meta.dirname, d)).find(d => existsSync(join(d, 'index.json')));
/** Runs the tool; gives true for exit 0. Why: execFileSync throws on another exit code. */
const run = (...args: string[]) => {
  try { execFileSync('node', [tool, '--placements', dir!, ...args], { stdio: 'pipe' }); return true; } catch { return false; }
};

describe.skipIf(!dir)('data/venues.json against the placements', () => {
  it('is up to date (tools/venues.mjs --check)', () => {
    expect(run('--check')).toBe(true);
  });

  it('puts a new placement at the end, and --check sees it first', () => {
    const t = mkdtempSync(join(tmpdir(), 'venues-'));
    cpSync(join(dir!, 'placements'), join(t, 'placements'), { recursive: true });
    const index = JSON.parse(readFileSync(join(dir!, 'index.json'), 'utf8'));
    const first = index.sports.order[0];
    index.sports.order.unshift('zznew');
    const p = JSON.parse(readFileSync(join(t, 'placements', `sports.${first}.json`), 'utf8'));
    writeFileSync(join(t, 'placements', 'sports.zznew.json'), JSON.stringify({ ...p, name: 'NEW PLACE' }));
    writeFileSync(join(t, 'index.json'), JSON.stringify(index));
    const out = join(t, 'venues.json');
    writeFileSync(out, readFileSync(data, 'utf8'));
    const tmp = (...a: string[]) => {
      try { execFileSync('node', [tool, '--placements', t, '--out', out, ...a], { stdio: 'pipe' }); return true; } catch { return false; }
    };
    expect(tmp('--check')).toBe(false);
    expect(tmp()).toBe(true);
    const before = JSON.parse(readFileSync(data, 'utf8')) as { key: string }[];
    const after = JSON.parse(readFileSync(out, 'utf8')) as { key: string; name: string }[];
    expect(after.slice(0, before.length).map(v => v.key)).toEqual(before.map(v => v.key));
    expect(after.at(-1)).toMatchObject({ key: 'zznew', name: 'NEW PLACE' });
    expect(tmp('--check')).toBe(true);
  });
});
