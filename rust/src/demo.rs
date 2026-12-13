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
//! `engine.rs` calls `mcr_keys`.

use crate::config::{key_labels, Epc, FacilityConfig};
use crate::profile::{pad2, pad3, Profile};
use crate::routing::ExtKey;
use crate::venues::{self, AUX, SUB_MIC};
use std::collections::BTreeMap;

pub use crate::people::{build_meta, Meta};

/// The mnemonics of panels 1-24 in a classic production. Why: the demo names the panels by role.
const ROLES: [&str; 24] = [
    "DIR", "PRD", "TD", "AUD", "CAM1", "CAM2", "CAM3", "CAM4", "CAM5", "CAM6", "CAM7", "CAM8", "FM1", "FM2", "GFX",
    "VTR", "LD", "EVS", "SHD", "TX", "ENG", "RF", "CAP", "STG",
];
/// The attribute byte of a talk/listen key. Why: the demo keys are talk/listen keys.
const TL: i64 = 0xc0;

/// Gives the text padded or cut to 4 characters. Why: MicroCOM mnemonics have 4 characters.
fn ljust4(s: &str) -> String {
    format!("{s:<4}").chars().take(4).collect()
}

/// The demo: (configurations, extended keys by port, panel models by port). Why: `host.rs` loads all three.
pub type Demo = (Vec<FacilityConfig>, BTreeMap<i64, Vec<ExtKey>>, BTreeMap<i64, String>);

/// Makes an extended key that talks (and listens when `listen`). Why: all the demo extended keys talk.
fn ext(label: String, targets: Vec<i64>, listen: bool) -> ExtKey {
    ExtKey { label, targets, talk: Some(true), listen: Some(listen) }
}

