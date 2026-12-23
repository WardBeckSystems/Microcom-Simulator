// Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca).
//! The venues of the productions, read from data/venues.json.
//!
//! - `tools/venues.mjs` makes data/venues.json from the placements.
//! - Each production is the venue with the same number, in order. The productions after the last venue are spare.
//! - The intercom show of each venue names its 32 panels and talent (ports 1-32). It also gives the ports that the keys
//!   of each panel talk to.
//!
//! Why (user, 2026-12-12): "all the panels for all the events and the turrets always defined in the space … call it a
//! nice 150 places". Why a separate file: the venue data is one job. `profile.rs`, `demo.rs` and `engine.rs` use it.

use serde_json::Value;
use std::collections::BTreeMap;
use std::sync::OnceLock;

/// One venue: its key, name, rack, ports and keys. Why: the demo programs one production from each venue.
pub struct Venue {
    pub key: String,
    pub name: String,
    pub rack: String,
    /// ports 1-32: (mnemonic, role)
    pub ports: Vec<(String, String)>,
    /// a panel's mnemonic → the mnemonics its keys talk to, in order
    pub keys: BTreeMap<String, Vec<String>>,
}

/// `SUB MIC`: the first default input of each venue, on the first remote port.
///
/// Why (user): "each place has a sub microphone and an auxiliary", "those should be default inputs". The engine routes it nowhere
/// ("no audio should be routed to any venue at this time").
pub const SUB_MICROPHONE: i64 = 33;
/// `AUX`: the second default input of each venue, on the second remote port. Why: see `SUB_MICROPHONE`.
pub const AUXILIARY: i64 = 34;
/// The source of `SUB MIC` and `AUX`: the descending sweep of the Bit Spitter (SWEEP DN). Why: the inputs need a test source.
pub const INPUT_SOURCE: &str = "SWEEP DN";
/// The Bit Spitter pattern of SWEEP DN (apps/mxl/src/spitters.rs `PATTERNS`). Why: the mix of an active venue
/// subscribes `SUB MIC` and `AUX` to this flow (`mix::feeds`, Tap #17).
pub const SWEEP_PATTERN: &str = "sweepdown";
/// The key of the venue with MASTER CONTROL on panel 1. Why: MASTER CONTROL picks the venue that it controls
/// (`Engine::set_master_control_venue`).
pub const MASTER_CONTROL: &str = "mastercontrol";

/// Gives a JSON (JavaScript Object Notation) string, or an empty string. Why: the venue file can omit a field.
fn text_of(value: &Value) -> String {
    value.as_str().unwrap_or("").to_string()
}

/// Gives all the venues, in order. The first call reads data/venues.json.
///
/// Why: each production is the venue with the same number, so the demo and the profile need the list in order.
pub fn all() -> &'static [Venue] {
    static VENUES: OnceLock<Vec<Venue>> = OnceLock::new();
    VENUES.get_or_init(|| {
        let parsed: Value = serde_json::from_str(include_str!("../../data/venues.json")).expect("data/venues.json");
        parsed.as_array()
            .map(|array| {
                array.iter()
                    .map(|venue| Venue {
                        key: text_of(&venue["key"]),
                        name: text_of(&venue["name"]),
                        rack: text_of(&venue["rack"]),
                        ports: venue["ports"]
                            .as_array()
                            .map(|ports| ports.iter().map(|entry| (text_of(&entry[0]), text_of(&entry[1]))).collect())
                            .unwrap_or_default(),
                        keys: venue["keys"]
                            .as_object()
                            .map(|object| {
                                object.iter()
                                    .map(|(key, targets)| (key.clone(), targets.as_array().map(|targets| targets.iter().map(text_of).collect()).unwrap_or_default()))
                                    .collect()
                            })
                            .unwrap_or_default(),
                    })
                    .collect()
            })
            .unwrap_or_default()
    })
}

/// Gives the production (0-based) of MASTER CONTROL, if a venue has it. Why: the engine sends MASTER CONTROL's venue pick to it.
pub fn master_control() -> Option<usize> {
    all().iter().position(|venue| venue.key == MASTER_CONTROL)
}
