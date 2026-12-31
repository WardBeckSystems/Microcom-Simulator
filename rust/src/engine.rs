// Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca).
//! The matrix engine: its state and each change of the state.
//!
//! The state: the production configurations, the live key state, routes, relays, the event log and the broadcasts
//! that each connection hears (`outbox`). The views of the state (snapshot, station) are in `views.rs`.
//!
//! Why a separate file: the state and its changes are one job. It is the Rust copy of src/local/engine.ts.
//! `host.rs` calls it for each request and each tick.

use crate::chunks::{Chunks, Claim};
use crate::configuration::FacilityConfiguration;
use crate::javascript::{normalise, python_integer_key, python_string};
use crate::mix::MixTable;
use crate::profile::{pad2, Profile};
use crate::routing::{compute, Active, ExtendedKey, Relays, Routes};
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
/// The fields of a production's place that a client can set. Why: `set_facility_metadata` ignores other fields.
const FACILITY_FIELDS: [&str; 5] = ["name", "site", "building", "lat", "lon"];
/// The delay of a save after a change, in seconds. Why: many changes in a short time give one save.
const SAVE_DELAY_SECONDS: f64 = 1.0;
/// The highest number of an external trigger: one byte, as in an EPC (Electronic Pegboard) row.
const MOST_TRIGGER: i64 = 255;
/// The most productions whose configuration a tick sends as `cfgdelta` messages; more changed productions send one
/// whole snapshot. Why: a delta of one production is ~5 kilobytes (Microcom-Simulator#1), a snapshot of all 150 ~1.7 megabytes, but
/// many deltas at once (a load) cost more than one snapshot.
pub const DELTA_MAXIMUM: usize = 16;

/// Gives the time in seconds since 1970. Why: the event log and the save delay use it.
pub fn now() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|since_epoch| since_epoch.as_secs_f64()).unwrap_or(0.0)
}

/// The state of a talent microphone: `MIC` on and COUGH. Why: the routing mutes the talent microphone from it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Talent {
    pub microphone: bool,
    pub cough: bool,
}

impl Default for Talent {
    fn default() -> Self {
        Talent { microphone: true, cough: false }
    }
}

/// One entry of the event log. Why: the MicroCOM III screen shows the events.
#[derive(Clone, Debug)]
pub struct LogEntry {
    pub id: u64,
    pub time: f64,
    pub kind: String,
    pub text: String,
    pub facility: Option<i64>,
}

impl LogEntry {
    /// Gives the entry as JSON (JavaScript Object Notation). Why: the snapshot and the event broadcast send it.
    pub fn json(&self) -> Value {
        json!({"id": self.id, "t": self.time, "kind": self.kind, "text": self.text, "facility": self.facility})
    }
}

/// What waits to be saved and to be broadcast after a change of configuration.
#[derive(Default)]
pub struct SaveState {
    dirty_configuration: bool,
    /// The productions whose configuration changed since the last broadcast (Microcom-Simulator#1).
    /// Why: `flush` sends a `cfgdelta` of each, not a whole snapshot.
    configuration_changed: BTreeSet<usize>,
    /// The time when a save is due (0: none is).
    pub save_due: f64,
    /// The productions whose saved state changed since the host last made its patch (Microcom-Simulator#1).
    /// Why: the save makes the patch again for these productions only, not for all 150.
    pub changed: BTreeSet<usize>,
}

impl SaveState {
    /// Marks the configuration of `production` as changed. Why: the next tick sends one broadcast for many changes.
    pub fn changed_configuration(&mut self, production: usize) {
        self.dirty_configuration = true;
        self.configuration_changed.insert(production);
    }

    /// Gives the productions whose configuration changed, and forgets them (None: nothing to broadcast).
    fn take_configuration_changes(&mut self) -> Option<BTreeSet<usize>> {
        std::mem::take(&mut self.dirty_configuration).then(|| std::mem::take(&mut self.configuration_changed))
    }

    /// Sets the save time to `SAVE_DELAY_SECONDS` from now. Why: each change must be saved, but not at once.
    pub fn save_soon(&mut self) {
        self.save_due = now() + SAVE_DELAY_SECONDS;
    }

    /// Gives true once when the save time has passed at `time`.
    fn take_due(&mut self, time: f64) -> bool {
        let due = self.save_due != 0.0 && time > self.save_due;
        if due {
            self.save_due = 0.0;
        }
        due
    }
}

