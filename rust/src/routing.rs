// Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca).
//! The crosspoint routing: it makes the active routes and relays from the configuration and the live key and trigger
//! state.
//!
//! "MODEL" marks a behaviour that the hardware documents do not give.
//!
//! Why a separate file: the routing is one job, apart from the messages (`engine.rs`). It is the Rust copy of
//! src/local/routing.ts. `engine.rs` calls `compute` after each change.

use crate::configuration::{slice, FacilityConfiguration};
use crate::javascript::javascript_number;
use crate::ordered_map::OrderedMap;
use crate::profile::{pad2, Profile};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};

/// The key kinds that talk. Why: a talk route has priority over a program or a camera party line.
pub const TALK_KINDS: [&str; 10] = ["talk", "grp", "call", "cam", "iso", "conf", "event", "perm", "xt", "ext"];
/// The key kinds that listen. Why: a listen key makes a route from the target to the panel.
pub const LISTEN_KINDS: [&str; 2] = ["listen", "listen-lm"];

/// Gives true for a talk kind. Why: `Adder::add` and the IFB (Interruptible Foldback) interrupt test it.
pub fn is_talk(kind: &str) -> bool {
    TALK_KINDS.contains(&kind)
}

/// One crosspoint: source port, destination port, kind, a name of its cause, and gain. Why: the engine sends the routes.
#[derive(Clone, Debug)]
pub struct Route {
    pub source: i64,
    pub destination: i64,
    pub kind: &'static str,
    pub via: String,
    pub gain: f64,
}

impl Route {
    /// Gives the route as `[source, destination, kind, gain, via]`. Why: this is the wire form of the browser engine.
    pub fn json(&self) -> Value {
        json!([self.source, self.destination, self.kind, javascript_number((self.gain * 1000.0).round() / 1000.0), self.via])
    }
}

/// A matrix-level extended key (cross-production). Why: a key can talk to ports in other productions.
#[derive(Clone, Debug, PartialEq)]
pub struct ExtendedKey {
    pub label: String,
    pub targets: Vec<i64>,
    pub talk: Option<bool>,
    pub listen: Option<bool>,
}

impl ExtendedKey {
    /// Gives the key as JSON (JavaScript Object Notation), without the empty fields. Why: the reply must equal the browser engine's.
    pub fn json(&self) -> Value {
        let mut object = serde_json::Map::new();
        object.insert("label".into(), json!(self.label));
        object.insert("targets".into(), json!(self.targets));
        if let Some(talk) = self.talk {
            object.insert("talk".into(), json!(talk));
        }
        if let Some(listen) = self.listen {
            object.insert("listen".into(), json!(listen));
        }
        Value::Object(object)
    }
}

/// The live keys: `(global_port_id, slot)` -> "latch" | "press". Why: `compute` reads which keys are down.
pub type Active = OrderedMap<(i64, i64), &'static str>;
/// The routes, keyed `(source, destination)`. Why: one route at most for each pair of ports.
pub type Routes = OrderedMap<(i64, i64), Route>;
/// The relays: (facility, relay 1-12) -> closed. Why: the engine sends the relay state.
pub type Relays = OrderedMap<(i64, i64), bool>;

/// Adds routes to a route map. Why: all the route rules share one rule for a pair that has a route.
struct Adder<'routes> {
    routes: &'routes mut Routes,
}

impl Adder<'_> {
    /// Adds a route. It replaces a route of the same pair when the gain is higher, or when a talk replaces a
    /// `cpl` or `pgm` route. Why: a pair has one route, and the strongest cause wins.
    fn add(&mut self, source: Option<i64>, destination: Option<i64>, kind: &'static str, via: impl FnOnce() -> String, gain: f64) {
        let (Some(source), Some(destination)) = (source, destination) else { return };
        if source == 0 || destination == 0 || source == destination {
            return;
        }
        let pair = (source, destination);
        let replace = match self.routes.get(&pair) {
            None => true,
            Some(current) => gain > current.gain || ((current.kind == "cpl" || current.kind == "pgm") && is_talk(kind)),
        };
        if replace {
            self.routes.set(pair, Route { source, destination, kind, via: via(), gain });
        }
    }
}

