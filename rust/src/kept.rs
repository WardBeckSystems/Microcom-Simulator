// Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca).
//! The active venues kept in the STATEBASE: the venues that hold a DSP (Digital Signal Processing) chunk are saved under `microcom.venues`, and
//! a Tap that starts asks for the same chunks again.
//!
//! - Save: the ticker gives the list when it changed; it goes to POST /api/statebase {"microcom.venues": [f, …]}
//!   (0-based productions). Statebase keeps it in statebase.json, so a .WBS console file carries it too.
//! - Restore: at the start, a thread asks GET /api/statebase until the STATEBASE answers (it can be in another rack's
//!   process, which starts at the same time; at most `WAIT`). Each saved venue is visited: it claims its chunk. Saves
//!   wait until then, so the empty list of a fresh start does not overwrite the saved one.
//! - A restored venue with no key for 5 minutes gives its chunk back, as any venue (chunks.rs).
//!
//! Why (Tap #17, docs/ELASTIC-DSP.md §3.4): "Statebase/.WBS keep which venues were active, so a reload asks for the
//! same chunks". The STATEBASE is another module repository, so this crate talks to it over its API (Application Programming Interface) (no import). Why a
//! separate file: keeping the venues is one job, apart from the chunks and the engine.

use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

/// The STATEBASE key of the active venues. Why: one name for the save, the restore and the .WBS.
pub const KEY: &str = "microcom.venues";
/// The longest wait for the STATEBASE at the start. Why: the racks start together; after this the Tap goes on without.
pub const WAIT: Duration = Duration::from_secs(60);

/// True once the restore is done (or given up). Why: no save before, see the file comment.
static RESTORED: AtomicBool = AtomicBool::new(false);

/// Gives the saved venues from a GET /api/statebase answer ({rev, values}): the numbers below `production_count`, in order, once.
/// Why: a .WBS from a Tap with more productions, or a hand-edited file, must not claim a venue that is not there.
pub fn venues_of(statebase: &Value, production_count: usize) -> Vec<usize> {
    let mut venues: Vec<usize> = statebase["values"][KEY]
        .as_array()
        .map(|array| array.iter().filter_map(Value::as_u64).map(|venue| venue as usize).filter(|venue| *venue < production_count).collect())
        .unwrap_or_default();
    venues.sort_unstable();
    venues.dedup();
    venues
}

/// Gives the body of the save. Why: one form for the save and the tests.
pub fn body(venues: &[usize]) -> Value {
    json!({ KEY: venues })
}

/// Saves the active venues in the STATEBASE. Gives true when it was saved, false before the restore or when the
/// STATEBASE did not answer (the ticker tries again at its next change).
/// Why: the ticker calls it outside the engine lock.
pub fn save(venues: &[usize]) -> bool {
    if !RESTORED.load(Ordering::Acquire) {
        return false;
    }
    matches!(wbs_plugin::route_post("/api/statebase", &body(venues).to_string()), Some(Ok(_)))
}

/// Starts the restore thread: it asks the STATEBASE for the saved venues and visits each one.
/// Why: `start` (lib.rs) calls it once; the engine is loaded first.
pub fn restore_later() {
    let spawned = std::thread::Builder::new().name("microcom-venues".into()).spawn(|| {
        let started = Instant::now();
        while started.elapsed() < WAIT {
            if let Some(Ok(wbs_plugin::reply::Reply::Json(_, body))) = wbs_plugin::route_get("/api/statebase", "") {
                let value: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
                let mut host = crate::host();
                let list = venues_of(&value, host.engine.profile.facilities);
                for venue in &list {
                    host.engine.visit(*venue);
                }
                drop(host);
                if !list.is_empty() {
                    wbs_log::information("microcom", &format!("intercom DSP asked again for {} venue(s) kept in the STATEBASE", list.len()));
                }
                RESTORED.store(true, Ordering::Release);
                return;
            }
            std::thread::sleep(Duration::from_secs(2));
        }
        wbs_log::warn("microcom", "no STATEBASE answered: the active venues are not kept this run");
        RESTORED.store(true, Ordering::Release);
    });
    if spawned.is_err() {
        RESTORED.store(true, Ordering::Release);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_saved_venues_come_back_in_range_and_once() {
        let saved = json!({"rev": 3, "values": {"microcom.venues": [4, 0, 4, 200, "x"], "other": 1}});
        assert_eq!(venues_of(&saved, 150), vec![0, 4]);
        assert!(venues_of(&json!({"rev": 0, "values": {}}), 150).is_empty());
        assert_eq!(body(&[0, 4]), json!({"microcom.venues": [0, 4]}));
    }

    #[test]
    fn no_save_before_the_restore() {
        assert!(!save(&[1]), "a fresh start must not overwrite the saved list");
    }
}
