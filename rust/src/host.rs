// Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca).
//! The front door of the engine.
//!
//! - It sends hello and the snapshot, and it handles the requests (`handle`).
//! - It filters the messages for one panel (`station_view`).
//! - It loads and saves the state (microcom.json).
//! - It keeps the operator connections that the HTTP routes carry (open / send / poll / close). Each connection has
//!   its own queue of broadcasts.
//!
//! Why a separate file: the sessions are one job, apart from the matrix (`engine.rs`). It is the Rust copy of the
//! request handling of the Python engine (server.py) and of src/local/host.ts. `lib.rs` and `plugin.rs` use it.

use crate::demo;
use crate::diff;
use crate::engine::{counts, Engine};
use crate::js::{host_num, truthy};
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
/// MCOM file import, panel links). Why: the engine answers them with a clear error. `audio` is done: the panel's
/// audio goes in MXL flows (`audio.rs`, Tap #17).
pub const NOT_PORTED: [&str; 6] = ["history", "heard", "near", "panellink", "fault", "import"];
/// The requests that a panel-link client can send. Why: a panel must not change the configuration.
const STATION_OPS: [&str; 8] = ["key", "station", "panellink", "talent", "meta", "history", "heard", "near"];
/// The panel models that see their whole production. Why: a producer panel shows all its production's ports.
const PRODUCER_MODELS: [&str; 1] = ["M2026P"];

/// The role of a client: an operator (admin) or one panel (gid). Why: `handle` limits a panel to its own requests.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Role {
    pub admin: bool,
    pub gid: Option<i64>,
}

/// The operator role. Why: the HTTP connections of the MicroCOM III screen are operators.
pub const ADMIN: Role = Role { admin: true, gid: None };

/// Gives the ports that a panel can see: its own port, or its whole production for a producer panel.
/// Why: `station_view` filters the messages to these ports.
pub fn view_scope(engine: &Engine, gid: i64) -> HashSet<i64> {
    if engine.panel_models.get(&gid).map(|m| PRODUCER_MODELS.contains(&m.as_str())).unwrap_or(false) {
        if let Ok(p) = engine.profile.port(gid) {
            let n = engine.profile.slice;
            let f = p.facility as i64;
            return (0..n).map(|i| f * n + 1 + i).collect();
        }
    }
    HashSet::from([gid])
}

/// Gives the part of a message that a panel-link client can see, or None for nothing.
/// Why: a panel must not get the data of other panels.
pub fn station_view(msg: &Value, gid: i64, scope: &HashSet<i64>) -> Option<Value> {
    let t = msg.get("t").and_then(|t| t.as_str()).unwrap_or("");
    let route_ok = |r: &&Value| {
        [0, 1].iter().any(|&i| r.get(i).and_then(|v| v.as_i64()).map(|g| scope.contains(&g)).unwrap_or(false))
    };
    let mine = |a: &&Value| a.get(0).and_then(|v| v.as_i64()) == Some(gid);
    let list = |v: Option<&Value>, keep: &dyn Fn(&&Value) -> bool| -> Value {
        Value::Array(v.and_then(|v| v.as_array()).map(|a| a.iter().filter(keep).cloned().collect()).unwrap_or_default())
    };
    let in_scope = |d: Option<&Value>| -> Value {
        Value::Object(
            d.and_then(|d| d.as_object())
                .map(|o| {
                    o.iter()
                        .filter(|(k, _)| k.parse::<i64>().map(|g| scope.contains(&g)).unwrap_or(false))
                        .map(|(k, v)| (k.clone(), v.clone()))
                        .collect()
                })
                .unwrap_or_default(),
        )
    };
    match t {
        "snapshot" => {
            let st = msg.get("state")?;
            Some(json!({"t": "snapshot", "state": {
                "profile": st.get("profile"), "ports": st.get("ports"), "facilities": [], "links": [],
                "routes": list(st.get("routes"), &route_ok), "relays": [],
                "active": list(st.get("active"), &mine), "xt": [], "events": [],
                "extKeys": {}, "panelModels": {}, "meta": st.get("meta").cloned().unwrap_or(json!({})),
                "facMeta": st.get("facMeta").cloned().unwrap_or(json!({})), "talent": in_scope(st.get("talent"))}}))
        }
        // A panel's snapshot holds all the ports and no summaries, extended keys or panel models: so does its delta.
        "cfgdelta" => Some(json!({"t": "cfgdelta", "facility": msg.get("facility"), "ports": msg.get("ports")})),
        "routes" => Some(json!({"t": "routes", "routes": list(msg.get("routes"), &route_ok), "relays": [],
            "active": list(msg.get("active"), &mine), "xt": [], "talent": in_scope(msg.get("talent"))})),
        "meta" | "facmeta" => Some(msg.clone()),
        _ => None, // Events and links: for the operator only.
    }
}

/// One operator connection: its queue of broadcasts and the time of its last poll or send.
/// Why: HTTP has no push, so the broadcasts wait in the queue until the next poll.
struct Conn {
    queue: VecDeque<Value>,
    seen: Instant,
}

/// The engine with its connections and its state file. Why: one value holds all that the API needs.
pub struct Host {
    pub engine: Engine,
    store: Option<PathBuf>,
    conns: BTreeMap<u64, Conn>,
    next_id: u64,
    /// The venues' programming as built, keyed by venue (stable.rs; microcom.json patches it).
    base: Value,
    /// The venue keys of the productions, in order (stable.rs). Why: `saved` keys the state with the same list.
    venue_keys: Vec<String>,
    /// The key of each production: its venue, or "spare.<n>" (stable.rs `production_keys`).
    prod_keys: Vec<String>,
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
    seq: u64,
}

