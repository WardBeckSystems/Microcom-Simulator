// Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca).
//! The matrix engine: its state and each change of the state.
//!
//! The state: the production configurations, the live key state, routes, relays, the event log and the broadcasts
//! that each connection hears (`outbox`). The views of the state (snapshot, station) are in `views.rs`.
//!
//! Why a separate file: the state and its changes are one job. It is the Rust copy of src/local/engine.ts.
//! `host.rs` calls it for each request and each tick.

use crate::chunks::{Chunks, Claim};
use crate::config::FacilityConfig;
use crate::js::{norm, py_int_key, py_str};
use crate::mix::MixTable;
use crate::profile::{pad2, Profile};
use crate::routing::{compute, Active, ExtKey, Relays, Routes};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::time::{SystemTime, UNIX_EPOCH};

/// Gives the number of keys of a matrix panel model. Why: `set_panel_model` and the station view need it.
pub fn panel_capacity(model: &str) -> Option<i64> {
    match model {
        "M7832" | "M2026" | "M2026P" => Some(32),
        "M7864" => Some(64),
        _ => None,
    }
}

/// The fields of a person that a client can set. Why: `set_meta` ignores other fields.
const META_FIELDS: [&str; 4] = ["name", "role", "emoji", "location"];
/// The fields of a place that a client can set. Why: `set_meta` ignores other fields.
const LOCATION_FIELDS: [&str; 10] = ["site", "building", "floor", "room", "row", "seat", "x", "y", "lat", "lon"];
/// The fields of a production's place that a client can set. Why: `set_fac_meta` ignores other fields.
const FAC_FIELDS: [&str; 5] = ["name", "site", "building", "lat", "lon"];
/// The delay of a save after a change, in seconds. Why: many changes in a short time give one save.
const SAVE_DELAY_S: f64 = 1.0;
/// The most productions whose configuration a tick sends as `cfgdelta` messages; more changed productions send one
/// whole snapshot. Why: a delta of one production is ~5 kB (Microcom-Simulator#1), a snapshot of all 150 ~1.7 MB, but
/// many deltas at once (a load) cost more than one snapshot.
pub const DELTA_MAX: usize = 16;

/// Gives the time in seconds since 1970. Why: the event log and the save delay use it.
pub fn now() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs_f64()).unwrap_or(0.0)
}

/// The state of a talent microphone: MIC on and COUGH. Why: the routing mutes the talent mic from it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Talent {
    pub mic: bool,
    pub cough: bool,
}

impl Default for Talent {
    fn default() -> Self {
        Talent { mic: true, cough: false }
    }
}

/// One entry of the event log. Why: the MicroCOM III screen shows the events.
#[derive(Clone, Debug)]
pub struct LogEntry {
    pub id: u64,
    pub t: f64,
    pub kind: String,
    pub text: String,
    pub facility: Option<i64>,
}

impl LogEntry {
    /// Gives the entry as JSON. Why: the snapshot and the event broadcast send it.
    pub fn json(&self) -> Value {
        json!({"id": self.id, "t": self.t, "kind": self.kind, "text": self.text, "facility": self.facility})
    }
}

/// The matrix engine. Why: one value holds the whole state of the matrix.
pub struct Engine {
    pub profile: Profile,
    pub facilities: Vec<FacilityConfig>,
    pub active: Active,
    /// The external triggers that are on: (facility, n).
    pub xt: HashSet<(i64, i64)>,
    pub ext_keys: BTreeMap<i64, Vec<ExtKey>>,
    pub panel_models: BTreeMap<i64, String>,
    pub talent: BTreeMap<i64, Talent>,
    pub meta: BTreeMap<i64, Map<String, Value>>,
    pub fac_meta: BTreeMap<i64, Map<String, Value>>,
    pub routes: Routes,
    pub relays: Relays,
    pub events: Vec<LogEntry>,
    pub seq: u64,
    /// The messages published since the host last collected them. Each connection hears them.
    pub outbox: Vec<Value>,
    dirty_config: bool,
    /// The productions whose configuration changed since the last broadcast (Microcom-Simulator#1).
    /// Why: `flush` sends a `cfgdelta` of each, not a whole snapshot.
    cfg_changed: BTreeSet<usize>,
    pub save_due: f64,
    /// The productions whose saved state changed since the host last made its patch (Microcom-Simulator#1).
    /// Why: the save makes the patch again for these productions only, not for all 150.
    pub changed: BTreeSet<usize>,
    /// The venues that hold a DSP chunk (Tap #17). Why: only a visited venue costs DSP.
    pub chunks: Chunks,
    /// The crosspoint gains of the active venues, made again after each change (Tap #17). Why: the mix engine reads it.
    pub mix: MixTable,
}

