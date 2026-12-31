// Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca).
//! The front door of the engine.
//!
//! - It sends hello and the snapshot, and it handles the requests (`handle`).
//! - It filters the messages for one panel (`station_view`).
//! - It loads and saves the state (microcom.json).
//! - It keeps the operator connections that the HTTP (HyperText Transfer Protocol) routes carry (open / send / poll / close). Each connection has
//!   its own queue of broadcasts.
//!
//! Why a separate file: the sessions are one job, apart from the matrix (`engine.rs`). It is the Rust copy of the
//! request handling of the Python engine (server.py) and of src/local/host.ts. `lib.rs` and `plugin.rs` use it.

use crate::demo;
use crate::difference;
use crate::engine::{counts, Engine};
use crate::javascript::{host_number, truthy};
use crate::profile::Profile;
use crate::stable;
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashSet, VecDeque};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// The version of the message set, sent in 'hello' (PROTOCOL in the simulator's src/matrix/types.ts).
/// Why: a client checks that it speaks the same messages. 2: a configuration change sends `cfgdelta` messages, not a
/// whole snapshot (Microcom-Simulator#1).
pub const PROTOCOL: i64 = 2;
/// The engine drops a connection that gets no poll and no send for this time. Why: closed browser tabs send no close.
pub const IDLE: Duration = Duration::from_secs(150);
/// The maximum length of the queue of a connection. A longer queue changes to one new snapshot.
/// Why: a slow client must not fill the memory.
pub const QUEUE_CAP: usize = 500;

/// The requests of the browser engine that this engine does not do (proximity, history, the serial FacilityLink,
/// MCOM (MicroCOM) file import, panel links). Why: the engine answers them with a clear error. `audio` is done: the panel's
/// audio goes in MXL (Media eXchange Layer) flows (`audio.rs`, Tap #17).
pub const NOT_PORTED: [&str; 6] = ["history", "heard", "near", "panellink", "fault", "import"];
/// The requests that a panel-link client can send. Why: a panel must not change the configuration.
const STATION_OPERATIONS: [&str; 8] = ["key", "station", "panellink", "talent", "meta", "history", "heard", "near"];
/// The panel models that see their whole production. Why: a producer panel shows all its production's ports.
const PRODUCER_MODELS: [&str; 1] = ["M2026P"];

/// The role of a client: an operator (admin) or one panel (its global port id). Why: `handle` limits a panel to its own requests.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Role {
    pub admin: bool,
    pub global_port_id: Option<i64>,
}

/// The operator role. Why: the HTTP connections of the MicroCOM III screen are operators.
pub const ADMIN: Role = Role { admin: true, global_port_id: None };

/// Gives the ports that a panel can see: its own port, or its whole production for a producer panel.
/// Why: `station_view` filters the messages to these ports.
pub fn view_scope(engine: &Engine, global_port_id: i64) -> HashSet<i64> {
    if engine.settings.panel_models.get(&global_port_id).map(|model| PRODUCER_MODELS.contains(&model.as_str())).unwrap_or(false) {
        if let Ok(port) = engine.profile.port(global_port_id) {
            let slice_length = engine.profile.slice;
            let facility = port.facility as i64;
            return (0..slice_length).map(|index| facility * slice_length + 1 + index).collect();
        }
    }
    HashSet::from([global_port_id])
}

/// Gives the part of a message that a panel-link client can see, or None for nothing.
/// Why: a panel must not get the data of other panels.
pub fn station_view(message: &Value, global_port_id: i64, scope: &HashSet<i64>) -> Option<Value> {
    let kind = message.get("t").and_then(|kind| kind.as_str()).unwrap_or("");
    let route_ok = |route: &&Value| {
        [0, 1].iter().any(|&end| route.get(end).and_then(|value| value.as_i64()).map(|port| scope.contains(&port)).unwrap_or(false))
    };
    let mine = |entry: &&Value| entry.get(0).and_then(|value| value.as_i64()) == Some(global_port_id);
    let list = |value: Option<&Value>, keep: &dyn Fn(&&Value) -> bool| -> Value {
        Value::Array(value.and_then(|value| value.as_array()).map(|entries| entries.iter().filter(keep).cloned().collect()).unwrap_or_default())
    };
    let in_scope = |map: Option<&Value>| -> Value {
        Value::Object(
            map.and_then(|map| map.as_object())
                .map(|object| {
                    object.iter()
                        .filter(|(key, _)| key.parse::<i64>().map(|port| scope.contains(&port)).unwrap_or(false))
                        .map(|(key, value)| (key.clone(), value.clone()))
                        .collect()
                })
                .unwrap_or_default(),
        )
    };
    match kind {
        "snapshot" => {
            let state = message.get("state")?;
            Some(json!({"t": "snapshot", "state": {
                "profile": state.get("profile"), "ports": state.get("ports"), "facilities": [], "links": [],
                "routes": list(state.get("routes"), &route_ok), "relays": [],
                "active": list(state.get("active"), &mine), "xt": [], "events": [],
                "extKeys": {}, "panelModels": {}, "meta": state.get("meta").cloned().unwrap_or(json!({})),
                "facMeta": state.get("facMeta").cloned().unwrap_or(json!({})), "talent": in_scope(state.get("talent"))}}))
        }
        // A panel's snapshot holds all the ports and no summaries, extended keys or panel models: so does its delta.
        "cfgdelta" => Some(json!({"t": "cfgdelta", "facility": message.get("facility"), "ports": message.get("ports")})),
        "routes" => Some(json!({"t": "routes", "routes": list(message.get("routes"), &route_ok), "relays": [],
            "active": list(message.get("active"), &mine), "xt": [], "talent": in_scope(message.get("talent"))})),
        "meta" | "facmeta" => Some(message.clone()),
        _ => None, // Events and links: for the operator only.
    }
}

/// One operator connection: its queue of broadcasts and the time of its last poll or send.
/// Why: HTTP has no push, so the broadcasts wait in the queue until the next poll.
struct Connection {
    queue: VecDeque<Value>,
    seen: Instant,
}

/// The engine with its connections and its state file. Why: one value holds all that the API (Application Programming Interface) needs.
pub struct Host {
    pub engine: Engine,
    store: Option<PathBuf>,
    connections: BTreeMap<u64, Connection>,
    next_id: u64,
    /// The venues' programming as built, keyed by venue (stable.rs; microcom.json patches it).
    base: Value,
    /// The venue keys of the productions, in order (stable.rs). Why: `saved` keys the state with the same list.
    venue_keys: Vec<String>,
    /// The key of each production: its venue, or "spare.<number>" (stable.rs `production_keys`).
    production_keys: Vec<String>,
    /// `base` in one part for each production (stable.rs `split`). Why: a changed production is compared with its part.
    base_parts: Vec<Value>,
    /// The patch of each production against its part, or None when it has no change (Microcom-Simulator#1).
    /// Why: a save makes the patch again only for the productions that changed (`Engine::changed`).
    patches: Vec<Option<Value>>,
}

