// Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca).
//! The MicroCOM 2026 demo: people and places for each port and each production.
//!
//! - Each production gets a show name, a city, a building and a map position.
//! - Each port gets a person, a role, an emoji and a place (room, row, seat).
//! - In the venues' matrix, only the ports of a venue get people: its panels, talent, SUB MIC and AUX.
//!
//! Why a separate file: the people and places are one job, apart from the matrix programming (`demo.rs`).
//! `host.rs` calls `build_meta` through `demo::build_meta`.

use crate::config::FacilityConfig;
use crate::js::num;
use crate::profile::Profile;
use crate::venues::{self, AUX, SUB_MIC};
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;

/// The demo sites: (city, building, latitude, longitude). Why: each group of 4 productions gets one site on the map.
const SITES: [(&str, &str, f64, f64); 8] = [
    ("Toronto", "Broadcast Centre", 43.6426, -79.3871),
    ("Vancouver", "Pacific Studios", 49.2827, -123.1207),
    ("Montreal", "Maison Radio", 45.5163, -73.5536),
    ("New York", "West 57th Studios", 40.7655, -73.9800),
    ("London", "White City", 51.5094, -0.2264),
    ("Sydney", "Harbour Studios", -33.8688, 151.2093),
    ("Tokyo", "Shibuya Broadcast", 35.6580, 139.7016),
    ("Calgary", "Foothills Centre", 51.0447, -114.0719),
];
/// The demo show names. Why: each classic production gets a show name.
const SHOWS: [&str; 32] = [
    "Hockey Night",
    "Morning Live",
    "Evening News",
    "Studio 4 Talk",
    "The Big Game",
    "Market Watch",
    "Late Show",
    "Weather Centre",
    "Drive Home",
    "Kids Club",
    "Election Desk",
    "Cooking Live",
    "Concert Hall",
    "Sports Desk",
    "Breakfast Show",
    "Arts Hour",
    "Global Report",
    "Soccer Sunday",
    "Tech Today",
    "Quiz Night",
    "Nature Live",
    "Courtside",
    "Health Matters",
    "Racing Live",
    "Comedy Hour",
    "World Cup",
    "News at Noon",
    "Music Awards",
    "Travel Show",
    "Science Now",
    "Gala Night",
    "Master Control",
];
/// The first names of the demo people. Why: each port gets a person.
const FIRST: [&str; 25] = [
    "Ava", "Ben", "Chloe", "Dev", "Elena", "Femi", "Grace", "Hiro", "Isla", "Jamal", "Kira", "Liam", "Maya", "Noah",
    "Olu", "Priya", "Quinn", "Rosa", "Sam", "Tara", "Uma", "Victor", "Wen", "Yara", "Zane",
];
/// The last names of the demo people. Why: each port gets a person.
const LAST: [&str; 26] = [
    "Adams", "Brooks", "Chen", "Dubois", "Evans", "Fischer", "Gupta", "Haddad", "Ito", "Jensen", "Kowalski", "Lopez",
    "Moreau", "Nakamura", "Okafor", "Patel", "Quinn", "Rossi", "Singh", "Tremblay", "Ueda", "Vargas", "Walsh", "Xu",
    "Young", "Zimmer",
];

/// Gives the role and the emoji of a panel mnemonic, or None for an unknown mnemonic. Why: the people get their roles from it.
fn role_of(mn: &str) -> Option<(&'static str, &'static str)> {
    Some(match mn {
        "DIR" => ("Director", "\u{1f3ac}"),
        "PRD" => ("Producer", "\u{1f4cb}"),
        "TD" => ("Technical Director", "\u{1f39b}\u{fe0f}"),
        "AUD" => ("Audio", "\u{1f39a}\u{fe0f}"),
        "FM1" => ("Floor Manager", "\u{1f9ed}"),
        "FM2" => ("Floor Manager 2", "\u{1f9ed}"),
        "GFX" => ("Graphics", "\u{1f5bc}\u{fe0f}"),
        "VTR" => ("Replay", "\u{23ea}"),
        "LD" => ("Lighting", "\u{1f4a1}"),
        "EVS" => ("Slo-mo", "\u{1f422}"),
        "SHD" => ("Shader", "\u{1f3a8}"),
        "TX" => ("Transmission", "\u{1f4e1}"),
        "ENG" => ("Engineer", "\u{1f527}"),
        "RF" => ("RF", "\u{1f4f6}"),
        "CAP" => ("Captions", "\u{1f4ac}"),
        "STG" => ("Stage", "\u{1f3ad}"),
        _ => return None,
    })
}

/// Makes a JSON object from pairs. Why: the people and places are built as JSON objects.
fn obj(pairs: Vec<(&str, Value)>) -> Map<String, Value> {
    pairs.into_iter().map(|(k, v)| (k.to_string(), v)).collect()
}

/// The people or places: port (or production) -> JSON object. Why: the engine sends them in its snapshot.
pub type Meta = BTreeMap<i64, Map<String, Value>>;

