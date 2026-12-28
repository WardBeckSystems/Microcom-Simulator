# Test: MicroCOM Simulator

## Automated test

Run these commands.

In this repository:

```sh
npm ci
npm test            # vitest
npm run typecheck   # tsc --noEmit
```

In the Ward-Beck Audio Tap ([Ward-Beck-Audio-Tap](https://github.com/WardBeckSystems/Ward-Beck-Audio-Tap)), which
builds `rust/` as the crate `wbs-microcom`:

```sh
cargo test -p wbs-microcom
cargo clippy -p wbs-microcom
```

The repository has no `test/module-test.json`.

| Check | What it checks |
|---|---|
| `test/local-parity.test.ts` | The browser engine (`src/local`) gives the same replies and broadcasts as the Python engine. Live when the Python engine is there; else against the recorded trace (`test/fixtures/local-parity.trace.json`). |
| `test/local-engine.test.ts` | The frame-link byte protocol, the mixer, 'recently said' and proximity of the browser engine. |
| `test/local-transport.test.ts` | The transport between the page and the engine (`socket.ts`, `serve.ts`), with the in-page engine. |
| `test/local-venues.test.ts` | The venues' matrix: 150 productions, production n is venue n, SUB MIC and AUX, the save keyed by venue. |
| `test/local-stable.test.ts` | The state keyed by venue: a new venue at the front keeps each saved change on its venue. |
| `test/venues-fresh.test.ts` | `data/venues.json` is in step with Placements.WBSps.ca (`tools/venues.mjs --check`), and a new placement goes at the end. Skipped without the placements (`PLACEMENTS=<dir>`). |
| `test/emu-diff.test.ts` | The TypeScript 8086 against the Unicorn reference, on MCOM.EXE. Skipped without MCOM.EXE. |
| `test/m2026/*.test.ts` | The MicroCOM 2026 face layout, map mathematics, blip detection, history and labels. |
| `test/matrix/*.test.ts` | The pure parts of the matrix page: the mix, the grid mathematics, the panel layout and URLs, the store, the turret. |
| `test/mc3/*.test.ts` | The MicroCOM III screens through the app, the array editors, and the core. |
| `test/strip/*.test.ts` | The decisions and the messages of the key strip. |
| `cargo test -p wbs-microcom` | The Rust unit tests (connections, queues, venues, MASTER CONTROL, save and load, an older whole microcom.json set aside, BASE against the form of the venues' programming and against src/local/host.ts, patch, keys by venue, ordered map, value rules), `rust/tests/wbs_round_trip.rs` (the .WBS export, import and restart of the presets) and `rust/tests/parity.rs`: the Tap engine gives the same replies as the recorded trace of the browser engine (`rust/tests/fixtures/`). |

The skipped tests need MCOM.EXE or the original MCOMFILE.* files.

## Test by hand

1. Run `npm run dev`. Open `matrix.html`. Make sure that the connection pill shows `live`, and that the title shows
   the profile (ports and productions).
2. Click a station in the grid. Make sure that the key panel shows its keys. Click a key: make sure that its lamp
   comes on and that the grid shows the new routes.
3. Open `panel.html` for the same station in a second tab. Press a key there. Make sure that the first tab shows the
   same lamp (one engine for all tabs).
4. Open `mc3.html`. Make sure that MICROCOM III starts and that its status panel names the matrix engine.
5. In the Tap: `curl -s localhost:8467/api/microcom`. Make sure that `ok` is true and that `productions` is 150.
6. In the XTM, open the INTERCOM tab. Make sure that MICROCOM III shows its screen and that its status panel says
   which engine runs.

Last test by hand: no record in this repository.

## Test this repository alone

A clone of this repository is enough: the shared crates come from git. On Linux, first install `libasound2-dev libudev-dev pkg-config`.

```sh
cargo test --locked --manifest-path rust/Cargo.toml
```