/// The event log and the messages that wait for the connections.
#[derive(Default)]
pub struct EventOutbox {
    pub events: Vec<LogEntry>,
    pub sequence: u64,
    /// The messages published since the host last collected them. Each connection hears them.
    pub outbox: Vec<Value>,
}

impl EventOutbox {
    /// Adds an entry to the event log and publishes it. Why: the operators see each change.
    pub fn log(&mut self, kind: &str, text: &str, facility: Option<i64>) {
        self.sequence += 1;
        let entry = LogEntry { id: self.sequence, time: now(), kind: kind.into(), text: text.into(), facility };
        let message = json!({"t": "event", "e": entry.json()});
        self.events.push(entry);
        if self.events.len() > 1000 {
            self.events.remove(0);
        }
        self.publish(message);
    }

    /// Puts a message in the outbox. Why: the host gives the outbox to each connection.
    pub fn publish(&mut self, message: Value) {
        self.outbox.push(message);
    }
}

/// What the operators set on the panels, the people and the places. microcom.json keeps it.
#[derive(Default)]
pub struct PanelSettings {
    pub extended_keys: BTreeMap<i64, Vec<ExtendedKey>>,
    pub panel_models: BTreeMap<i64, String>,
    pub talent: BTreeMap<i64, Talent>,
    pub meta: BTreeMap<i64, Map<String, Value>>,
    pub facility_metadata: BTreeMap<i64, Map<String, Value>>,
}

impl PanelSettings {
    /// Takes the maps of a saved state, on a matrix of `ports` ports. The talent state is not one of them
    /// (`set_talent_state` sets it).
    fn load(&mut self, saved: &Value, ports: i64) {
        self.extended_keys = integer_map(saved.get("extKeys"), |value| extended_keys_of(value, ports).ok());
        self.panel_models = integer_map(saved.get("panelModels"), |value| value.as_str().map(String::from));
        self.meta = integer_map(saved.get("meta"), |value| value.as_object().cloned());
        self.facility_metadata = integer_map(saved.get("facMeta"), |value| value.as_object().cloned());
    }

    /// Gives the talent state of port `global_port_id` (default: `MIC` on, no COUGH). Why: the routing and the station view use it.
    pub fn talent_state(&self, global_port_id: i64) -> Talent {
        self.talent.get(&global_port_id).copied().unwrap_or_default()
    }
}

/// The matrix engine. Why: one value holds the whole state of the matrix.
pub struct Engine {
    pub profile: Profile,
    pub facilities: Vec<FacilityConfiguration>,
    pub active: Active,
    /// The external triggers that are on: (facility, number).
    pub external_triggers: HashSet<(i64, i64)>,
    pub settings: PanelSettings,
    pub routes: Routes,
    pub relays: Relays,
    pub notices: EventOutbox,
    pub save: SaveState,
    /// The venues that hold a DSP (Digital Signal Processing) chunk (Tap #17). Why: only a visited venue costs DSP.
    pub chunks: Chunks,
    /// The crosspoint gains of the active venues, made again after each change (Tap #17). Why: the mix engine reads it.
    pub mix: MixTable,
}

/// Gives a JSON object, or an empty object. Why: saved state can omit a field.
fn object_of(value: Option<&Value>) -> Map<String, Value> {
    value.and_then(|value| value.as_object()).cloned().unwrap_or_default()
}

/// Reads a JSON object with number keys into a map. Why: saved maps are keyed by port.
fn integer_map<Item>(value: Option<&Value>, read: impl Fn(&Value) -> Option<Item>) -> BTreeMap<i64, Item> {
    object_of(value).iter().filter_map(|(key, value)| Some((python_integer_key(key).ok()?, read(value)?))).collect()
}

/// The most characters of a label or of a text of a place. Why: a client sends them, and each of them is kept, saved and
/// sent to every screen.
const MOST_CHARACTERS: usize = 64;
/// The most extended keys of one panel.
const MOST_EXTENDED_KEYS: usize = 1024;

/// Gives the first MOST_CHARACTERS characters of a text.
fn short(text: &str) -> String {
    text.chars().take(MOST_CHARACTERS).collect()
}

/// Gives a value of a place as it is kept: a short text, a number, or nothing. Why: a place has no lists or objects.
fn place_value(value: Value) -> Result<Value, String> {
    match normalise(value) {
        Value::String(text) => Ok(Value::String(short(&text))),
        Value::Array(_) | Value::Object(_) => Err("a place takes a text or a number".into()),
        other => Ok(other),
    }
}

