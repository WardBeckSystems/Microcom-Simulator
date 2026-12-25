// Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca).
//! The demo programming of each production. A new matrix then has something to route.
//!
//! In each classic production:
//! - 1-24 panels (1 = director, 2 = producer, 3 = TD, 4 = audio, 5-12 cameras CAM1-8, 13-24 other crew)
//! - 25-32 IFB/Mic
//! - 33-48 remotes
//! - 49-64 utility
//!
//! In the venues' matrix, `build_venues` programs each production from its venue.
//! The MicroCOM 2026 people and places are in `people.rs` (re-exported here as `build_meta` and `Meta`).
//!
//! Why a separate file: the programming of the productions is one job. `host.rs` calls `build` and `build_meta`;
//! `engine.rs` calls `master_control_keys`.

use crate::configuration::{key_labels, Epc, FacilityConfiguration};
use crate::profile::{pad2, pad3, Profile};
use crate::routing::ExtendedKey;
use crate::venues::{self, AUXILIARY, CREW, CREW_PORT, FRONT_ROW, SUB_MICROPHONE};
use std::collections::BTreeMap;

pub use crate::people::{build_meta, Meta};

/// The mnemonics of panels 1-24 in a classic production. Why: the demo names the panels by role.
const ROLES: [&str; 24] = [
    "DIR", "PRD", "TD", "AUD", "CAM1", "CAM2", "CAM3", "CAM4", "CAM5", "CAM6", "CAM7", "CAM8", "FM1", "FM2", "GFX",
    "VTR", "LD", "EVS", "SHD", "TX", "ENG", "RF", "CAP", "STG",
];
/// The attribute byte of a talk/listen key. Why: the demo keys are talk/listen keys.
const TALK_LISTEN: i64 = 0xc0;

/// Gives the text padded or cut to 4 characters. Why: MicroCOM mnemonics have 4 characters.
fn justified_to_four(text: &str) -> String {
    format!("{text:<4}").chars().take(4).collect()
}

/// The demo: (configurations, extended keys by port, panel models by port). Why: `host.rs` loads all three.
pub type Demo = (Vec<FacilityConfiguration>, BTreeMap<i64, Vec<ExtendedKey>>, BTreeMap<i64, String>);

/// Makes an extended key that talks (and listens when `listen`). Why: all the demo extended keys talk.
fn extended_key(label: String, targets: Vec<i64>, listen: bool) -> ExtendedKey {
    ExtendedKey { label, targets, talk: Some(true), listen: Some(listen) }
}

