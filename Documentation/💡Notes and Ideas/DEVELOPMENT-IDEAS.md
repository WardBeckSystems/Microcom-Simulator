# Development ideas visible in the code

This page records ideas that the code and history show. It is not a plan.

| Idea | Where | Reason |
|---|---|---|
| One matrix engine, three languages | `src/local/`, `rust/`, the archive's Python | Browser, broadcast console (Audio Tap) and workstation. |
| Venues as productions | `src/local/venues.ts`, `tools/venues.mjs` | 150 places from Placements, each with its own programming (Microcom-Simulator#2). |
| Send changes, not snapshots | `cfgdelta`, `getmeta` | Microcom-Simulator#1: 1719 kB fell to 4 kB per edit. |
| Intercom audio in MXL flows on a TAI clock | `rust/src/mix.rs`, `chunks.rs` (Ward-Beck-Audio-Tap#17) | DSP chunks only for visited venues. |
| Keys in a taskbar | `src/strip/` | The APK.audio OS footer frames it. |
| Patch over demo programming | `rust/src/difference.rs` | Only the operator's changes are saved. |

The commit log names issues in other repositories (XTM #168, COMS.WBSps.ca#1, Ward-Beck-Audio-Tap#34): the simulator is one part of a larger family.