/// Reads a list of extended keys from JSON (`{label, targets, talk?, listen?}` each).
/// Why: the `extkeys` request and the saved state send them as JSON.
pub fn extended_keys_of(value: &Value, ports: i64) -> Result<Vec<ExtendedKey>, String> {
    let list = value.as_array().ok_or("keys must be a list of {label, targets, talk, listen}")?;
    if list.len() > MOST_EXTENDED_KEYS {
        return Err(format!("a panel has at most {MOST_EXTENDED_KEYS} extended keys"));
    }
    list.iter()
        .map(|key| {
            let object = key.as_object().ok_or("keys must be a list of {label, targets, talk, listen}")?;
            let label = match object.get("label") {
                Some(Value::String(text)) => text.clone(),
                Some(value) if !value.is_null() => crate::javascript::javascript_string(value),
                _ => return Err("an extended key needs a label".to_string()),
            };
            let targets = object
                .get("targets")
                .and_then(|target| target.as_array())
                .filter(|targets| targets.len() as i64 <= ports)
                .ok_or("an extended key needs targets: [port, ...]")?
                .iter()
                .map(|target| match target.as_i64() {
                    Some(port) if (1..=ports).contains(&port) => Ok(port),
                    _ => Err(format!("target {target} out of range 1..{ports}")),
                })
                .collect::<Result<Vec<_>, _>>()?;
            let flag = |name: &str| object.get(name).filter(|value| !value.is_null()).map(crate::javascript::truthy);
            Ok(ExtendedKey { label: short(&label), targets, talk: flag("talk"), listen: flag("listen") })
        })
        .collect()
}

impl Engine {
    /// Makes an engine from the saved state, if there is one. Else each production has no configuration.
    /// Why: `Host` makes the engine at start.
    pub fn new(profile: Profile, state: Option<&Value>) -> Engine {
        let production_count = profile.facilities;
        let mut engine = Engine {
            profile,
            facilities: vec![FacilityConfiguration::default(); production_count],
            active: Active::new(),
            external_triggers: HashSet::new(),
            settings: PanelSettings::default(),
            routes: Routes::new(),
            relays: Relays::new(),
            notices: EventOutbox::default(),
            save: SaveState::default(),
            chunks: Chunks::new(production_count),
            mix: MixTable::default(),
        };
        if let Some(saved) = state {
            engine.load(saved);
        }
        engine.recompute(false);
        engine
    }

    // ---- Persistence -------------------------------------------------------------------
    /// Loads a saved state into the engine. Why: the host applies microcom.json at start.
    pub fn load(&mut self, saved: &Value) {
        if let Some(facilities) = saved.get("facilities").and_then(|value| value.as_array()) {
            for (index, facility) in facilities.iter().take(self.facilities.len()).enumerate() {
                if let Some(object) = facility.as_object() {
                    self.facilities[index] = FacilityConfiguration::from_json(object);
                }
            }
        }
        let ports = self.profile.ports;
        self.settings.load(saved, ports);
        self.changed_all();
    }

    /// Marks `production` as changed for the save. Why: the save makes the patch again only for marked productions.
    pub fn changed_production(&mut self, production: usize) {
        self.save.changed.insert(production);
    }

    /// Marks the production of port `global_port_id` as changed for the save. Why: the port maps (people, keys) are saved by port.
    fn changed_port(&mut self, global_port_id: i64) {
        if let Ok(port) = self.profile.port(global_port_id) {
            let facility = port.facility;
            self.save.changed.insert(facility);
        }
    }

    /// Marks every production as changed for the save. Why: a load replaces the whole state.
    pub fn changed_all(&mut self) {
        self.save.changed.extend(0..self.facilities.len());
    }