/// Gives a JSON object, or an empty object. Why: saved state can omit a field.
fn obj_of(v: Option<&Value>) -> Map<String, Value> {
    v.and_then(|v| v.as_object()).cloned().unwrap_or_default()
}

/// Reads a JSON object with number keys into a map. Why: saved maps are keyed by port.
fn int_map<T>(v: Option<&Value>, f: impl Fn(&Value) -> Option<T>) -> BTreeMap<i64, T> {
    obj_of(v).iter().filter_map(|(k, v)| Some((py_int_key(k).ok()?, f(v)?))).collect()
}

/// Reads a list of extended keys from JSON (`{label, targets, talk?, listen?}` each).
/// Why: the `extkeys` request and the saved state send them as JSON.
pub fn ext_keys_of(v: &Value, ports: i64) -> Result<Vec<ExtKey>, String> {
    let list = v.as_array().ok_or("keys must be a list of {label, targets, talk, listen}")?;
    list.iter()
        .map(|k| {
            let o = k.as_object().ok_or("keys must be a list of {label, targets, talk, listen}")?;
            let label = match o.get("label") {
                Some(Value::String(s)) => s.clone(),
                Some(v) if !v.is_null() => crate::js::js_string(v),
                _ => return Err("an extended key needs a label".to_string()),
            };
            let targets = o
                .get("targets")
                .and_then(|t| t.as_array())
                .ok_or("an extended key needs targets: [port, ...]")?
                .iter()
                .map(|t| match t.as_i64() {
                    Some(g) if (1..=ports).contains(&g) => Ok(g),
                    _ => Err(format!("target {t} out of range 1..{ports}")),
                })
                .collect::<Result<Vec<_>, _>>()?;
            let flag = |n: &str| o.get(n).filter(|v| !v.is_null()).map(crate::js::truthy);
            Ok(ExtKey { label, targets, talk: flag("talk"), listen: flag("listen") })
        })
        .collect()
}

impl Engine {
    /// Makes an engine from the saved state, if there is one. Else each production has no configuration.
    /// Why: `Host` makes the engine at start.
    pub fn new(profile: Profile, state: Option<&Value>) -> Engine {
        let n = profile.facilities;
        let mut e = Engine {
            profile,
            facilities: vec![FacilityConfig::default(); n],
            active: Active::new(),
            xt: HashSet::new(),
            ext_keys: BTreeMap::new(),
            panel_models: BTreeMap::new(),
            talent: BTreeMap::new(),
            meta: BTreeMap::new(),
            fac_meta: BTreeMap::new(),
            routes: Routes::new(),
            relays: Relays::new(),
            events: Vec::new(),
            seq: 0,
            outbox: Vec::new(),
            dirty_config: false,
            cfg_changed: BTreeSet::new(),
            save_due: 0.0,
            changed: BTreeSet::new(),
            chunks: Chunks::new(n),
            mix: MixTable::default(),
        };
        if let Some(s) = state {
            e.load(s);
        }
        e.recompute(false);
        e
    }

