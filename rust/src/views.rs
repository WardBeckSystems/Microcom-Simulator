// Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca).
//! The views of the engine: the snapshot and the JSON (JavaScript Object Notation) of each part of the state, and the view of one station.
//!
//! Why a separate file: the views turn the state into the wire form of the browser engine. That is one job, apart
//! from the changes of state (`engine.rs`). `host.rs` sends the views; `engine.rs` uses `snapshot` in `flush`.

use crate::configuration::{key_labels, phantom_name, terminal};
use crate::engine::{panel_capacity, Engine, LogEntry};
use crate::profile::pad3;
use crate::routing::ExtendedKey;
use serde_json::{json, Map, Value};

impl Engine {
    /// Gives the label of key `slot` of panel `global_port_id`. Why: the event log names the key.
    pub fn key_label(&self, global_port_id: i64, slot: i64) -> String {
        if slot >= 100 {
            let extended = self.settings.extended_keys.get(&global_port_id).map(Vec::as_slice).unwrap_or(&[]);
            return match extended.get((slot - 100) as usize) {
                Some(key) => key.label.clone(),
                None => format!("X{}", slot - 99),
            };
        }
        format!("key {}", slot + 1)
    }

    /// Gives what a key code points at: empty, a phantom, or a bus with its mode (T/L/M).
    /// Why: the station view shows each key's target.
    pub fn describe_key(&self, production: usize, code: i64, attribute: i64) -> Map<String, Value> {
        let configuration = &self.facilities[production];
        let mut object = Map::new();
        if code == 0 || code == 0xff {
            object.insert("kind".into(), json!("empty"));
            object.insert("name".into(), json!(""));
        } else if let Some(name) = phantom_name(attribute, code) {
            object.insert("kind".into(), json!("phantom"));
            object.insert("name".into(), json!(name));
        } else {
            let mode: String = [('T', 0x40), ('L', 0x80), ('M', 0x20)]
                .iter()
                .filter(|(_, bit)| attribute & bit != 0)
                .map(|(letter, _)| *letter)
                .collect();
            object.insert("kind".into(), json!("bus"));
            object.insert("name".into(), json!(configuration.mnemonic.get(&code).cloned().unwrap_or_else(|| pad3(code))));
            object.insert("bus".into(), json!(code));
            object.insert("target".into(), json!(self.profile.global_port_id(production as i64, code)));
            object.insert("mode".into(), json!(mode));
        }
        object
    }

    /// Gives the view of one station: its keys, model, talent state and groups. Why: the panels draw from it.
    pub fn station(&self, global_port_id: i64) -> Result<Value, String> {
        let port = self.profile.port(global_port_id)?;
        let configuration = &self.facilities[port.facility];
        let terminal_type = configuration.term.get(&port.local).cloned().unwrap_or_else(|| "0".into());
        let mut out: Vec<Value> = Vec::new();
        let on = |slot: i64| json!(self.active.get(&(global_port_id, slot)).copied());
        if let Some(keys) = configuration.keys.get(&port.local).filter(|keys| !keys.is_empty()) {
            let key_count = if terminal_type != "0" { terminal(&terminal_type).or(terminal("0")).map(|shape| shape.0).unwrap_or(40) } else { 40 };
            let labels = key_labels(&terminal_type).or_else(|| key_labels("0")).unwrap_or_default();
            for slot in 0..40usize.min(key_count.max(labels.len())) {
                let label = labels.get(slot).cloned().unwrap_or_default();
                if label.is_empty() {
                    continue;
                }
                let [code, attribute] = *keys.get(slot).ok_or_else(|| format!("{} has no key {}", port.label, slot + 1))?;
                let mut object = self.describe_key(port.facility, code, attribute);
                object.insert("slot".into(), json!(slot));
                object.insert("label".into(), json!(label));
                object.insert("code".into(), json!(code));
                object.insert("attr".into(), json!(attribute));
                object.insert("on".into(), on(slot as i64));
                out.push(Value::Object(object));
            }
        }
        for (index, key) in self.settings.extended_keys.get(&global_port_id).map(Vec::as_slice).unwrap_or(&[]).iter().enumerate() {
            out.push(json!({"slot": 100 + index, "label": format!("X{}", index + 1), "kind": "ext", "name": key.label,
                "targets": key.targets, "on": on(100 + index as i64)}));
        }
        let model = self.settings.panel_models.get(&global_port_id).cloned();
        let mut talent = Value::Null;
        if port.kind == "ifb" {
            let ifb_number = configuration.ifb_number_of(port.local);
            let program_bus = if ifb_number > 0 { configuration.ifb_program.get((ifb_number - 1) as usize).copied().unwrap_or(0) } else { 0 };
            let program_port = if ifb_number > 0 && program_bus != 0 && program_bus != 0xff { self.profile.global_port_id(port.facility as i64, program_bus) } else { None };
            let talent_state = self.settings.talent_state(global_port_id);
            talent = json!({"mic": talent_state.microphone, "cough": talent_state.cough, "ifb": ifb_number, "pgm": program_port});
        }
        let capacity = model.as_deref().and_then(panel_capacity).unwrap_or(0);
        let type_name = terminal(&terminal_type).map(|shape| shape.3).unwrap_or("");
        Ok(json!({"talent": talent, "gid": global_port_id, "label": port.label, "kind": port.kind, "facility": port.facility,
            "panelModel": model, "capacity": capacity, "local": port.local, "type": terminal_type, "typeName": type_name,
            "mnemonic": configuration.mnemonic.get(&port.local).cloned().unwrap_or_default(),
            "overlay": configuration.overlay.get(&port.local).cloned().unwrap_or_default(),
            "keys": out, "groups": configuration.groups.get(&port.local).cloned().unwrap_or_default()}))
    }