    /// Gives the saved state of `production` alone: `facilities` is its configuration (or null), `facMeta` its place,
    /// and the port maps hold only its ports. The keys are numbers, as in `state`.
    /// Why: the host makes the patch of one changed production from it (Microcom-Simulator#1), not from the whole state.
    pub fn production_state(&self, production: usize) -> Value {
        let slice_length = self.profile.slice;
        let ports = (production as i64 * slice_length + 1)..=((production as i64 + 1) * slice_length);
        /// Gives the entries of `map` for `ports` as a JSON object keyed by port. Why: one form for the four port maps.
        fn of<Item>(map: &BTreeMap<i64, Item>, ports: &std::ops::RangeInclusive<i64>, to_json: impl Fn(&Item) -> Value) -> Value {
            Value::Object(map.range(ports.clone()).map(|(port, value)| (port.to_string(), to_json(value))).collect())
        }
        let facility_configuration = if production < self.facilities.len() && self.configured(production) { self.facilities[production].to_json() } else { Value::Null };
        let facility_metadata: Map<String, Value> =
            self.settings.facility_metadata.get(&(production as i64)).map(|map| (production.to_string(), Value::Object(map.clone()))).into_iter().collect();
        json!({"facilities": facility_configuration,
            "extKeys": of(&self.settings.extended_keys, &ports, |keys| Value::Array(keys.iter().map(ExtendedKey::json).collect())),
            "panelModels": of(&self.settings.panel_models, &ports, |map| json!(map)),
            "talent": of(&self.settings.talent, &ports, |talent| json!({"mic": talent.microphone, "cough": talent.cough})),
            "meta": of(&self.settings.meta, &ports, |map| Value::Object(map.clone())), "facMeta": facility_metadata})
    }

    /// Gives the state to save (microcom.json). Why: the host makes the patch from it.
    pub fn state(&self) -> Value {
        let configurations: Vec<Value> = (0..self.facilities.len())
            .map(|index| if self.configured(index) { self.facilities[index].to_json() } else { Value::Null })
            .collect();
        json!({"facilities": configurations, "extKeys": self.extended_keys_json(), "panelModels": self.panel_models_json(),
            "talent": self.talent_json(), "meta": self.meta_json(), "facMeta": self.facility_metadata_json()})
    }

    /// Sets the talent `MIC` and COUGH from a saved state. Why: the venues' patch carries them.
    pub fn set_talent_state(&mut self, state: Option<&Value>) {
        self.settings.talent = integer_map(state, |value| {
            let object = value.as_object()?;
            let flag = |name: &str| object.get(name).map(crate::javascript::truthy);
            Some(Talent { microphone: flag("mic").unwrap_or(true), cough: flag("cough").unwrap_or(false) })
        });
        self.changed_all();
    }

    /// Points the panel of MASTER CONTROL at `production` (the venues' matrix): new extended keys and facMeta.controls.
    /// Why: the operator picks the venue that MASTER CONTROL controls.
    pub fn set_master_control_venue(&mut self, production: i64) -> Result<(), String> {
        let master = crate::venues::master_control().filter(|&production| production < self.facilities.len()).ok_or("no MASTER CONTROL production")?;
        if !(0..self.facilities.len() as i64).contains(&production) {
            return Err(format!("production {production} out of range 0..{}", self.facilities.len() - 1));
        }
        let master_control_port = self.profile.global_port_id(master as i64, 1).ok_or("no MASTER CONTROL panel")?;
        self.visit(production as usize);
        let keys = crate::demo::master_control_keys(&self.profile, &self.facilities, production as usize);
        self.set_extended_keys(master_control_port, keys)?;
        let mut current = self.settings.facility_metadata.get(&(master as i64)).cloned().unwrap_or_default();
        current.insert("controls".into(), json!(production));
        self.settings.facility_metadata.insert(master as i64, current.clone());
        self.changed_production(master);
        self.notices.publish(json!({"t": "facmeta", "facility": master, "meta": current}));
        self.notices.log("config", &format!("MASTER CONTROL controls {}", self.settings.facility_metadata.get(&production).and_then(|metadata| metadata.get("name")).and_then(|name| name.as_str()).unwrap_or("?")), Some(master as i64));
        self.save.save_soon();
        Ok(())
    }

    /// Gives true when `production` has a configuration. Why: the screens mark the empty productions.
    pub fn configured(&self, production: usize) -> bool {
        let configuration = &self.facilities[production];
        configuration.size != 0 || !configuration.keys.is_empty() || !configuration.epc.is_empty()
    }

    // ---- Events and publish ----------------------------------------------------------------
    /// Sends the collected configuration broadcast (the first half of a tick): it recomputes the routes, then sends a
    /// `cfgdelta` of each changed production, or one whole snapshot when more than `DELTA_MAXIMUM` changed.
    /// Why: many changes in one tick give one broadcast, and one key edit must not send all 150 productions
    /// (Microcom-Simulator#1: 1719 kilobytes before).
    pub fn flush(&mut self) -> bool {
        let Some(changed) = self.save.take_configuration_changes() else { return false };
        self.recompute(true);
        if changed.len() > DELTA_MAXIMUM {
            let state = self.snapshot();
            self.notices.publish(json!({"t": "snapshot", "state": state}));
        } else {
            for production in changed {
                let delta = self.configuration_delta(production);
                self.notices.publish(delta);
            }
        }
        true
    }