/// Gives the demo programming for the profile. The venues' profile goes to `build_venues`.
///
/// Why: a new matrix needs programming to route. `host.rs` calls it when no state is saved.
pub fn build(profile: &Profile) -> Demo {
    if profile.venues {
        return build_venues(profile);
    }
    let mut facs = Vec::new();
    let slice = profile.slice as usize;
    for f in 0..profile.facilities {
        let mut c = FacilityConfig { size: profile.mcom_size.min(96), ..Default::default() };
        for p in &profile.port_list[f * slice..(f + 1) * slice] {
            let b = p.local;
            let mn = match p.kind {
                "panel" if b as usize <= ROLES.len() => ROLES[b as usize - 1].to_string(),
                "panel" => format!("P{}", pad3(b)),
                "ifb" => format!("IF{}", pad2(b - 24)),
                "remote" => format!("R{}", pad2(b - 32)),
                "util" => format!("U{}", pad2(b - 48)),
                _ => format!("${}", pad3(b)),
            };
            c.mnemonic.insert(b, ljust4(&mn));
            c.attr.insert(b, TL | if p.kind == "ifb" { 0x02 } else { 0 });
            c.desc.insert(b, format!("{} {}", p.label, p.kind));
            c.term.insert(b, "0".into());
        }
        // Panels: one of each 7800-series station across the production.
        let types: [(i64, &str); 8] =
            [(1, "6"), (2, "4"), (3, "2"), (4, "8"), (13, "3"), (14, "9"), (15, "7"), (16, "5")];
        for b in 1..=24i64 {
            let t = types.iter().find(|(n, _)| *n == b).map(|(_, t)| *t).unwrap_or("1");
            c.term.insert(b, t.into());
            let mut keys = vec![[0i64, 0i64]; 40];
            let tl = |v: std::ops::Range<i64>| v.map(|t| (t, TL)).collect::<Vec<_>>();
            let plan: Vec<(i64, i64)> = match b {
                1 => vec![
                    (5, TL),
                    (6, TL),
                    (7, TL),
                    (8, TL),
                    (3, TL),
                    (4, TL),
                    (2, TL),
                    (25, TL),
                    (1, 0xc1),
                    (2, 0xc1),
                    (1, 0xc4),
                    (1, 0xc3),
                    (1, 0xc5),
                    (1, 0xc6),
                    (1, 0xcb),
                    (33, TL),
                ],
                2 => [vec![(1, TL), (4, TL)], tl(25..33), vec![(1, 0xc1), (1, 0xc5), (34, TL)]].concat(),
                3 => vec![(1, TL), (4, TL), (26, TL), (1, 0xc1), (1, 0xc5), (34, TL)],
                5..=12 => vec![(1, TL), (3, TL), (1, 0xc5)],
                _ => vec![(1, TL), (2, TL), (if b + 24 <= 48 { b + 24 } else { 33 }, TL)],
            };
            let labels = key_labels(t).unwrap_or_default();
            let slots: Vec<usize> = labels.iter().enumerate().filter(|(_, l)| !l.is_empty()).map(|(i, _)| i).collect();
            let extra: Vec<(i64, i64)> = (13..25).filter(|&t| t != b).map(|t| (t, TL)).chain(tl(26..33)).collect();
            let all = [plan, extra].concat();
            for i in 0..slots.len().min(all.len()) {
                keys[slots[i]] = [all[i].0, all[i].1];
            }
            c.keys.insert(b, keys);
            let mut g = vec![5, 6, 7, 8, 9, 10, 2, 3, 4];
            g.resize(24, 0);
            c.groups.insert(b, g);
        }
        c.call[0] = [vec![5, 6, 7, 8, 9, 10, 11, 12], vec![0; 16]].concat();
        c.call[1] = [vec![33, 34, 35, 36], vec![0; 20]].concat();
        c.cam[..8].copy_from_slice(&[5, 6, 7, 8, 9, 10, 11, 12]);
        c.cam_flags = vec![0x81, 0, 0, 0, 0, 0, 0, 0];
        c.iso[..8].copy_from_slice(&[5, 6, 7, 8, 9, 10, 11, 12]);
        for i in 0..8 {
            // IFB n -> bus 25+n, program from remote 41+n.
            c.ifb_bus[i] = 25 + i as i64;
            c.ifb_pgm[i] = 41 + i as i64;
        }
        c.ifb_mode = 1;
        c.pgm_limit = 48;
        c.relay_out[0] = 49; // Relay 1 follows a talk into UTL01 (for example, a cue light).
        c.relay_mask[0] = "ff".repeat(30);
        let e = |inp, out, typ, ext, comment: &str| Epc { inp, out, typ, ext, comment: comment.into() };
        c.epc = vec![
            e(33, 4, 0x40, 0xff, "R01 to AUD perm"),
            e(1, 49, 0xc4, 1, "EV01 DIR<>UTL01"),
            e(34, 1, 0x42, 1, "XT01 R02 to DIR"),
        ];
        c.keypad = ["$0..", "$1..", "$2.."].iter().map(|s| s.to_string()).collect();
        c.keypad.extend(std::iter::repeat_n("    ".to_string(), 12));
        c.keypad.extend(["IF..", "    ", "    "].iter().map(|s| s.to_string()));
        for (i, s) in ["CAMS", "PROD", "    ", "    "].iter().enumerate() {
            c.phantom[i] = s.to_string();
        }
        facs.push(c);
    }
    // Cross-production extended keys: each director can talk to the director of the next production and to a
    // shared master control (last production, panel 1).
    let mut ext_keys: BTreeMap<i64, Vec<ExtKey>> = BTreeMap::new();
    let nf = profile.facilities as i64;
    let last = nf - 1;
    let g1 = |f: i64| profile.gid(f, 1).expect("panel 1");
    for f in 0..nf {
        let nxt = g1((f + 1) % nf);
        ext_keys.insert(
            g1(f),
            vec![ext(format!("P{}", pad2((f + 1) % nf + 1)), vec![nxt], true), ext("MCR".into(), vec![g1(last)], true)],
        );
    }
    // Matrix panel models: each producer gets a 32-key M7832. The master control gets a 64-key M7864.
    let mut models: BTreeMap<i64, String> = BTreeMap::new();
    for f in 0..nf {
        let prd = profile.gid(f, 2).expect("panel 2");
        models.insert(prd, "M7832".into());
        ext_keys.insert(
            prd,
            (1..17).map(|i| ext(format!("D{}", pad2((f + i) % nf + 1)), vec![g1((f + i) % nf)], true)).collect(),
        );
    }
    models.insert(profile.gid(0, 2).expect("panel 2"), "M2026P".into()); // PROD01 producer: the MicroCOM 2026 producer panel.
    models.insert(profile.gid(0, 4).expect("panel 4"), "M2026".into()); // PROD01 audio: the MicroCOM 2026 station.
    let mcr = g1(last);
    models.insert(mcr, "M7864".into());
    let mut m: Vec<ExtKey> = (0..nf - 1).map(|f| ext(format!("D{}", pad2(f + 1)), vec![g1(f)], true)).collect();
    m.push(ext("ALL".into(), (0..nf - 1).map(g1).collect(), false));
    ext_keys.insert(mcr, m);
    (facs, ext_keys, models)
}