/// Gives the demo programming for the profile. The venues' profile goes to `build_venues`.
///
/// Why: a new matrix needs programming to route. `host.rs` calls it when no state is saved.
pub fn build(profile: &Profile) -> Demo {
    if profile.venues {
        return build_venues(profile);
    }
    let mut configurations = Vec::new();
    let slice = profile.slice as usize;
    for production in 0..profile.facilities {
        let mut configuration = FacilityConfiguration { size: profile.mcom_size.min(96), ..Default::default() };
        for port in &profile.port_list[production * slice..(production + 1) * slice] {
            let bus = port.local;
            let mnemonic = match port.kind {
                "panel" if bus as usize <= ROLES.len() => ROLES[bus as usize - 1].to_string(),
                "panel" => format!("P{}", pad3(bus)),
                "ifb" => format!("IF{}", pad2(bus - 24)),
                "remote" => format!("R{}", pad2(bus - 32)),
                "util" => format!("U{}", pad2(bus - 48)),
                _ => format!("${}", pad3(bus)),
            };
            configuration.mnemonic.insert(bus, justified_to_four(&mnemonic));
            configuration.attribute.insert(bus, TALK_LISTEN | if port.kind == "ifb" { 0x02 } else { 0 });
            configuration.description.insert(bus, format!("{} {}", port.label, port.kind));
            configuration.term.insert(bus, "0".into());
        }
        // Panels: one of each 7800-series station across the production.
        let types: [(i64, &str); 8] =
            [(1, "6"), (2, "4"), (3, "2"), (4, "8"), (13, "3"), (14, "9"), (15, "7"), (16, "5")];
        for bus in 1..=24i64 {
            let type_code = types.iter().find(|(panel, _)| *panel == bus).map(|(_, type_code)| *type_code).unwrap_or("1");
            configuration.term.insert(bus, type_code.into());
            let mut keys = vec![[0i64, 0i64]; 40];
            let talk_listen = |targets: std::ops::Range<i64>| targets.map(|target| (target, TALK_LISTEN)).collect::<Vec<_>>();
            let plan: Vec<(i64, i64)> = match bus {
                1 => vec![
                    (5, TALK_LISTEN),
                    (6, TALK_LISTEN),
                    (7, TALK_LISTEN),
                    (8, TALK_LISTEN),
                    (3, TALK_LISTEN),
                    (4, TALK_LISTEN),
                    (2, TALK_LISTEN),
                    (25, TALK_LISTEN),
                    (1, 0xc1),
                    (2, 0xc1),
                    (1, 0xc4),
                    (1, 0xc3),
                    (1, 0xc5),
                    (1, 0xc6),
                    (1, 0xcb),
                    (33, TALK_LISTEN),
                ],
                2 => [vec![(1, TALK_LISTEN), (4, TALK_LISTEN)], talk_listen(25..33), vec![(1, 0xc1), (1, 0xc5), (34, TALK_LISTEN)]].concat(),
                3 => vec![(1, TALK_LISTEN), (4, TALK_LISTEN), (26, TALK_LISTEN), (1, 0xc1), (1, 0xc5), (34, TALK_LISTEN)],
                5..=12 => vec![(1, TALK_LISTEN), (3, TALK_LISTEN), (1, 0xc5)],
                _ => vec![(1, TALK_LISTEN), (2, TALK_LISTEN), (if bus + 24 <= 48 { bus + 24 } else { 33 }, TALK_LISTEN)],
            };
            let labels = key_labels(type_code).unwrap_or_default();
            let slots: Vec<usize> = labels.iter().enumerate().filter(|(_, label)| !label.is_empty()).map(|(index, _)| index).collect();
            let extra: Vec<(i64, i64)> = (13..25).filter(|&target| target != bus).map(|target| (target, TALK_LISTEN)).chain(talk_listen(26..33)).collect();
            let all = [plan, extra].concat();
            for index in 0..slots.len().min(all.len()) {
                keys[slots[index]] = [all[index].0, all[index].1];
            }
            configuration.keys.insert(bus, keys);
            let mut padded_groups = vec![5, 6, 7, 8, 9, 10, 2, 3, 4];
            padded_groups.resize(24, 0);
            configuration.groups.insert(bus, padded_groups);
        }
        configuration.call[0] = [vec![5, 6, 7, 8, 9, 10, 11, 12], vec![0; 16]].concat();
        configuration.call[1] = [vec![33, 34, 35, 36], vec![0; 20]].concat();
        configuration.camera_array[..8].copy_from_slice(&[5, 6, 7, 8, 9, 10, 11, 12]);
        configuration.camera_flags = vec![0x81, 0, 0, 0, 0, 0, 0, 0];
        configuration.iso[..8].copy_from_slice(&[5, 6, 7, 8, 9, 10, 11, 12]);
        for index in 0..8 {
            // Each IFB (Interruptible Foldback) goes to bus 25 plus its index, with its program from remote 41 plus its index.
            configuration.ifb_bus[index] = 25 + index as i64;
            configuration.ifb_program[index] = 41 + index as i64;
        }
        configuration.ifb_mode = 1;
        configuration.program_limit = 48;
        configuration.relay_out[0] = 49; // Relay 1 follows a talk into UTL01 (for example, a cue light).
        configuration.relay_mask[0] = "ff".repeat(30);
        let epc_row = |input, out, type_code, external_trigger, comment: &str| Epc { input, out, type_code, external_trigger, comment: comment.into() };
        configuration.epc = vec![
            epc_row(33, 4, 0x40, 0xff, "R01 to AUD perm"),
            epc_row(1, 49, 0xc4, 1, "EV01 DIR<>UTL01"),
            epc_row(34, 1, 0x42, 1, "XT01 R02 to DIR"),
        ];
        configuration.keypad = ["$0..", "$1..", "$2.."].iter().map(|text| text.to_string()).collect();
        configuration.keypad.extend(std::iter::repeat_n("    ".to_string(), 12));
        configuration.keypad.extend(["IF..", "    ", "    "].iter().map(|text| text.to_string()));
        for (index, text) in ["CAMS", "PROD", "    ", "    "].iter().enumerate() {
            configuration.phantom[index] = text.to_string();
        }
        configurations.push(configuration);
    }
    // Cross-production extended keys: each director can talk to the director of the next production and to a
    // shared master control (last production, panel 1).
    let mut extended_keys: BTreeMap<i64, Vec<ExtendedKey>> = BTreeMap::new();
    let production_count = profile.facilities as i64;
    let last = production_count - 1;
    let first_panel = |production: i64| profile.global_port_id(production, 1).expect("panel 1");
    for production in 0..production_count {
        let next_panel = first_panel((production + 1) % production_count);
        extended_keys.insert(
            first_panel(production),
            vec![extended_key(format!("P{}", pad2((production + 1) % production_count + 1)), vec![next_panel], true), extended_key("MCR".into(), vec![first_panel(last)], true)],
        );
    }
    // Matrix panel models: each producer gets a 32-key M7832. The master control gets a 64-key M7864.
    let mut models: BTreeMap<i64, String> = BTreeMap::new();
    for production in 0..production_count {
        let producer = profile.global_port_id(production, 2).expect("panel 2");
        models.insert(producer, "M7832".into());
        extended_keys.insert(
            producer,
            (1..17).map(|index| extended_key(format!("D{}", pad2((production + index) % production_count + 1)), vec![first_panel((production + index) % production_count)], true)).collect(),
        );
    }
    models.insert(profile.global_port_id(0, 2).expect("panel 2"), "M2026P".into()); // PROD01 producer: the MicroCOM 2026 producer panel.
    models.insert(profile.global_port_id(0, 4).expect("panel 4"), "M2026".into()); // PROD01 audio: the MicroCOM 2026 station.
    let master_control_port = first_panel(last);
    models.insert(master_control_port, "M7864".into());
    let mut master_keys: Vec<ExtendedKey> = (0..production_count - 1).map(|production| extended_key(format!("D{}", pad2(production + 1)), vec![first_panel(production)], true)).collect();
    master_keys.push(extended_key("ALL".into(), (0..production_count - 1).map(first_panel).collect(), false));
    extended_keys.insert(master_control_port, master_keys);
    (configurations, extended_keys, models)
}