    /// Runs one ticker step (each 0.15 s). It collects the state broadcasts. Gives true when a save is due now.
    /// Why: `Host::tick` calls it.
    pub fn tick(&mut self) -> bool {
        self.release_idle(now());
        if self.flush() {
            self.save.save_soon();
        }
        self.save.take_due(now())
    }

    // ---- Live control ------------------------------------------------------------------------
    /// Presses, latches or releases key `slot` of panel `global_port_id`. Why: the `key` request of a panel or of the screen.
    pub fn key(&mut self, global_port_id: i64, slot: i64, action: &str) -> Result<(), String> {
        let port = self.profile.port(global_port_id)?.clone();
        if action != "release" {
            self.visit(port.facility);
        }
        let key_place = (global_port_id, slot);
        let before = self.active.contains_key(&key_place);
        if !before && !self.has_key(global_port_id, slot) {
            return Ok(());
        }
        match action {
            "press" if !before => self.active.set(key_place, "press"),
            "release" if self.active.get(&key_place) == Some(&"press") => {
                self.active.remove(&key_place);
            }
            "toggle" if before => {
                self.active.remove(&key_place);
            }
            "toggle" => self.active.set(key_place, "latch"),
            _ => {}
        }
        let after = self.active.contains_key(&key_place);
        if after != before {
            let label = self.key_label(global_port_id, slot);
            self.notices.log(
                "key",
                &format!("{} {} {}", port.label, label, if after { "ON" } else { "off" }),
                Some(port.facility as i64),
            );
            self.recompute(true);
        }
        Ok(())
    }

    /// Tells if panel `global_port_id` can have key `slot`: 0 to 99 on the panel, and from 100 on one of its extended
    /// keys. Why: a key that is nowhere must not stay in the list of the keys that are down.
    fn has_key(&self, global_port_id: i64, slot: i64) -> bool {
        match slot - 100 {
            0.. => self.settings.extended_keys.get(&global_port_id).is_some_and(|keys| slot - 100 < keys.len() as i64),
            _ => slot >= 0,
        }
    }

    /// Sets external trigger `number` of `production` on or off. Why: EPC (Electronic Pegboard) external routes follow the triggers.
    /// Errors: there is no such production, or the number is over `MOST_TRIGGER`.
    pub fn set_external_trigger(&mut self, production: i64, number: i64, on: bool) -> Result<(), String> {
        if !(0..self.profile.facilities as i64).contains(&production) {
            return Err("no such production".into());
        }
        if !(0..=MOST_TRIGGER).contains(&number) {
            return Err(format!("an external trigger is 0 to {MOST_TRIGGER}"));
        }
        let trigger = (production, number);
        if self.external_triggers.contains(&trigger) != on {
            if on {
                self.external_triggers.insert(trigger);
            } else {
                self.external_triggers.remove(&trigger);
            }
            self.notices.log("xt", &format!("external trigger XT{} {}", pad2(number), if on { "ON" } else { "off" }), Some(production));
            self.recompute(true);
        }
        Ok(())
    }

    // ---- DSP chunks (Tap #17) -----------------------------------------------------------------
    /// Marks `production` as visited: it asks for its DSP chunk, or marks it used. A refused claim logs a fault.
    /// Why (user): "If the user visits the venue it 'ask for a chunk of dsp'"; a key press or a MASTER CONTROL pick is a visit.
    pub fn visit(&mut self, production: usize) {
        let had = self.chunks.holds(production);
        match self.chunks.claim(production, now()) {
            Claim::Granted if !had => self.mix = MixTable::build(&self.profile, &self.routes, &self.chunks),
            Claim::Granted => {}
            Claim::Refused => {
                let text = format!("{}: no DSP for the intercom (budget of {} venues spent)", self.profile.facility_name(production as i64), self.chunks.budget());
                self.notices.log("fault", &text, Some(production as i64));
            }
        }
    }

