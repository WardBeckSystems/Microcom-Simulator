// Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca).
//! The crosspoint routing: it makes the active routes and relays from the configuration and the live key and trigger
//! state.
//!
//! "MODEL" marks a behaviour that the hardware documents do not give.
//!
//! Why a separate file: the routing is one job, apart from the messages (`engine.rs`). It is the Rust copy of
//! src/local/routing.ts. `engine.rs` calls `compute` after each change.

use crate::config::{slice, FacilityConfig};
use crate::js::num;
use crate::omap::OMap;
use crate::profile::{pad2, Profile};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};

/// The key kinds that talk. Why: a talk route has priority over a program or a camera party line.
pub const TALK_KINDS: [&str; 10] = ["talk", "grp", "call", "cam", "iso", "conf", "event", "perm", "xt", "ext"];
/// The key kinds that listen. Why: a listen key makes a route from the target to the panel.
pub const LISTEN_KINDS: [&str; 2] = ["listen", "listen-lm"];

/// Gives true for a talk kind. Why: `Adder::add` and the IFB interrupt test it.
pub fn is_talk(kind: &str) -> bool {
    TALK_KINDS.contains(&kind)
}

/// One crosspoint: source port, destination port, kind, a name of its cause, and gain. Why: the engine sends the routes.
#[derive(Clone, Debug)]
pub struct Route {
    pub src: i64,
    pub dst: i64,
    pub kind: &'static str,
    pub via: String,
    pub gain: f64,
}

impl Route {
    /// Gives the route as [src, dst, kind, gain, via]. Why: this is the wire form of the browser engine.
    pub fn json(&self) -> Value {
        json!([self.src, self.dst, self.kind, num((self.gain * 1000.0).round() / 1000.0), self.via])
    }
}

/// A matrix-level extended key (cross-production). Why: a key can talk to ports in other productions.
#[derive(Clone, Debug, PartialEq)]
pub struct ExtKey {
    pub label: String,
    pub targets: Vec<i64>,
    pub talk: Option<bool>,
    pub listen: Option<bool>,
}

impl ExtKey {
    /// Gives the key as JSON, without the empty fields. Why: the reply must equal the browser engine's.
    pub fn json(&self) -> Value {
        let mut o = serde_json::Map::new();
        o.insert("label".into(), json!(self.label));
        o.insert("targets".into(), json!(self.targets));
        if let Some(t) = self.talk {
            o.insert("talk".into(), json!(t));
        }
        if let Some(l) = self.listen {
            o.insert("listen".into(), json!(l));
        }
        Value::Object(o)
    }
}

/// The live keys: (gid, slot) -> "latch" | "press". Why: `compute` reads which keys are down.
pub type Active = OMap<(i64, i64), &'static str>;
/// The routes, keyed (src, dst). Why: one route at most for each pair of ports.
pub type Routes = OMap<(i64, i64), Route>;
/// The relays: (facility, relay 1-12) -> closed. Why: the engine sends the relay state.
pub type Relays = OMap<(i64, i64), bool>;

/// Adds routes to a route map. Why: all the route rules share one rule for a pair that has a route.
struct Adder<'a> {
    routes: &'a mut Routes,
}

impl Adder<'_> {
    /// Adds a route. It replaces a route of the same pair when the gain is higher, or when a talk replaces a
    /// CPL or PGM route. Why: a pair has one route, and the strongest cause wins.
    fn add(&mut self, src: Option<i64>, dst: Option<i64>, kind: &'static str, via: impl FnOnce() -> String, gain: f64) {
        let (Some(src), Some(dst)) = (src, dst) else { return };
        if src == 0 || dst == 0 || src == dst {
            return;
        }
        let k = (src, dst);
        let replace = match self.routes.get(&k) {
            None => true,
            Some(cur) => gain > cur.gain || ((cur.kind == "cpl" || cur.kind == "pgm") && is_talk(kind)),
        };
        if replace {
            self.routes.set(k, Route { src, dst, kind, via: via(), gain });
        }
    }
}

