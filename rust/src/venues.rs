// Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca).
//! The venues the productions are (user, 2026-12-12: "all the panels for all the events and the turrets always
//! defined in the space … call it a nice 150 places"): data/venues.json (tools/venues.mjs, from the placements), in
//! order, production n = venue n; past the last venue the productions are spare. Each venue's intercom show names its
//! 32 panels and talent (ports 1-32) and says who each panel's keys talk to.

use serde_json::Value;
use std::collections::BTreeMap;
use std::sync::OnceLock;

pub struct Venue {
    pub key: String,
    pub name: String,
    pub rack: String,
    /// ports 1-32: (mnemonic, role)
    pub ports: Vec<(String, String)>,
    /// a panel's mnemonic → the mnemonics its keys talk to, in order
    pub keys: BTreeMap<String, Vec<String>>,
}

/// SUB MIC and AUX: every venue's two default inputs (user: "each place has a sub mic and an aux", "those should be
/// default inputs"), the first two remote ports, routed nowhere ("no audio should be routed to any venue at this
/// time"), their source the Bit Spitter's descending sweep (SWEEP DN).
pub const SUB_MIC: i64 = 33;
pub const AUX: i64 = 34;
pub const INPUT_SOURCE: &str = "SWEEP DN";
/// The venue whose panel 1 is MASTER CONTROL: it picks the venue it controls (Engine::set_mcr_venue).
pub const MASTER_CONTROL: &str = "mastercontrol";

fn s(v: &Value) -> String {
    v.as_str().unwrap_or("").to_string()
}

pub fn all() -> &'static [Venue] {
    static V: OnceLock<Vec<Venue>> = OnceLock::new();
    V.get_or_init(|| {
        let d: Value = serde_json::from_str(include_str!("../../data/venues.json")).expect("data/venues.json");
        d.as_array()
            .map(|a| {
                a.iter()
                    .map(|v| Venue {
                        key: s(&v["key"]),
                        name: s(&v["name"]),
                        rack: s(&v["rack"]),
                        ports: v["ports"]
                            .as_array()
                            .map(|p| p.iter().map(|x| (s(&x[0]), s(&x[1]))).collect())
                            .unwrap_or_default(),
                        keys: v["keys"]
                            .as_object()
                            .map(|o| {
                                o.iter()
                                    .map(|(k, t)| (k.clone(), t.as_array().map(|t| t.iter().map(s).collect()).unwrap_or_default()))
                                    .collect()
                            })
                            .unwrap_or_default(),
                    })
                    .collect()
            })
            .unwrap_or_default()
    })
}

/// The production MASTER CONTROL is (0-based), if the venues carry it.
pub fn master_control() -> Option<usize> {
    all().iter().position(|v| v.key == MASTER_CONTROL)
}