    /// Gives back the DSP chunks of the venues with no live key for `chunks::IDLE_SECONDS` at `time`. Their configuration stays.
    /// Why: an idle venue must not hold DSP; a venue with a key down is never taken.
    pub fn release_idle(&mut self, time: f64) {
        let slice = self.profile.slice;
        let live: HashSet<usize> = self.active.keys().map(|(port, _)| ((port - 1) / slice) as usize).collect();
        if !self.chunks.release_idle(time, |production| live.contains(&production)).is_empty() {
            self.mix = MixTable::build(&self.profile, &self.routes, &self.chunks);
        }
    }

    /// Releases all the keys and triggers. Why: the `clear` request of the operator.
    pub fn clear(&mut self) {
        self.active.clear();
        self.external_triggers.clear();
        self.notices.log("key", "all keys and triggers cleared", None);
        self.recompute(true);
    }

    /// Sets the extended keys of panel `global_port_id`. Why: the `extkeys` request of the screen.
    pub fn set_extended_keys(&mut self, global_port_id: i64, keys: Vec<ExtendedKey>) -> Result<(), String> {
        let label = self.profile.port(global_port_id)?.label.clone();
        let key_count = keys.len();
        self.settings.extended_keys.insert(global_port_id, keys);
        self.changed_port(global_port_id);
        let facility = self.profile.port(global_port_id)?.facility;
        let drop: Vec<(i64, i64)> = self.active.keys().filter(|(port, slot)| *port == global_port_id && *slot >= 100).copied().collect();
        for key_place in drop {
            self.active.remove(&key_place);
        }
        self.notices.log("config", &format!("{label}: {key_count} extended keys"), None);
        self.save.changed_configuration(facility);
        self.save.save_soon();
        Ok(())
    }

    /// Sets the matrix panel model of port `global_port_id`, or removes it. Why: the `panelmodel` request of the screen.
    pub fn set_panel_model(&mut self, global_port_id: i64, model: Option<String>) -> Result<(), String> {
        if let Some(model) = &model {
            if panel_capacity(model).is_none() {
                return Err(format!("unknown panel model '{model}'"));
            }
        }
        let port = self.profile.port(global_port_id)?.clone();
        let what = model.clone().unwrap_or_else(|| "from MCOM terminal type".into());
        match model {
            Some(model) => self.settings.panel_models.insert(global_port_id, model),
            None => self.settings.panel_models.remove(&global_port_id),
        };
        self.changed_port(global_port_id);
        self.notices.log("config", &format!("{}: panel {what}", port.label), Some(port.facility as i64));
        self.save.changed_configuration(port.facility);
        self.save.save_soon();
        Ok(())
    }

    /// Sets `MIC` and COUGH of a talent port. Why: the `talent` request of a turret or the screen.
    pub fn set_talent(&mut self, global_port_id: i64, microphone: Option<bool>, cough: Option<bool>) -> Result<(), String> {
        let port = self.profile.port(global_port_id)?.clone();
        if port.kind != "ifb" {
            return Err(format!("{} is not a talent (IFB/Mic) position", port.label));
        }
        let before = self.settings.talent_state(global_port_id);
        let mut state = before;
        if let Some(microphone_on) = microphone {
            state.microphone = microphone_on;
        }
        if let Some(cough_down) = cough {
            state.cough = cough_down;
        }
        if state == before {
            return Ok(());
        }
        self.settings.talent.insert(global_port_id, state);
        self.changed_port(global_port_id);
        let facility = Some(port.facility as i64);
        if state.microphone != before.microphone {
            self.notices.log("talent", &format!("{} mic {}", port.label, if state.microphone { "ON" } else { "OFF" }), facility);
        }
        if state.cough != before.cough {
            self.notices.log("talent", &format!("{} cough {}", port.label, if state.cough { "down" } else { "up" }), facility);
        }
        self.recompute(true);
        Ok(())
    }

