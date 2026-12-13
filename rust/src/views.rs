// Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca).
//! The views of the engine: the snapshot and the JSON of each part of the state, and the view of one station.
//!
//! Why a separate file: the views turn the state into the wire form of the browser engine. That is one job, apart
//! from the changes of state (`engine.rs`). `host.rs` sends the views; `engine.rs` uses `snapshot` in `flush`.

use crate::config::{key_labels, phantom_name, terminal};
use crate::engine::{panel_capacity, Engine, LogEntry};
use crate::profile::pad3;
use crate::routing::ExtKey;
use serde_json::{json, Map, Value};

impl Engine {
    /// Gives the label of key `slot` of panel `gid`. Why: the event log names the key.
    pub fn key_label(&self, gid: i64, slot: i64) -> String {
        if slot >= 100 {
            let ek = self.ext_keys.get(&gid).map(Vec::as_slice).unwrap_or(&[]);
            return match ek.get((slot - 100) as usize) {
                Some(k) => k.label.clone(),
                None => format!("X{}", slot - 99),
            };
        }
        format!("key {}", slot + 1)
    }

    /// Gives what a key code points at: empty, a phantom, or a bus with its mode (T/L/M).
    /// Why: the station view shows each key's target.
    pub fn describe_key(&self, f: usize, code: i64, attr: i64) -> Map<String, Value> {
        let cfg = &self.facilities[f];
        let mut o = Map::new();
        if code == 0 || code == 0xff {
            o.insert("kind".into(), json!("empty"));
            o.insert("name".into(), json!(""));
        } else if let Some(name) = phantom_name(attr, code) {
            o.insert("kind".into(), json!("phantom"));
            o.insert("name".into(), json!(name));
        } else {
            let mode: String = [('T', 0x40), ('L', 0x80), ('M', 0x20)]
                .iter()
                .filter(|(_, b)| attr & b != 0)
                .map(|(c, _)| *c)
                .collect();
            o.insert("kind".into(), json!("bus"));
            o.insert("name".into(), json!(cfg.mnemonic.get(&code).cloned().unwrap_or_else(|| pad3(code))));
            o.insert("bus".into(), json!(code));
            o.insert("target".into(), json!(self.profile.gid(f as i64, code)));
            o.insert("mode".into(), json!(mode));
        }
        o
    }

    /// Gives the view of one station: its keys, model, talent state and groups. Why: the panels draw from it.
    pub fn station(&self, gid: i64) -> Result<Value, String> {
        let p = self.profile.port(gid)?;
        let cfg = &self.facilities[p.facility];
        let ttype = cfg.term.get(&p.local).cloned().unwrap_or_else(|| "0".into());
        let mut out: Vec<Value> = Vec::new();
        let on = |slot: i64| json!(self.active.get(&(gid, slot)).copied());
        if let Some(keys) = cfg.keys.get(&p.local).filter(|k| !k.is_empty()) {
            let nkeys = if ttype != "0" { terminal(&ttype).or(terminal("0")).map(|t| t.0).unwrap_or(40) } else { 40 };
            let labels = key_labels(&ttype).or_else(|| key_labels("0")).unwrap_or_default();
            for s in 0..40usize.min(nkeys.max(labels.len())) {
                let lbl = labels.get(s).cloned().unwrap_or_default();
                if lbl.is_empty() {
                    continue;
                }
                let [code, attr] = *keys.get(s).ok_or_else(|| format!("{} has no key {}", p.label, s + 1))?;
                let mut o = self.describe_key(p.facility, code, attr);
                o.insert("slot".into(), json!(s));
                o.insert("label".into(), json!(lbl));
                o.insert("code".into(), json!(code));
                o.insert("attr".into(), json!(attr));
                o.insert("on".into(), on(s as i64));
                out.push(Value::Object(o));
            }
        }
        for (i, k) in self.ext_keys.get(&gid).map(Vec::as_slice).unwrap_or(&[]).iter().enumerate() {
            out.push(json!({"slot": 100 + i, "label": format!("X{}", i + 1), "kind": "ext", "name": k.label,
                "targets": k.targets, "on": on(100 + i as i64)}));
        }
        let model = self.panel_models.get(&gid).cloned();
        let mut talent = Value::Null;
        if p.kind == "ifb" {
            let n = cfg.ifb_number_of(p.local);
            let pg = if n > 0 { cfg.ifb_pgm.get((n - 1) as usize).copied().unwrap_or(0) } else { 0 };
            let pgm = if n > 0 && pg != 0 && pg != 0xff { self.profile.gid(p.facility as i64, pg) } else { None };
            let t = self.talent_state(gid);
            talent = json!({"mic": t.mic, "cough": t.cough, "ifb": n, "pgm": pgm});
        }
        let capacity = model.as_deref().and_then(panel_capacity).unwrap_or(0);
        let type_name = terminal(&ttype).map(|t| t.3).unwrap_or("");
        Ok(json!({"talent": talent, "gid": gid, "label": p.label, "kind": p.kind, "facility": p.facility,
            "panelModel": model, "capacity": capacity, "local": p.local, "type": ttype, "typeName": type_name,
            "mnemonic": cfg.mnemonic.get(&p.local).cloned().unwrap_or_default(),
            "overlay": cfg.overlay.get(&p.local).cloned().unwrap_or_default(),
            "keys": out, "groups": cfg.groups.get(&p.local).cloned().unwrap_or_default()}))
    }