/// A save to write: the text of microcom.json, its path and its order number. Why: the ticker writes it after it lets
/// go of the engine lock, so that the disk does not stop the engine (Microcom-Simulator#1).
pub struct SaveJob {
    path: PathBuf,
    text: String,
    sequence: u64,
}

/// The order number of the last save job made. Why: a late write of an older job must not replace a newer file.
static SAVE_SEQUENCE: AtomicU64 = AtomicU64::new(0);
/// The order number of the last job written, for each path. Why: `SaveJob::write` writes only newer jobs.
static WRITTEN: Mutex<BTreeMap<PathBuf, u64>> = Mutex::new(BTreeMap::new());

impl SaveJob {
    /// Writes microcom.json: a new file, then a rename into place. A job older than the last written job is dropped.
    /// Why: a crash during the write must not destroy the old file, and two writes must not run at the same time.
    pub fn write(self) {
        let mut written = WRITTEN.lock().unwrap_or_else(|error| error.into_inner());
        if written.get(&self.path).is_some_and(|&last_written| last_written > self.sequence) {
            return;
        }
        if let Some(folder) = self.path.parent() {
            let _ = std::fs::create_dir_all(folder);
        }
        let temporary = self.path.with_extension("json.tmp");
        match std::fs::write(&temporary, &self.text).and_then(|_| std::fs::rename(&temporary, &self.path)) {
            Ok(()) => drop(written.insert(self.path, self.sequence)),
            Err(error) => wbs_log::warn("microcom", &format!("could not save {}: {error}", self.path.display())),
        }
    }
}

/// The name of the base of the patch in microcom.json: this version of the venues' programming.
/// Why: a patch against another base must not be applied.
pub const BASE: &str = "venues-2";
/// An older base whose patches still apply: venues-2 added the crew and its keys, so a patch of the user's changes keeps.
const KEPT_BASE: &str = "venues-1";

/// Makes an error message {t: 'error', message}. Why: the client shows this message.
fn error_message(message: impl Into<String>) -> Value {
    json!({"t": "error", "message": message.into()})
}

impl Host {
    /// Makes the engine: the venues' programming (built again at each start) with the changes from `store`
    /// (microcom.json: {"base": BASE, "layout": "venue", "patch": …}, difference.rs + stable.rs). An older patch keyed by
    /// production number is loaded the old way and saved again keyed by venue.
    ///
    /// A file of the older whole state (32 productions, the classic demo) goes to microcom.classic.json, and the
    /// venues start clean. Why: `lib.rs` makes the one engine of the Tap with it.
    pub fn new(store: Option<PathBuf>) -> Host {
        Self::with_profile(store, Profile::new())
    }

    /// Makes the engine with a given profile. Why: the tests and the parity test use the classic profile.
    pub fn with_profile(store: Option<PathBuf>, profile: Profile) -> Host {
        let saved: Option<Value> = store
            .as_ref()
            .and_then(|path| std::fs::read_to_string(path).ok())
            .and_then(|text| serde_json::from_str(&text).ok())
            .filter(|value: &Value| value.is_object());
        let mut engine = Engine::new(profile, None);
        let (configurations, extended, models) = demo::build(&engine.profile);
        engine.facilities = configurations;
        engine.settings.extended_keys = extended;
        engine.settings.panel_models = models;
        let (meta, facility_metadata) = demo::build_meta(&engine.profile, &engine.facilities);
        engine.settings.meta = meta;
        engine.settings.facility_metadata = facility_metadata;
        let venue_keys = stable::venue_keys();
        let slice = engine.profile.slice;
        let built = engine.state();
        let base = stable::keyed(&built, &venue_keys, slice);
        let production_count = engine.facilities.len();
        let mut fresh = true;
        let mut convert = false;
        match saved {
            Some(saved_file) if saved_file.get("base").and_then(|base_name| base_name.as_str()).is_some_and(|name| name == BASE || name == KEPT_BASE) => {
                let patch = saved_file.get("patch").cloned().unwrap_or(json!({}));
                // A patch keyed by venue (layout "venue"), or an older one keyed by production number.
                let by_venue = saved_file.get("layout").and_then(|layout| layout.as_str()) == Some(stable::LAYOUT);
                let state = if by_venue {
                    stable::listed(&difference::apply(&base, &patch), &venue_keys, slice, production_count)
                } else {
                    difference::facilities_listed(&difference::apply(&difference::facilities_keyed(&built), &patch), production_count)
                };
                engine.load(&state);
                engine.set_talent_state(state.get("talent"));
                fresh = false;
                if !by_venue {
                    engine.notices.log("config", "microcom.json keyed by production number: saved again keyed by venue", None);
                    convert = true;
                }
            }
            Some(saved_file) => {
                if let Some(path) = &store {
                    let _ = std::fs::write(path.with_file_name("microcom.classic.json"), saved_file.to_string());
                }
                engine.notices.log("config", "an older whole microcom.json set aside as microcom.classic.json", None);
            }
            None => {}
        }
        if fresh {
            engine.notices.log("config", "venue programming loaded for every production", None);
        }
        engine.recompute(false);
        engine.changed_all();
        let production_keys = stable::production_keys(production_count, &venue_keys);
        let base_parts = stable::split(&base, &production_keys);
        let mut host = Host {
            engine,
            store,
            connections: BTreeMap::new(),
            next_id: 1,
            base,
            venue_keys,
            production_keys,
            base_parts,
            patches: vec![None; production_count],
        };
        if fresh || convert {
            host.save();
        } else {
            // The first patch of all productions, at start: later saves make it again only for changed productions.
            host.saved();
        }
        let profile = &host.engine.profile;
        let text = format!(
            "matrix up: {} ports, {} productions x {}; running in the Ward-Beck Audio Tap",
            profile.ports, profile.facilities, profile.slice
        );
        host.engine.notices.log("system", &text, None);
        host.engine.notices.outbox.clear();
        host
    }

    /// Gives the changes from the venues' programming (microcom.json, the .WBS): {"base", "layout", "patch"}, keyed by
    /// venue (stable.rs). It makes the patch again only for the productions that changed since the last call
    /// (`Engine::changed`), and keeps the patch of the others (Microcom-Simulator#1: the whole difference took ~300 milliseconds).
    /// Why: `save` writes it, and the whole-console .WBS file holds it.
    pub fn saved(&mut self) -> Value {
        let slice = self.engine.profile.slice;
        for production in std::mem::take(&mut self.engine.save.changed) {
            let (Some(part), Some(slot)) = (self.base_parts.get(production), self.patches.get_mut(production)) else { continue };
            let now = stable::keyed_production(&self.engine.production_state(production), production, &self.production_keys, slice);
            *slot = difference::difference(&now, part);
        }
        let patch = difference::merge(self.patches.iter().flatten());
        json!({"base": BASE, "layout": stable::LAYOUT, "patch": patch})
    }