    /// Gives one port as `[global_port_id, kind, label, mnemonic, overlay, term, has keys]`. Why: the snapshot and the
    /// `cfgdelta` send ports in this form.
    fn port_json(&self, port: &crate::profile::Port) -> Value {
        let configuration = &self.facilities[port.facility];
        let has = configuration.keys.get(&port.local).map(|keys| !keys.is_empty()).unwrap_or(false) || self.settings.extended_keys.contains_key(&port.global_port_id);
        json!([
            port.global_port_id,
            port.kind,
            port.label,
            configuration.mnemonic.get(&port.local).cloned().unwrap_or_default(),
            configuration.overlay.get(&port.local).cloned().unwrap_or_default(),
            configuration.term.get(&port.local).cloned().unwrap_or_default(),
            has as i64
        ])
    }

    /// Gives all the ports as `[global_port_id, kind, label, mnemonic, overlay, term, has keys]`. Why: the snapshot sends them.
    pub fn ports_json(&self) -> Value {
        Value::Array(self.profile.port_list.iter().map(|port| self.port_json(port)).collect())
    }

    /// Gives the summary of `production`. Why: the snapshot and the `cfgdelta` send it.
    fn facility_json(&self, production: usize) -> Value {
        let configuration = &self.facilities[production];
        json!({"id": production, "configured": self.configured(production), "size": configuration.size, "ifbMode": configuration.ifb_mode,
            "pgmLimit": configuration.program_limit, "keypad": configuration.keypad, "phantom": configuration.phantom, "relayOut": configuration.relay_out,
            "epc": configuration.epc.iter().map(|row| row.json()).collect::<Vec<_>>(), "call": configuration.call, "cam": configuration.camera_array,
            "camFlags": configuration.camera_flags, "iso": configuration.iso, "ifbBus": configuration.ifb_bus, "ifbPgm": configuration.ifb_program})
    }

    /// Gives the summary of each production. Why: the snapshot sends it.
    pub fn facilities_json(&self) -> Value {
        Value::Array((0..self.facilities.len()).map(|production| self.facility_json(production)).collect())
    }

    /// Gives the configuration broadcast of `production` alone: its ports, its summary, and the extended keys and
    /// panel models of its ports (whole: a port not listed has none). A client replaces these parts of its snapshot.
    /// Why: one key edit sends one production (~5 kilobytes), not the snapshot of all 150 (1719 kilobytes) (Microcom-Simulator#1).
    pub fn configuration_delta(&self, production: usize) -> Value {
        let slice_length = self.profile.slice;
        let ports = (production as i64 * slice_length + 1)..=((production as i64 + 1) * slice_length);
        // The port list is in global port order: each production is one run of `slice` ports.
        let list: Vec<Value> =
            self.profile.port_list.iter().skip(production * slice_length as usize).take(slice_length as usize).map(|port| self.port_json(port)).collect();
        let extended: Map<String, Value> = self
            .settings
            .extended_keys
            .range(ports.clone())
            .map(|(port, keys)| (port.to_string(), Value::Array(keys.iter().map(ExtendedKey::json).collect())))
            .collect();
        let models: Map<String, Value> = self.settings.panel_models.range(ports).map(|(port, model)| (port.to_string(), json!(model))).collect();
        json!({"t": "cfgdelta", "facility": production, "ports": list, "fac": self.facility_json(production), "extKeys": extended,
            "panelModels": models})
    }

