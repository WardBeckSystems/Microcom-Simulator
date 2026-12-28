// Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca).
//! The whole-console .WBS round trip of the MICROCOM presets (Ward-Beck-Audio-Tap#18).
//!
//! - Export: GET /api/settings reads microcom.json as JSON (JavaScript Object Notation) (apps/setup settings.rs), and the XTM (Ward-Beck XTM console) writes it into the
//!   .WBS under `tap.files["microcom.json"]`.
//! - Import: POST /api/settings writes it back pretty-printed into the Tap's folder (restore), and the Tap restarts.
//! - This test does the same steps with files: a second folder is the fresh Tap, and `Host::new` is its restart.
//!
//! Why a separate file: an integration test uses only the public API (Application Programming Interface) of the crate, as the Tap does.

use serde_json::{json, Value};
use std::path::PathBuf;
use wbs_microcom::host::Host;

/// Gives an empty folder for one step of the test. Why: the export and the import need two Taps.
fn folder(name: &str) -> PathBuf {
    let directory = std::env::temp_dir().join(format!("wbs-microcom-wbs-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&directory);
    std::fs::create_dir_all(&directory).unwrap();
    directory
}

#[test]
fn presets_come_back_after_export_import_restart() {
    let export_folder = folder("export");
    let mut host = Host::new(Some(export_folder.join("microcom.json")));
    let master = wbs_microcom::venues::master_control().unwrap() as i64;
    let ifb = 4 * 64 + 25;
    for message in [
        json!({"t": "mcrvenue", "facility": 4}),
        json!({"t": "extkeys", "gid": 4 * 64 + 2, "keys": [{"label": "DIR", "targets": [4 * 64 + 1], "talk": true}]}),
        json!({"t": "setcfg", "facility": 4, "changes": {"mnemonic": {"14": "XPT2"}}}),
        json!({"t": "meta", "gid": ifb, "meta": {"name": "Sam T"}}),
        json!({"t": "talent", "gid": ifb, "mic": false}),
    ] {
        assert!(host.request(&message).is_none(), "{message}");
    }
    host.save();
    // Export: the file as GET /api/settings gives it, through the .WBS text (JSON) of the XTM.
    let file: Value = serde_json::from_str(&std::fs::read_to_string(export_folder.join("microcom.json")).unwrap()).unwrap();
    let wbs = json!({"tap": {"files": {"microcom.json": file}}}).to_string();
    // Import into a fresh Tap: POST /api/settings writes each file pretty-printed, then the Tap restarts.
    let import_folder = folder("import");
    let back: Value = serde_json::from_str(&wbs).unwrap();
    let text = serde_json::to_string_pretty(&back["tap"]["files"]["microcom.json"]).unwrap();
    std::fs::write(import_folder.join("microcom.json"), text).unwrap();
    let mut again = Host::new(Some(import_folder.join("microcom.json")));
    assert_eq!(again.engine.state(), host.engine.state(), "the whole state comes back");
    assert_eq!(again.engine.settings.facility_metadata[&master]["controls"], 4, "MASTER CONTROL's venue");
    assert_eq!(again.engine.settings.extended_keys[&(4 * 64 + 2)][0].label, "DIR", "an edited key");
    assert_eq!(again.engine.facilities[4].mnemonic[&14].trim(), "XPT2", "a name");
    assert_eq!(again.engine.settings.meta[&ifb]["name"], "Sam T", "a talent's name");
    assert!(!again.engine.settings.talent_state(ifb).microphone, "a talent's MIC");
    assert_eq!(again.saved(), host.saved());
    let _ = std::fs::remove_dir_all(&export_folder);
    let _ = std::fs::remove_dir_all(&import_folder);
}