/// The order number of the last save job made. Why: a late write of an older job must not replace a newer file.
static SAVE_SEQ: AtomicU64 = AtomicU64::new(0);
/// The order number of the last job written, for each path. Why: `SaveJob::write` writes only newer jobs.
static WRITTEN: Mutex<BTreeMap<PathBuf, u64>> = Mutex::new(BTreeMap::new());

impl SaveJob {
    /// Writes microcom.json: a new file, then a rename into place. A job older than the last written job is dropped.
    /// Why: a crash during the write must not destroy the old file, and two writes must not run at the same time.
    pub fn write(self) {
        let mut written = WRITTEN.lock().unwrap_or_else(|e| e.into_inner());
        if written.get(&self.path).is_some_and(|&s| s > self.seq) {
            return;
        }
        if let Some(dir) = self.path.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let tmp = self.path.with_extension("json.tmp");
        match std::fs::write(&tmp, &self.text).and_then(|_| std::fs::rename(&tmp, &self.path)) {
            Ok(()) => drop(written.insert(self.path, self.seq)),
            Err(e) => wbs_log::warn("microcom", &format!("could not save {}: {e}", self.path.display())),
        }
    }
}

/// The name of the base of the patch in microcom.json: this version of the venues' programming.
/// Why: a patch against another base must not be applied.
pub const BASE: &str = "venues-1";

/// Makes an error message {t: 'error', message}. Why: the client shows this message.
fn err(message: impl Into<String>) -> Value {
    json!({"t": "error", "message": message.into()})
}

