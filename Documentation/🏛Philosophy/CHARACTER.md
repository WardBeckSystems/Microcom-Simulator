# Character

A preservationist that explains itself. Almost every declaration has a comment with a **Why**.

## Voice

- `src/strip/wire.ts`: "Why: the strip posts to the parent's origin, not to '*'."
- `src/local/store.ts`: "In a private window or with blocked storage, the engine runs without storage."
- `src/local/engine.ts:16`: "Why: one delta is ~5 kilobytes, a snapshot of 150 productions 1.7 megabytes, but many deltas cost more than one snapshot"
- `rust/src/host.rs:30`: "The engine drops a connection that gets no poll and no send for this time. Why: closed browser tabs send no close."
- `src/local/profile.ts`: "The number of productions in the venues' matrix. Why: the user asked for 150 places."

## What it cares about

- **Spelled-out names.** The history is a long "Expanded variable sweep": `CF` became `CARRY_FLAG`, `idx` became words, and acronyms carry their meaning in brackets.
- **The same answer everywhere.** Browser, Python and Rust engines replay one recorded trace.
- **Speed measured in bytes.** Commit 95d4923 records "broadcast after one edit 1719 -> 4 kB".

## Odd choices

- `rust/src/ordered_map.rs` and `javascript.rs` copy JavaScript `Map` order and value rules into Rust, so that two engines give byte-equal replies.
- The strip is a full engine client that fits in a 30-pixel row.
- Keys of the saved state are venues, not production numbers, so a new venue does not move an old change (`rust/src/stable.rs`).

## Scars

- An edit made here directly can be erased by the archive's `--delete`; `publish-sim.sh` now refuses to publish in that case.
- A bulk link rewrite (commit b96db55) turned local script tags into absolute URLs. A build of those pages has no application code.