    // ---- Persistence -------------------------------------------------------------------
    /// Loads a saved state into the engine. Why: the host applies microcom.json at start.
    pub fn load(&mut self, d: &Value) {
        if let Some(fs) = d.get("facilities").and_then(|v| v.as_array()) {
            for (i, fc) in fs.iter().take(self.facilities.len()).enumerate() {
                if let Some(o) = fc.as_object() {
                    self.facilities[i] = FacilityConfig::from_json(o);
                }
            }
        }
        let ports = self.profile.ports;
        self.ext_keys = int_map(d.get("extKeys"), |v| ext_keys_of(v, ports).ok());
        self.panel_models = int_map(d.get("panelModels"), |v| v.as_str().map(String::from));
        self.meta = int_map(d.get("meta"), |v| v.as_object().cloned());
        self.fac_meta = int_map(d.get("facMeta"), |v| v.as_object().cloned());
        self.changed_all();
    }

    /// Marks production `f` as changed for the save. Why: the save makes the patch again only for marked productions.
    pub fn changed_production(&mut self, f: usize) {
        self.changed.insert(f);
    }

    /// Marks the production of port `gid` as changed for the save. Why: the port maps (people, keys) are saved by port.
    fn changed_port(&mut self, gid: i64) {
        if let Ok(p) = self.profile.port(gid) {
            let f = p.facility;
            self.changed.insert(f);
        }
    }

    /// Marks every production as changed for the save. Why: a load replaces the whole state.
    pub fn changed_all(&mut self) {
        self.changed.extend(0..self.facilities.len());
    }

    /// Gives the saved state of production `f` alone: `facilities` is its configuration (or null), `facMeta` its place,
    /// and the port maps hold only its ports. The keys are numbers, as in `state`.
    /// Why: the host makes the patch of one changed production from it (Microcom-Simulator#1), not from the whole state.
    pub fn production_state(&self, f: usize) -> Value {
        let n = self.profile.slice;
        let ports = (f as i64 * n + 1)..=((f as i64 + 1) * n);
        /// Gives the entries of `m` for `ports` as a JSON object keyed by port. Why: one form for the four port maps.
        fn of<T>(m: &BTreeMap<i64, T>, ports: &std::ops::RangeInclusive<i64>, j: impl Fn(&T) -> Value) -> Value {
            Value::Object(m.range(ports.clone()).map(|(g, v)| (g.to_string(), j(v))).collect())
        }
        let fac = if f < self.facilities.len() && self.configured(f) { self.facilities[f].to_json() } else { Value::Null };
        let fac_meta: Map<String, Value> =
            self.fac_meta.get(&(f as i64)).map(|m| (f.to_string(), Value::Object(m.clone()))).into_iter().collect();
        json!({"facilities": fac,
            "extKeys": of(&self.ext_keys, &ports, |ks| Value::Array(ks.iter().map(ExtKey::json).collect())),
            "panelModels": of(&self.panel_models, &ports, |m| json!(m)),
            "talent": of(&self.talent, &ports, |t| json!({"mic": t.mic, "cough": t.cough})),
            "meta": of(&self.meta, &ports, |m| Value::Object(m.clone())), "facMeta": fac_meta})
    }

    /// Gives the state to save (microcom.json). Why: the host makes the patch from it.
    pub fn state(&self) -> Value {
        let facs: Vec<Value> = (0..self.facilities.len())
            .map(|i| if self.configured(i) { self.facilities[i].to_json() } else { Value::Null })
            .collect();
        json!({"facilities": facs, "extKeys": self.ext_keys_json(), "panelModels": self.panel_models_json(),
            "talent": self.talent_json(), "meta": self.meta_json(), "facMeta": self.fac_meta_json()})
    }

    /// Sets the talent MIC and COUGH from a saved state. Why: the venues' patch carries them.
    pub fn set_talent_state(&mut self, t: Option<&Value>) {
        self.talent = int_map(t, |v| {
            let o = v.as_object()?;
            let b = |k: &str| o.get(k).map(crate::js::truthy);
            Some(Talent { mic: b("mic").unwrap_or(true), cough: b("cough").unwrap_or(false) })
        });
        self.changed_all();
    }

