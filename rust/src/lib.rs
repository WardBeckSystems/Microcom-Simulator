// Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca).
//! MICROCOM: the MicroCOM intercom matrix engine in the Tap.
//!
//! - It is the same engine that the MicroCOM simulator runs in the browser.
//! - It has 9600 ports in 150 productions of 64 ports. Each production is a venue.
//! - It holds panels, IFB/Mic, remotes and utility ports; keys, groups, call and camera arrays, ISOs, conferences,
//!   EPC (Electronic Pegboard) events, extended cross-production keys, relays, talent microphones, people and places.
//!
//! The MicroCOM III screen of the XTM (Ward-Beck XTM console) sends the simulator's WebSocket messages to it, carried over HTTP (HyperText Transfer Protocol):
//!
//! POST /api/microcom/open  {}                     {"id": n, "msgs": [hello, snapshot]}
//! POST /api/microcom/send  {"id": n, "data": message} {"msgs": [direct reply?, ...queued broadcasts]}
//! GET  /api/microcom/poll?id=n                    {"msgs": [...queued broadcasts]}
//! POST /api/microcom/close {"id": n}              {"ok": true}
//! GET  /api/microcom                              {"ok", "ports", "productions", "slice", "clients", "routes", "active", "proto", "dsp"}
//!
//! - The engine drops a connection that gets no poll and no send for 150 seconds. After that, the API (Application Programming Interface) gives 404: open a
//!   new connection.
//! - The intercom audio is in the Tap's mix engine (Tap #17): a visited venue claims a DSP (Digital Signal Processing) chunk (`chunks.rs`), its
//!   crosspoints are a mix table (`mix.rs`), and one thread carries the table in MXL (Media eXchange Layer) flows on the TAI (International Atomic Time) clock
//!   (see audio.rs: wbs-microcom-<global_port_id> out, wbs-microcom-rx-<global_port_id> in, `SUB MIC` / `AUX` on the Bit Spitter's SWEEP DN). The
//!   active venues are kept in the STATEBASE (see kept.rs). The message `audio {on, gid}` joins a panel and names its flows.
//! - The Tap engine does not do these items. It answers {"t": "error", "message": "not in the Tap engine"}:
//!   proximity, said-history and clips, the serial FacilityLink (MCOM.EXE), MCOM (MicroCOM) setup import, panel links.
//! - The engine keeps its state in microcom.json beside the log. The file holds only the changes from the venues'
//!   programming. The engine builds the venues' programming again at each start.
//!
//! Why (user, 2026-12-12): "all the panels for all the events and the turrets always defined in the space … call it a
//! nice 150 places". The INTERCOM tab of the XTM needs a matrix engine that runs with no browser open.

pub mod audio;
pub mod chunks;
pub mod configuration;
pub mod demo;
pub mod difference;
pub mod engine;
pub mod host;
pub mod javascript;
pub mod kept;
pub mod mix;
pub mod ordered_map;
pub mod people;
pub mod plugin;
pub mod profile;
pub mod routing;
pub mod stable;
pub mod venues;
pub mod views;

pub use plugin::plug;

use host::Host;
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::Duration;

/// The tick of the engine. Why: the engine collects state broadcasts and sends them once each tick, as the browser engine does.
pub const TICK: Duration = Duration::from_millis(150);

/// Gives the path of the state file, `microcom.json` beside the log.
///
/// Why: `host()` loads the state from this file and the host saves the changes to it.
pub fn store_path() -> PathBuf {
    wbs_log::log_path().with_file_name("microcom.json")
}

/// The one engine of this Tap. It is empty until the first call to `host()`.
static HOST: OnceLock<Mutex<Host>> = OnceLock::new();

/// Gives the engine as a device for GET /api/plugins.
///
/// Why: the plugin list shows each device. This call does not load the engine: before the engine starts, the list
/// shows it as idle.
pub fn devices() -> Vec<wbs_plugin::Device> {
    match HOST.get() {
        Some(host) => vec![host.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).device()],
        None => vec![host::idle_device()],
    }
}

/// Gives the one engine of this Tap. The first call loads the engine, or programs it with the demo.
///
/// Why: the API handlers in `plugin.rs` and the ticker all use the same engine.
pub fn host() -> MutexGuard<'static, Host> {
    HOST.get_or_init(|| Mutex::new(Host::new(Some(store_path())))).lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Starts the engine, the restore of the kept venues, and the ticker thread.
///
/// Each tick, under the engine lock, the ticker takes the save that is due, what the intercom mix must carry (when the
/// mix table changed, or each `audio::RETRY` while it has outputs) and the active venues (when they changed). After the
/// lock it writes the file, builds the flows (`audio::publish`) and saves the venues (`kept::save`).
///
/// Why: the engine must send broadcasts each `TICK` when no client sends. The disk, the flows and the STATEBASE must
/// not hold the engine lock (Microcom-Simulator#1, Tap #17). The host calls this through `Plugin::start`.
pub fn start() {
    drop(host());
    kept::restore_later();
    std::thread::Builder::new()
        .name("microcom".into())
        .spawn(|| {
            let mut last_mix: Option<mix::MixTable> = None;
            let mut built = std::time::Instant::now();
            let mut last_venues: Option<Vec<usize>> = None;
            loop {
                std::thread::sleep(TICK);
                let (job, want, venues) = {
                    let mut host = host();
                    let job = host.tick_job();
                    let changed = last_mix.as_ref() != Some(&host.engine.mix);
                    let retry = !host.engine.mix.destinations.is_empty() && built.elapsed() >= audio::RETRY;
                    let want = (changed || retry).then(|| {
                        last_mix = Some(host.engine.mix.clone());
                        built = std::time::Instant::now();
                        host.audio_want()
                    });
                    let venues = host.engine.chunks.in_use();
                    let venues = (last_venues.as_ref() != Some(&venues)).then_some(venues);
                    (job, want, venues)
                };
                if let Some(job) = job {
                    job.write();
                }
                if let Some(wanted) = want {
                    audio::publish(&wanted);
                }
                if let Some(venues) = venues {
                    if kept::save(&venues) {
                        last_venues = Some(venues);
                    }
                }
            }
        })
        .ok();
}