/// Gives the routes and relays for the configuration and the live state.
///
/// Why: the engine calls this after each change and sends the routes to the clients.
pub fn compute(
    profile: &Profile,
    facilities: &[FacilityConfig],
    active: &Active,
    xt: &HashSet<(i64, i64)>,
    ext_keys: &BTreeMap<i64, Vec<ExtKey>>,
    talent_muted: &HashSet<i64>,
) -> (Routes, Relays) {
    let mut routes = Routes::new();
    let mut a = Adder { routes: &mut routes };
    let mut inhibit: Vec<(Option<i64>, Option<i64>)> = Vec::new();
    let mut conferences: OMap<(i64, i64), Vec<i64>> = OMap::new();
    let mut events_on: HashSet<(i64, i64)> = HashSet::new();

    // ---- Static routes: EPC permanent and external, camera party lines, IFB program feeds -----
    for (f, cfg) in facilities.iter().enumerate() {
        let fi = f as i64;
        let g = |b: i64| profile.gid(fi, b);
        let fname = profile.fname(fi);
        for e in &cfg.epc {
            let (src, dst) = (g(e.inp), g(e.out));
            match e.typ {
                0x40 => a.add(src, dst, "perm", || format!("{fname} EPC PERM"), 1.0),
                0x41 => inhibit.push((src, dst)),
                0x42 if xt.contains(&(fi, e.ext)) => {
                    a.add(src, dst, "xt", || format!("{fname} EPC XT{}", pad2(e.ext)), 1.0)
                }
                _ => {}
            }
        }
        for arr in 0..8usize {
            // MODEL: CPL = the cameras hear each other.
            let cams: Vec<Option<i64>> =
                slice(&cfg.cam, arr * 12, (arr + 1) * 12).iter().filter(|&&c| c != 0).map(|&c| g(c)).collect();
            if cfg.cam_flags.get(arr).copied().unwrap_or(0) & 0x80 != 0 && cams.len() > 1 {
                for &s in &cams {
                    for &d in &cams {
                        a.add(s, d, "cpl", || format!("{fname} CMA{} CPL", arr + 1), 0.7);
                    }
                }
            }
        }
        for i in 0..48usize {
            // MODEL: the IFB bus carries the program.
            let bus = cfg.ifb_bus.get(i).copied().unwrap_or(0);
            let pgm = cfg.ifb_pgm.get(i).copied().unwrap_or(0);
            if bus != 0 && pgm != 0 && bus != 0xff && pgm != 0xff {
                a.add(g(pgm), g(bus), "pgm", || format!("{fname} IFB{} PGM", pad2(i as i64 + 1)), 1.0);
            }
        }
    }

    // ---- Keys --------------------------------------------------------------------------
    for &(gid, slot) in active.keys() {
        let Ok(port) = profile.port(gid) else { continue };
        let (f, b) = (port.facility, port.local);
        let fi = f as i64;
        let cfg = &facilities[f];
        let g = |x: i64| profile.gid(fi, x);
        if slot >= 100 {
            // A matrix-level extended key.
            let ek = ext_keys.get(&gid).map(Vec::as_slice).unwrap_or(&[]);
            if let Some(key) = ek.get((slot - 100) as usize) {
                for &t in &key.targets {
                    if key.talk.unwrap_or(true) {
                        a.add(Some(gid), Some(t), "ext", || format!("{} {}", port.label, key.label), 1.0);
                    }
                    if key.listen == Some(true) {
                        a.add(Some(t), Some(gid), "listen", || format!("{} {}", port.label, key.label), 1.0);
                    }
                }
            }
            continue;
        }
        let Some(keys) = cfg.keys.get(&b) else { continue };
        if slot < 0 || slot as usize >= keys.len() {
            continue;
        }
        let [code, attr] = keys[slot as usize];
        if code == 0 || code == 0xff {
            continue;
        }
        let via = format!("{} key {}", port.label, slot + 1);
        if attr & 0x05 != 0 {
            // A phantom code.
            if attr == 0xc1 {
                let grp = cfg.groups.get(&b).map(Vec::as_slice).unwrap_or(&[]);
                let (s0, s1) = (((code - 1) * 6).max(0) as usize, (code * 6).max(0) as usize);
                for &t in slice(grp, s0, s1) {
                    if t != 0 {
                        a.add(Some(gid), g(t), "grp", || format!("{via} GRP{code}"), 1.0);
                    }
                }
            } else if attr == 0xc4 && (1..=12).contains(&code) {
                for &t in cfg.call.get((code - 1) as usize).map(Vec::as_slice).unwrap_or(&[]) {
                    if t != 0 {
                        a.add(Some(gid), g(t), "call", || format!("{via} CA{}", pad2(code)), 1.0);
                    }
                }
            } else if attr == 0xc3 && (1..=8).contains(&code) {
                for &t in slice(&cfg.cam, ((code - 1) * 12) as usize, (code * 12) as usize) {
                    if t != 0 {
                        a.add(Some(gid), g(t), "cam", || format!("{via} CMA{code}"), 1.0);
                    }
                }
            } else if attr == 0xcb && (1..=24).contains(&code) {
                let t = cfg.iso.get((code - 1) as usize).copied().unwrap_or(0);
                a.add(Some(gid), g(t), "iso", || format!("{via} IS{}", pad2(code)), 1.0);
            } else if attr == 0xc5 {
                let ck = (fi, code);
                if !conferences.contains_key(&ck) {
                    conferences.set(ck, Vec::new());
                }
                let m = conferences.get_mut(&ck).expect("just set");
                if !m.contains(&gid) {
                    m.push(gid);
                }
            } else if attr == 0xc6 {
                events_on.insert((fi, code));
            }
            continue;
        }
        let Some(target) = g(code) else { continue };
        if attr & 0x40 != 0 {
            a.add(Some(gid), Some(target), "talk", || via.clone(), 1.0);
        }
        if attr & 0x80 != 0 {
            a.add(Some(target), Some(gid), if attr & 0x20 != 0 { "listen-lm" } else { "listen" }, || via.clone(), 1.0);
        }
    }

    // ---- Conferences and pegboard events ---------------------------------------------------
    for (&(f, n), members) in conferences.iter() {
        // MODEL: the members are on one party line.
        for &s in members {
            for &d in members {
                a.add(Some(s), Some(d), "conf", || format!("{} CNF{n}", profile.fname(f)), 1.0);
            }
        }
    }
    for (f, cfg) in facilities.iter().enumerate() {
        let fi = f as i64;
        for e in &cfg.epc {
            let t = e.typ;
            if t & 0x06 == 0x04 && events_on.contains(&(fi, e.ext)) {
                let (src, dst) = (profile.gid(fi, e.inp), profile.gid(fi, e.out));
                let via = || format!("{} EPC EV{}", profile.fname(fi), pad2(e.ext));
                if t & 0x40 != 0 {
                    a.add(src, dst, "event", via, 1.0);
                }
                if t & 0x80 != 0 {
                    a.add(dst, src, if t & 0x20 != 0 { "listen-lm" } else { "listen" }, via, 1.0);
                }
            }
        }
    }

    // ---- Post-processing: L/M muting, IFB interrupt, inhibits ---------------------------------
    let mut talkers = HashSet::new();
    let mut talked_to = HashSet::new();
    for r in routes.values() {
        if is_talk(r.kind) {
            talkers.insert(r.src);
            talked_to.insert(r.dst);
        }
    }
    for r in routes.values_mut() {
        if r.kind == "listen-lm" && talkers.contains(&r.dst) {
            r.gain = 0.0; // Listen/mute: muted while the panel talks.
        }
        if r.kind == "pgm" && talked_to.contains(&r.dst) {
            r.gain = 0.1; // MODEL: the IFB interrupt dims the program.
        }
    }
    for (s, d) in inhibit {
        if let (Some(s), Some(d)) = (s, d) {
            routes.remove(&(s, d));
        }
    }

    // ---- Talent microphones (IFB/Mic ports) are listen sources only. Cough and MIC OFF mute them --------
    let keys: Vec<(i64, i64)> = routes.keys().copied().collect();
    for k in keys {
        let r = routes.get_mut(&k).expect("listed");
        if profile.port(r.src).map(|p| p.kind) != Ok("ifb") {
            continue;
        }
        if !LISTEN_KINDS.contains(&r.kind) {
            routes.remove(&k);
        } else if talent_muted.contains(&r.src) {
            r.gain = 0.0;
        }
    }

    // ---- Relays: a relay closes when a selected input talks to the relay's output bus ----------------
    let mut relays = Relays::new();
    for (f, cfg) in facilities.iter().enumerate() {
        let fi = f as i64;
        for r in 0..12usize {
            let out = cfg.relay_out.get(r).copied().unwrap_or(0);
            if out == 0 || out == 0xff {
                continue;
            }
            let dst = profile.gid(fi, out);
            let closed = routes.values().any(|rt| {
                Some(rt.dst) == dst
                    && is_talk(rt.kind)
                    && rt.gain > 0.0
                    && profile.port(rt.src).map(|sp| sp.facility == f && cfg.mask_bit(r, sp.local)).unwrap_or(false)
            });
            relays.set((fi, r as i64 + 1), closed);
        }
    }
    (routes, relays)
}
