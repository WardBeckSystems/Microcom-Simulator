// Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca).
//! The whole-console .WBS round trip of the MICROCOM presets (Ward-Beck-Audio-Tap#18).
//!
//! - Export: GET /api/settings reads microcom.json as JSON (apps/setup settings.rs), and the XTM writes it into the
//!   .WBS under `tap.files["microcom.json"]`.
//! - Import: POST /api/settings writes it back pretty-printed into the Tap's folder (restore), and the Tap restarts.
//! - This test does the same steps with files: a second folder is the fresh Tap, and `Host::new` is its restart.
//!
//! Why a separate file: an integration test uses only the public API of the crate, as the Tap does.

use serde_json::{json, Value};
use std::path::PathBuf;
use wbs_microcom::host::Host;

/// Gives an empty folder for one step of the test. Why: the export and the import need two Taps.
fn folder(name: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("wbs-microcom-wbs-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

#[test]
fn presets_come_back_after_export_import_restart() {
    let a = folder("export");
    let mut h = Host::new(Some(a.join("microcom.json")));
    let mc = wbs_microcom::venues::master_control().unwrap() as i64;
    let ifb = 4 * 64 + 25;
    for msg in [
        json!({"t": "mcrvenue", "facility": 4}),
        json!({"t": "extkeys", "gid": 4 * 64 + 2, "keys": [{"label": "DIR", "targets": [4 * 64 + 1], "talk": true}]}),
        json!({"t": "setcfg", "facility": 4, "changes": {"mnemonic": {"14": "XPT2"}}}),
        json!({"t": "meta", "gid": ifb, "meta": {"name": "Sam T"}}),
        json!({"t": "talent", "gid": ifb, "mic": false}),
    ] {
        assert!(h.request(&msg).is_none(), "{msg}");
    }
    h.save();
    // Export: the file as GET /api/settings gives it, through the .WBS text (JSON) of the XTM.
    let file: Value = serde_json::from_str(&std::fs::read_to_string(a.join("microcom.json")).unwrap()).unwrap();
    let wbs = json!({"tap": {"files": {"microcom.json": file}}}).to_string();
    // Import into a fresh Tap: POST /api/settings writes each file pretty-printed, then the Tap restarts.
    let b = folder("import");
    let back: Value = serde_json::from_str(&wbs).unwrap();
    let text = serde_json::to_string_pretty(&back["tap"]["files"]["microcom.json"]).unwrap();
    std::fs::write(b.join("microcom.json"), text).unwrap();
    let mut again = Host::new(Some(b.join("microcom.json")));
    assert_eq!(again.engine.state(), h.engine.state(), "the whole state comes back");
    assert_eq!(again.engine.fac_meta[&mc]["controls"], 4, "MASTER CONTROL's venue");
    assert_eq!(again.engine.ext_keys[&(4 * 64 + 2)][0].label, "DIR", "an edited key");
    assert_eq!(again.engine.facilities[4].mnemonic[&14].trim(), "XPT2", "a name");
    assert_eq!(again.engine.meta[&ifb]["name"], "Sam T", "a talent's name");
    assert!(!again.engine.talent_state(ifb).mic, "a talent's MIC");
    assert_eq!(again.saved(), h.saved());
    let _ = std::fs::remove_dir_all(&a);
    let _ = std::fs::remove_dir_all(&b);
}