// ---- The venues' matrix (profile.venues) ---------------------------------------------------------------
/// Gives the programming of the venues' matrix. Production n is venue n (venues.rs):
///
/// - Ports 1-24 are its panels and 25-32 its talent (IFB/Mic). The venue's intercom show names and keys them.
/// - 33 SUB MIC and 34 AUX are its two default inputs (routed nowhere).
/// - 35-48 are remotes and 49-64 utility.
/// - The productions after the last venue are spares: they have names but no keys.
/// - Nothing carries audio by itself: no EPC permanent routes, no IFB program, no relays.
/// - Panel 1 of MASTER CONTROL is a 64-key M7864. Its extended keys reach the venue that it controls.
///
/// Why (user, 2026-12-12): "no audio should be routed to any venue at this time". `build` calls it for the venues' profile.
pub fn build_venues(profile: &Profile) -> Demo {
    let vs = venues::all();
    let slice = profile.slice as usize;
    let types: [(i64, &str); 8] = [(1, "6"), (2, "4"), (3, "2"), (4, "8"), (13, "3"), (14, "9"), (15, "7"), (16, "5")];
    let mut facs = Vec::new();
    for f in 0..profile.facilities {
        let v = vs.get(f);
        let mut c = FacilityConfig { size: profile.mcom_size.min(96), ..Default::default() };
        let mut bus_of: BTreeMap<String, i64> = BTreeMap::new();
        for p in &profile.port_list[f * slice..(f + 1) * slice] {
            let b = p.local;
            let (mn, desc) = match (v, b) {
                (Some(v), 1..=32) => {
                    let (mn, role) = &v.ports[(b - 1) as usize];
                    (mn.clone(), format!("{} {}", v.name, if role.is_empty() { mn } else { role }))
                }
                (Some(v), SUB_MIC) => ("SUBM".into(), format!("{} SUB MIC", v.name)),
                (Some(v), AUX) => ("AUX".into(), format!("{} AUX", v.name)),
                _ => {
                    let mn = match p.kind {
                        "panel" => format!("P{}", pad3(b)),
                        "ifb" => format!("IF{}", pad2(b - 24)),
                        "remote" => format!("R{}", pad2(b - 32)),
                        "util" => format!("U{}", pad2(b - 48)),
                        _ => format!("${}", pad3(b)),
                    };
                    let name = v.map(|v| v.name.clone()).unwrap_or_else(|| format!("SPARE {}", f + 1));
                    let what = format!("{} {}", name, p.kind);
                    (mn, what)
                }
            };
            bus_of.entry(mn.trim().to_string()).or_insert(b);
            c.mnemonic.insert(b, ljust4(&mn));
            c.attr.insert(b, TL | if p.kind == "ifb" { 0x02 } else { 0 });
            c.desc.insert(b, desc);
            c.term.insert(b, "0".into());
        }
        let Some(v) = v else {
            facs.push(c);
            continue;
        };
        for b in 1..=24i64 {
            let t = types.iter().find(|(n, _)| *n == b).map(|(_, t)| *t).unwrap_or("1");
            c.term.insert(b, t.into());
            let mn = &v.ports[(b - 1) as usize].0;
            let targets: Vec<i64> = v.keys.get(mn).map(|ts| ts.iter().filter_map(|t| bus_of.get(t).copied()).collect()).unwrap_or_default();
            let labels = key_labels(t).unwrap_or_default();
            let slots: Vec<usize> = labels.iter().enumerate().filter(|(_, l)| !l.is_empty()).map(|(i, _)| i).collect();
            let mut keys = vec![[0i64, 0i64]; 40];
            for (slot, bus) in slots.iter().zip(targets.iter()) {
                keys[*slot] = [*bus, TL];
            }
            c.keys.insert(b, keys);
        }
        let cams: Vec<i64> = (1..=24i64).filter(|b| v.ports[(*b - 1) as usize].0.starts_with("CAM")).take(8).collect();
        for (i, b) in cams.iter().enumerate() {
            c.cam[i] = *b;
            c.iso[i] = *b;
        }
        for i in 0..8 {
            c.ifb_bus[i] = 25 + i as i64; // IFB n -> the bus of its talent. No program feed (no audio routed).
        }
        c.ifb_mode = 1;
        c.pgm_limit = 48;
        c.keypad = ["$0..", "$1..", "$2.."].iter().map(|s| s.to_string()).collect();
        c.keypad.extend(std::iter::repeat_n("    ".to_string(), 12));
        c.keypad.extend(["IF..", "    ", "    "].iter().map(|s| s.to_string()));
        facs.push(c);
    }
    let mut ext_keys: BTreeMap<i64, Vec<ExtKey>> = BTreeMap::new();
    let mut models: BTreeMap<i64, String> = BTreeMap::new();
    if let Some(mc) = venues::master_control().filter(|&m| m < profile.facilities) {
        let mcr = profile.gid(mc as i64, 1).expect("panel 1");
        models.insert(mcr, "M7864".into());
        ext_keys.insert(mcr, mcr_keys(profile, &facs, 0));
    }
    (facs, ext_keys, models)
}

/// Gives the extended keys of MASTER CONTROL onto production `f`: one key for each port 1-32 (its panels and talent),
/// named by mnemonic. Why: MASTER CONTROL picks a venue, and `Engine::set_mcr_venue` gives it these keys.
pub fn mcr_keys(profile: &Profile, facs: &[FacilityConfig], f: usize) -> Vec<ExtKey> {
    (1..=32i64)
        .filter_map(|b| {
            let g = profile.gid(f as i64, b)?;
            let mn = facs.get(f).and_then(|c| c.mnemonic.get(&b)).map(|m| m.trim().to_string()).unwrap_or_default();
            Some(ext(if mn.is_empty() { format!("P{}", pad2(b)) } else { mn }, vec![g], true))
        })
        .collect()
}