    /// Points the panel of MASTER CONTROL at production `f` (the venues' matrix): new extended keys and facMeta.controls.
    /// Why: the operator picks the venue that MASTER CONTROL controls.
    pub fn set_mcr_venue(&mut self, f: i64) -> Result<(), String> {
        let mc = crate::venues::master_control().filter(|&m| m < self.facilities.len()).ok_or("no MASTER CONTROL production")?;
        if !(0..self.facilities.len() as i64).contains(&f) {
            return Err(format!("production {f} out of range 0..{}", self.facilities.len() - 1));
        }
        let mcr = self.profile.gid(mc as i64, 1).ok_or("no MASTER CONTROL panel")?;
        self.visit(f as usize);
        let keys = crate::demo::mcr_keys(&self.profile, &self.facilities, f as usize);
        self.set_ext_keys(mcr, keys)?;
        let mut cur = self.fac_meta.get(&(mc as i64)).cloned().unwrap_or_default();
        cur.insert("controls".into(), json!(f));
        self.fac_meta.insert(mc as i64, cur.clone());
        self.changed_production(mc);
        self.publish(json!({"t": "facmeta", "facility": mc, "meta": cur}));
        self.log("config", &format!("MASTER CONTROL controls {}", self.fac_meta.get(&f).and_then(|m| m.get("name")).and_then(|n| n.as_str()).unwrap_or("?")), Some(mc as i64));
        self.save_soon();
        Ok(())
    }

    /// Gives true when production `f` has a configuration. Why: the screens mark the empty productions.
    pub fn configured(&self, f: usize) -> bool {
        let c = &self.facilities[f];
        c.size != 0 || !c.keys.is_empty() || !c.epc.is_empty()
    }

    // ---- Events and publish ----------------------------------------------------------------
    /// Adds an entry to the event log and publishes it. Why: the operators see each change.
    pub fn log(&mut self, kind: &str, text: &str, facility: Option<i64>) {
        self.seq += 1;
        let e = LogEntry { id: self.seq, t: now(), kind: kind.into(), text: text.into(), facility };
        let msg = json!({"t": "event", "e": e.json()});
        self.events.push(e);
        if self.events.len() > 1000 {
            self.events.remove(0);
        }
        self.publish(msg);
    }

    /// Puts a message in the outbox. Why: the host gives the outbox to each connection.
    pub fn publish(&mut self, msg: Value) {
        self.outbox.push(msg);
    }

    /// Marks the configuration of production `f` as changed. Why: the next tick sends one broadcast for many changes.
    pub fn changed_config(&mut self, f: usize) {
        self.dirty_config = true;
        self.cfg_changed.insert(f);
    }

    /// Sends the collected configuration broadcast (the first half of a tick): it recomputes the routes, then sends a
    /// `cfgdelta` of each changed production, or one whole snapshot when more than `DELTA_MAX` changed.
    /// Why: many changes in one tick give one broadcast, and one key edit must not send all 150 productions
    /// (Microcom-Simulator#1: 1719 kB before).
    pub fn flush(&mut self) -> bool {
        if !self.dirty_config {
            return false;
        }
        self.dirty_config = false;
        self.recompute(true);
        let changed = std::mem::take(&mut self.cfg_changed);
        if changed.len() > DELTA_MAX {
            let s = self.snapshot();
            self.publish(json!({"t": "snapshot", "state": s}));
        } else {
            for f in changed {
                let d = self.cfg_delta(f);
                self.publish(d);
            }
        }
        true
    }

    /// Runs one ticker step (each 0.15 s). It collects the state broadcasts. Gives true when a save is due now.
    /// Why: `Host::tick` calls it.
    pub fn tick(&mut self) -> bool {
        self.release_idle(now());
        if self.flush() {
            self.save_due = now() + SAVE_DELAY_S;
        }
        if self.save_due != 0.0 && now() > self.save_due {
            self.save_due = 0.0;
            return true;
        }
        false
    }