    /// Gives one port as [gid, kind, label, mnemonic, overlay, term, has keys]. Why: the snapshot and the
    /// `cfgdelta` send ports in this form.
    fn port_json(&self, p: &crate::profile::Port) -> Value {
        let cfg = &self.facilities[p.facility];
        let has = cfg.keys.get(&p.local).map(|k| !k.is_empty()).unwrap_or(false) || self.ext_keys.contains_key(&p.gid);
        json!([
            p.gid,
            p.kind,
            p.label,
            cfg.mnemonic.get(&p.local).cloned().unwrap_or_default(),
            cfg.overlay.get(&p.local).cloned().unwrap_or_default(),
            cfg.term.get(&p.local).cloned().unwrap_or_default(),
            has as i64
        ])
    }

    /// Gives all the ports as [gid, kind, label, mnemonic, overlay, term, has keys]. Why: the snapshot sends them.
    pub fn ports_json(&self) -> Value {
        Value::Array(self.profile.port_list.iter().map(|p| self.port_json(p)).collect())
    }

    /// Gives the summary of production `f`. Why: the snapshot and the `cfgdelta` send it.
    fn facility_json(&self, f: usize) -> Value {
        let c = &self.facilities[f];
        json!({"id": f, "configured": self.configured(f), "size": c.size, "ifbMode": c.ifb_mode,
            "pgmLimit": c.pgm_limit, "keypad": c.keypad, "phantom": c.phantom, "relayOut": c.relay_out,
            "epc": c.epc.iter().map(|e| e.json()).collect::<Vec<_>>(), "call": c.call, "cam": c.cam,
            "camFlags": c.cam_flags, "iso": c.iso, "ifbBus": c.ifb_bus, "ifbPgm": c.ifb_pgm})
    }

    /// Gives the summary of each production. Why: the snapshot sends it.
    pub fn facilities_json(&self) -> Value {
        Value::Array((0..self.facilities.len()).map(|f| self.facility_json(f)).collect())
    }

    /// Gives the configuration broadcast of production `f` alone: its ports, its summary, and the extended keys and
    /// panel models of its ports (whole: a port not listed has none). A client replaces these parts of its snapshot.
    /// Why: one key edit sends one production (~5 kB), not the snapshot of all 150 (1719 kB) (Microcom-Simulator#1).
    pub fn cfg_delta(&self, f: usize) -> Value {
        let n = self.profile.slice;
        let ports = (f as i64 * n + 1)..=((f as i64 + 1) * n);
        // The port list is in gid order: production f is one run of `slice` ports.
        let list: Vec<Value> =
            self.profile.port_list.iter().skip(f * n as usize).take(n as usize).map(|p| self.port_json(p)).collect();
        let ext: Map<String, Value> = self
            .ext_keys
            .range(ports.clone())
            .map(|(g, ks)| (g.to_string(), Value::Array(ks.iter().map(ExtKey::json).collect())))
            .collect();
        let models: Map<String, Value> = self.panel_models.range(ports).map(|(g, m)| (g.to_string(), json!(m))).collect();
        json!({"t": "cfgdelta", "facility": f, "ports": list, "fac": self.facility_json(f), "extKeys": ext,
            "panelModels": models})
    }

