# Contracts

## URL parameters

| Parameter | Pages | Meaning | Kept by |
|---|---|---|---|
| `?ws=URL` | all | use a real engine at URL | `src/local/mode.ts`, `src/mc3/web.ts:25` |
| `?engine=local` / `remote` | all | force the engine place | `src/local/mode.ts` |
| `?p=PROD01/PNL01` or `#PROD01/PNL01` | panel, strip | choose a station | `src/panel/route.ts`, `src/strip/main.ts:211` |
| `?keys=N` | strip | 1 to 64 keys | `src/strip/main.ts:32` |
| `?k=TOKEN` | panel, matrix, m2026 | panel-link token, sent on to the engine and to clip addresses | `src/matrix/ws.ts:21`, `src/local/socket.ts:79` |
| `?prod=N` | MicroCOM III | production, else the last one stored | `src/mc3/web.ts:23` |
| `?com1=prodNN`, `none`, `sim[:offline,busy,nak=N]` | emulator | what the emulated COM1 connects to | `src/emu/main.ts:63-70`, `src/emu/sim.ts:52-55` |

Without a parameter the engine is local on `*.github.io` and `file:`. Elsewhere the page probes `GET /api/state` (2.5 s): JSON or 403 means a remote engine (`src/local/mode.ts`).

## Engine message set (`src/matrix/types.ts`)

`PROTOCOL = 2` (`:15`): a configuration change sends `cfgdelta` messages, not a whole snapshot. A page can ask for people with `{t:'getmeta', facility}`. Binary audio frames are 16 kHz mono int16. The local engine and the Rust engine use the same set, but the Rust (Tap) engine refuses `history, heard, near, panellink, fault, import` with `{t:'error', message:'not in the Tap engine'}` (`rust/src/host.rs:39`, `:330-332`).

Server messages (`src/matrix/types.ts:175-192`): `snapshot, cfgdelta, routes, levels, event, links, station, error, hello, panellink, audio, meta, facmeta, history, said, blip, near`. Client messages (`:195-210`): `key{gid,slot,action}, xt{facility,n,on}, clear, station{gid}, extkeys{gid,keys}, panelmodel{gid,model}, panellink{gid}, audio{on,gid?}, talent{gid,mic?,cough?}, fault{facility,faults}, meta{gid,meta}, facmeta{facility,meta}, history{gid}, heard{gid,blip,emitter,snr}, near`, and `getmeta` (`src/local/host.ts:252`). Tuples: route `[src, dst, kind, gain, via]`, port `[gid, kind, label, mnemonic, overlay, termType, hasKeys]` (`types.ts:26-35`).

## Page to local engine (SharedWorker port)

To the engine: `{k:'open', id, token, page}`, `msg{id,data}`, `close{id}`, `clip{id,token,clip}`, `link{id,facility}`, `ltx{id,bytes}`, `lclose{id}`, `ping` (every 3 s), `bye`. From the engine: `open`, `msg`, `closed{id,reason?}`, `clip{id,wav}`, `lrx{id,bytes}` (`src/local/wire.ts:8-25`, `socket.ts:40-41`). A page silent for 150 s is dropped (`src/local/serve.ts:13`, `:54`). IndexedDB keys: `secret` and `state` (`serve.ts:17-27`). Without `SharedWorker` the engine runs in the page (`socket.ts:19-34`).

## Panel routes (`src/panel/route.ts`)

`/panels`, `/panel/<global port id>`, `/panel/F01/PNL01`, `/panel/F01/DIR` (label or mnemonic; case and blanks ignored).

## Frame messages of the key strip (`src/strip/wire.ts`)

- `STRIP_WIRE = 1`.
- Strip to parent: `{source:'microcom-strip', v, width, station, calling, open?:'panel', p?}`.
- Parent to strip: `{source:'apkos-footer', v?, room}`; a message of a newer version is ignored.
- The target origin comes from `ancestorOrigins`, else the referrer, else `*` (`parentOrigin`).

## Browser storage

| Key | Content | Kept by |
|---|---|---|
| IndexedDB `mcom-engine` / `kv` | engine state, panel-link secret | `src/local/store.ts:11` |
| IndexedDB `mcom-emu` / `drive` | drive C: of the emulator | `src/emu/store.ts:16` |
| `microcom.strip.station` | last station of the strip | `src/strip/model.ts:14` |
| `mcom-matrix-ui` | facility filter and selection | `src/matrix/main.ts:28` |
| `mc3.prod` | last production in MicroCOM III | `src/mc3/web.ts:21` |
| `m26-seen-<gid>` | the last 400 seen said items of a 2026 panel | `src/m2026/screen.ts` |