    /// Sets the save time to `SAVE_DELAY_S` from now. Why: each change must be saved, but not at once.
    fn save_soon(&mut self) {
        self.save_due = now() + SAVE_DELAY_S;
    }

    // ---- Live control ------------------------------------------------------------------------
    /// Presses, latches or releases key `slot` of panel `gid`. Why: the `key` request of a panel or of the screen.
    pub fn key(&mut self, gid: i64, slot: i64, action: &str) -> Result<(), String> {
        let p = self.profile.port(gid)?.clone();
        if action != "release" {
            self.visit(p.facility);
        }
        let k = (gid, slot);
        let before = self.active.contains_key(&k);
        match action {
            "press" if !before => self.active.set(k, "press"),
            "release" if self.active.get(&k) == Some(&"press") => {
                self.active.remove(&k);
            }
            "toggle" if before => {
                self.active.remove(&k);
            }
            "toggle" => self.active.set(k, "latch"),
            _ => {}
        }
        let after = self.active.contains_key(&k);
        if after != before {
            let lbl = self.key_label(gid, slot);
            self.log(
                "key",
                &format!("{} {} {}", p.label, lbl, if after { "ON" } else { "off" }),
                Some(p.facility as i64),
            );
            self.recompute(true);
        }
        Ok(())
    }

    /// Sets external trigger `n` of production `f` on or off. Why: EPC external routes follow the triggers.
    pub fn set_xt(&mut self, f: i64, n: i64, on: bool) {
        let k = (f, n);
        if self.xt.contains(&k) != on {
            if on {
                self.xt.insert(k);
            } else {
                self.xt.remove(&k);
            }
            self.log("xt", &format!("external trigger XT{} {}", pad2(n), if on { "ON" } else { "off" }), Some(f));
            self.recompute(true);
        }
    }

    // ---- DSP chunks (Tap #17) -----------------------------------------------------------------
    /// Marks production `f` as visited: it asks for its DSP chunk, or marks it used. A refused claim logs a fault.
    /// Why (user): "If the user visits the venue it 'ask for a chunk of dsp'"; a key press or a MASTER CONTROL pick is a visit.
    pub fn visit(&mut self, f: usize) {
        let had = self.chunks.holds(f);
        match self.chunks.claim(f, now()) {
            Claim::Granted if !had => self.mix = MixTable::build(&self.profile, &self.routes, &self.chunks),
            Claim::Granted => {}
            Claim::Refused => {
                let text = format!("{}: no DSP for the intercom (budget of {} venues spent)", self.profile.fname(f as i64), self.chunks.budget());
                self.log("fault", &text, Some(f as i64));
            }
        }
    }

    /// Gives back the DSP chunks of the venues with no live key for `chunks::IDLE_S` at time `t`. Their config stays.
    /// Why: an idle venue must not hold DSP; a venue with a key down is never taken.
    pub fn release_idle(&mut self, t: f64) {
        let slice = self.profile.slice;
        let live: HashSet<usize> = self.active.keys().map(|(g, _)| ((g - 1) / slice) as usize).collect();
        if !self.chunks.release_idle(t, |f| live.contains(&f)).is_empty() {
            self.mix = MixTable::build(&self.profile, &self.routes, &self.chunks);
        }
    }

    /// Releases all the keys and triggers. Why: the `clear` request of the operator.
    pub fn clear(&mut self) {
        self.active.clear();
        self.xt.clear();
        self.log("key", "all keys and triggers cleared", None);
        self.recompute(true);
    }