impl Host {
    /// Makes the engine: the venues' programming (built again at each start) with the changes from `store`
    /// (microcom.json: {"base": BASE, "layout": "venue", "patch": …}, diff.rs + stable.rs). An older patch keyed by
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
            .and_then(|p| std::fs::read_to_string(p).ok())
            .and_then(|t| serde_json::from_str(&t).ok())
            .filter(|v: &Value| v.is_object());
        let mut engine = Engine::new(profile, None);
        let (facs, ext, models) = demo::build(&engine.profile);
        engine.facilities = facs;
        engine.ext_keys = ext;
        engine.panel_models = models;
        let (meta, fac_meta) = demo::build_meta(&engine.profile, &engine.facilities);
        engine.meta = meta;
        engine.fac_meta = fac_meta;
        let venue_keys = stable::venue_keys();
        let slice = engine.profile.slice;
        let built = engine.state();
        let base = stable::keyed(&built, &venue_keys, slice);
        let n = engine.facilities.len();
        let mut fresh = true;
        let mut convert = false;
        match saved {
            Some(s) if s.get("base").and_then(|b| b.as_str()) == Some(BASE) => {
                let patch = s.get("patch").cloned().unwrap_or(json!({}));
                // A patch keyed by venue (layout "venue"), or an older one keyed by production number.
                let by_venue = s.get("layout").and_then(|l| l.as_str()) == Some(stable::LAYOUT);
                let state = if by_venue {
                    stable::listed(&diff::apply(&base, &patch), &venue_keys, slice, n)
                } else {
                    diff::facilities_listed(&diff::apply(&diff::facilities_keyed(&built), &patch), n)
                };
                engine.load(&state);
                engine.set_talent_state(state.get("talent"));
                fresh = false;
                if !by_venue {
                    engine.log("config", "microcom.json keyed by production number: saved again keyed by venue", None);
                    convert = true;
                }
            }
            Some(s) => {
                if let Some(p) = &store {
                    let _ = std::fs::write(p.with_file_name("microcom.classic.json"), s.to_string());
                }
                engine.log("config", "an older whole microcom.json set aside as microcom.classic.json", None);
            }
            None => {}
        }
        if fresh {
            engine.log("config", "venue programming loaded for every production", None);
        }
        engine.recompute(false);
        engine.changed_all();
        let prod_keys = stable::production_keys(n, &venue_keys);
        let base_parts = stable::split(&base, &prod_keys);
        let mut host = Host {
            engine,
            store,
            conns: BTreeMap::new(),
            next_id: 1,
            base,
            venue_keys,
            prod_keys,
            base_parts,
            patches: vec![None; n],
        };
        if fresh || convert {
            host.save();
        } else {
            // The first patch of all productions, at start: later saves make it again only for changed productions.
            host.saved();
        }
        let p = &host.engine.profile;
        let text = format!(
            "matrix up: {} ports, {} productions x {}; running in the Ward-Beck Audio Tap",
            p.ports, p.facilities, p.slice
        );
        host.engine.log("system", &text, None);
        host.engine.outbox.clear();
        host
    }

    /// Gives the changes from the venues' programming (microcom.json, the .WBS): {"base", "layout", "patch"}, keyed by
    /// venue (stable.rs). It makes the patch again only for the productions that changed since the last call
    /// (`Engine::changed`), and keeps the patch of the others (Microcom-Simulator#1: the whole diff took ~300 ms).
    /// Why: `save` writes it, and the whole-console .WBS file holds it.
    pub fn saved(&mut self) -> Value {
        let slice = self.engine.profile.slice;
        for f in std::mem::take(&mut self.engine.changed) {
            let (Some(part), Some(slot)) = (self.base_parts.get(f), self.patches.get_mut(f)) else { continue };
            let now = stable::keyed_production(&self.engine.production_state(f), f, &self.prod_keys, slice);
            *slot = diff::diff(&now, part);
        }
        let patch = diff::merge(self.patches.iter().flatten());
        json!({"base": BASE, "layout": stable::LAYOUT, "patch": patch})
    }

    /// Gives the same as `saved`, from the whole state at once. Why: the tests check `saved` against it.
    pub fn saved_full(&self) -> Value {
        let now = stable::keyed(&self.engine.state(), &self.venue_keys, self.engine.profile.slice);
        let patch = diff::diff(&now, &self.base).unwrap_or(json!({}));
        json!({"base": BASE, "layout": stable::LAYOUT, "patch": patch})
    }

    /// Gives the save of the changes to microcom.json, to write with `SaveJob::write` (None: no state file).
    /// Why: the ticker writes it after it lets go of the engine lock.
    pub fn save_job(&mut self) -> Option<SaveJob> {
        let path = self.store.clone()?;
        let text = serde_json::to_string(&self.saved()).unwrap_or_default();
        Some(SaveJob { path, text, seq: SAVE_SEQ.fetch_add(1, Ordering::Relaxed) + 1 })
    }

    /// Saves the changes to microcom.json at once. Why: the start and the tests save while they hold the engine.
    pub fn save(&mut self) {
        if let Some(job) = self.save_job() {
            job.write();
        }
    }

    /// Handles one request (server.py handle()) and gives the direct reply, if there is one. Errors come back as {t:'error'}.
    /// Why: each client message goes through this one function, as in the Python engine.
    pub fn handle(&mut self, role: Role, msg: &Value) -> Result<Option<Value>, String> {
        let t = msg.get("t").and_then(|t| t.as_str()).unwrap_or("undefined").to_string();
        let empty = Map::new();
        let o = msg.as_object().unwrap_or(&empty);
        if t == "audio" {
            return self.audio_msg(role, o).map(Some);
        }
        if !role.admin {
            let gid = host_num(o.get("gid").unwrap_or(&json!(0)))?;
            if !STATION_OPS.contains(&t.as_str()) || Some(gid) != role.gid {
                return Err("this link only operates its own panel".into());
            }
            if t == "meta"
                && o.get("meta")
                    .and_then(|m| m.as_object())
                    .map(|m| m.keys().any(|k| k != "name" && k != "emoji"))
                    .unwrap_or(false)
            {
                return Err("a panel may only set its own name and emoji".into());
            }
        }
        if NOT_PORTED.contains(&t.as_str()) {
            return Ok(Some(err("not in the Tap engine")));
        }
        let need = |k: &str| o.get(k).ok_or_else(|| format!("'{k}'"));
        let num = |k: &str| need(k).and_then(host_num);
        let e = &mut self.engine;
        match t.as_str() {
            "key" => {
                let action = match o.get("action") {
                    None | Some(Value::Null) => "toggle".to_string(),
                    Some(Value::String(s)) => s.clone(),
                    Some(_) => String::new(),
                };
                e.key(num("gid")?, num("slot")?, &action)?;
            }
            "station" => return Ok(Some(json!({"t": "station", "station": e.station(num("gid")?)?}))),
            "meta" => e.set_meta(num("gid")?, need("meta")?)?,
            "facmeta" => e.set_fac_meta(num("facility")?, need("meta")?)?,
            "getcfg" => {
                let f = num("facility")?;
                return Ok(Some(json!({"t": "cfg", "facility": f, "cfg": e.get_config(f)?})));
            }
            "getmeta" => {
                // The people of one production: the operator's snapshot leaves them out (Microcom-Simulator#1).
                let f = num("facility")?;
                if !(0..e.profile.facilities as i64).contains(&f) {
                    return Err("no such production".into());
                }
                return Ok(Some(json!({"t": "metas", "facility": f, "meta": e.meta_of(f)})));
            }
            "setcfg" => e.set_config(num("facility")?, need("changes")?)?,
            "talent" => {
                let flag = |k: &str| o.get(k).filter(|v| !v.is_null()).map(truthy);
                e.set_talent(num("gid")?, flag("mic"), flag("cough"))?;
            }
            "xt" => {
                let (f, n) = (num("facility")?, num("n")?);
                e.set_xt(f, n, truthy(need("on")?));
            }
            "clear" => e.clear(),
            "extkeys" => {
                let gid = num("gid")?;
                let keys = crate::engine::ext_keys_of(need("keys")?, e.profile.ports)?;
                e.set_ext_keys(gid, keys)?;
            }
            "mcrvenue" => {
                // MASTER CONTROL picks the venue that it controls (user, 2026-12-12: "the operator should be able to
                // change venues for control"). The extended keys of its panel go to the panels and talent of that
                // production.
                let f = num("facility")?;
                e.set_mcr_venue(f)?;
            }
            "panelmodel" => {
                let gid = num("gid")?;
                let model = o.get("model").filter(|m| truthy(m)).map(crate::js::js_string);
                e.set_panel_model(gid, model)?;
            }
            _ => return Ok(Some(err(format!("unknown request '{t}'")))),
        }
        Ok(None)
    }

    /// Calls handle() and gives an error as the {t:'error', message} reply that the client sees.
    /// Why: `send` must always give the client an answer.
    pub fn request(&mut self, msg: &Value) -> Option<Value> {
        if !msg.is_object() {
            return Some(err("a message is a JSON object with a 't'"));
        }
        match self.handle(ADMIN, msg) {
            Ok(r) => r,
            Err(e) => Some(err(e)),
        }
    }

    /// Puts each message that the engine published into the queue of each connection.
    /// Why: each operator must get each broadcast.
    pub fn distribute(&mut self) {
        let out = std::mem::take(&mut self.engine.outbox);
        if out.is_empty() {
            return;
        }
        let mut fresh: Option<Value> = None;
        for c in self.conns.values_mut() {
            c.queue.extend(out.iter().cloned());
            if c.queue.len() > QUEUE_CAP {
                // A client that does not poll: one new snapshot holds all that it missed.
                let s = fresh.get_or_insert_with(|| json!({"t": "snapshot", "state": self.engine.snapshot_with(false)}));
                c.queue.clear();
                c.queue.push_back(s.clone());
            }
        }
    }

    /// Runs one tick (150 ms): configuration broadcasts, the delayed save, and the drop of idle connections.
    /// It gives the save that is due, to write after the engine lock is let go.
    /// Why: `lib.rs` calls it from the ticker thread; the disk must not hold the engine lock (Microcom-Simulator#1).
    pub fn tick_job(&mut self) -> Option<SaveJob> {
        let job = if self.engine.tick() { self.save_job() } else { None };
        self.distribute();
        self.conns.retain(|_, c| c.seen.elapsed() < IDLE);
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
    /// client asks for them by production (`getmeta`). Why: POST /api/microcom/open; 1719 kB with the people of all 150
    /// productions (Microcom-Simulator#1).
    pub fn open(&mut self) -> (u64, Vec<Value>) {
        self.distribute();
        let id = self.next_id;
        self.next_id += 1;
        self.conns.insert(id, Conn { queue: VecDeque::new(), seen: Instant::now() });
        let msgs = vec![
            json!({"t": "hello", "admin": true, "gid": null, "proto": PROTOCOL}),
            json!({"t": "snapshot", "state": self.engine.snapshot_with(false)}),
        ];
        (id, msgs)
    }

    /// Gives the direct reply `first` (if any) and then the queue of connection `id`, and empties the queue.
    /// Why: `send` and `poll` give the same list form.
    fn drain(&mut self, id: u64, first: Option<Value>) -> Option<Vec<Value>> {
        let c = self.conns.get_mut(&id)?;
        c.seen = Instant::now();
        let mut msgs: Vec<Value> = first.into_iter().collect();
        msgs.extend(c.queue.drain(..));
        Some(msgs)
    }

    /// Handles a client message on connection `id` and gives the direct reply first, then its queue (None: no such id).
    /// Why: POST /api/microcom/send.
    pub fn send(&mut self, id: u64, data: &Value) -> Option<Vec<Value>> {
        if !self.conns.contains_key(&id) {
            return None;
        }
        let parsed;
        let data = match data {
            Value::String(s) => {
                parsed = serde_json::from_str::<Value>(s).unwrap_or(Value::Null);
                &parsed
            }
            d => d,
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
        self.conns.remove(&id).is_some()
    }

    /// Gives the matrix as a device (GET /api/plugins): its ports, productions, routes and clients.
    /// Why: the plugin list shows the state of the engine.
    pub fn device(&self) -> wbs_plugin::Device {
        let (routes, active) = counts(&self.engine);
        wbs_plugin::Device {
            on: true,
            extra: json!({"ports": self.engine.profile.ports, "productions": self.engine.profile.facilities, "clients": self.conns.len(),
                "routes": routes, "active": active}),
            ..idle_device()
        }
    }

    /// Gives the status of the engine. Why: GET /api/microcom.
    pub fn status(&self) -> Value {
        let (routes, active) = counts(&self.engine);
        json!({"ok": true, "ports": self.engine.profile.ports, "productions": self.engine.profile.facilities,
            "slice": self.engine.profile.slice, "clients": self.conns.len(), "routes": routes, "active": active,
            "proto": PROTOCOL, "dsp": self.dsp()})
    }

    /// Gives the DSP chunks: the active venues (0-based), the chunks prepared, the budget, the mix's destinations, and
    /// the flows that carry it (`audio`: outputs and sources).
    /// Why: GET /api/microcom shows what the intercom spends (Tap #17); a fresh Tap shows no venue and no flow.
    pub fn dsp(&self) -> Value {
        let c = &self.engine.chunks;
        json!({"venues": c.in_use(), "prepared": c.prepared(), "budget": c.budget(), "dests": self.engine.mix.dests.len(),
            "audio": crate::audio::status()})
    }

    /// Gives what the intercom mix must carry now: each destination of the mix table with its flow label and sources,
    /// and the ports fed by the sweep (SUB MIC, AUX of each active venue).
    /// Why: the ticker builds the flows from it after it lets go of the engine lock (`audio::publish`).
    pub fn audio_want(&self) -> crate::audio::Want {
        let p = &self.engine.profile;
        let dests = self.engine.mix.dests.iter()
            .map(|d| (d.gid, format!("MICROCOM {}", p.port(d.gid).map(|x| x.label.as_str()).unwrap_or("")), d.sources.clone()))
            .collect();
        let swept = crate::mix::feeds(p, &self.engine.chunks).into_iter().map(|(g, _)| g).collect();
        crate::audio::Want { dests, swept }
    }

    /// Handles `audio` {on, gid?}: a panel joins (on) or leaves the intercom audio. Joining is a visit: the venue asks
    /// for its DSP chunk. The reply names the panel's flows: `rx` (its mic in, written by the page or a receiver) and
    /// `tx` (its speaker out, written while a route feeds it).
    /// Why: the browser engine's `audio` request (src/local/host.ts); in the Tap the audio is in MXL flows, not in the
    /// HTTP session (Tap #17).
    fn audio_msg(&mut self, role: Role, o: &Map<String, Value>) -> Result<Value, String> {
        let gid = match o.get("gid") {
            Some(g) if !g.is_null() => host_num(g)?,
            _ => role.gid.unwrap_or(0),
        };
        if !role.admin && Some(gid) != role.gid {
            return Err("not your panel".into());
        }
        let on = o.get("on").and_then(Value::as_bool).unwrap_or(false);
        if !on || gid == 0 {
            return Ok(json!({"t": "audio", "on": false, "gid": null}));
        }
        let f = self.engine.profile.port(gid)?.facility;
        self.engine.visit(f);
        Ok(json!({"t": "audio", "on": true, "gid": gid, "rx": crate::audio::rx_id(gid), "tx": crate::audio::out_id(gid)}))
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
        let d = host().device();
        assert_eq!((d.id.as_str(), d.kind.as_str(), d.on), ("microcom", "intercom-matrix", true));
        assert_eq!(d.extra["ports"], 9600);
        assert_eq!(idle_device().id, "microcom");
    }

    #[test]
    fn opens_with_hello_and_snapshot() {
        let mut h = host();
        let (id, msgs) = h.open();
        assert_eq!(msgs[0], json!({"t": "hello", "admin": true, "gid": null, "proto": PROTOCOL}));
        assert_eq!(msgs[1]["t"], "snapshot");
        assert_eq!(msgs[1]["state"]["ports"].as_array().unwrap().len(), 9600);
        assert_eq!(msgs[1]["state"]["facilities"].as_array().unwrap().len(), 150);
        assert_eq!((msgs[1]["state"]["meta"].clone(), msgs[1]["state"]["metaOnDemand"].clone()), (json!({}), json!(true)));
        // The people of one production come on demand.
        let m = h.send(id, &json!({"t": "getmeta", "facility": 2})).unwrap();
        assert_eq!(m[0]["t"], "metas");
        let ppl = m[0]["meta"].as_object().unwrap();
        assert!(!ppl.is_empty() && ppl.keys().all(|g| (129..=192).contains(&g.parse::<i64>().unwrap())), "{ppl:?}");
        assert_eq!(h.send(id, &json!({"t": "getmeta", "facility": 150})).unwrap()[0]["t"], "error");
        assert_eq!(h.poll(id).unwrap(), Vec::<Value>::new());
        assert_eq!(h.status()["clients"], 1);
    }

    /// Tap #17: a fresh Tap spends no DSP on the intercom; a key press asks for its venue's chunk and puts the route in
    /// the mix; SUB MIC and AUX are fed but routed nowhere.
    #[test]
    fn dsp_only_for_a_visited_venue() {
        let mut h = host();
        assert_eq!(h.status()["dsp"], json!({"venues": [], "prepared": 0, "budget": 150, "dests": 0, "audio": {"outs": [], "sources": []}}));
        assert_eq!(h.audio_want(), crate::audio::Want::default(), "nothing to carry: no flow, no thread");
        let (a, _) = h.open();
        h.send(a, &json!({"t": "key", "gid": 1, "slot": 0, "action": "toggle"})).unwrap();
        let dsp = h.status()["dsp"].clone();
        assert_eq!((dsp["venues"].clone(), dsp["prepared"].clone()), (json!([0]), json!(2)));
        let e = &h.engine;
        let fed: Vec<i64> = e.mix.dests.iter().map(|d| d.gid).collect();
        assert!(!fed.is_empty(), "the key's route is in the mix");
        assert!(fed.iter().all(|&g| e.profile.port(g).unwrap().facility == 0), "only the visited venue");
        let inputs: Vec<i64> = crate::mix::feeds(&e.profile, &e.chunks).iter().map(|f| f.0).collect();
        assert_eq!(inputs, [crate::venues::SUB_MIC, crate::venues::AUX]);
        assert!(e.mix.dests.iter().all(|d| d.sources.iter().all(|s| !inputs.contains(&s.0))), "SUB MIC and AUX go nowhere");
        let w = h.audio_want();
        assert_eq!(w.dests.iter().map(|d| d.0).collect::<Vec<_>>(), fed);
        assert!(w.dests[0].1.starts_with("MICROCOM "), "{}", w.dests[0].1);
        assert_eq!(w.swept, inputs);
    }

    /// Tap #17: `audio` joins a panel: its venue claims a chunk, and the reply names the panel's flows.
    #[test]
    fn audio_joins_a_panel_and_names_its_flows() {
        let mut h = host();
        let (a, _) = h.open();
        let gid = 3 * 64 + 2;
        let m = h.send(a, &json!({"t": "audio", "on": true, "gid": gid})).unwrap();
        assert_eq!(m[0], json!({"t": "audio", "on": true, "gid": gid, "rx": format!("wbs-microcom-rx-{gid}"), "tx": format!("wbs-microcom-{gid}")}));
        assert_eq!(h.status()["dsp"]["venues"], json!([3]));
        let m = h.send(a, &json!({"t": "audio", "on": false})).unwrap();
        assert_eq!(m[0], json!({"t": "audio", "on": false, "gid": null}));
        assert!(h.handle(Role { admin: false, gid: Some(1) }, &json!({"t": "audio", "on": true, "gid": 2})).is_err(), "not your panel");
    }

    #[test]
    fn reply_first_then_broadcasts() {
        let mut h = host();
        let (a, _) = h.open();
        let (b, _) = h.open();
        let msgs = h.send(a, &json!({"t": "station", "gid": 1})).unwrap();
        assert_eq!(msgs.len(), 1);
        assert_eq!(msgs[0]["t"], "station");
        let msgs = h.send(a, &json!({"t": "key", "gid": 1, "slot": 0, "action": "toggle"})).unwrap();
        let ts: Vec<&str> = msgs.iter().map(|m| m["t"].as_str().unwrap()).collect();
        assert_eq!(ts, ["event", "routes"]);
        let other = h.poll(b).unwrap();
        assert_eq!(other.len(), 2);
        // A direct reply goes first, before the queue.
        let msgs = h.send(a, &json!({"t": "setcfg", "facility": 0, "changes": {"bogus": 1}})).unwrap();
        assert_eq!(msgs[0], json!({"t": "error", "message": "unknown configuration field 'bogus'"}));
        let msgs = h.send(a, &json!({"t": "history", "gid": 2})).unwrap();
        assert_eq!(msgs[0], json!({"t": "error", "message": "not in the Tap engine"}));
        let msgs = h.send(a, &json!({"t": "station"})).unwrap();
        assert_eq!(msgs[0], json!({"t": "error", "message": "'gid'"}));
        assert!(h.send(99, &json!({"t": "clear"})).is_none());
        assert!(h.poll(99).is_none());
        assert!(h.close(a));
        assert!(!h.close(a));
    }

    #[test]
    fn config_changes_broadcast_on_the_tick() {
        let mut h = host();
        let (id, _) = h.open();
        h.send(id, &json!({"t": "setcfg", "facility": 0, "changes": {"mnemonic": {"13": "NEW1"}}})).unwrap();
        h.tick();
        let msgs = h.poll(id).unwrap();
        let ts: Vec<&str> = msgs.iter().map(|m| m["t"].as_str().unwrap()).collect();
        assert_eq!(ts, ["routes", "cfgdelta"]);
        assert_eq!(msgs[1]["facility"], 0);
        assert_eq!(msgs[1]["ports"][12][3], "NEW1");
        assert_eq!(msgs[1]["ports"].as_array().unwrap().len(), 64, "one production's ports");
        assert_eq!(msgs[1]["fac"]["id"], 0);
    }

    /// Microcom-Simulator#1: the snapshot at open with each `cfgdelta` applied equals the snapshot after the changes.
    /// Why: a client keeps its state from the deltas alone.
    #[test]
    fn deltas_applied_give_the_new_snapshot() {
        let mut h = host();
        let (id, msgs) = h.open();
        let mut snap = msgs[1]["state"].clone();
        let keys: Vec<Value> = (0..40).map(|i| if i < 3 { json!([1 + i, 0xe0]) } else { json!([0, 0]) }).collect();
        for m in [
            json!({"t": "setcfg", "facility": 3, "changes": {"mnemonic": {"13": "NEW1"}, "keys": {"14": keys}}}),
            json!({"t": "extkeys", "gid": 5 * 64 + 2, "keys": [{"label": "TEST", "targets": [1], "talk": true}]}),
            json!({"t": "panelmodel", "gid": 5 * 64 + 3, "model": "M7864"}),
            json!({"t": "panelmodel", "gid": 1, "model": null}),
            json!({"t": "setcfg", "facility": 7, "changes": {"overlay": {"5": "OVL"}}}),
        ] {
            let r = h.send(id, &m).unwrap();
            assert!(r.iter().all(|x| x["t"] != "error"), "{m} gives {r:?}");
        }
        h.tick();
        let mut n = 0;
        for m in h.poll(id).unwrap() {
            match m["t"].as_str() {
                Some("cfgdelta") => {
                    apply_delta(&mut snap, &m, h.engine.profile.slice);
                    n += 1;
                }
                Some("snapshot") => panic!("a whole snapshot for {n} productions"),
                _ => {}
            }
        }
        assert_eq!(n, 4, "productions 0, 3, 5 and 7");
        let now = h.engine.snapshot();
        for k in ["ports", "facilities", "extKeys", "panelModels"] {
            assert_eq!(snap[k], now[k], "{k}");
        }
        // More than DELTA_MAX productions at once: one snapshot.
        for f in 0..=crate::engine::DELTA_MAX as i64 {
            h.send(id, &json!({"t": "setcfg", "facility": f, "changes": {"mnemonic": {"13": "MANY"}}})).unwrap();
        }
        h.tick();
        let ts: Vec<String> = h.poll(id).unwrap().iter().filter(|m| m["t"] != "event").map(|m| m["t"].as_str().unwrap().to_string()).collect();
        assert_eq!(ts, ["routes", "snapshot"]);
    }

    /// Applies a `cfgdelta` to a snapshot as a client does. Why: the test checks that the deltas are whole.
    fn apply_delta(snap: &mut Value, d: &Value, slice: i64) {
        let f = d["facility"].as_i64().unwrap();
        let lo = f * slice + 1;
        let hi = lo + slice;
        for (i, p) in d["ports"].as_array().unwrap().iter().enumerate() {
            snap["ports"][(f * slice) as usize + i] = p.clone();
        }
        snap["facilities"][f as usize] = d["fac"].clone();
        for k in ["extKeys", "panelModels"] {
            let o = snap[k].as_object_mut().unwrap();
            o.retain(|g, _| !(lo..hi).contains(&g.parse::<i64>().unwrap()));
            for (g, v) in d[k].as_object().unwrap() {
                o.insert(g.clone(), v.clone());
            }
        }
    }

    #[test]
    fn a_full_queue_becomes_one_snapshot() {
        let mut h = host();
        let (id, _) = h.open();
        let (me, _) = h.open();
        for i in 0..(QUEUE_CAP / 2 + 10) {
            h.send(me, &json!({"t": "key", "gid": 1, "slot": i % 2, "action": "toggle"})).unwrap();
        }
        let msgs = h.poll(id).unwrap();
        assert!(msgs.len() <= QUEUE_CAP);
        assert_eq!(msgs.iter().filter(|m| m["t"] == "snapshot").count(), 1);
        assert_eq!(msgs[0]["t"], "snapshot");
    }

    #[test]
    fn idle_connections_are_dropped() {
        let mut h = host();
        let (old, _) = h.open();
        let (live, _) = h.open();
        let back = Instant::now().checked_sub(IDLE + Duration::from_secs(1)).expect("a monotonic clock past 151 s");
        h.conns.get_mut(&old).unwrap().seen = back;
        h.tick();
        assert!(h.poll(old).is_none());
        assert!(h.poll(live).is_some());
        assert_eq!(h.status()["clients"], 1);
    }

    #[test]
    fn productions_are_the_venues() {
        let mut h = host();
        let e = &h.engine;
        let vs = crate::venues::all();
        assert!(vs.len() > 100 && vs.len() <= 150, "{} venues", vs.len());
        assert_eq!(e.fac_meta[&0]["name"], json!(vs[0].name));
        assert_eq!(e.facilities[0].mnemonic[&1].trim(), vs[0].ports[0].0);
        assert_eq!(e.fac_meta[&149]["name"], "SPARE 150");
        // SUB MIC and AUX: in each venue, with the descending sweep as source, routed nowhere.
        for f in 0..vs.len() as i64 {
            assert_eq!(e.facilities[f as usize].mnemonic[&33].trim(), "SUBM");
            assert_eq!(e.facilities[f as usize].mnemonic[&34].trim(), "AUX");
            assert_eq!(e.meta[&(f * 64 + 33)]["source"], "SWEEP DN");
        }
        assert!(e.routes.is_empty(), "no audio routed to any venue");
        // The saved file holds only the changes: nothing yet.
        assert_eq!(h.saved(), json!({"base": BASE, "layout": "venue", "patch": {}}));
    }

    #[test]
    fn master_control_picks_its_venue() {
        let mut h = host();
        let mc = crate::venues::master_control().unwrap() as i64;
        let mcr = mc * 64 + 1;
        assert_eq!(h.engine.ext_keys[&mcr][0].targets, vec![1]);
        h.request(&json!({"t": "mcrvenue", "facility": 3}));
        assert_eq!(h.engine.ext_keys[&mcr][0].targets, vec![3 * 64 + 1]);
        assert_eq!(h.engine.fac_meta[&mc]["controls"], 3);
        let saved = h.saved().to_string();
        assert!(saved.len() < 4000, "the patch is small: {saved}");
        assert!(h.request(&json!({"t": "mcrvenue", "facility": 150})).is_some());
    }

    #[test]
    fn saves_and_loads() {
        let dir = std::env::temp_dir().join(format!("wbs-microcom-test-{}", std::process::id()));
        let path = dir.join("microcom.json");
        let _ = std::fs::remove_file(&path);
        let mut h = Host::new(Some(path.clone()));
        assert!(path.exists(), "the demo programming is saved at once");
        h.request(&json!({"t": "panelmodel", "gid": 3, "model": "M7864"}));
        h.request(&json!({"t": "meta", "gid": 7, "meta": {"name": "Pat Q"}}));
        // Ward-Beck-Audio-Tap#18: MASTER CONTROL's venue, an edited key, a crosspoint and a talent come back too.
        let mc = crate::venues::master_control().unwrap() as i64;
        assert!(h.request(&json!({"t": "mcrvenue", "facility": 5})).is_none());
        let keys = json!([{"label": "TEST", "targets": [2 * 64 + 1], "talk": true, "listen": false}]);
        assert!(h.request(&json!({"t": "extkeys", "gid": 2 * 64 + 2, "keys": keys})).is_none());
        let changes = json!({"mnemonic": {"13": "XPT1"}, "keys": {"1": [[2, 3]]}});
        assert!(h.request(&json!({"t": "setcfg", "facility": 2, "changes": changes})).is_none());
        assert!(h.request(&json!({"t": "talent", "gid": 2 * 64 + 25, "mic": false, "cough": true})).is_none());
        h.save();
        let again = Host::new(Some(path.clone()));
        assert_eq!(again.engine.panel_models.get(&3).map(String::as_str), Some("M7864"));
        assert_eq!(again.engine.meta[&7]["name"], "Pat Q");
        assert_eq!(again.engine.fac_meta[&mc]["controls"], 5, "MASTER CONTROL's venue");
        assert_eq!(again.engine.ext_keys[&(mc * 64 + 1)][0].targets, vec![5 * 64 + 1]);
        assert_eq!(again.engine.ext_keys[&(2 * 64 + 2)][0].label, "TEST");
        assert_eq!(again.engine.facilities[2].mnemonic[&13].trim(), "XPT1");
        assert_eq!(again.engine.facilities[2].keys[&1], vec![[2, 3]]);
        let t = again.engine.talent_state(2 * 64 + 25);
        assert_eq!((t.mic, t.cough), (false, true), "the talent's MIC and COUGH");
        for k in ["facilities", "extKeys", "panelModels", "talent", "meta", "facMeta"] {
            if let (Some(a), Some(b)) =
                (again.engine.state()[k].as_object().cloned(), h.engine.state()[k].as_object().cloned())
            {
                for (g, v) in &a {
                    assert_eq!(Some(v), b.get(g), "{k} {g} differs after a reload");
                }
            }
            assert!(again.engine.state()[k] == h.engine.state()[k], "{k} differs after a reload");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn saves_keyed_by_venue_and_converts_an_older_file() {
        let mut h = host();
        h.request(&json!({"t": "meta", "gid": 7, "meta": {"name": "Pat Q"}}));
        let saved = h.saved();
        let v = &crate::venues::all()[0];
        let k = format!("{}.{}/7", v.rack, v.key);
        assert_eq!(saved["patch"]["meta"][&k]["name"], "Pat Q", "keyed by venue: {saved}");
        // An older microcom.json (no layout: keyed by production number) loads, and is saved again keyed by venue.
        let dir = std::env::temp_dir().join(format!("wbs-microcom-old-{}", std::process::id()));
        let path = dir.join("microcom.json");
        let _ = std::fs::create_dir_all(&dir);
        std::fs::write(&path, json!({"base": BASE, "patch": {"meta": {"7": {"name": {"$": null}, "who": "old"}}}}).to_string()).unwrap();
        let again = Host::new(Some(path.clone()));
        assert_eq!(again.engine.meta[&7]["who"], "old");
        let file: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(file["layout"], "venue");
        assert_eq!(file["patch"]["meta"][&k]["who"], "old");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn old_whole_file_is_set_aside() {
        // A .WBS from before 2026-12-12 holds the whole classic state (32 productions, no "base").
        let dir = std::env::temp_dir().join(format!("wbs-microcom-classic-{}", std::process::id()));
        let path = dir.join("microcom.json");
        let _ = std::fs::create_dir_all(&dir);
        let classic = Host::with_profile(None, Profile::classic()).engine.state();
        std::fs::write(&path, classic.to_string()).unwrap();
        let mut h = Host::new(Some(path.clone()));
        let aside: Value = serde_json::from_str(&std::fs::read_to_string(dir.join("microcom.classic.json")).unwrap()).unwrap();
        assert_eq!(aside, classic, "the old file is kept whole for a manual recovery");
        assert_eq!(h.saved(), json!({"base": BASE, "layout": "venue", "patch": {}}), "the venues start clean");
        assert_eq!(h.engine.state(), host().engine.state());
        let file: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(file["base"], BASE, "microcom.json is a venues' patch again");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Gives the shape of a JSON value: one "path:type" line per field. Object keys that are numbers become "#",
    /// and the keys at `wild` depths become "*"; list items share one path "[]".
    /// Why: the shape of the venues' programming changes only when its form changes, not when a venue is added.
    fn shape(v: &Value, path: &str, depth: usize, wild: &[usize], out: &mut std::collections::BTreeSet<String>) {
        match v {
            Value::Object(o) => {
                out.insert(format!("{path}:object"));
                for (k, x) in o {
                    let k = if wild.contains(&depth) { "*" } else if k.parse::<i64>().is_ok() { "#" } else { k.as_str() };
                    shape(x, &format!("{path}/{k}"), depth + 1, wild, out);
                }
            }
            Value::Array(a) => {
                out.insert(format!("{path}:array"));
                for x in a {
                    shape(x, &format!("{path}[]"), depth + 1, wild, out);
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
        text.bytes().fold(0xcbf2_9ce4_8422_2325, |h, b| (h ^ b as u64).wrapping_mul(0x0100_0000_01b3))
    }

    /// The shape of the venues' programming that BASE "venues-1" names.
    const BASE_SHAPE: u64 = 1_130_993_202_199_627_466;

    #[test]
    fn base_names_the_shape_of_the_venues() {
        // Ward-Beck-Audio-Tap#18: a saved patch is laid on the venues' programming named by BASE. When the form of
        // that programming changes, an old patch must not be laid on it.
        let h = host();
        let mut lines = std::collections::BTreeSet::new();
        // Depth 1 holds the venue keys of each field ("sports.x", "sports.x/7").
        shape(&h.base, "", 0, &[1], &mut lines);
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
        let mut h = host();
        let mc = crate::venues::master_control().unwrap() as i64;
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
        for m in &edits {
            h.request(m);
            assert_eq!(h.saved(), h.saved_full(), "after {m}");
        }
        assert_eq!(h.engine.fac_meta[&mc]["controls"], 0);
        assert!(h.engine.changed.is_empty(), "saved() took the changed productions");
        // A load marks every production.
        let state = h.engine.state();
        h.engine.load(&state);
        assert_eq!(h.engine.changed.len(), 150);
        assert_eq!(h.saved(), h.saved_full());
    }

    /// Gives the time of `f` in milliseconds and its result. Why: the bench prints each time.
    fn timed<T>(f: impl FnOnce() -> T) -> (f64, T) {
        let t = Instant::now();
        let r = f();
        (t.elapsed().as_secs_f64() * 1000.0, r)
    }

    #[test]
    #[ignore = "a bench: cargo test -p wbs-microcom --release -- --ignored --nocapture"]
    fn bench_venues_matrix() {
        // Microcom-Simulator#1: the sizes and times at 150 productions.
        let (t_new, mut h) = timed(|| Host::new(Some(std::env::temp_dir().join("wbs-microcom-bench/microcom.json"))));
        let (t_snap, snap) = timed(|| h.engine.snapshot().to_string());
        let parts = h.engine.snapshot();
        let sizes: Vec<String> = parts.as_object().unwrap().iter().map(|(k, v)| format!("{k} {} kB", v.to_string().len() / 1000)).collect();
        println!("snapshot parts: {}", sizes.join(", "));
        let (t_state, _) = timed(|| h.engine.state());
        let (t_full, _) = timed(|| h.saved_full());
        h.request(&json!({"t": "setcfg", "facility": 3, "changes": {"mnemonic": {"13": "NEW1"}}}));
        let (t_saved, _) = timed(|| h.saved());
        h.request(&json!({"t": "meta", "gid": 3 * 64 + 5, "meta": {"name": "Pat Q"}}));
        h.tick();
        h.engine.save_due = 1.0;
        let (t_tick, job) = timed(|| h.tick_job());
        let (id, first) = h.open();
        let opened: usize = first.iter().map(|m| m.to_string().len()).sum();
        h.send(id, &json!({"t": "setcfg", "facility": 4, "changes": {"mnemonic": {"13": "NEW2"}}})).unwrap();
        h.tick();
        let sent: usize = h.poll(id).unwrap().iter().map(|m| m.to_string().len()).sum();
        println!(
            "new {t_new:.0} ms | snapshot {} kB in {t_snap:.0} ms | state {t_state:.0} ms | full diff {t_full:.0} ms | \
             saved after one edit {t_saved:.1} ms | tick with the save under the lock {t_tick:.1} ms (job: {}) | \
             broadcast after one edit {} kB | open (hello + snapshot, people on demand) {} kB",
            snap.len() / 1000,
            job.is_some(),
            sent / 1000,
            opened / 1000
        );
        assert!(job.is_some(), "a save was due");
        assert!(sent < 50_000, "the broadcast after one edit is {} kB", sent / 1000);
        assert!(opened < 800_000, "open gives {} kB", opened / 1000);
        assert!(t_saved < 20.0, "saved() after one edit takes {t_saved:.1} ms");
        assert!(t_tick < 20.0, "the tick holds the lock {t_tick:.1} ms");
        let _ = std::fs::remove_dir_all(std::env::temp_dir().join("wbs-microcom-bench"));
    }

    #[test]
    fn base_is_the_same_in_the_browser_engine() {
        let ts = include_str!("../../src/local/host.ts");
        assert!(ts.contains(&format!("export const BASE = '{BASE}';")), "BASE differs in src/local/host.ts");
    }
}