// ---- The venues' matrix (profile.venues) ---------------------------------------------------------------
/// Gives the programming of the venues' matrix. Each production is the venue with the same number (venues.rs):
///
/// - Ports 1-24 are its panels and 25-32 its talent (IFB/Mic). The venue's intercom show names and keys them.
/// - 33 `SUB MIC` and 34 `AUX` are its two default inputs (routed nowhere).
/// - 35-48 are remotes and 49-64 utility.
/// - The productions after the last venue are spares: they have names but no keys.
/// - Nothing carries audio by itself: no EPC (Electronic Pegboard) permanent routes, no IFB program, no relays.
/// - Panel 1 of MASTER CONTROL is a 64-key M7864. Its extended keys reach the venue that it controls.
///
/// Why (user, 2026-12-12): "no audio should be routed to any venue at this time". `build` calls it for the venues' profile.
pub fn build_venues(profile: &Profile) -> Demo {
    let venue_list = venues::all();
    let slice = profile.slice as usize;
    let types: [(i64, &str); 8] = [(1, "6"), (2, "4"), (3, "2"), (4, "8"), (13, "3"), (14, "9"), (15, "7"), (16, "5")];
    let mut configurations = Vec::new();
    for production in 0..profile.facilities {
        let venue = venue_list.get(production);
        let mut configuration = FacilityConfiguration { size: profile.mcom_size.min(96), ..Default::default() };
        let mut bus_of: BTreeMap<String, i64> = BTreeMap::new();
        for port in &profile.port_list[production * slice..(production + 1) * slice] {
            let bus = port.local;
            let (mnemonic, description) = match (venue, bus) {
                (Some(venue), 1..=32) => {
                    let (mnemonic, role) = &venue.ports[(bus - 1) as usize];
                    (mnemonic.clone(), format!("{} {}", venue.name, if role.is_empty() { mnemonic } else { role }))
                }
                (Some(venue), SUB_MICROPHONE) => ("SUBM".into(), format!("{} SUB MIC", venue.name)),
                (Some(venue), AUXILIARY) => ("AUX".into(), format!("{} AUX", venue.name)),
                (Some(venue), _) if (CREW_PORT..CREW_PORT + CREW.len() as i64).contains(&bus) => {
                    let (mnemonic, title) = CREW[(bus - CREW_PORT) as usize];
                    (mnemonic.into(), format!("{} {}", venue.name, title))
                }
                _ => {
                    let mnemonic = match port.kind {
                        "panel" => format!("P{}", pad3(bus)),
                        "ifb" => format!("IF{}", pad2(bus - 24)),
                        "remote" => format!("R{}", pad2(bus - 32)),
                        "util" => format!("U{}", pad2(bus - 48)),
                        _ => format!("${}", pad3(bus)),
                    };
                    let name = venue.map(|venue| venue.name.clone()).unwrap_or_else(|| format!("SPARE {}", production + 1));
                    let what = format!("{} {}", name, port.kind);
                    (mnemonic, what)
                }
            };
            bus_of.entry(mnemonic.trim().to_string()).or_insert(bus);
            configuration.mnemonic.insert(bus, justified_to_four(&mnemonic));
            configuration.attribute.insert(bus, TALK_LISTEN | if port.kind == "ifb" { 0x02 } else { 0 });
            configuration.description.insert(bus, description);
            configuration.term.insert(bus, "0".into());
        }
        let Some(venue) = venue else {
            configurations.push(configuration);
            continue;
        };
        for bus in 1..=24i64 {
            let type_code = types.iter().find(|(number, _)| *number == bus).map(|(_, type_code)| *type_code).unwrap_or("1");
            configuration.term.insert(bus, type_code.into());
            let mnemonic = &venue.ports[(bus - 1) as usize].0;
            // Of the crew, a panel reaches the control room's front row only: those keys come first.
            let front_row: Vec<i64> = FRONT_ROW.iter().map(|position| CREW_PORT + position).collect();
            let mut targets = front_row.clone();
            targets.extend(venue.keys.get(mnemonic).map(|names| names.iter().filter_map(|target| bus_of.get(target).copied()).filter(|target| !front_row.contains(target)).collect::<Vec<i64>>()).unwrap_or_default());
            let mut groups = front_row.clone();
            groups.resize(24, 0);
            configuration.groups.insert(bus, groups);
            let labels = key_labels(type_code).unwrap_or_default();
            let slots: Vec<usize> = labels.iter().enumerate().filter(|(_, label)| !label.is_empty()).map(|(index, _)| index).collect();
            let mut keys = vec![[0i64, 0i64]; 40];
            for (slot, bus) in slots.iter().zip(targets.iter()) {
                keys[*slot] = [*bus, TALK_LISTEN];
            }
            configuration.keys.insert(bus, keys);
        }
        let cameras: Vec<i64> = (1..=24i64).filter(|bus| venue.ports[(*bus - 1) as usize].0.starts_with("CAM")).take(8).collect();
        for (index, bus) in cameras.iter().enumerate() {
            configuration.camera_array[index] = *bus;
            configuration.iso[index] = *bus;
        }
        for index in 0..8 {
            configuration.ifb_bus[index] = 25 + index as i64; // Each IFB goes to the bus of its talent. No program feed (no audio routed).
        }
        configuration.ifb_mode = 1;
        configuration.program_limit = 48;
        configuration.keypad = ["$0..", "$1..", "$2.."].iter().map(|text| text.to_string()).collect();
        configuration.keypad.extend(std::iter::repeat_n("    ".to_string(), 12));
        configuration.keypad.extend(["IF..", "    ", "    "].iter().map(|text| text.to_string()));
        configurations.push(configuration);
    }
    let mut extended_keys: BTreeMap<i64, Vec<ExtendedKey>> = BTreeMap::new();
    let mut models: BTreeMap<i64, String> = BTreeMap::new();
    if let Some(master) = venues::master_control().filter(|&production| production < profile.facilities) {
        let master_control_port = profile.global_port_id(master as i64, 1).expect("panel 1");
        models.insert(master_control_port, "M7864".into());
        extended_keys.insert(master_control_port, master_control_keys(profile, &configurations, 0));
    }
    (configurations, extended_keys, models)
}

/// Gives the extended keys of MASTER CONTROL onto `production`: one key for each port 1-32 (its panels and talent),
/// named by mnemonic. Why: MASTER CONTROL picks a venue, and `Engine::set_master_control_venue` gives it these keys.
pub fn master_control_keys(profile: &Profile, configurations: &[FacilityConfiguration], production: usize) -> Vec<ExtendedKey> {
    (1..=32i64)
        .filter_map(|bus| {
            let port = profile.global_port_id(production as i64, bus)?;
            let mnemonic = configurations.get(production).and_then(|configuration| configuration.mnemonic.get(&bus)).map(|name| name.trim().to_string()).unwrap_or_default();
            Some(extended_key(if mnemonic.is_empty() { format!("P{}", pad2(bus)) } else { mnemonic }, vec![port], true))
        })
        .collect()
}