    /// Sets the extended keys of panel `gid`. Why: the `extkeys` request of the screen.
    pub fn set_ext_keys(&mut self, gid: i64, keys: Vec<ExtKey>) -> Result<(), String> {
        let label = self.profile.port(gid)?.label.clone();
        let n = keys.len();
        self.ext_keys.insert(gid, keys);
        self.changed_port(gid);
        let f = self.profile.port(gid)?.facility;
        let drop: Vec<(i64, i64)> = self.active.keys().filter(|(g, s)| *g == gid && *s >= 100).copied().collect();
        for k in drop {
            self.active.remove(&k);
        }
        self.log("config", &format!("{label}: {n} extended keys"), None);
        self.changed_config(f);
        self.save_soon();
        Ok(())
    }

    /// Sets the matrix panel model of port `gid`, or removes it. Why: the `panelmodel` request of the screen.
    pub fn set_panel_model(&mut self, gid: i64, model: Option<String>) -> Result<(), String> {
        if let Some(m) = &model {
            if panel_capacity(m).is_none() {
                return Err(format!("unknown panel model '{m}'"));
            }
        }
        let p = self.profile.port(gid)?.clone();
        let what = model.clone().unwrap_or_else(|| "from MCOM terminal type".into());
        match model {
            Some(m) => self.panel_models.insert(gid, m),
            None => self.panel_models.remove(&gid),
        };
        self.changed_port(gid);
        self.log("config", &format!("{}: panel {what}", p.label), Some(p.facility as i64));
        self.changed_config(p.facility);
        self.save_soon();
        Ok(())
    }

    /// Gives the talent state of port `gid` (default: MIC on, no COUGH). Why: the routing and the station view use it.
    pub fn talent_state(&self, gid: i64) -> Talent {
        self.talent.get(&gid).copied().unwrap_or_default()
    }

    /// Sets MIC and COUGH of a talent port. Why: the `talent` request of a turret or the screen.
    pub fn set_talent(&mut self, gid: i64, mic: Option<bool>, cough: Option<bool>) -> Result<(), String> {
        let p = self.profile.port(gid)?.clone();
        if p.kind != "ifb" {
            return Err(format!("{} is not a talent (IFB/Mic) position", p.label));
        }
        let before = self.talent_state(gid);
        let mut st = before;
        if let Some(m) = mic {
            st.mic = m;
        }
        if let Some(c) = cough {
            st.cough = c;
        }
        if st == before {
            return Ok(());
        }
        self.talent.insert(gid, st);
        self.changed_port(gid);
        let f = Some(p.facility as i64);
        if st.mic != before.mic {
            self.log("talent", &format!("{} mic {}", p.label, if st.mic { "ON" } else { "OFF" }), f);
        }
        if st.cough != before.cough {
            self.log("talent", &format!("{} cough {}", p.label, if st.cough { "down" } else { "up" }), f);
        }
        self.recompute(true);
        Ok(())
    }

    // ---- People and places (MicroCOM 2026) ---------------------------------------------------
    /// Sets the person and place of port `gid`. Why: the `meta` request of the MicroCOM 2026 panels.
    pub fn set_meta(&mut self, gid: i64, meta: &Value) -> Result<(), String> {
        self.profile.port(gid)?;
        let mut cur = self.meta.get(&gid).cloned().unwrap_or_default();
        for (k, v) in obj_of(Some(meta)) {
            if !META_FIELDS.contains(&k.as_str()) {
                return Err(format!("unknown field '{k}'"));
            }
            if k == "location" {
                let mut loc = obj_of(cur.get("location"));
                match &v {
                    Value::Object(o) => {
                        for (lk, lv) in o {
                            if !LOCATION_FIELDS.contains(&lk.as_str()) {
                                return Err(format!("unknown location field '{lk}'"));
                            }
                            loc.insert(lk.clone(), norm(lv.clone()));
                        }
                    }
                    Value::String(s) if !s.is_empty() => return Err("unknown location field '0'".into()),
                    Value::Array(a) if !a.is_empty() => return Err("unknown location field '0'".into()),
                    _ => {}
                }
                cur.insert("location".into(), Value::Object(loc));
            } else if v.is_null() || v.as_str() == Some("") {
                cur.shift_remove(&k);
            } else {
                cur.insert(k, Value::String(py_str(&v).chars().take(64).collect()));
            }
        }
        self.meta.insert(gid, cur.clone());
        self.changed_port(gid);
        self.publish(json!({"t": "meta", "gid": gid, "meta": cur}));
        self.save_soon();
        Ok(())
    }