/// Gives the routes and relays for the configuration and the live state.
///
/// Why: the engine calls this after each change and sends the routes to the clients.
pub fn compute(
    profile: &Profile,
    facilities: &[FacilityConfiguration],
    active: &Active,
    external_triggers: &HashSet<(i64, i64)>,
    extended_keys: &BTreeMap<i64, Vec<ExtendedKey>>,
    talent_muted: &HashSet<i64>,
) -> (Routes, Relays) {
    let mut routes = Routes::new();
    let mut adder = Adder { routes: &mut routes };
    let mut inhibit: Vec<(Option<i64>, Option<i64>)> = Vec::new();
    let mut conferences: OrderedMap<(i64, i64), Vec<i64>> = OrderedMap::new();
    let mut events_on: HashSet<(i64, i64)> = HashSet::new();

    // ---- Static routes: EPC (Electronic Pegboard) permanent and external, camera party lines, IFB program feeds -----
    for (production, configuration) in facilities.iter().enumerate() {
        let facility = production as i64;
        let global = |bus: i64| profile.global_port_id(facility, bus);
        let facility_label = profile.facility_name(facility);
        for row in &configuration.epc {
            let (source, destination) = (global(row.input), global(row.out));
            match row.type_code {
                0x40 => adder.add(source, destination, "perm", || format!("{facility_label} EPC PERM"), 1.0),
                0x41 => inhibit.push((source, destination)),
                0x42 if external_triggers.contains(&(facility, row.external_trigger)) => {
                    adder.add(source, destination, "xt", || format!("{facility_label} EPC XT{}", pad2(row.external_trigger)), 1.0)
                }
                _ => {}
            }
        }
        for array_index in 0..8usize {
            // MODEL: CPL = the cameras hear each other.
            let cameras: Vec<Option<i64>> =
                slice(&configuration.camera_array, array_index * 12, (array_index + 1) * 12).iter().filter(|&&camera| camera != 0).map(|&camera| global(camera)).collect();
            if configuration.camera_flags.get(array_index).copied().unwrap_or(0) & 0x80 != 0 && cameras.len() > 1 {
                for &from in &cameras {
                    for &to in &cameras {
                        adder.add(from, to, "cpl", || format!("{facility_label} CMA{} CPL", array_index + 1), 0.7);
                    }
                }
            }
        }
        for index in 0..48usize {
            // MODEL: the IFB bus carries the program.
            let bus = configuration.ifb_bus.get(index).copied().unwrap_or(0);
            let program = configuration.ifb_program.get(index).copied().unwrap_or(0);
            if bus != 0 && program != 0 && bus != 0xff && program != 0xff {
                adder.add(global(program), global(bus), "pgm", || format!("{facility_label} IFB{} PGM", pad2(index as i64 + 1)), 1.0);
            }
        }
    }

    // ---- Keys --------------------------------------------------------------------------
    for &(global_port_id, slot) in active.keys() {
        let Ok(port) = profile.port(global_port_id) else { continue };
        let (production, bus) = (port.facility, port.local);
        let facility = production as i64;
        let configuration = &facilities[production];
        let global = |bus_number: i64| profile.global_port_id(facility, bus_number);
        if slot >= 100 {
            // A matrix-level extended key.
            let extended = extended_keys.get(&global_port_id).map(Vec::as_slice).unwrap_or(&[]);
            if let Some(key) = extended.get((slot - 100) as usize) {
                for &target in &key.targets {
                    if key.talk.unwrap_or(true) {
                        adder.add(Some(global_port_id), Some(target), "ext", || format!("{} {}", port.label, key.label), 1.0);
                    }
                    if key.listen == Some(true) {
                        adder.add(Some(target), Some(global_port_id), "listen", || format!("{} {}", port.label, key.label), 1.0);
                    }
                }
            }
            continue;
        }
        let Some(keys) = configuration.keys.get(&bus) else { continue };
        if slot < 0 || slot as usize >= keys.len() {
            continue;
        }
        let [code, attribute] = keys[slot as usize];
        if code == 0 || code == 0xff {
            continue;
        }
        let via = format!("{} key {}", port.label, slot + 1);
        if attribute & 0x05 != 0 {
            // A phantom code.
            if attribute == 0xc1 {
                let group = configuration.groups.get(&bus).map(Vec::as_slice).unwrap_or(&[]);
                let (first_member, end_member) = (((code - 1) * 6).max(0) as usize, (code * 6).max(0) as usize);
                for &target in slice(group, first_member, end_member) {
                    if target != 0 {
                        adder.add(Some(global_port_id), global(target), "grp", || format!("{via} GRP{code}"), 1.0);
                    }
                }
            } else if attribute == 0xc4 && (1..=12).contains(&code) {
                for &target in configuration.call.get((code - 1) as usize).map(Vec::as_slice).unwrap_or(&[]) {
                    if target != 0 {
                        adder.add(Some(global_port_id), global(target), "call", || format!("{via} CA{}", pad2(code)), 1.0);
                    }
                }
            } else if attribute == 0xc3 && (1..=8).contains(&code) {
                for &target in slice(&configuration.camera_array, ((code - 1) * 12) as usize, (code * 12) as usize) {
                    if target != 0 {
                        adder.add(Some(global_port_id), global(target), "cam", || format!("{via} CMA{code}"), 1.0);
                    }
                }
            } else if attribute == 0xcb && (1..=24).contains(&code) {
                let target = configuration.iso.get((code - 1) as usize).copied().unwrap_or(0);
                adder.add(Some(global_port_id), global(target), "iso", || format!("{via} IS{}", pad2(code)), 1.0);
            } else if attribute == 0xc5 {
                let conference = (facility, code);
                if !conferences.contains_key(&conference) {
                    conferences.set(conference, Vec::new());
                }
                let members = conferences.find_mutable(&conference).expect("just set");
                if !members.contains(&global_port_id) {
                    members.push(global_port_id);
                }
            } else if attribute == 0xc6 {
                events_on.insert((facility, code));
            }
            continue;
        }
        let Some(target) = global(code) else { continue };
        if attribute & 0x40 != 0 {
            adder.add(Some(global_port_id), Some(target), "talk", || via.clone(), 1.0);
        }
        if attribute & 0x80 != 0 {
            adder.add(Some(target), Some(global_port_id), if attribute & 0x20 != 0 { "listen-lm" } else { "listen" }, || via.clone(), 1.0);
        }
    }

    // ---- Conferences and pegboard events ---------------------------------------------------
    for (&(production, code), members) in conferences.entries() {
        // MODEL: the members are on one party line.
        for &from in members {
            for &to in members {
                adder.add(Some(from), Some(to), "conf", || format!("{} CNF{code}", profile.facility_name(production)), 1.0);
            }
        }
    }
    for (production, configuration) in facilities.iter().enumerate() {
        let facility = production as i64;
        for row in &configuration.epc {
            let type_code = row.type_code;
            if type_code & 0x06 == 0x04 && events_on.contains(&(facility, row.external_trigger)) {
                let (source, destination) = (profile.global_port_id(facility, row.input), profile.global_port_id(facility, row.out));
                let via = || format!("{} EPC EV{}", profile.facility_name(facility), pad2(row.external_trigger));
                if type_code & 0x40 != 0 {
                    adder.add(source, destination, "event", via, 1.0);
                }
                if type_code & 0x80 != 0 {
                    adder.add(destination, source, if type_code & 0x20 != 0 { "listen-lm" } else { "listen" }, via, 1.0);
                }
            }
        }
    }

    // ---- Post-processing: L/M muting, IFB interrupt, inhibits ---------------------------------
    let mut talkers = HashSet::new();
    let mut talked_to = HashSet::new();
    for route in routes.values() {
        if is_talk(route.kind) {
            talkers.insert(route.source);
            talked_to.insert(route.destination);
        }
    }
    for route in routes.values_mutable() {
        if route.kind == "listen-lm" && talkers.contains(&route.destination) {
            route.gain = 0.0; // Listen/mute: muted while the panel talks.
        }
        if route.kind == "pgm" && talked_to.contains(&route.destination) {
            route.gain = 0.1; // MODEL: the IFB interrupt dims the program.
        }
    }
    for (from, to) in inhibit {
        if let (Some(from), Some(to)) = (from, to) {
            routes.remove(&(from, to));
        }
    }

    // ---- Talent microphones (IFB/Mic ports) are listen sources only. Cough and `MIC` OFF mute them --------
    let keys: Vec<(i64, i64)> = routes.keys().copied().collect();
    for pair in keys {
        let route = routes.find_mutable(&pair).expect("listed");
        if profile.port(route.source).map(|port| port.kind) != Ok("ifb") {
            continue;
        }
        if !LISTEN_KINDS.contains(&route.kind) {
            routes.remove(&pair);
        } else if talent_muted.contains(&route.source) {
            route.gain = 0.0;
        }
    }

    // ---- Relays: a relay closes when a selected input talks to the relay's output bus ----------------
    let mut relays = Relays::new();
    for (production, configuration) in facilities.iter().enumerate() {
        let facility = production as i64;
        for relay in 0..12usize {
            let out = configuration.relay_out.get(relay).copied().unwrap_or(0);
            if out == 0 || out == 0xff {
                continue;
            }
            let destination = profile.global_port_id(facility, out);
            let closed = routes.values().any(|route| {
                Some(route.destination) == destination
                    && is_talk(route.kind)
                    && route.gain > 0.0
                    && profile.port(route.source).map(|from_port| from_port.facility == production && configuration.mask_bit(relay, from_port.local)).unwrap_or(false)
            });
            relays.set((facility, relay as i64 + 1), closed);
        }
    }
    (routes, relays)
}