    /// Gives the same as `saved`, from the whole state at once. Why: the tests check `saved` against it.
    pub fn saved_full(&self) -> Value {
        let now = stable::keyed(&self.engine.state(), &self.venue_keys, self.engine.profile.slice);
        let patch = difference::difference(&now, &self.base).unwrap_or(json!({}));
        json!({"base": BASE, "layout": stable::LAYOUT, "patch": patch})
    }

    /// Gives the save of the changes to microcom.json, to write with `SaveJob::write` (None: no state file).
    /// Why: the ticker writes it after it lets go of the engine lock.
    pub fn save_job(&mut self) -> Option<SaveJob> {
        let path = self.store.clone()?;
        let text = serde_json::to_string(&self.saved()).unwrap_or_default();
        Some(SaveJob { path, text, sequence: SAVE_SEQUENCE.fetch_add(1, Ordering::Relaxed) + 1 })
    }

    /// Saves the changes to microcom.json at once. Why: the start and the tests save while they hold the engine.
    pub fn save(&mut self) {
        if let Some(job) = self.save_job() {
            job.write();
        }
    }

    /// Handles one request (server.py handle()) and gives the direct reply, if there is one. Errors come back as {t:'error'}.
    /// Why: each client message goes through this one function, as in the Python engine.
    pub fn handle(&mut self, role: Role, message: &Value) -> Result<Option<Value>, String> {
        let kind = message.get("t").and_then(|kind| kind.as_str()).unwrap_or("undefined").to_string();
        let empty = Map::new();
        let fields = message.as_object().unwrap_or(&empty);
        if kind == "audio" {
            return self.audio_message(role, fields).map(Some);
        }
        if !role.admin {
            let global_port_id = host_number(fields.get("gid").unwrap_or(&json!(0)))?;
            if !STATION_OPERATIONS.contains(&kind.as_str()) || Some(global_port_id) != role.global_port_id {
                return Err("this link only operates its own panel".into());
            }
            if kind == "meta"
                && fields.get("meta")
                    .and_then(|metadata| metadata.as_object())
                    .map(|metadata| metadata.keys().any(|name| name != "name" && name != "emoji"))
                    .unwrap_or(false)
            {
                return Err("a panel may only set its own name and emoji".into());
            }
        }
        if NOT_PORTED.contains(&kind.as_str()) {
            return Ok(Some(error_message("not in the Tap engine")));
        }
        let need = |name: &str| fields.get(name).ok_or_else(|| format!("'{name}'"));
        let number_field = |name: &str| need(name).and_then(host_number);
        let engine = &mut self.engine;
        match kind.as_str() {
            "key" => {
                let action = match fields.get("action") {
                    None | Some(Value::Null) => "toggle".to_string(),
                    Some(Value::String(text)) => text.clone(),
                    Some(_) => String::new(),
                };
                engine.key(number_field("gid")?, number_field("slot")?, &action)?;
            }
            "station" => return Ok(Some(json!({"t": "station", "station": engine.station(number_field("gid")?)?}))),
            "meta" => engine.set_meta(number_field("gid")?, need("meta")?)?,
            "facmeta" => engine.set_facility_metadata(number_field("facility")?, need("meta")?)?,
            "getcfg" => {
                let production = number_field("facility")?;
                return Ok(Some(json!({"t": "cfg", "facility": production, "cfg": engine.get_configuration(production)?})));
            }
            "getmeta" => {
                // The people of one production: the operator's snapshot leaves them out (Microcom-Simulator#1).
                let production = number_field("facility")?;
                if !(0..engine.profile.facilities as i64).contains(&production) {
                    return Err("no such production".into());
                }
                return Ok(Some(json!({"t": "metas", "facility": production, "meta": engine.meta_of(production)})));
            }
            "setcfg" => engine.set_configuration(number_field("facility")?, need("changes")?)?,
            "talent" => {
                let flag = |name: &str| fields.get(name).filter(|value| !value.is_null()).map(truthy);
                engine.set_talent(number_field("gid")?, flag("mic"), flag("cough"))?;
            }
            "xt" => {
                let (production, number) = (number_field("facility")?, number_field("n")?);
                engine.set_external_trigger(production, number, truthy(need("on")?))?;
            }
            "clear" => engine.clear(),
            "extkeys" => {
                let global_port_id = number_field("gid")?;
                let keys = crate::engine::extended_keys_of(need("keys")?, engine.profile.ports)?;
                engine.set_extended_keys(global_port_id, keys)?;
            }
            "mcrvenue" => {
                // MASTER CONTROL picks the venue that it controls (user, 2026-12-12: "the operator should be able to
                // change venues for control"). The extended keys of its panel go to the panels and talent of that
                // production.
                let production = number_field("facility")?;
                engine.set_master_control_venue(production)?;
            }
            "panelmodel" => {
                let global_port_id = number_field("gid")?;
                let model = fields.get("model").filter(|value| truthy(value)).map(crate::javascript::javascript_string);
                engine.set_panel_model(global_port_id, model)?;
            }
            _ => return Ok(Some(error_message(format!("unknown request '{kind}'")))),
        }
        Ok(None)
    }

    /// Calls handle() and gives an error as the {t:'error', message} reply that the client sees.
    /// Why: `send` must always give the client an answer.
    pub fn request(&mut self, message: &Value) -> Option<Value> {
        if !message.is_object() {
            return Some(error_message("a message is a JSON object with a 't'"));
        }
        match self.handle(ADMIN, message) {
            Ok(reply) => reply,
            Err(error) => Some(error_message(error)),
        }
    }

    /// Puts each message that the engine published into the queue of each connection.
    /// Why: each operator must get each broadcast.
    pub fn distribute(&mut self) {
        let published = std::mem::take(&mut self.engine.notices.outbox);
        if published.is_empty() {
            return;
        }
        let mut fresh: Option<Value> = None;
        for connection in self.connections.values_mut() {
            connection.queue.extend(published.iter().cloned());
            if connection.queue.len() > QUEUE_CAP {
                // A client that does not poll: one new snapshot holds all that it missed.
                let snapshot = fresh.get_or_insert_with(|| json!({"t": "snapshot", "state": self.engine.snapshot_with(false)}));
                connection.queue.clear();
                connection.queue.push_back(snapshot.clone());
            }
        }
    }