    /// Sets the place of production `f`. Why: the `facmeta` request of the MicroCOM 2026 map.
    pub fn set_fac_meta(&mut self, f: i64, meta: &Value) -> Result<(), String> {
        if !(f >= 0 && f < self.profile.facilities as i64) {
            return Err("no such production".into());
        }
        let mut cur = self.fac_meta.get(&f).cloned().unwrap_or_default();
        for (k, v) in obj_of(Some(meta)) {
            if !FAC_FIELDS.contains(&k.as_str()) {
                return Err(format!("unknown field '{k}'"));
            }
            cur.insert(k, norm(v));
        }
        self.fac_meta.insert(f, cur.clone());
        self.changed_production(f as usize);
        self.publish(json!({"t": "facmeta", "facility": f, "meta": cur}));
        self.save_soon();
        Ok(())
    }

    // ---- Configuration API (MicroCOM III) ------------------------------------------------------
    /// Gives the configuration of production `f` as JSON. Why: the `getcfg` request of MicroCOM III.
    pub fn get_config(&self, f: i64) -> Result<Value, String> {
        usize::try_from(f)
            .ok()
            .and_then(|i| self.facilities.get(i))
            .map(|c| c.to_json())
            .ok_or_else(|| "list index out of range".into())
    }

    /// Merges changes into the configuration of a production.
    ///
    /// - Maps take {bus: value} (null deletes). Lists and numbers are replaced whole.
    /// - A bad field stops the merge. The fields before it stay changed.
    ///
    /// Why: the `setcfg` request of MicroCOM III.
    pub fn set_config(&mut self, f: i64, changes: &Value) -> Result<(), String> {
        let idx = usize::try_from(f).ok().filter(|&i| i < self.facilities.len()).ok_or("list index out of range")?;
        let ch = obj_of(Some(changes));
        // Marked first: the fields before a bad field stay changed.
        self.changed_production(idx);
        for (field, val) in &ch {
            self.facilities[idx].set_field(field, val, true)?;
        }
        let names: Vec<&str> = ch.keys().map(String::as_str).collect();
        self.log("config", &format!("{} configuration changed: {}", self.profile.fname(f), names.join(", ")), Some(f));
        self.changed_config(idx);
        Ok(())
    }

    /// Computes the routes and relays again and publishes them (and logs the change when `log`).
    /// Why: each change of keys or configuration changes the routes.
    pub fn recompute(&mut self, log: bool) {
        let muted: HashSet<i64> = self.talent.iter().filter(|(_, t)| !t.mic || t.cough).map(|(g, _)| *g).collect();
        let (routes, relays) = compute(&self.profile, &self.facilities, &self.active, &self.xt, &self.ext_keys, &muted);
        if log {
            let changes: Vec<(i64, i64, bool)> = relays
                .iter()
                .filter(|(k, c)| self.relays.get(k).copied().unwrap_or(false) != **c)
                .map(|(k, c)| (k.0, k.1, *c))
                .collect();
            for (f, r, closed) in changes {
                self.log("relay", &format!("relay {r} {}", if closed { "CLOSED" } else { "open" }), Some(f));
            }
        }
        self.routes = routes;
        self.relays = relays;
        self.mix = MixTable::build(&self.profile, &self.routes, &self.chunks);
        let msg = json!({"t": "routes", "routes": self.routes_json(), "relays": self.relay_json(),
            "active": self.active_json(), "xt": self.xt_json(), "talent": self.talent_json()});
        self.publish(msg);
    }
}

/// Gives (route count, live-key count) for the status route. Why: GET /api/microcom and the device list show them.
pub fn counts(e: &Engine) -> (usize, usize) {
    (e.routes.len(), e.active.len())
}