/// Gives the people of each port and the places of each production.
///
/// Why: the MicroCOM 2026 panels and the map show who is on each port and where. `host.rs` calls it at start.
pub fn build_meta(profile: &Profile, facs: &[FacilityConfig]) -> (Meta, Meta) {
    let (mut meta, mut fac_meta) = (Meta::new(), Meta::new());
    let mut n = 0usize;
    let slice = profile.slice as usize;
    let cam_no = |mn: &str| -> i64 { mn.get(3..).filter(|s| !s.is_empty()).and_then(|s| s.parse().ok()).unwrap_or(0) };
    for f in 0..profile.facilities {
        let (city, building, lat, lon) = SITES[(f / 4) % SITES.len()];
        fac_meta.insert(
            f as i64,
            obj(vec![
                ("name", json!(SHOWS[f % SHOWS.len()])),
                ("site", json!(city)),
                ("building", json!(building)),
                ("lat", num(lat)),
                ("lon", num(lon)),
            ]),
        );
        let floor = (f % 4) as i64 + 1;
        for p in &profile.port_list[f * slice..(f + 1) * slice] {
            let b = p.local;
            let mn = facs[f].mnemonic.get(&b).map(|s| s.trim().to_string()).unwrap_or_default();
            let mut person = format!("{} {}", FIRST[n % FIRST.len()], LAST[(n * 7) % LAST.len()]);
            n += 1;
            let base = || {
                obj(vec![
                    ("site", json!(city)),
                    ("building", json!(building)),
                    ("floor", json!(floor)),
                    ("lat", num(lat)),
                    ("lon", num(lon)),
                ])
            };
            let mut loc = base();
            let with = |mut l: Map<String, Value>, extra: Vec<(&str, Value)>| {
                for (k, v) in extra {
                    l.insert(k.into(), v);
                }
                l
            };
            let (role, emoji): (String, &str);
            if p.kind == "panel" {
                let cam = mn.starts_with("CAM");
                (role, emoji) = match role_of(&mn) {
                    Some((r, e)) => (r.to_string(), e),
                    None if cam => (format!("Camera {}", &mn[3..]), "\u{1f3a5}"),
                    None => ("Crew".into(), "\u{1f3a7}"),
                };
                if cam {
                    let c = cam_no(&mn);
                    loc = with(
                        loc,
                        vec![
                            ("room", json!(format!("Studio {}", f + 1))),
                            ("row", json!(1)),
                            ("seat", json!(c)),
                            ("x", json!(2 + 3 * c)),
                            ("y", json!(8)),
                        ],
                    );
                } else {
                    let i = if b <= 4 { b - 1 } else { b - 9 };
                    loc = with(
                        loc,
                        vec![
                            ("room", json!(format!("Control Room {}", f + 1))),
                            ("row", json!(i / 4 + 1)),
                            ("seat", json!(i % 4 + 1)),
                            ("x", num(1.5 + 1.6 * (i % 4) as f64)),
                            ("y", json!(2 + 2 * (i / 4))),
                        ],
                    );
                }
            } else if p.kind == "ifb" {
                (role, emoji) = (format!("Talent {}", b - 24), "\u{1f3a4}");
                loc = with(
                    loc,
                    vec![
                        ("room", json!(format!("Studio {}", f + 1))),
                        ("row", json!(2)),
                        ("seat", json!(b - 24)),
                        ("x", num(2.0 + 2.5 * (b - 24) as f64)),
                        ("y", json!(4)),
                    ],
                );
            } else if p.kind == "remote" {
                (role, emoji) = (format!("Remote {}", b - 32), "\u{1f6f0}\u{fe0f}");
                person = format!("{} {}", ["Arena", "Stadium", "Field", "Bureau"][(b % 4) as usize], b - 32);
                loc = obj(vec![
                    ("site", json!("Remote")),
                    ("lat", num(lat + 0.05 * ((b % 5) - 2) as f64)),
                    ("lon", num(lon + 0.07 * ((b % 3) - 1) as f64)),
                ]);
            } else {
                (role, emoji) = (format!("Utility {}", b - 48), "\u{1f50c}");
                person = format!("Utility {}", b - 48);
                loc = with(loc, vec![("room", json!("Equipment Room")), ("row", json!(1)), ("seat", json!(b - 48))]);
            }
            meta.insert(
                p.gid,
                obj(vec![
                    ("name", json!(person)),
                    ("role", json!(role)),
                    ("emoji", json!(emoji)),
                    ("location", Value::Object(loc)),
                ]),
            );
        }
    }
    if profile.venues {
        let vs = venues::all();
        let mc = venues::master_control();
        for f in 0..profile.facilities {
            let fm = fac_meta.entry(f as i64).or_default();
            match vs.get(f) {
                Some(v) => {
                    fm.insert("name".into(), json!(v.name));
                    fm.insert("venue".into(), json!(v.key));
                    fm.insert("rack".into(), json!(v.rack));
                }
                None => {
                    fm.insert("name".into(), json!(format!("SPARE {}", f + 1)));
                }
            }
            if Some(f) == mc {
                fm.insert("controls".into(), json!(0));
            }
            let Some(v) = vs.get(f) else { continue };
            for b in 1..=SUB_MIC.max(AUX) {
                let Some(g) = profile.gid(f as i64, b) else { continue };
                let (role, source) = match b {
                    1..=32 => (v.ports[(b - 1) as usize].1.clone(), None),
                    SUB_MIC => ("Sub Mic".to_string(), Some(venues::INPUT_SOURCE)),
                    _ => ("Aux".to_string(), Some(venues::INPUT_SOURCE)),
                };
                if let Some(m) = meta.get_mut(&g) {
                    if !role.is_empty() {
                        m.insert("role".into(), json!(role));
                    }
                    if let Some(src) = source {
                        m.insert("name".into(), json!(format!("{} {}", v.name, role.to_uppercase())));
                        m.insert("source".into(), json!(src));
                        m.insert("emoji".into(), json!(if b == SUB_MIC { "\u{1f50a}" } else { "\u{1f50c}" }));
                    }
                }
            }
        }
    }
    if profile.venues {
        // Keep people and places only where a venue has them: its panels, talent, SUB MIC and AUX.
        // A spare production, the remotes after AUX and the utility ports have none.
        // Thus the snapshot that each operator gets is approx. half the size.
        let n = venues::all().len() as i64;
        meta.retain(|g, _| profile.port(*g).map(|p| (p.facility as i64) < n && p.local <= AUX).unwrap_or(false));
    }
    (meta, fac_meta)
}
