# Contracts

## URL parameters

| Parameter | Pages | Meaning | Kept by |
|---|---|---|---|
| `?ws=URL` | all | use a real engine at URL | `src/local/mode.ts`, `src/mc3/web.ts:25` |
| `?engine=local` / `remote` | all | force the engine place | `src/local/mode.ts` |
| `?p=PROD01/PNL01` or `#PROD01/PNL01` | panel, strip | choose a station | `src/panel/route.ts`, `src/strip/main.ts:211` |
| `?keys=N` | strip | 1 to 64 keys | `src/strip/main.ts:32` |

Without a parameter the engine is local on `*.github.io` and `file:`. Elsewhere the page probes `GET /api/state` (2.5 s): JSON or 403 means a remote engine (`src/local/mode.ts`).

## Engine message set (`src/matrix/types.ts`)

`PROTOCOL = 2` (`:15`): a configuration change sends `cfgdelta` messages, not a whole snapshot. A page can ask for people with `{t:'getmeta', facility}`. Binary audio frames are 16 kHz mono int16. The local engine and the Rust engine use the same set.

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

An idle connection is dropped after 150 s (`rust/src/host.rs:31`); a later request gives 404. State file `microcom.json` holds only a patch keyed by venue (`rust/src/stable.rs`, `difference.rs`).

## Command line

`npm test`, `npm run typecheck`, `npm run build`, `npm run build:static`, `npm run dev`, `npm run mc3 [-- --url ws://... --prod N]`; `tools/venues.mjs [--check] [--placements DIR]` writes `data/venues.json`.

## CI (`.github/workflows/pages.yml`)

On push to `main`: `npm ci`, the venues check against Placements.WBSps.ca, `npm test`, `npm run build:static`, deploy to GitHub Pages.
