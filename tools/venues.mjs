#!/usr/bin/env node
/*! Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca). */
/**
 * The venues the matrix's productions are (user, 2026-12-12: "all the panels for all the events and the turrets
 * always defined in the space … call it a nice 150 places", "all the panels should be named by venue").
 *
 * Reads  the placements (Placements.WBSps.ca: index.json's sports, places and venues order; placements/<rack>.<key>.json
 *        intercom: show, ports 1-32 [mnemonic, role], keys mnemonic → [mnemonic …]).
 * Writes data/venues.json: [{key, name, rack, ports: [[mn, role] × 32], keys: {mn: [mn …]}}], in that order: production
 *        n is venue n (the Rust engine include_str!s it, the browser engine imports it). Productions past the last
 *        venue are spares.
 * Rerun  after a placement is added, renamed or its intercom show changes; commit data/venues.json.
 * Usage  node tools/venues.mjs [--placements <dir>] [--dry-run]
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';

const here = import.meta.dirname;
const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };
const dir = resolve(arg('--placements') ?? join(here, '../../../../XTM.WBSps.ca/Placements.WBSps.ca'));
if (!existsSync(join(dir, 'index.json'))) { console.error(`no placements at ${dir} (--placements <dir>)`); process.exit(1); }
const index = JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8'));
const order = [
  ...index.sports.order.map((k) => ['sports', k]),
  ...index.places.order.map((k) => ['places', k]),
  ...index.venues.map((k) => ['venue', k]),
];
const venues = order.map(([rack, key]) => {
  const p = JSON.parse(readFileSync(join(dir, 'placements', `${rack}.${key}.json`), 'utf8'));
  const ic = p.intercom;
  const ports = Array.from({ length: 32 }, (_, i) => ic.ports[String(i + 1)] ?? [`P${String(i + 1).padStart(3, '0')}`, '']);
  return { key, name: p.name, rack, ports, keys: ic.keys ?? {} };
});
const text = JSON.stringify(venues) + '\n';
if (process.argv.includes('--dry-run')) console.log(`${venues.length} venues, ${text.length} bytes (not written)`);
else { writeFileSync(join(here, '../data/venues.json'), text); console.log(`data/venues.json: ${venues.length} venues, ${text.length} bytes`); }
