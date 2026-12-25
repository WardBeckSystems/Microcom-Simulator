# Manual: MicroCOM Simulator

This manual uses Simplified Technical English.

## Purpose

The simulator runs the Ward-Beck MicroCOM II intercom in a web browser. It has a matrix, key panels, the MicroCOM III assignment program and an 8086 emulator for MCOM.EXE.

## Before you start

- Use a browser with SharedWorker and IndexedDB.
- Allow the microphone if you want to talk between panels.
- Get your own copy of MCOM.EXE to use the emulator. The simulator does not contain it.

CAUTION: On 2026-12-24 the HTML pages load their scripts from the published WBSps.ca site. A local build of this commit has no application code. See Limits.

## Install and start

1. Run `npm ci`.
2. Run `npm run dev` to start the development server.
3. Run `npm run build:static` to make the folder `dist-static/`.
4. Put `dist-static/` on any static web server.

## Operate the matrix

1. Open `matrix.html`.
2. Make sure that the top bar shows LIVE.
3. Click a port or a crosspoint.
4. Click a key in the key panel to latch it.
5. Hold a key for momentary talk.
6. Use "Clear all keys" to release all keys.

WARNING: "Clear all keys" releases the keys of all users on this matrix.

All tabs of one browser share one matrix. Open a second tab to talk between two panels.

## Operate a panel

1. Open `panel.html`.
2. Click a station.
3. Click a key, or press 1 to 9, 0, or A to D.
4. Allow the microphone to talk.

The link `panel.html?p=PROD01/PNL01` opens one station directly. The page `strip.html?p=PROD01/PNL02&keys=12` shows one row of keys.

## Operate the emulator

1. Open `emu.html`.
2. Drop MCOM.EXE, and MCOM.HLP and MCOMFILE files if you have them.
3. Select a COM1 connection.
4. Use the program as on a DOS computer.

The file stays in your browser.

## Screens

The pictures come from a local build of commit 983d026. For that build, the page script tags pointed at the local `src/` folder. The pictures use the demo programming.

![Landing page](../%F0%9F%93%B8Shots/home.png)

![Matrix of 150 venues and 9600 ports](../%F0%9F%93%B8Shots/matrix.png)

![List of panels](../%F0%9F%93%B8Shots/panels.png)

The next three pictures come from the older build that TRUNK-CASTER serves (commit 74fcd49).

![M7880 key panel](../%F0%9F%93%B8Shots/key-panel.png)

![MicroCOM III title screen](../%F0%9F%93%B8Shots/mc3.png)

![Emulator before MCOM.EXE is loaded](../%F0%9F%93%B8Shots/emu.png)

## Troubleshooting

| Problem | Cause | Action |
|---|---|---|
| A page stays at "Loading MicroCOM matrix" | The page script did not load. | Check the script address in the HTML file. |
| The top bar shows RECONNECTING | The engine worker is not ready, or the server is gone. | Wait, then reload the page. |
| The panels do not hear each other | The browser blocks the microphone, or the tabs use different origins. | Allow the microphone. Use one origin. |
| The settings are lost | The window is private, so there is no storage. | Use a normal window. |
| The page connects to a server | The server answers `/api/state`. | Add `?engine=local` to the address. |

## Limits

- In commit b96db55 the script tags of all pages changed to absolute `https://wardbecksystems.github.io/...ts` addresses. A Vite build then treats them as external files. The built pages contain no application script.
- The local engine does not use a serial line to a real matrix.
- The CPU and sample-import tests need files that are not public. Those tests do not run here.
- `?ws=URL` connects the page to any engine at that address. Use it only with an engine that you trust.