    /// Runs one tick (150 milliseconds): configuration broadcasts, the delayed save, and the drop of idle connections.
    /// It gives the save that is due, to write after the engine lock is let go.
    /// Why: `lib.rs` calls it from the ticker thread; the disk must not hold the engine lock (Microcom-Simulator#1).
    pub fn tick_job(&mut self) -> Option<SaveJob> {
        let job = if self.engine.tick() { self.save_job() } else { None };
        self.distribute();
        self.connections.retain(|_, connection| connection.seen.elapsed() < IDLE);
        job
    }

    /// Runs one tick and writes the save that is due at once. Why: the tests tick with no ticker thread.
    pub fn tick(&mut self) {
        if let Some(job) = self.tick_job() {
            job.write();
        }
    }

    // ---- Operator connections over HTTP -------------------------------------------------------
    /// Opens an operator connection and gives its id, and hello + snapshot. The snapshot leaves out the people; the
    /// client asks for them by production (`getmeta`). Why: POST /api/microcom/open; 1719 kilobytes with the people of all 150
    /// productions (Microcom-Simulator#1).
    pub fn open(&mut self) -> (u64, Vec<Value>) {
        self.distribute();
        let id = self.next_id;
        self.next_id += 1;
        self.connections.insert(id, Connection { queue: VecDeque::new(), seen: Instant::now() });
        let messages = vec![
            json!({"t": "hello", "admin": true, "gid": null, "proto": PROTOCOL}),
            json!({"t": "snapshot", "state": self.engine.snapshot_with(false)}),
        ];
        (id, messages)
    }

    /// Gives the direct reply `first` (if any) and then the queue of connection `id`, and empties the queue.
    /// Why: `send` and `poll` give the same list form.
    fn drain(&mut self, id: u64, first: Option<Value>) -> Option<Vec<Value>> {
        let connection = self.connections.get_mut(&id)?;
        connection.seen = Instant::now();
        let mut messages: Vec<Value> = first.into_iter().collect();
        messages.extend(connection.queue.drain(..));
        Some(messages)
    }

    /// Handles a client message on connection `id` and gives the direct reply first, then its queue (None: no such id).
    /// Why: POST /api/microcom/send.
    pub fn send(&mut self, id: u64, data: &Value) -> Option<Vec<Value>> {
        if !self.connections.contains_key(&id) {
            return None;
        }
        let parsed;
        let data = match data {
            Value::String(text) => {
                parsed = serde_json::from_str::<Value>(text).unwrap_or(Value::Null);
                &parsed
            }
            other => other,
        };
        let reply = self.request(data);
        self.distribute();
        self.drain(id, reply)
    }

    /// Gives the queue of connection `id` (None: no such id). Why: GET /api/microcom/poll.
    pub fn poll(&mut self, id: u64) -> Option<Vec<Value>> {
        self.distribute();
        self.drain(id, None)
    }

    /// Closes connection `id`. Why: POST /api/microcom/close.
    pub fn close(&mut self, id: u64) -> bool {
        self.connections.remove(&id).is_some()
    }

    /// Gives the matrix as a device (GET /api/plugins): its ports, productions, routes and clients.
    /// Why: the plugin list shows the state of the engine.
    pub fn device(&self) -> wbs_plugin::Device {
        let (routes, active) = counts(&self.engine);
        wbs_plugin::Device {
            on: true,
            extra: json!({"ports": self.engine.profile.ports, "productions": self.engine.profile.facilities, "clients": self.connections.len(),
                "routes": routes, "active": active}),
            ..idle_device()
        }
    }

    /// Gives the status of the engine. Why: GET /api/microcom.
    pub fn status(&self) -> Value {
        let (routes, active) = counts(&self.engine);
        json!({"ok": true, "ports": self.engine.profile.ports, "productions": self.engine.profile.facilities,
            "slice": self.engine.profile.slice, "clients": self.connections.len(), "routes": routes, "active": active,
            "proto": PROTOCOL, "dsp": self.dsp()})
    }

    /// Gives the DSP (Digital Signal Processing) chunks: the active venues (0-based), the chunks prepared, the budget, the mix's destinations, and
    /// the flows that carry it (`audio`: outputs and sources).
    /// Why: GET /api/microcom shows what the intercom spends (Tap #17); a fresh Tap shows no venue and no flow.
    pub fn dsp(&self) -> Value {
        let chunks = &self.engine.chunks;
        json!({"venues": chunks.in_use(), "prepared": chunks.prepared(), "budget": chunks.budget(), "dests": self.engine.mix.destinations.len(),
            "audio": crate::audio::status()})
    }

    /// Gives what the intercom mix must carry now: each destination of the mix table with its flow label and sources,
    /// and the ports fed by the sweep (`SUB MIC`, `AUX` of each active venue).
    /// Why: the ticker builds the flows from it after it lets go of the engine lock (`audio::publish`).
    pub fn audio_want(&self) -> crate::audio::Want {
        let profile = &self.engine.profile;
        let destinations = self.engine.mix.destinations.iter()
            .map(|destination| (destination.global_port_id, format!("MICROCOM {}", profile.port(destination.global_port_id).map(|port| port.label.as_str()).unwrap_or("")), destination.sources.clone()))
            .collect();
        let swept = crate::mix::feeds(profile, &self.engine.chunks).into_iter().map(|(port, _)| port).collect();
        crate::audio::Want { destinations, swept }
    }

    /// Handles `audio {on, gid?}`: a panel joins (on) or leaves the intercom audio. Joining is a visit: the venue asks
    /// for its DSP chunk. The reply names the panel's flows: `rx` (its microphone in, written by the page or a receiver) and
    /// `tx` (its speaker out, written while a route feeds it).
    /// Why: the browser engine's `audio` request (src/local/host.ts); in the Tap the audio is in MXL flows, not in the
    /// HTTP session (Tap #17).
    fn audio_message(&mut self, role: Role, fields: &Map<String, Value>) -> Result<Value, String> {
        let global_port_id = match fields.get("gid") {
            Some(value) if !value.is_null() => host_number(value)?,
            _ => role.global_port_id.unwrap_or(0),
        };
        if !role.admin && Some(global_port_id) != role.global_port_id {
            return Err("not your panel".into());
        }
        let on = fields.get("on").and_then(Value::as_bool).unwrap_or(false);
        if !on || global_port_id == 0 {
            return Ok(json!({"t": "audio", "on": false, "gid": null}));
        }
        let facility = self.engine.profile.port(global_port_id)?.facility;
        self.engine.visit(facility);
        Ok(json!({"t": "audio", "on": true, "gid": global_port_id, "rx": crate::audio::receive_flow_id(global_port_id), "tx": crate::audio::output_flow_id(global_port_id)}))
    }
}