    /// Gives the routes. Why: the snapshot and the route broadcast send them.
    pub fn routes_json(&self) -> Value {
        Value::Array(self.routes.values().map(|r| r.json()).collect())
    }

    /// Gives the relays as [f, relay, closed], sorted. Why: the snapshot sends them.
    pub fn relay_json(&self) -> Value {
        let mut v: Vec<(i64, i64, bool)> = self.relays.iter().map(|(k, c)| (k.0, k.1, *c)).collect();
        v.sort_by_key(|x| (x.0, x.1));
        json!(v.into_iter().map(|(f, r, c)| json!([f, r, c])).collect::<Vec<_>>())
    }

    /// Gives the live keys as [gid, slot, mode]. Why: the snapshot sends them.
    pub fn active_json(&self) -> Value {
        Value::Array(self.active.iter().map(|((g, s), m)| json!([g, s, m])).collect())
    }

    /// Gives the external triggers that are on, as [f, n], sorted. Why: the snapshot sends them.
    pub fn xt_json(&self) -> Value {
        let mut v: Vec<(i64, i64)> = self.xt.iter().copied().collect();
        v.sort();
        json!(v.into_iter().map(|(f, n)| json!([f, n])).collect::<Vec<_>>())
    }

    /// Gives the talent state by port. Why: the snapshot sends it.
    pub fn talent_json(&self) -> Value {
        Value::Object(
            self.talent.iter().map(|(g, t)| (g.to_string(), json!({"mic": t.mic, "cough": t.cough}))).collect(),
        )
    }

    /// Gives the extended keys by port. Why: the snapshot sends them.
    pub fn ext_keys_json(&self) -> Value {
        Value::Object(
            self.ext_keys
                .iter()
                .map(|(g, ks)| (g.to_string(), Value::Array(ks.iter().map(ExtKey::json).collect())))
                .collect(),
        )
    }

    /// Gives the panel models by port. Why: the snapshot sends them.
    pub fn panel_models_json(&self) -> Value {
        Value::Object(self.panel_models.iter().map(|(g, m)| (g.to_string(), json!(m))).collect())
    }

    /// Gives the people by port. Why: the snapshot sends them.
    pub fn meta_json(&self) -> Value {
        Value::Object(self.meta.iter().map(|(g, m)| (g.to_string(), Value::Object(m.clone()))).collect())
    }

    /// Gives the people of the ports of production `f`, keyed by port. Why: the `getmeta` reply sends them, as the
    /// snapshot of an operator connection leaves them out (Microcom-Simulator#1).
    pub fn meta_of(&self, f: i64) -> Value {
        let n = self.profile.slice;
        let ports = (f * n + 1)..=((f + 1) * n);
        Value::Object(self.meta.range(ports).map(|(g, m)| (g.to_string(), Value::Object(m.clone()))).collect())
    }

    /// Gives the places by production. Why: the snapshot sends them.
    pub fn fac_meta_json(&self) -> Value {
        Value::Object(self.fac_meta.iter().map(|(g, m)| (g.to_string(), Value::Object(m.clone()))).collect())
    }

    /// Gives the whole state as one snapshot, with the last 300 events. Why: a new client gets it after hello.
    pub fn snapshot(&self) -> Value {
        self.snapshot_with(true)
    }

    /// Gives the snapshot; with `people` false, `meta` is empty and `metaOnDemand` is true: the client asks for the
    /// people of a production with `getmeta`. Why: the people of 150 productions are 1021 kB of the 1719 kB snapshot,
    /// and the MicroCOM III screen shows one production (Microcom-Simulator#1).
    pub fn snapshot_with(&self, people: bool) -> Value {
        let ev = &self.events[self.events.len().saturating_sub(300)..];
        let mut s = json!({"profile": self.profile.describe(), "ports": self.ports_json(), "facilities": self.facilities_json(),
            "links": [], "routes": self.routes_json(), "relays": self.relay_json(), "active": self.active_json(),
            "xt": self.xt_json(), "events": ev.iter().map(LogEntry::json).collect::<Vec<_>>(),
            "extKeys": self.ext_keys_json(), "panelModels": self.panel_models_json(), "talent": self.talent_json(),
            "meta": if people { self.meta_json() } else { json!({}) }, "facMeta": self.fac_meta_json()});
        if !people {
            s["metaOnDemand"] = json!(true);
        }
        s
    }
}