    /// Gives the routes. Why: the snapshot and the route broadcast send them.
    pub fn routes_json(&self) -> Value {
        Value::Array(self.routes.values().map(|route| route.json()).collect())
    }

    /// Gives the relays as [f, relay, closed], sorted. Why: the snapshot sends them.
    pub fn relay_json(&self) -> Value {
        let mut relays: Vec<(i64, i64, bool)> = self.relays.entries().map(|(key, closed)| (key.0, key.1, *closed)).collect();
        relays.sort_by_key(|relay| (relay.0, relay.1));
        json!(relays.into_iter().map(|(production, number, closed)| json!([production, number, closed])).collect::<Vec<_>>())
    }

    /// Gives the live keys as `[global_port_id, slot, mode]`. Why: the snapshot sends them.
    pub fn active_json(&self) -> Value {
        Value::Array(self.active.entries().map(|((port, slot), mode)| json!([port, slot, mode])).collect())
    }

    /// Gives the external triggers that are on, as `[facility, number]`, sorted. Why: the snapshot sends them.
    pub fn external_triggers_json(&self) -> Value {
        let mut triggers: Vec<(i64, i64)> = self.external_triggers.iter().copied().collect();
        triggers.sort();
        json!(triggers.into_iter().map(|(production, number)| json!([production, number])).collect::<Vec<_>>())
    }

    /// Gives the talent state by port. Why: the snapshot sends it.
    pub fn talent_json(&self) -> Value {
        Value::Object(
            self.settings.talent.iter().map(|(port, talent)| (port.to_string(), json!({"mic": talent.microphone, "cough": talent.cough}))).collect(),
        )
    }

    /// Gives the extended keys by port. Why: the snapshot sends them.
    pub fn extended_keys_json(&self) -> Value {
        Value::Object(
            self.settings.extended_keys
                .iter()
                .map(|(port, keys)| (port.to_string(), Value::Array(keys.iter().map(ExtendedKey::json).collect())))
                .collect(),
        )
    }

    /// Gives the panel models by port. Why: the snapshot sends them.
    pub fn panel_models_json(&self) -> Value {
        Value::Object(self.settings.panel_models.iter().map(|(port, model)| (port.to_string(), json!(model))).collect())
    }

    /// Gives the people by port. Why: the snapshot sends them.
    pub fn meta_json(&self) -> Value {
        Value::Object(self.settings.meta.iter().map(|(port, person)| (port.to_string(), Value::Object(person.clone()))).collect())
    }

    /// Gives the people of the ports of `production`, keyed by port. Why: the `getmeta` reply sends them, as the
    /// snapshot of an operator connection leaves them out (Microcom-Simulator#1).
    pub fn meta_of(&self, production: i64) -> Value {
        let slice_length = self.profile.slice;
        let ports = (production * slice_length + 1)..=((production + 1) * slice_length);
        Value::Object(self.settings.meta.range(ports).map(|(port, person)| (port.to_string(), Value::Object(person.clone()))).collect())
    }

    /// Gives the places by production. Why: the snapshot sends them.
    pub fn facility_metadata_json(&self) -> Value {
        Value::Object(self.settings.facility_metadata.iter().map(|(production, place)| (production.to_string(), Value::Object(place.clone()))).collect())
    }

    /// Gives the whole state as one snapshot, with the last 300 events. Why: a new client gets it after hello.
    pub fn snapshot(&self) -> Value {
        self.snapshot_with(true)
    }

    /// Gives the snapshot; with `people` false, `meta` is empty and `metaOnDemand` is true: the client asks for the
    /// people of a production with `getmeta`. Why: the people of 150 productions are 1021 kilobytes of the 1719 kilobyte snapshot,
    /// and the MicroCOM III screen shows one production (Microcom-Simulator#1).
    pub fn snapshot_with(&self, people: bool) -> Value {
        let recent_events = &self.notices.events[self.notices.events.len().saturating_sub(300)..];
        let mut snapshot = json!({"profile": self.profile.describe(), "ports": self.ports_json(), "facilities": self.facilities_json(),
            "links": [], "routes": self.routes_json(), "relays": self.relay_json(), "active": self.active_json(),
            "xt": self.external_triggers_json(), "events": recent_events.iter().map(LogEntry::json).collect::<Vec<_>>(),
            "extKeys": self.extended_keys_json(), "panelModels": self.panel_models_json(), "talent": self.talent_json(),
            "meta": if people { self.meta_json() } else { json!({}) }, "facMeta": self.facility_metadata_json()});
        if !people {
            snapshot["metaOnDemand"] = json!(true);
        }
        snapshot
    }
}