/// Gives the MicroCOM III matrix engine as a device that does not run yet. Why: `devices` must not load the engine.
pub fn idle_device() -> wbs_plugin::Device {
    wbs_plugin::Device {
        id: "microcom".into(),
        label: "MICROCOM III".into(),
        kind: "intercom-matrix".into(),
        endpoints: vec!["/api/microcom".into(), "/api/microcom/open".into()],
        ..Default::default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn host() -> Host {
        Host::new(None)
    }

    #[test]
    fn device_the_one_matrix() {
        let device = host().device();
        assert_eq!((device.id.as_str(), device.kind.as_str(), device.on), ("microcom", "intercom-matrix", true));
        assert_eq!(device.extra["ports"], 9600);
        assert_eq!(idle_device().id, "microcom");
    }

    #[test]
    fn opens_with_hello_and_snapshot() {
        let mut host = host();
        let (id, messages) = host.open();
        assert_eq!(messages[0], json!({"t": "hello", "admin": true, "gid": null, "proto": PROTOCOL}));
        assert_eq!(messages[1]["t"], "snapshot");
        assert_eq!(messages[1]["state"]["ports"].as_array().unwrap().len(), 9600);
        assert_eq!(messages[1]["state"]["facilities"].as_array().unwrap().len(), 150);
        assert_eq!((messages[1]["state"]["meta"].clone(), messages[1]["state"]["metaOnDemand"].clone()), (json!({}), json!(true)));
        // The people of one production come on demand.
        let reply = host.send(id, &json!({"t": "getmeta", "facility": 2})).unwrap();
        assert_eq!(reply[0]["t"], "metas");
        let people = reply[0]["meta"].as_object().unwrap();
        assert!(!people.is_empty() && people.keys().all(|port| (129..=192).contains(&port.parse::<i64>().unwrap())), "{people:?}");
        assert_eq!(host.send(id, &json!({"t": "getmeta", "facility": 150})).unwrap()[0]["t"], "error");
        assert_eq!(host.poll(id).unwrap(), Vec::<Value>::new());
        assert_eq!(host.status()["clients"], 1);
    }

    /// Tap #17: a fresh Tap spends no DSP on the intercom; a key press asks for its venue's chunk and puts the route in
    /// the mix; `SUB MIC` and `AUX` are fed but routed nowhere.
    #[test]
    fn dsp_only_for_a_visited_venue() {
        let mut host = host();
        assert_eq!(host.status()["dsp"], json!({"venues": [], "prepared": 0, "budget": 150, "dests": 0, "audio": {"outs": [], "sources": []}}));
        assert_eq!(host.audio_want(), crate::audio::Want::default(), "nothing to carry: no flow, no thread");
        let (connection, _) = host.open();
        host.send(connection, &json!({"t": "key", "gid": 1, "slot": 0, "action": "toggle"})).unwrap();
        let dsp = host.status()["dsp"].clone();
        assert_eq!((dsp["venues"].clone(), dsp["prepared"].clone()), (json!([0]), json!(2)));
        let engine = &host.engine;
        let fed: Vec<i64> = engine.mix.destinations.iter().map(|destination| destination.global_port_id).collect();
        assert!(!fed.is_empty(), "the key's route is in the mix");
        assert!(fed.iter().all(|&port| engine.profile.port(port).unwrap().facility == 0), "only the visited venue");
        let inputs: Vec<i64> = crate::mix::feeds(&engine.profile, &engine.chunks).iter().map(|feed| feed.0).collect();
        assert_eq!(inputs, [crate::venues::SUB_MICROPHONE, crate::venues::AUXILIARY]);
        assert!(engine.mix.destinations.iter().all(|destination| destination.sources.iter().all(|source| !inputs.contains(&source.0))), "SUB MIC and AUX go nowhere");
        let want = host.audio_want();
        assert_eq!(want.destinations.iter().map(|destination| destination.0).collect::<Vec<_>>(), fed);
        assert!(want.destinations[0].1.starts_with("MICROCOM "), "{}", want.destinations[0].1);
        assert_eq!(want.swept, inputs);
    }

    /// Tap #17: `audio` joins a panel: its venue claims a chunk, and the reply names the panel's flows.
    #[test]
    fn audio_joins_a_panel_and_names_its_flows() {
        let mut host = host();
        let (connection, _) = host.open();
        let global_port_id = 3 * 64 + 2;
        let reply = host.send(connection, &json!({"t": "audio", "on": true, "gid": global_port_id})).unwrap();
        assert_eq!(reply[0], json!({"t": "audio", "on": true, "gid": global_port_id, "rx": format!("wbs-microcom-rx-{global_port_id}"), "tx": format!("wbs-microcom-{global_port_id}")}));
        assert_eq!(host.status()["dsp"]["venues"], json!([3]));
        let reply = host.send(connection, &json!({"t": "audio", "on": false})).unwrap();
        assert_eq!(reply[0], json!({"t": "audio", "on": false, "gid": null}));
        assert!(host.handle(Role { admin: false, global_port_id: Some(1) }, &json!({"t": "audio", "on": true, "gid": 2})).is_err(), "not your panel");
    }

    #[test]
    fn reply_first_then_broadcasts() {
        let mut host = host();
        let (first, _) = host.open();
        let (second, _) = host.open();
        let messages = host.send(first, &json!({"t": "station", "gid": 1})).unwrap();
        assert_eq!(messages.len(), 1);
        assert_eq!(messages[0]["t"], "station");
        let messages = host.send(first, &json!({"t": "key", "gid": 1, "slot": 0, "action": "toggle"})).unwrap();
        let kinds: Vec<&str> = messages.iter().map(|message| message["t"].as_str().unwrap()).collect();
        assert_eq!(kinds, ["event", "routes"]);
        let other = host.poll(second).unwrap();
        assert_eq!(other.len(), 2);
        // A direct reply goes first, before the queue.
        let messages = host.send(first, &json!({"t": "setcfg", "facility": 0, "changes": {"bogus": 1}})).unwrap();
        assert_eq!(messages[0], json!({"t": "error", "message": "unknown configuration field 'bogus'"}));
        let messages = host.send(first, &json!({"t": "history", "gid": 2})).unwrap();
        assert_eq!(messages[0], json!({"t": "error", "message": "not in the Tap engine"}));
        let messages = host.send(first, &json!({"t": "station"})).unwrap();
        assert_eq!(messages[0], json!({"t": "error", "message": "'gid'"}));
        assert!(host.send(99, &json!({"t": "clear"})).is_none());
        assert!(host.poll(99).is_none());
        assert!(host.close(first));
        assert!(!host.close(first));
    }

    #[test]
    fn configuration_changes_broadcast_on_the_tick() {
        let mut host = host();
        let (id, _) = host.open();
        host.send(id, &json!({"t": "setcfg", "facility": 0, "changes": {"mnemonic": {"13": "NEW1"}}})).unwrap();
        host.tick();
        let messages = host.poll(id).unwrap();
        let kinds: Vec<&str> = messages.iter().map(|message| message["t"].as_str().unwrap()).collect();
        assert_eq!(kinds, ["routes", "cfgdelta"]);
        assert_eq!(messages[1]["facility"], 0);
        assert_eq!(messages[1]["ports"][12][3], "NEW1");
        assert_eq!(messages[1]["ports"].as_array().unwrap().len(), 64, "one production's ports");
        assert_eq!(messages[1]["fac"]["id"], 0);
    }

    /// Microcom-Simulator#1: the snapshot at open with each `cfgdelta` applied equals the snapshot after the changes.
    /// Why: a client keeps its state from the deltas alone.
    #[test]
    fn deltas_applied_give_the_new_snapshot() {
        let mut host = host();
        let (id, messages) = host.open();
        let mut client_snapshot = messages[1]["state"].clone();
        let keys: Vec<Value> = (0..40).map(|index| if index < 3 { json!([1 + index, 0xe0]) } else { json!([0, 0]) }).collect();
        for message in [
            json!({"t": "setcfg", "facility": 3, "changes": {"mnemonic": {"13": "NEW1"}, "keys": {"14": keys}}}),
            json!({"t": "extkeys", "gid": 5 * 64 + 2, "keys": [{"label": "TEST", "targets": [1], "talk": true}]}),
            json!({"t": "panelmodel", "gid": 5 * 64 + 3, "model": "M7864"}),
            json!({"t": "panelmodel", "gid": 1, "model": null}),
            json!({"t": "setcfg", "facility": 7, "changes": {"overlay": {"5": "OVL"}}}),
        ] {
            let replies = host.send(id, &message).unwrap();
            assert!(replies.iter().all(|reply| reply["t"] != "error"), "{message} gives {replies:?}");
        }
        host.tick();
        let mut delta_count = 0;
        for message in host.poll(id).unwrap() {
            match message["t"].as_str() {
                Some("cfgdelta") => {
                    apply_delta(&mut client_snapshot, &message, host.engine.profile.slice);
                    delta_count += 1;
                }
                Some("snapshot") => panic!("a whole snapshot for {delta_count} productions"),
                _ => {}
            }
        }
        assert_eq!(delta_count, 4, "productions 0, 3, 5 and 7");
        let now = host.engine.snapshot();
        for part in ["ports", "facilities", "extKeys", "panelModels"] {
            assert_eq!(client_snapshot[part], now[part], "{part}");
        }
        // More than DELTA_MAXIMUM productions at once: one snapshot.
        for production in 0..=crate::engine::DELTA_MAXIMUM as i64 {
            host.send(id, &json!({"t": "setcfg", "facility": production, "changes": {"mnemonic": {"13": "MANY"}}})).unwrap();
        }
        host.tick();
        let kinds: Vec<String> = host.poll(id).unwrap().iter().filter(|message| message["t"] != "event").map(|message| message["t"].as_str().unwrap().to_string()).collect();
        assert_eq!(kinds, ["routes", "snapshot"]);
    }

    /// Applies a `cfgdelta` to a snapshot as a client does. Why: the test checks that the deltas are whole.
    fn apply_delta(client_snapshot: &mut Value, delta: &Value, slice: i64) {
        let production = delta["facility"].as_i64().unwrap();
        let first_port = production * slice + 1;
        let end_port = first_port + slice;
        for (index, port) in delta["ports"].as_array().unwrap().iter().enumerate() {
            client_snapshot["ports"][(production * slice) as usize + index] = port.clone();
        }
        client_snapshot["facilities"][production as usize] = delta["fac"].clone();
        for part in ["extKeys", "panelModels"] {
            let object = client_snapshot[part].as_object_mut().unwrap();
            object.retain(|port, _| !(first_port..end_port).contains(&port.parse::<i64>().unwrap()));
            for (port, value) in delta[part].as_object().unwrap() {
                object.insert(port.clone(), value.clone());
            }
        }
    }

    #[test]
    fn a_full_queue_becomes_one_snapshot() {
        let mut host = host();
        let (id, _) = host.open();
        let (sender, _) = host.open();
        for index in 0..(QUEUE_CAP / 2 + 10) {
            host.send(sender, &json!({"t": "key", "gid": 1, "slot": index % 2, "action": "toggle"})).unwrap();
        }
        let messages = host.poll(id).unwrap();
        assert!(messages.len() <= QUEUE_CAP);
        assert_eq!(messages.iter().filter(|message| message["t"] == "snapshot").count(), 1);
        assert_eq!(messages[0]["t"], "snapshot");
    }

    #[test]
    fn idle_connections_are_dropped() {
        let mut host = host();
        let (old, _) = host.open();
        let (live, _) = host.open();
        let back = Instant::now().checked_sub(IDLE + Duration::from_secs(1)).expect("a monotonic clock past 151 s");
        host.connections.get_mut(&old).unwrap().seen = back;
        host.tick();
        assert!(host.poll(old).is_none());
        assert!(host.poll(live).is_some());
        assert_eq!(host.status()["clients"], 1);
    }

    #[test]
    fn productions_are_the_venues() {
        let mut host = host();
        let engine = &host.engine;
        let venue_list = crate::venues::all();
        assert!(venue_list.len() > 100 && venue_list.len() <= 150, "{} venues", venue_list.len());
        assert_eq!(engine.settings.facility_metadata[&0]["name"], json!(venue_list[0].name));
        assert_eq!(engine.facilities[0].mnemonic[&1].trim(), venue_list[0].ports[0].0);
        assert_eq!(engine.settings.facility_metadata[&149]["name"], "SPARE 150");
        // `SUB MIC` and `AUX`: in each venue, with the descending sweep as source, routed nowhere.
        for production in 0..venue_list.len() as i64 {
            assert_eq!(engine.facilities[production as usize].mnemonic[&33].trim(), "SUBM");
            assert_eq!(engine.facilities[production as usize].mnemonic[&34].trim(), "AUX");
            assert_eq!(engine.settings.meta[&(production * 64 + 33)]["source"], "SWEEP DN");
        }
        assert!(engine.routes.is_empty(), "no audio routed to any venue");
        // The saved file holds only the changes: nothing yet.
        assert_eq!(host.saved(), json!({"base": BASE, "layout": "venue", "patch": {}}));
    }

    #[test]
    fn master_control_picks_its_venue() {
        let mut host = host();
        let master = crate::venues::master_control().unwrap() as i64;
        let master_control_port = master * 64 + 1;
        assert_eq!(host.engine.settings.extended_keys[&master_control_port][0].targets, vec![1]);
        host.request(&json!({"t": "mcrvenue", "facility": 3}));
        assert_eq!(host.engine.settings.extended_keys[&master_control_port][0].targets, vec![3 * 64 + 1]);
        assert_eq!(host.engine.settings.facility_metadata[&master]["controls"], 3);
        let saved = host.saved().to_string();
        assert!(saved.len() < 4000, "the patch is small: {saved}");
        assert!(host.request(&json!({"t": "mcrvenue", "facility": 150})).is_some());
    }

    #[test]
    fn saves_and_loads() {
        let folder = std::env::temp_dir().join(format!("wbs-microcom-test-{}", std::process::id()));
        let path = folder.join("microcom.json");
        let _ = std::fs::remove_file(&path);
        let mut host = Host::new(Some(path.clone()));
        assert!(path.exists(), "the demo programming is saved at once");
        host.request(&json!({"t": "panelmodel", "gid": 3, "model": "M7864"}));
        host.request(&json!({"t": "meta", "gid": 7, "meta": {"name": "Pat Q"}}));
        // Ward-Beck-Audio-Tap#18: MASTER CONTROL's venue, an edited key, a crosspoint and a talent come back too.
        let master = crate::venues::master_control().unwrap() as i64;
        assert!(host.request(&json!({"t": "mcrvenue", "facility": 5})).is_none());
        let keys = json!([{"label": "TEST", "targets": [2 * 64 + 1], "talk": true, "listen": false}]);
        assert!(host.request(&json!({"t": "extkeys", "gid": 2 * 64 + 2, "keys": keys})).is_none());
        let changes = json!({"mnemonic": {"13": "XPT1"}, "keys": {"1": [[2, 3]]}});
        assert!(host.request(&json!({"t": "setcfg", "facility": 2, "changes": changes})).is_none());
        assert!(host.request(&json!({"t": "talent", "gid": 2 * 64 + 25, "mic": false, "cough": true})).is_none());
        host.save();
        let again = Host::new(Some(path.clone()));
        assert_eq!(again.engine.settings.panel_models.get(&3).map(String::as_str), Some("M7864"));
        assert_eq!(again.engine.settings.meta[&7]["name"], "Pat Q");
        assert_eq!(again.engine.settings.facility_metadata[&master]["controls"], 5, "MASTER CONTROL's venue");
        assert_eq!(again.engine.settings.extended_keys[&(master * 64 + 1)][0].targets, vec![5 * 64 + 1]);
        assert_eq!(again.engine.settings.extended_keys[&(2 * 64 + 2)][0].label, "TEST");
        assert_eq!(again.engine.facilities[2].mnemonic[&13].trim(), "XPT1");
        assert_eq!(again.engine.facilities[2].keys[&1], vec![[2, 3]]);
        let talent = again.engine.settings.talent_state(2 * 64 + 25);
        assert_eq!((talent.microphone, talent.cough), (false, true), "the talent's MIC and COUGH");
        for part in ["facilities", "extKeys", "panelModels", "talent", "meta", "facMeta"] {
            if let (Some(reloaded), Some(original)) =
                (again.engine.state()[part].as_object().cloned(), host.engine.state()[part].as_object().cloned())
            {
                for (port, value) in &reloaded {
                    assert_eq!(Some(value), original.get(port), "{part} {port} differs after a reload");
                }
            }
            assert!(again.engine.state()[part] == host.engine.state()[part], "{part} differs after a reload");
        }
        let _ = std::fs::remove_dir_all(&folder);
    }

    #[test]
    fn saves_keyed_by_venue_and_converts_an_older_file() {
        let mut host = host();
        host.request(&json!({"t": "meta", "gid": 7, "meta": {"name": "Pat Q"}}));
        let saved = host.saved();
        let venue = &crate::venues::all()[0];
        let venue_port = format!("{}.{}/7", venue.rack, venue.key);
        assert_eq!(saved["patch"]["meta"][&venue_port]["name"], "Pat Q", "keyed by venue: {saved}");
        // An older microcom.json (no layout: keyed by production number) loads, and is saved again keyed by venue.
        let folder = std::env::temp_dir().join(format!("wbs-microcom-old-{}", std::process::id()));
        let path = folder.join("microcom.json");
        let _ = std::fs::create_dir_all(&folder);
        std::fs::write(&path, json!({"base": BASE, "patch": {"meta": {"7": {"name": {"$": null}, "who": "old"}}}}).to_string()).unwrap();
        let again = Host::new(Some(path.clone()));
        assert_eq!(again.engine.settings.meta[&7]["who"], "old");
        let file: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(file["layout"], "venue");
        assert_eq!(file["patch"]["meta"][&venue_port]["who"], "old");
        let _ = std::fs::remove_dir_all(&folder);
    }

    #[test]
    fn old_whole_file_is_set_aside() {
        // A .WBS from before 2026-12-12 holds the whole classic state (32 productions, no "base").
        let folder = std::env::temp_dir().join(format!("wbs-microcom-classic-{}", std::process::id()));
        let path = folder.join("microcom.json");
        let _ = std::fs::create_dir_all(&folder);
        let classic = Host::with_profile(None, Profile::classic()).engine.state();
        std::fs::write(&path, classic.to_string()).unwrap();
        let mut set_aside = Host::new(Some(path.clone()));
        let aside: Value = serde_json::from_str(&std::fs::read_to_string(folder.join("microcom.classic.json")).unwrap()).unwrap();
        assert_eq!(aside, classic, "the old file is kept whole for a manual recovery");
        assert_eq!(set_aside.saved(), json!({"base": BASE, "layout": "venue", "patch": {}}), "the venues start clean");
        assert_eq!(set_aside.engine.state(), host().engine.state());
        let file: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(file["base"], BASE, "microcom.json is a venues' patch again");
        let _ = std::fs::remove_dir_all(&folder);
    }

    /// Gives the shape of a JSON (JavaScript Object Notation) value: one "path:type" line per field. Object keys that are numbers become "#",
    /// and the keys at `wild` depths become "*"; list items share one path "[]".
    /// Why: the shape of the venues' programming changes only when its form changes, not when a venue is added.
    fn shape(value: &Value, path: &str, depth: usize, wild: &[usize], out: &mut std::collections::BTreeSet<String>) {
        match value {
            Value::Object(object) => {
                out.insert(format!("{path}:object"));
                for (key, item) in object {
                    let key = if wild.contains(&depth) { "*" } else if key.parse::<i64>().is_ok() { "#" } else { key.as_str() };
                    shape(item, &format!("{path}/{key}"), depth + 1, wild, out);
                }
            }
            Value::Array(array) => {
                out.insert(format!("{path}:array"));
                for item in array {
                    shape(item, &format!("{path}[]"), depth + 1, wild, out);
                }
            }
            Value::Null => {}
            Value::Bool(_) => drop(out.insert(format!("{path}:bool"))),
            Value::Number(_) => drop(out.insert(format!("{path}:number"))),
            Value::String(_) => drop(out.insert(format!("{path}:string"))),
        }
    }

    /// Gives the FNV-1a hash of a text. Why: a short fixed number in the test, the same on every machine.
    fn fnv(text: &str) -> u64 {
        text.bytes().fold(0xcbf2_9ce4_8422_2325, |hash, byte| (hash ^ byte as u64).wrapping_mul(0x0100_0000_01b3))
    }

    /// The shape of the venues' programming that BASE "venues-1" names.
    const BASE_SHAPE: u64 = 10840223715721850800;

    #[test]
    fn base_names_the_shape_of_the_venues() {
        // Ward-Beck-Audio-Tap#18: a saved patch is laid on the venues' programming named by BASE. When the form of
        // that programming changes, an old patch must not be laid on it.
        let host = host();
        let mut lines = std::collections::BTreeSet::new();
        // Depth 1 holds the venue keys of each field ("sports.x", "sports.x/7").
        shape(&host.base, "", 0, &[1], &mut lines);
        let text = lines.into_iter().collect::<Vec<_>>().join("\n");
        assert_eq!(
            fnv(&text),
            BASE_SHAPE,
            "the form of the venues' programming changed. Bump BASE in rust/src/host.rs and src/local/host.ts, \
             then set BASE_SHAPE to the new hash. The shape:\n{text}"
        );
    }

    #[test]
    fn the_patch_per_production_is_the_whole_patch() {
        // Microcom-Simulator#1: `saved` makes the patch again only for changed productions. After each kind of change,
        // it must equal the patch of the whole state.
        let mut host = host();
        let master = crate::venues::master_control().unwrap() as i64;
        let edits = [
            json!({"t": "setcfg", "facility": 2, "changes": {"mnemonic": {"13": "XPT1"}, "keys": {"1": [[2, 3]]}}}),
            json!({"t": "meta", "gid": 7, "meta": {"name": "Pat Q", "location": {"seat": "4"}}}),
            json!({"t": "meta", "gid": 7, "meta": {"name": ""}}),
            json!({"t": "facmeta", "facility": 149, "meta": {"name": "LAST"}}),
            json!({"t": "panelmodel", "gid": 3, "model": "M7864"}),
            json!({"t": "panelmodel", "gid": 3, "model": null}),
            json!({"t": "extkeys", "gid": 2 * 64 + 2, "keys": [{"label": "TEST", "targets": [1], "talk": true}]}),
            json!({"t": "talent", "gid": 2 * 64 + 25, "mic": false}),
            json!({"t": "mcrvenue", "facility": 6}),
            json!({"t": "mcrvenue", "facility": 0}),
            json!({"t": "setcfg", "facility": 5, "changes": {"mnemonic": {"13": "OK"}, "bogus": 1}}),
        ];
        for edit in &edits {
            host.request(edit);
            assert_eq!(host.saved(), host.saved_full(), "after {edit}");
        }
        assert_eq!(host.engine.settings.facility_metadata[&master]["controls"], 0);
        assert!(host.engine.save.changed.is_empty(), "saved() took the changed productions");
        // A load marks every production.
        let state = host.engine.state();
        host.engine.load(&state);
        assert_eq!(host.engine.save.changed.len(), 150);
        assert_eq!(host.saved(), host.saved_full());
    }

    /// Gives the time of `work` in milliseconds and its result. Why: the bench prints each time.
    fn timed<Output>(work: impl FnOnce() -> Output) -> (f64, Output) {
        let started = Instant::now();
        let result = work();
        (started.elapsed().as_secs_f64() * 1000.0, result)
    }

    #[test]
    #[ignore = "a bench: cargo test -p wbs-microcom --release -- --ignored --nocapture"]
    fn bench_venues_matrix() {
        // Microcom-Simulator#1: the sizes and times at 150 productions.
        let (new_time, mut host) = timed(|| Host::new(Some(std::env::temp_dir().join("wbs-microcom-bench/microcom.json"))));
        let (snapshot_time, snapshot_text) = timed(|| host.engine.snapshot().to_string());
        let parts = host.engine.snapshot();
        let sizes: Vec<String> = parts.as_object().unwrap().iter().map(|(key, value)| format!("{key} {} kB", value.to_string().len() / 1000)).collect();
        println!("snapshot parts: {}", sizes.join(", "));
        let (state_time, _) = timed(|| host.engine.state());
        let (full_time, _) = timed(|| host.saved_full());
        host.request(&json!({"t": "setcfg", "facility": 3, "changes": {"mnemonic": {"13": "NEW1"}}}));
        let (saved_time, _) = timed(|| host.saved());
        host.request(&json!({"t": "meta", "gid": 3 * 64 + 5, "meta": {"name": "Pat Q"}}));
        host.tick();
        host.engine.save.save_due = 1.0;
        let (tick_time, job) = timed(|| host.tick_job());
        let (id, first) = host.open();
        let opened: usize = first.iter().map(|message| message.to_string().len()).sum();
        host.send(id, &json!({"t": "setcfg", "facility": 4, "changes": {"mnemonic": {"13": "NEW2"}}})).unwrap();
        host.tick();
        let sent: usize = host.poll(id).unwrap().iter().map(|message| message.to_string().len()).sum();
        println!(
            "new {new_time:.0} ms | snapshot {} kB in {snapshot_time:.0} ms | state {state_time:.0} ms | full diff {full_time:.0} ms | \
             saved after one edit {saved_time:.1} ms | tick with the save under the lock {tick_time:.1} ms (job: {}) | \
             broadcast after one edit {} kB | open (hello + snapshot, people on demand) {} kB",
            snapshot_text.len() / 1000,
            job.is_some(),
            sent / 1000,
            opened / 1000
        );
        assert!(job.is_some(), "a save was due");
        assert!(sent < 50_000, "the broadcast after one edit is {} kB", sent / 1000);
        assert!(opened < 800_000, "open gives {} kB", opened / 1000);
        assert!(saved_time < 20.0, "saved() after one edit takes {saved_time:.1} ms");
        assert!(tick_time < 20.0, "the tick holds the lock {tick_time:.1} ms");
        let _ = std::fs::remove_dir_all(std::env::temp_dir().join("wbs-microcom-bench"));
    }

    #[test]
    fn base_is_the_same_in_the_browser_engine() {
        let typescript = include_str!("../../src/local/host.ts");
        assert!(typescript.contains(&format!("export const BASE = '{BASE}';")), "BASE differs in src/local/host.ts");
    }
}
