#!/usr/bin/env node
/*! Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca). */
/**
 * The venues the matrix's productions are (user, 2026-12-12: "all the panels for all the events and the turrets
 * always defined in the space … call it a nice 150 places", "all the panels should be named by venue").
 *
 * Reads  the placements (Placements.WBSps.ca: index.json's sports, places and venues order; Places/<KEY>/<rack>.<key>.json
 *        intercom: show, ports 1-32 [mnemonic, role], keys mnemonic → [mnemonic …]).
 * Writes data/venues.json: [{key, name, rack, ports: [[mn, role] × 32], keys: {mn: [mn …]}}]. Production n is venue n
 *        (the Rust engine include_str!s it, the browser engine imports it). Productions past the last venue are spares.
 * Order  the venues already in data/venues.json keep their order; a new placement goes at the end; a removed one is
 *        left out. Why (Microcom-Simulator#2): a new placement must not move the production numbers of the others.
 *        The saved patch is keyed by venue (rust/src/stable.rs), so a removed venue moves no saved change.
 * Check  --check builds in memory and exits 1 when data/venues.json differs (stale). CI and test/venues-fresh.test.ts
 *        run it. Why: nothing else re-runs this tool when a placement changes.
 * Rerun  after a placement is added, renamed or its intercom show changes; commit data/venues.json.
 * Usage  node tools/venues.mjs [--placements <folder>] [--out <venues.json>] [--dry-run | --check]
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';

const here = import.meta.dirname;
const optionValue = (name) => { const position = process.argv.indexOf(name); return position > 0 ? process.argv[position + 1] : undefined; };
const placements = resolve(optionValue('--placements') ?? join(here, '../../../../XTM.WBSps.ca/Placements.WBSps.ca'));
if (!existsSync(join(placements, 'index.json'))) { console.error(`no placements at ${placements} (--placements <dir>)`); process.exit(1); }
const index = JSON.parse(readFileSync(join(placements, 'index.json'), 'utf8'));
const out = resolve(optionValue('--out') ?? join(here, '../data/venues.json'));
const fresh = [
  ...index.sports.order.map((key) => ['sports', key]),
  ...index.places.order.map((key) => ['places', key]),
  ...index.venues.map((key) => ['venue', key]),
];
/** The rack.key of a venue. Why: the same key can be in two racks. */
const id = ([rack, key]) => `${rack}.${key}`;
// The order: the venues of the current file first (those still placed), then the new placements in index order.
const placed = new Set(fresh.map(id));
const before = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')).map((venue) => [venue.rack, venue.key]) : [];
const kept = before.filter((venue) => placed.has(id(venue)));
const known = new Set(kept.map(id));
const order = [...kept, ...fresh.filter((venue) => !known.has(id(venue)))];
const venues = order.map(([rack, key]) => {
  const placement = JSON.parse(readFileSync(join(placements, 'Places', key.toUpperCase(), `${rack}.${key}.json`), 'utf8'));
  const intercom = placement.intercom;
  const ports = Array.from({ length: 32 }, (_, index) => intercom.ports[String(index + 1)] ?? [`P${String(index + 1).padStart(3, '0')}`, '']);
  return { key, name: placement.name, rack, ports, keys: intercom.keys ?? {} };
});
const text = JSON.stringify(venues) + '\n';
if (process.argv.includes('--check')) {
  const now = existsSync(out) ? readFileSync(out, 'utf8') : '';
  if (now === text) console.log(`${out} is up to date: ${venues.length} venues`);
  else {
    const gone = before.length - kept.length, added = order.length - kept.length;
    console.error(`${out} is stale against ${placements}: ${added} new, ${gone} removed, or changed names or intercom shows; run node tools/venues.mjs and commit it`);
    process.exit(1);
  }
} else if (process.argv.includes('--dry-run')) console.log(`${venues.length} venues, ${text.length} bytes (not written)`);
else { writeFileSync(out, text); console.log(`${out}: ${venues.length} venues, ${text.length} bytes`); }
