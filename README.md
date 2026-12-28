# MicroCOM Simulator

**Live: https://wardbecksystems.github.io/Microcom-Simulator/**

The Ward-Beck Systems MicroCOM II intercom matrix (1988–93), running in a web browser:

| Page | What |
|---|---|
| [Emulator](https://wardbecksystems.github.io/Microcom-Simulator/emu.html) | The original MicroCOM II Assignment Software (MCOM.EXE v3.20), unmodified, on an 8086 PC emulated in TypeScript (`src/emu/`). You supply MCOM.EXE; it is not hosted here. COM1 can go to a simple simulated frame or to the matrix simulator. |
| [Matrix simulator](https://wardbecksystems.github.io/Microcom-Simulator/matrix.html) | A matrix engine (150 venue productions × 64 ports; classic 32 × 64) with routing and live audio (`src/matrix/`), running in a SharedWorker so all your tabs share one matrix. |
| [Panels](https://wardbecksystems.github.io/Microcom-Simulator/panel.html) | M7880 key panels, talent turrets, and the MicroCOM 2026 station and producer panels (`src/panel/`, `src/m2026/`). Panels in different tabs hear each other. |
| [MicroCOM III](https://wardbecksystems.github.io/Microcom-Simulator/mc3.html) | The assignment software in the MicroCOM II look, for the large virtual matrix (`src/mc3/`). |
| `strip.html` | One station's keys in a single row, small enough for a taskbar (`src/strip/`). `strip.html?p=PROD01/PNL02&keys=12`; framed, it reports its width and station to its parent with `{ source: 'microcom-strip', v, … }` (typed in `src/strip/wire.ts`). The APK.audio OS footer frames it. Not linked from the landing page. |

`index.html` is the landing page of the static build.

**Docs:** [Manual](Documentation/%F0%9F%A7%A9Manual%20and%20Artifacts/MANUAL.md) · [Contracts](Documentation/%F0%9F%A4%9DStandards%20and%20Protocols/CONTRACTS.md) · [Character](Documentation/%F0%9F%8F%9BPhilosophy/CHARACTER.md) · [Development ideas](Documentation/%F0%9F%92%A1Notes%20and%20Ideas/DEVELOPMENT-IDEAS.md)

## Where the engine runs

Every page talks to a matrix engine over a WebSocket-shaped connection. `src/local/mode.ts` decides once per page load which engine:

- `?ws=URL` — a real engine at that URL; `?engine=local` / `?engine=remote` force one or the other.
- On `*.github.io` or `file:` — the **local engine**: `src/local/` runs the matrix in a SharedWorker (`worker.ts`, or in the page when SharedWorker is missing), with state in the browser's IndexedDB (`store.ts`).
- Anywhere else it probes `GET /api/state`: a JSON answer or a 403 means the Python engine (`mcommatrix`, in the private microcom archive; HTTP + WebSocket on 127.0.0.1:8048) is serving the page, and the page connects to its `/ws`. Otherwise it runs locally.

- In the [Ward-Beck Audio Tap](https://github.com/WardBeckSystems/Ward-Beck-Audio-Tap) (the XTM's INTERCOM tab) — the same engine ported to Rust, in this repo's `rust/` (crate `wbs-microcom`, `/api/microcom`: the WebSocket carried over HTTP, open / send / poll / close). The Tap mounts this repo as `modules/Microcom-Simulator/` and builds `rust/` in its workspace; `rust/tests/parity.rs` replays the local engine's trace (`rust/tests/fixtures/`) so the two stay one engine.

On the static site nothing leaves your browser: the emulator's drive C: and the matrix setup live in IndexedDB.

## Build and test

```bash
npm ci
npm test               # vitest: 135 pass, 6 skip — the skips need MCOM.EXE or the original MCOMFILE.*
npm run typecheck      # tsc --noEmit
npm run build:static   # -> dist-static/: relative assets, works under any sub-path, includes index.html
npm run build          # -> dist/: absolute assets, for the Python engine to serve
npm run dev            # vite dev server; /ws and /api are proxied to 127.0.0.1:8048
npm run mc3            # MicroCOM III in a terminal (node bin/mc3.mjs [--url ws://127.0.0.1:8048/ws] [--prod N])
```

`.github/workflows/pages.yml` runs `npm ci`, `npm test` and `npm run build:static`, and deploys `dist-static/` to GitHub Pages on every push to `main`.

APK.audio's TRUNK-CASTER pins this repo and builds it into its own tracked `intercom/` folder (`tools/build-intercom.sh` there), always with `?engine=local`.

## Where the other docs come from

`MATRIX.md`, `MC3.md`, `M2026.md` and `src/emu/README.md` explain how each part works. They, and everything here except `README.md` and `.github/`, are copied from `mcom-web/` of the private [microcom](https://github.com/WardBeckSystems/Microcom) archive by its `tools/publish-sim.sh`. The key strip (`strip.html`, `src/strip/`, `test/strip/`) was first committed here and has since been carried into the archive's `mcom-web/`; `publish-sim.sh` now refuses to run when this repo holds a file the archive lacks, so a change made here directly is named before `rsync --delete` could remove it. Their commands (`cd mcom-tui …`, `cd mcom-web …`) are written for that archive: `mcom-web/` is this repo, and `mcom-tui/` (the Python engine and the Unicorn reference emulator) is not published.

## Philosophy

- **Static first.** The whole intercom runs in the browser with no server (`src/local/`); the Python engine is an option the page detects, never a requirement (`src/local/mode.ts`).
- **One matrix per browser.** The engine lives in a SharedWorker, so every tab and every frame on the origin is on the same matrix (`src/local/socket.ts`, `worker.ts`).
- **The local engine answers like the real one.** `test/local-parity.test.ts` runs one script through both engines and compares every reply and broadcast: live when the Python engine is present, otherwise against its recorded trace (`test/fixtures/local-parity.trace.json`), so CI checks it too.
- **Bring your own original.** The emulator runs the visitor's own MCOM.EXE; nothing of Ward-Beck's program is in this repo, and `tools/publish-sim.sh` in the archive deletes MCOM.EXE, MCOM.HLP and MCOMFILE.* from anything it publishes.
- **The CPU is checked against a reference.** `test/emu-diff.test.ts` steps the TypeScript 8086 against Unicorn on MCOM.EXE (skipped without them).

## In the XTM

The XTM shows MICROCOM III on the INTERCOM tab ([COMS.WBSps.ca](https://github.com/WardBeckSystems/M451-COMS.WBSps.ca),
`web/mc3.ts`). COMS.WBSps.ca holds this repo as its submodule `Microcom-Simulator/`. The XTM imports `src/mc3`
and `src/local` from there. The matrix engine of the INTERCOM tab runs in the Tap (`rust/`). Without the Tap, the
engine of this simulator runs in the browser.

## API of the Tap engine (`rust/`, crate `wbs-microcom`)

The Tap carries the WebSocket messages of the simulator over HTTP:

| Request | Body / query | Reply |
|---|---|---|
| `POST /api/microcom/open` | `{}` | `{"id": n, "msgs": [hello, snapshot]}`; the snapshot has no people (`meta: {}`, `metaOnDemand: true`): send `{"t": "getmeta", "facility": f}` for one production's (697 kB, not 1719 kB) |
| `POST /api/microcom/send` | `{"id": n, "data": msg}` | `{"msgs": [direct reply?, ...queued broadcasts]}` |
| `GET /api/microcom/poll` | `?id=n` | `{"msgs": [...queued broadcasts]}` |
| `POST /api/microcom/close` | `{"id": n}` | `{"ok": true}` |
| `GET /api/microcom` | | `{"ok", "ports", "productions", "slice", "clients", "routes", "active", "proto", "dsp"}`; `dsp` = `{"venues", "prepared", "budget", "dests", "audio": {"outs", "sources"}}`: the venues that hold a DSP chunk and the flows that carry their mix |

- The engine drops a connection that gets no poll and no send for 150 s. After that, the API gives 404: open a new
  connection.
- Intercom audio is in the Tap's mix engine (Ward-Beck-Audio-Tap#17, `rust/src/audio.rs`). A venue that is visited
  (a key, MASTER CONTROL, a panel's `audio` join) claims a DSP chunk; one thread (`microcom-mix`) carries its
  crosspoints in MXL flows on the TAI clock. Each fed port writes `wbs-microcom-<gid>`; a port's mic is the flow
  `wbs-microcom-rx-<gid>` when one exists; SUB MIC and AUX read the Bit Spitter pair that plays SWEEP DN, and only when
  a route takes them (none by default). `audio` `{on, gid}` answers `{"t": "audio", "on", "gid", "rx", "tx"}` with the
  panel's flows. A Tap with no venue visited has no intercom thread and no flow.
- The venues that hold a chunk are kept in the STATEBASE under `microcom.venues` (`rust/src/kept.rs`), so a restart
  or a `.WBS` load asks for the same chunks.
- The Tap engine does not do proximity, said-history and clips, the serial FacilityLink (MCOM.EXE), MCOM setup import
  and panel links. It answers these requests with `{"t": "error", "message": "not in the Tap engine"}`.
- The engine keeps its state in `microcom.json` beside the Tap log. The file holds only the changes from the venues'
  programming (`{"base", "layout": "venue", "patch"}`, `rust/src/difference.rs`). The patch is keyed by venue
  (`"<rack>.<key>"`, a port `"<rack>.<key>/<port>"`, `rust/src/stable.rs`), so a new placement does not move a saved
  change to another venue. An older file keyed by production number is loaded, then saved again keyed by venue.
- `tools/venues.mjs` keeps the order of `data/venues.json` and puts a new placement at the end. CI runs
  `tools/venues.mjs --check` against Placements.WBSps.ca and fails when `data/venues.json` is stale.

## Files

Each file has one job. The module comment at the top of each file gives the details.

| File | Job |
|---|---|
| `rust/build.rs` | Writes the endpoint catalogue of the plugin |
| `rust/src/lib.rs` | The crate root: the one engine of the Tap, its ticker and its state file |
| `rust/src/plugin.rs` | The HTTP API (`/api/microcom`) |
| `rust/src/host.rs` | The front door: requests, panel views, storage, the operator connections and their queues |
| `rust/src/engine.rs` | The matrix state and each change of it |
| `rust/src/views.rs` | The views of the state: snapshot, station view, the JSON of each part |
| `rust/src/chunks.rs` | The DSP chunks: a visited venue asks for one, an idle venue gives it back, the pool grows by 1.5 (Tap #17) |
| `rust/src/mix.rs` | The intercom mix: crosspoint gains of the active venues, the mix of one block, SUB MIC/AUX fed by SWEEP DN (Tap #17) |
| `rust/src/routing.rs` | The crosspoint routing: routes and relays from the configuration and the live keys |
| `rust/src/configuration.rs` | The MicroCOM II configuration of one production and its JSON |
| `rust/src/profile.rs` | How the matrix is cut into productions; the port list |
| `rust/src/demo.rs` | The demo programming (classic, and the venues' matrix) |
| `rust/src/people.rs` | The MicroCOM 2026 people and places |
| `rust/src/venues.rs` | The venues from `data/venues.json` |
| `rust/src/difference.rs` | The patch of the operator's changes against the venues' programming |
| `rust/src/stable.rs` | The saved state keyed by venue, not by production number |
| `rust/src/javascript.rs` | The JavaScript and Python value rules of the replies |
| `rust/src/ordered_map.rs` | A map with the insertion order of a JavaScript Map |
| `rust/tests/parity.rs` | The parity test against the recorded trace of the browser engine |
| `rust/tests/wbs_round_trip.rs` | The whole-console .WBS test: microcom.json out through GET /api/settings and back in through POST /api/settings, then a restart; the presets come back |
| `src/local/worker.ts` | The SharedWorker entry: one engine for all the pages |
| `src/local/serve.ts` | Runs one host and serves the pages over MessagePorts |
| `src/local/socket.ts` | The page side: a WebSocket look-alike and the frame-link byte stream |
| `src/local/wire.ts` | The message types between the pages and the worker |
| `src/local/mode.ts` | Selects the engine (local or remote) and makes the page links |
| `src/local/host.ts` | The front door of the browser engine |
| `src/local/engine.ts` | The matrix state and each change of it |
| `src/local/routing.ts` | The crosspoint routing |
| `src/local/config.ts` | The configuration of one production and its decoders (serial blocks, MCOM files) |
| `src/local/profile.ts` | How the matrix is cut into productions |
| `src/local/demo.ts` | The demo programming |
| `src/local/people.ts` | The MicroCOM 2026 people and places |
| `src/local/venues.ts` | The venues from `data/venues.json` |
| `src/local/diff.ts` | The patch of the operator's changes |
| `src/local/stable.ts` | The saved state keyed by venue, not by production number |
| `src/local/access.ts` | The access rules and the panel tokens |
| `src/local/store.ts` | The storage of the engine in IndexedDB |
| `src/local/audio.ts` | The intercom audio mix through the crosspoints |
| `src/local/history.ts` | 'Recently said': the talk segments of the last 10 minutes |
| `src/local/proximity.ts` | The acoustic proximity rounds and scores |
| `src/local/link.ts` | The matrix side of the MCOM serial link |
| `src/local/frameLink.ts` | The frame-link API for the emulator |
| `src/emu/main.ts` | The entry of `emu.html` |
| `src/emu/pc.ts` | The whole emulated PC and one step of the host loop |
| `src/emu/machine.ts` | The real-mode machine: MZ loader, interrupts, ports, IRQs |
| `src/emu/cpu.ts` | The 8086/186/286 real-mode interpreter |
| `src/emu/bios.ts` | The BIOS services and the BIOS data area |
| `src/emu/dos.ts` | The INT 21h services that MCOM.EXE uses |
| `src/emu/drive.ts` | Drive C: in memory |
| `src/emu/store.ts` | Drive C: in IndexedDB |
| `src/emu/uart.ts` | The 8250/16450 UART and the serial traffic log |
| `src/emu/link.ts` | The COM1 back-ends |
| `src/emu/sim.ts` | The simulated MicroCOM II frame (serial side) |
| `src/emu/keys.ts` | The BIOS key codes and the browser key map |
| `src/emu/screen.ts` | The 80x25 colour text screen on a canvas |
| `src/m2026/view.ts` | The controller of the MicroCOM 2026 station and producer panels |
| `src/m2026/face.ts` | The MicroCOM 2026 faceplate |
| `src/m2026/screen.ts` | The 'recently said' screen |
| `src/m2026/history.ts` | The pure mathematics of the 'recently said' screen |
| `src/m2026/map.ts` | The map screen (here, there, everywhere) |
| `src/m2026/geo.ts` | The pure map mathematics |
| `src/m2026/world.ts` | The world outline (data) |
| `src/m2026/labels.ts` | The LED key legends |
| `src/m2026/proximity.ts` | The panel side of the acoustic proximity |
| `src/m2026/goertzel.ts` | The pure blip detection |
| `src/matrix/main.ts` | The entry of `matrix.html` |
| `src/matrix/grid.ts` | The canvas crosspoint view |
| `src/matrix/gridMath.ts` | The pure viewport mathematics of the grid |
| `src/matrix/keypanel.ts` | The emulated key panel of a station |
| `src/matrix/panelSvg.ts` | The SVG drawing of the 7800-series stations |
| `src/matrix/turret.ts` | The talent turret of an IFB/Mic position |
| `src/matrix/extkeys.ts` | The editor of the extended keys |
| `src/matrix/facility.ts` | The production panel: relays, triggers, IFB, EPC, serial link |
| `src/matrix/monitor.ts` | The monitor panel |
| `src/matrix/audio.ts` | The Web Audio graph of the monitor |
| `src/matrix/audioMix.ts` | The pure mix logic of the monitor |
| `src/matrix/log.ts` | The event log view |
| `src/matrix/ports.ts` | The ports list |
| `src/matrix/portPicker.ts` | The port search box |
| `src/matrix/store.ts` | The state store of a page |
| `src/matrix/ws.ts` | The WebSocket client of a page |
| `src/matrix/types.ts` | The wire types of the engine API |
| `src/matrix/dom.ts` | Small DOM helpers and name formats |
| `src/mc3/web.ts` | The entry of `mc3.html` |
| `src/mc3/canvas.ts` | The canvas renderer of the 80 × 25 cell buffer |
| `src/mc3/webkeys.ts` | The browser key map of MicroCOM III |
| `src/mc3/ansi.ts` | The ANSI terminal adapter (for `bin/mc3.mjs`) |
| `src/mc3/core/app.ts` | The MicroCOM III app: start, title screen, status panel, main menu |
| `src/mc3/core/engine.ts` | The client of the engine WebSocket |
| `src/mc3/core/model.ts` | The working data of MicroCOM III |
| `src/mc3/core/runtime.ts` | The "PC" of the app: screen, key queue, timers, speaker, printer |
| `src/mc3/core/screen.ts` | The 80 × 25 cell buffer |
| `src/mc3/core/tcxl.ts` | The TCXL 5.5 work-alike: windows, menus, forms, pick lists |
| `src/mc3/core/boxes.ts` | The box types and the joining of lines |
| `src/mc3/core/cp437.ts` | Code page 437 and the CGA palette |
| `src/mc3/core/ctx.ts` | The context of the screens and the status panel |
| `src/mc3/core/help.ts` | The help texts |
| `src/mc3/core/keys.ts` | The abstract key events |
| `src/mc3/core/printer.ts` | The printouts |
| `src/mc3/core/screens/*.ts` | One screen (or editor) of MicroCOM III in each file |
| `src/panel/main.ts` | The entry of `panel.html` |
| `src/panel/route.ts` | The panel URLs |
| `src/panel/voice.ts` | The real intercom audio of a panel |
| `src/strip/main.ts` | The entry of `strip.html` |
| `src/strip/model.ts` | The decisions of the key strip |
| `src/strip/wire.ts` | The messages between the strip and its frame |
| `tools/venues.mjs` | Makes `data/venues.json` from the placements (`--check`: exit 1 when it is stale) |
| `bin/mc3.mjs` | MicroCOM III in a Linux terminal |
| `test/` | The vitest tests (see [TEST.md](TEST.md)) |

## Copyright

MicroCOM II and its software are © 1991–93 Ward-Beck Systems Ltd., developed by Weitech Computer Solutions.
This repository contains no part of the original program. Part of the
[Ward-Beck Systems Preservation Society](https://wardbecksystems.github.io/WBSps.ca/) archive.

## 📚 Wiki

The depth is in [Documentation/README.md](Documentation/README.md): [principles](Documentation/%F0%9F%8F%9BPhilosophy/PRINCIPLES.md), [architecture](Documentation/%F0%9F%A7%A9Manual%20and%20Artifacts/ARCHITECTURE.md), [delivery](Documentation/%F0%9F%8C%8DPublishing/DELIVERY.md).

<!-- wiki:smoke -->
**Smoke test** — ✅ PASS 2/2 since 2026-11-12 00:40 EST — [results](Documentation/%F0%9F%A7%A9Manual%20and%20Artifacts/SMOKE.md)
<!-- /wiki:smoke -->

## Test this repository alone

A clone of this repository is enough: the shared crates come from git. On Linux, first install `libasound2-dev libudev-dev pkg-config`.

```sh
cargo test --locked --manifest-path rust/Cargo.toml
```