    // ---- People and places (MicroCOM 2026) ---------------------------------------------------
    /// Sets the person and place of port `global_port_id`. Why: the `meta` request of the MicroCOM 2026 panels.
    pub fn set_meta(&mut self, global_port_id: i64, meta: &Value) -> Result<(), String> {
        self.profile.port(global_port_id)?;
        let mut current = self.settings.meta.get(&global_port_id).cloned().unwrap_or_default();
        for (key, value) in object_of(Some(meta)) {
            if !META_FIELDS.contains(&key.as_str()) {
                return Err(format!("unknown field '{key}'"));
            }
            if key == "location" {
                let mut location = object_of(current.get("location"));
                match &value {
                    Value::Object(object) => {
                        for (location_key, location_value) in object {
                            if !LOCATION_FIELDS.contains(&location_key.as_str()) {
                                return Err(format!("unknown location field '{location_key}'"));
                            }
                            location.insert(location_key.clone(), place_value(location_value.clone())?);
                        }
                    }
                    Value::String(text) if !text.is_empty() => return Err("unknown location field '0'".into()),
                    Value::Array(array) if !array.is_empty() => return Err("unknown location field '0'".into()),
                    _ => {}
                }
                current.insert("location".into(), Value::Object(location));
            } else if value.is_null() || value.as_str() == Some("") {
                current.shift_remove(&key);
            } else {
                current.insert(key, Value::String(short(&python_string(&value))));
            }
        }
        self.settings.meta.insert(global_port_id, current.clone());
        self.changed_port(global_port_id);
        self.notices.publish(json!({"t": "meta", "gid": global_port_id, "meta": current}));
        self.save.save_soon();
        Ok(())
    }

    /// Sets the place of `production`. Why: the `facmeta` request of the MicroCOM 2026 map.
    pub fn set_facility_metadata(&mut self, production: i64, meta: &Value) -> Result<(), String> {
        if !(production >= 0 && production < self.profile.facilities as i64) {
            return Err("no such production".into());
        }
        let mut current = self.settings.facility_metadata.get(&production).cloned().unwrap_or_default();
        for (key, value) in object_of(Some(meta)) {
            if !FACILITY_FIELDS.contains(&key.as_str()) {
                return Err(format!("unknown field '{key}'"));
            }
            current.insert(key, place_value(value)?);
        }
        self.settings.facility_metadata.insert(production, current.clone());
        self.changed_production(production as usize);
        self.notices.publish(json!({"t": "facmeta", "facility": production, "meta": current}));
        self.save.save_soon();
        Ok(())
    }

    // ---- Configuration API (Application Programming Interface) (MicroCOM III) ------------------------------------------------------
    /// Gives the configuration of `production` as JSON. Why: the `getcfg` request of MicroCOM III.
    pub fn get_configuration(&self, production: i64) -> Result<Value, String> {
        usize::try_from(production)
            .ok()
            .and_then(|index| self.facilities.get(index))
            .map(|configuration| configuration.to_json())
            .ok_or_else(|| "list index out of range".into())
    }

    /// Merges changes into the configuration of a production.
    ///
    /// - Maps take {bus: value} (null deletes). Lists and numbers are replaced whole.
    /// - A bad field stops the merge. The fields before it stay changed.
    ///
    /// Why: the `setcfg` request of MicroCOM III.
    pub fn set_configuration(&mut self, production: i64, changes: &Value) -> Result<(), String> {
        let index = usize::try_from(production).ok().filter(|&position| position < self.facilities.len()).ok_or("list index out of range")?;
        let changed_fields = object_of(Some(changes));
        // Marked first: the fields before a bad field stay changed.
        self.changed_production(index);
        for (field, value) in &changed_fields {
            self.facilities[index].set_field(field, value, true)?;
        }
        let names: Vec<&str> = changed_fields.keys().map(String::as_str).collect();
        self.notices.log("config", &format!("{} configuration changed: {}", self.profile.facility_name(production), names.join(", ")), Some(production));
        self.save.changed_configuration(index);
        Ok(())
    }

    /// Computes the routes and relays again and publishes them (and logs the change when `log`).
    /// Why: each change of keys or configuration changes the routes.
    pub fn recompute(&mut self, log: bool) {
        let muted: HashSet<i64> = self.settings.talent.iter().filter(|(_, talent)| !talent.microphone || talent.cough).map(|(port, _)| *port).collect();
        let (routes, relays) = compute(&self.profile, &self.facilities, &self.active, &self.external_triggers, &self.settings.extended_keys, &muted);
        if log {
            let changes: Vec<(i64, i64, bool)> = relays
                .entries()
                .filter(|(key, closed)| self.relays.get(key).copied().unwrap_or(false) != **closed)
                .map(|(key, closed)| (key.0, key.1, *closed))
                .collect();
            for (facility, relay, closed) in changes {
                self.notices.log("relay", &format!("relay {relay} {}", if closed { "CLOSED" } else { "open" }), Some(facility));
            }
        }
        self.routes = routes;
        self.relays = relays;
        self.mix = MixTable::build(&self.profile, &self.routes, &self.chunks);
        let message = json!({"t": "routes", "routes": self.routes_json(), "relays": self.relay_json(),
            "active": self.active_json(), "xt": self.external_triggers_json(), "talent": self.talent_json()});
        self.notices.publish(message);
    }
}