SharedWorker name: `mcom-engine` (`src/local/socket.ts:28`).

## Profile (`src/local/profile.ts`)

Keys `name, facilityPrefix, ports, slice, sections, mcomSize, tcpBase, httpPort, venues`. Default: 150 productions of 64 ports (9600). `CLASSIC_PROFILE`: 2048 ports.

## HTTP API of the Tap engine (`rust/`, `rust/src/plugin.rs`)

| Request | Body or query | Reply |
|---|---|---|
| `GET /api/microcom` | — | status |
| `POST /api/microcom/open` | `{}` | `{id, msgs}` |
| `POST /api/microcom/send` | `{id, data}` | `{msgs}` |
| `GET /api/microcom/poll?id=n` | — | `{msgs}` |
| `POST /api/microcom/close` | `{id}` | `{ok:true}` |

`GET /api/microcom` gives `{ok, ports, productions, slice, clients, routes, active, proto, dsp}` (`rust/src/lib.rs:15`). Errors: 400 (bad body or no id), 404 (unknown connection) (`rust/src/plugin.rs:44-84`). Each connection queues at most 500 messages (`host.rs:34`). An idle connection is dropped after 150 s (`rust/src/host.rs:31`); a later request gives 404. State file `microcom.json` holds `{base: "venues-1", layout: "venue", patch}`: only the changes from the built programming, written through `microcom.json.tmp` (`rust/src/host.rs:160-170`, `:282`; `stable.rs`, `difference.rs`). A file without that `base` is set aside as `microcom.classic.json` (`host.rs:228-232`). Audio flows are `wbs-microcom-<port>` out and `wbs-microcom-rx-<port>` in (`rust/src/lib.rs`). The Tap registers plugin `microcom`, app model `M7003`, domain Intercom (`rust/src/plugin.rs:91-99`).

## Calls to other parts

| Request | Use | Kept by |
|---|---|---|
| `GET /api/clip/<id>.wav[?k=]` | a recorded talk segment from the Python server; the local engine gives a `blob:` address | `src/local/mode.ts:98` |
| `GET`, `POST /api/statebase` `{"microcom.venues": […]}` | the Tap engine keeps and restores the active venues, through the plugin registry | `rust/src/kept.rs:44-58` |
| `GET /api/bitspitters` | the Tap engine finds the flow that plays SWEEP DN | `rust/src/audio.rs:301-306` |

## Command line

`npm test`, `npm run typecheck`, `npm run build`, `npm run build:static`, `npm run dev`, `npm run mc3 [-- --url ws://... --prod N]`; `tools/venues.mjs [--check] [--dry-run] [--placements DIR]` writes `data/venues.json`.

`bin/mc3.mjs [--url ws://…] [--prod N] [--print-dir DIR]`: `--url` defaults to `MC3_URL`, else `ws://127.0.0.1:8048/ws`; `--prod` defaults to `MC3_PROD`, else 1 (`bin/mc3.mjs:32-34`).

Test variables: `PLACEMENTS`, `PARITY_RECORD`, `EMU_TRACE_N`, `EMU_DUMP`, `MCOM_ORIGINAL`, `MCOM_PYTHON`, `MICROCOM_TRACE_OUT`.

## CI (`.github/workflows/pages.yml`)

On push to `main`: `npm ci`, the venues check against Placements.WBSps.ca, `npm test`, `npm run build:static`, deploy to GitHub Pages.

## Audit coverage

Read line by line: `src/local/socket.ts`, `wire.ts`, `serve.ts`, `rust/src/plugin.rs`, `kept.rs`, `rust/Cargo.toml`, `.github/workflows/pages.yml`, `src/strip/wire.ts` (in the sibling copy, checked equal in shape), this page. Read in part: `src/matrix/types.ts` (declarations, not comments), `rust/src/host.rs` (lines 25 to 290), `rust/src/lib.rs` (head). Searched only: the rest of `src/` (`emu/`, `local/`, `matrix/`, `m2026/`, `mc3/`, `panel/`, `strip/`), the rest of `rust/src/`, `test/`. Sample only: `data/venues.json`. NOT read: `tools/venues.mjs`, `bin/mc3.mjs` (searched), HTML pages, CSS, `vite.config.ts`, `package.json`, `MATRIX.md`, `MC3.md`, `TEST.md`, `README.md`, `vendor/`. No test was run.
