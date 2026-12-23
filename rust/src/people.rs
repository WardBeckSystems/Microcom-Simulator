// Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca).
//! The MicroCOM 2026 demo: people and places for each port and each production.
//!
//! - Each production gets a show name, a city, a building and a map position.
//! - Each port gets a person, a role, an emoji and a place (room, row, seat).
//! - In the venues' matrix, only the ports of a venue get people: its panels, talent, `SUB MIC` and `AUX`.
//!
//! Why a separate file: the people and places are one job, apart from the matrix programming (`demo.rs`).
//! `host.rs` calls `build_meta` through `demo::build_meta`.

use crate::configuration::FacilityConfiguration;
use crate::javascript::javascript_number;
use crate::profile::Profile;
use crate::venues::{self, AUXILIARY, SUB_MICROPHONE};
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
fn role_of(mnemonic: &str) -> Option<(&'static str, &'static str)> {
    Some(match mnemonic {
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

/// Makes a JSON (JavaScript Object Notation) object from pairs. Why: the people and places are built as JSON objects.
fn object_from_pairs(pairs: Vec<(&str, Value)>) -> Map<String, Value> {
    pairs.into_iter().map(|(key, value)| (key.to_string(), value)).collect()
}

/// The people or places: port (or production) -> JSON object. Why: the engine sends them in its snapshot.
pub type Meta = BTreeMap<i64, Map<String, Value>>;

/// Gives the people of each port and the places of each production.
///
/// Why: the MicroCOM 2026 panels and the map show who is on each port and where. `host.rs` calls it at start.
pub fn build_meta(profile: &Profile, configurations: &[FacilityConfiguration]) -> (Meta, Meta) {
    let (mut meta, mut facility_metadata) = (Meta::new(), Meta::new());
    let mut person_count = 0usize;
    let slice = profile.slice as usize;
    let camera_number = |mnemonic: &str| -> i64 { mnemonic.get(3..).filter(|text| !text.is_empty()).and_then(|text| text.parse().ok()).unwrap_or(0) };
    for production in 0..profile.facilities {
        let (city, building, latitude, longitude) = SITES[(production / 4) % SITES.len()];
        facility_metadata.insert(
            production as i64,
            object_from_pairs(vec![
                ("name", json!(SHOWS[production % SHOWS.len()])),
                ("site", json!(city)),
                ("building", json!(building)),
                ("lat", javascript_number(latitude)),
                ("lon", javascript_number(longitude)),
            ]),
        );
        let floor = (production % 4) as i64 + 1;
        for port in &profile.port_list[production * slice..(production + 1) * slice] {
            let bus = port.local;
            let mnemonic = configurations[production].mnemonic.get(&bus).map(|text| text.trim().to_string()).unwrap_or_default();
            let mut person = format!("{} {}", FIRST[person_count % FIRST.len()], LAST[(person_count * 7) % LAST.len()]);
            person_count += 1;
            let base = || {
                object_from_pairs(vec![
                    ("site", json!(city)),
                    ("building", json!(building)),
                    ("floor", json!(floor)),
                    ("lat", javascript_number(latitude)),
                    ("lon", javascript_number(longitude)),
                ])
            };
            let mut location = base();
            let with = |mut extended: Map<String, Value>, extra: Vec<(&str, Value)>| {
                for (key, value) in extra {
                    extended.insert(key.into(), value);
                }
                extended
            };
            let (role, emoji): (String, &str);
            if port.kind == "panel" {
                let is_camera = mnemonic.starts_with("CAM");
                (role, emoji) = match role_of(&mnemonic) {
                    Some((title, picture)) => (title.to_string(), picture),
                    None if is_camera => (format!("Camera {}", &mnemonic[3..]), "\u{1f3a5}"),
                    None => ("Crew".into(), "\u{1f3a7}"),
                };
                if is_camera {
                    let camera = camera_number(&mnemonic);
                    location = with(
                        location,
                        vec![
                            ("room", json!(format!("Studio {}", production + 1))),
                            ("row", json!(1)),
                            ("seat", json!(camera)),
                            ("x", json!(2 + 3 * camera)),
                            ("y", json!(8)),
                        ],
                    );
                } else {
                    let position = if bus <= 4 { bus - 1 } else { bus - 9 };
                    location = with(
                        location,
                        vec![
                            ("room", json!(format!("Control Room {}", production + 1))),
                            ("row", json!(position / 4 + 1)),
                            ("seat", json!(position % 4 + 1)),
                            ("x", javascript_number(1.5 + 1.6 * (position % 4) as f64)),
                            ("y", json!(2 + 2 * (position / 4))),
                        ],
                    );
                }
            } else if port.kind == "ifb" {
                (role, emoji) = (format!("Talent {}", bus - 24), "\u{1f3a4}");
                location = with(
                    location,
                    vec![
                        ("room", json!(format!("Studio {}", production + 1))),
                        ("row", json!(2)),
                        ("seat", json!(bus - 24)),
                        ("x", javascript_number(2.0 + 2.5 * (bus - 24) as f64)),
                        ("y", json!(4)),
                    ],
                );
            } else if port.kind == "remote" {
                (role, emoji) = (format!("Remote {}", bus - 32), "\u{1f6f0}\u{fe0f}");
                person = format!("{} {}", ["Arena", "Stadium", "Field", "Bureau"][(bus % 4) as usize], bus - 32);
                location = object_from_pairs(vec![
                    ("site", json!("Remote")),
                    ("lat", javascript_number(latitude + 0.05 * ((bus % 5) - 2) as f64)),
                    ("lon", javascript_number(longitude + 0.07 * ((bus % 3) - 1) as f64)),
                ]);
            } else {
                (role, emoji) = (format!("Utility {}", bus - 48), "\u{1f50c}");
                person = format!("Utility {}", bus - 48);
                location = with(location, vec![("room", json!("Equipment Room")), ("row", json!(1)), ("seat", json!(bus - 48))]);
            }
            meta.insert(
                port.global_port_id,
                object_from_pairs(vec![
                    ("name", json!(person)),
                    ("role", json!(role)),
                    ("emoji", json!(emoji)),
                    ("location", Value::Object(location)),
                ]),
            );
        }
    }
    if profile.venues {
        let venue_list = venues::all();
        let master = venues::master_control();
        for production in 0..profile.facilities {
            let place = facility_metadata.entry(production as i64).or_default();
            match venue_list.get(production) {
                Some(venue) => {
                    place.insert("name".into(), json!(venue.name));
                    place.insert("venue".into(), json!(venue.key));
                    place.insert("rack".into(), json!(venue.rack));
                }
                None => {
                    place.insert("name".into(), json!(format!("SPARE {}", production + 1)));
                }
            }
            if Some(production) == master {
                place.insert("controls".into(), json!(0));
            }
            let Some(venue) = venue_list.get(production) else { continue };
            for bus in 1..=SUB_MICROPHONE.max(AUXILIARY) {
                let Some(port) = profile.global_port_id(production as i64, bus) else { continue };
                let (role, source) = match bus {
                    1..=32 => (venue.ports[(bus - 1) as usize].1.clone(), None),
                    SUB_MICROPHONE => ("Sub Mic".to_string(), Some(venues::INPUT_SOURCE)),
                    _ => ("Aux".to_string(), Some(venues::INPUT_SOURCE)),
                };
                if let Some(person) = meta.get_mut(&port) {
                    if !role.is_empty() {
                        person.insert("role".into(), json!(role));
                    }
                    if let Some(source) = source {
                        person.insert("name".into(), json!(format!("{} {}", venue.name, role.to_uppercase())));
                        person.insert("source".into(), json!(source));
                        person.insert("emoji".into(), json!(if bus == SUB_MICROPHONE { "\u{1f50a}" } else { "\u{1f50c}" }));
                    }
                }
            }
        }
    }
    if profile.venues {
        // Keep people and places only where a venue has them: its panels, talent, `SUB MIC` and `AUX`.
        // A spare production, the remotes after `AUX` and the utility ports have none.
        // Thus the snapshot that each operator gets is approximately half the size.
        let venue_count = venues::all().len() as i64;
        meta.retain(|port, _| profile.port(*port).map(|port| (port.facility as i64) < venue_count && port.local <= AUXILIARY).unwrap_or(false));
    }
    (meta, facility_metadata)
}