/// Gives (route count, live-key count) for the status route. Why: GET /api/microcom and the device list show them.
pub fn counts(engine: &Engine) -> (usize, usize) {
    (engine.routes.entry_count(), engine.active.entry_count())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn engine() -> Engine {
        Engine::new(Profile::classic(), None)
    }

    #[test]
    fn a_change_is_saved_once_after_the_delay() {
        let mut engine = engine();
        assert!(!engine.tick(), "nothing changed: no save");
        engine.save.changed_configuration(0);
        let before = now();
        assert!(!engine.tick(), "the save waits for the delay");
        assert!(engine.save.save_due >= before + SAVE_DELAY_SECONDS, "the broadcast of a change asks for a save");
        engine.save.save_due = now() - 1.0;
        assert!(engine.tick(), "the save is due");
        assert!(!engine.tick(), "one change gives one save");
    }

    #[test]
    fn the_texts_of_a_client_are_short() {
        let mut engine = engine();
        let long = "é".repeat(100_000);
        engine.set_meta(1, &json!({"name": long, "location": {"room": long, "x": 3.0}})).unwrap();
        engine.set_facility_metadata(0, &json!({"name": long, "lat": 45.5})).unwrap();
        let length = |value: &Value| value.as_str().unwrap().chars().count();
        let (person, place) = (&engine.settings.meta[&1], &engine.settings.facility_metadata[&0]);
        assert_eq!((length(&person["name"]), length(&person["location"]["room"]), length(&place["name"])), (64, 64, 64));
        assert_eq!((&person["location"]["x"], &place["lat"]), (&json!(3), &json!(45.5)));
        assert!(engine.set_meta(1, &json!({"location": {"room": {"a": [1]}}})).is_err());
        assert!(engine.set_facility_metadata(0, &json!({"site": [long]})).is_err());
        let key = |label: &str| json!({"label": label, "targets": [1, 2]});
        assert_eq!(extended_keys_of(&json!([key(&long)]), 400).unwrap()[0].label.chars().count(), 64);
        assert!(extended_keys_of(&Value::Array(vec![key("A"); 1025]), 400).is_err());
        assert!(extended_keys_of(&json!([{"label": "A", "targets": vec![1; 401]}]), 400).is_err());
    }

    #[test]
    fn a_key_or_a_trigger_that_is_nowhere_is_not_kept() {
        let mut engine = engine();
        for slot in [-1, 100, 5_000_000_000, i64::MAX, i64::MIN + 100] {
            engine.key(1, slot, "toggle").unwrap();
        }
        assert_eq!(engine.active.keys().count(), 0);
        engine.settings.extended_keys.insert(1, extended_keys_of(&json!([{"label": "A", "targets": [2]}]), 400).unwrap());
        for slot in [0, 100, 101] {
            engine.key(1, slot, "toggle").unwrap();
        }
        assert_eq!(engine.active.keys().copied().collect::<Vec<_>>(), [(1, 0), (1, 100)]);
        assert!(engine.set_external_trigger(-1, 1, true).is_err() && engine.set_external_trigger(1_000_000, 1, true).is_err());
        assert!(engine.set_external_trigger(0, -1, true).is_err() && engine.set_external_trigger(0, 1_000_000, true).is_err());
        assert!(engine.set_external_trigger(0, 1, true).is_ok());
        assert_eq!(engine.external_triggers.len(), 1);
    }

    #[test]
    fn a_change_of_configuration_is_broadcast_once() {
        let mut engine = engine();
        engine.save.changed_configuration(0);
        assert!(engine.flush());
        assert!(!engine.flush(), "the broadcast forgets the change");
    }

    #[test]
    fn the_event_log_is_numbered_and_keeps_1000_entries() {
        let mut outbox = EventOutbox::default();
        for _ in 0..1001 {
            outbox.log("config", "entry", None);
        }
        assert_eq!(outbox.sequence, 1001);
        assert_eq!(outbox.events.len(), 1000);
        assert_eq!((outbox.events[0].id, outbox.events[999].id), (2, 1001), "the oldest entry goes first");
    }
}
