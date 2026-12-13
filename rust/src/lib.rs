// Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca).
//! MICROCOM: the MicroCOM intercom matrix engine in the Tap.
//!
//! - It is the same engine that the MicroCOM simulator runs in the browser.
//! - It has 9600 ports in 150 productions of 64 ports. Each production is a venue.
//! - It holds panels, IFB/Mic, remotes and utility ports; keys, groups, call and camera arrays, ISOs, conferences,
//!   EPC pegboard events, extended cross-production keys, relays, talent mics, people and places.
//!
//! The XTM's MicroCOM III screen sends the simulator's WebSocket messages to it, carried over HTTP:
//!
//! POST /api/microcom/open  {}                     {"id": n, "msgs": [hello, snapshot]}
//! POST /api/microcom/send  {"id": n, "data": msg} {"msgs": [direct reply?, ...queued broadcasts]}
//! GET  /api/microcom/poll?id=n                    {"msgs": [...queued broadcasts]}
//! POST /api/microcom/close {"id": n}              {"ok": true}
//! GET  /api/microcom                              {"ok", "ports", "productions", "slice", "clients", "routes", "active", "proto", "dsp"}
//!
//! - The engine drops a connection that gets no poll and no send for 150 s. After that, the API gives 404: open a
//!   new connection.
//! - The Tap engine does not do these items. It answers {"t": "error", "message": "not in the Tap engine"}: intercom
//!   audio (the mix table of the visited venues is made, `mix.rs` + `chunks.rs`, but no flow carries it yet: Tap #17),
//!   proximity, said-history and clips, the serial FacilityLink (MCOM.EXE), MCOM setup import, panel links.
//! - The engine keeps its state in microcom.json beside the log. The file holds only the changes from the venues'
//!   programming. The engine builds the venues' programming again at each start.
//!
//! Why (user, 2026-12-12): "all the panels for all the events and the turrets always defined in the space … call it a
//! nice 150 places". The INTERCOM tab of the XTM needs a matrix engine that runs with no browser open.

pub mod chunks;
pub mod config;
pub mod demo;
pub mod diff;
pub mod engine;
pub mod host;
pub mod js;
pub mod mix;
pub mod omap;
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
        Some(h) => vec![h.lock().unwrap_or_else(|e| e.into_inner()).device()],
        None => vec![host::idle_device()],
    }
}

/// Gives the one engine of this Tap. The first call loads the engine, or programs it with the demo.
///
/// Why: the API handlers in `plugin.rs` and the ticker all use the same engine.
pub fn host() -> MutexGuard<'static, Host> {
    HOST.get_or_init(|| Mutex::new(Host::new(Some(store_path())))).lock().unwrap_or_else(|e| e.into_inner())
}

/// Starts the engine and its ticker thread.
///
/// Why: the engine must send broadcasts each `TICK` when no client sends. The host calls this through `Plugin::start`.
pub fn start() {
    drop(host());
    std::thread::Builder::new()
        .name("microcom".into())
        .spawn(|| loop {
            std::thread::sleep(TICK);
            // The lock goes at the end of this statement; the file is written after it (Microcom-Simulator#1).
            let job = host().tick_job();
            if let Some(job) = job {
                job.write();
            }
        })
        .ok();
}
