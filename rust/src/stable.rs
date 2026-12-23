// Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca).
//! The saved state keyed by venue, not by production number.
//!
//! - A production has the key of its venue, "<rack>.<key>" (data/venues.json). A spare production has "spare.<number>"
//!   (the 1-based production number, as in its name `SPARE <number>`).
//! - A port has "<production key>/<local port>".
//! - `keyed` changes the state to these keys: `facilities` (a list) and `facMeta` by production; `extKeys`,
//!   `panelModels`, `talent` and `meta` by port. `listed` changes it back for a given venue list.
//! - The browser engine (src/local/stable.ts) does the same.
//!
//! Why (Microcom-Simulator#2): a new placement in the middle of the venues moved every later production. A patch keyed
//! by production number then went to the wrong venue. A patch keyed by venue stays on its venue.
//! Why a separate file: the keys are one job. `host.rs` uses it to load and save microcom.json.
//!
//! Limit: values that hold a port or production number (the targets of an extended key, facMeta `controls`) keep
//! their numbers.

use serde_json::{Map, Value};
use std::collections::HashMap;

/// The `layout` of microcom.json when the patch is keyed by venue. Why: an older file without it is keyed by number.
pub const LAYOUT: &str = "venue";

/// The state fields keyed by global port. Why: a port belongs to a production, so its key follows the venue.
const BY_PORT: [&str; 4] = ["extKeys", "panelModels", "talent", "meta"];

/// Gives the key of each of `count` productions: the venue key, then "spare.<number>". Why: `keyed` and `listed` use one list.
pub fn production_keys(count: usize, venues: &[String]) -> Vec<String> {
    (0..count).map(|index| venues.get(index).cloned().unwrap_or_else(|| format!("spare.{}", index + 1))).collect()
}

/// Gives the venue keys ("<rack>.<key>") of data/venues.json, in production order. Why: the host keys its state with them.
pub fn venue_keys() -> Vec<String> {
    crate::venues::all().iter().map(|venue| format!("{}.{}", venue.rack, venue.key)).collect()
}

/// Gives the port key "<production key>/<local>" of global port `global_port_id`, or None outside the productions.
/// Why: `keyed` renames the port maps with it.
fn port_key(keys: &[String], slice: i64, global_port_id: i64) -> Option<String> {
    if global_port_id < 1 || slice < 1 {
        return None;
    }
    let production = ((global_port_id - 1) / slice) as usize;
    Some(format!("{}/{}", keys.get(production)?, (global_port_id - 1) % slice + 1))
}

/// Gives the global port of a port key, or None when its production is not in the list. Why: `listed` undoes `port_key`.
fn port_of(index: &HashMap<&str, usize>, slice: i64, key: &str) -> Option<i64> {
    let (production, local) = key.rsplit_once('/')?;
    let local: i64 = local.parse().ok().filter(|local_port| (1..=slice).contains(local_port))?;
    Some(*index.get(production)? as i64 * slice + local)
}

/// Renames the keys of the object at `field` with `new_key`; a key that `new_key` drops is left out. Why: one loop for all fields.
fn rename(state: &mut Value, field: &str, new_key: impl Fn(&str) -> Option<String>) {
    if let Some(object) = state.get(field).and_then(|value| value.as_object()).cloned() {
        state[field] = Value::Object(object.into_iter().filter_map(|(key, value)| new_key(&key).map(|key| (key, value))).collect::<Map<_, _>>());
    }
}

/// Gives the state keyed by venue. Why: `host.rs` saves the patch of this form.
pub fn keyed(state: &Value, venues: &[String], slice: i64) -> Value {
    let mut keyed_state = state.clone();
    let count = keyed_state.get("facilities").and_then(|value| value.as_array()).map(|array| array.len()).unwrap_or(0);
    let keys = production_keys(count, venues);
    if let Some(facilities) = keyed_state.get("facilities").and_then(|value| value.as_array()).cloned() {
        keyed_state["facilities"] = Value::Object(keys.iter().cloned().zip(facilities).collect());
    }
    rename(&mut keyed_state, "facMeta", |key| keys.get(key.parse::<usize>().ok()?).cloned());
    for field in BY_PORT {
        rename(&mut keyed_state, field, |key| port_key(&keys, slice, key.parse().ok()?));
    }
    keyed_state
}

/// Gives the saved state of one production (`Engine::production_state`) keyed by venue, as `keyed` gives it for the
/// whole state. `keys` are the production keys (`production_keys`).
/// Why: the host makes the patch of one changed production from it (Microcom-Simulator#1).
pub fn keyed_production(part: &Value, production: usize, keys: &[String], slice: i64) -> Value {
    let mut keyed_state = part.clone();
    if let Some(key) = keys.get(production) {
        keyed_state["facilities"] = Value::Object(Map::from_iter([(key.clone(), part.get("facilities").cloned().unwrap_or(Value::Null))]));
    }
    rename(&mut keyed_state, "facMeta", |key| keys.get(key.parse::<usize>().ok()?).cloned());
    for field in BY_PORT {
        rename(&mut keyed_state, field, |key| port_key(keys, slice, key.parse().ok()?));
    }
    keyed_state
}

/// Splits a state keyed by venue into one part for each production of `keys`: each part has every field of the state,
/// with only the entries of its production. A key of no production is left out.
/// Why: the host keeps the venues' programming in parts, to compare one changed production with its own part.
pub fn split(state: &Value, keys: &[String]) -> Vec<Value> {
    let index: HashMap<&str, usize> = keys.iter().enumerate().map(|(index, key)| (key.as_str(), index)).collect();
    let mut parts: Vec<Map<String, Value>> = vec![Map::new(); keys.len()];
    for (field, value) in state.as_object().into_iter().flatten() {
        for part in parts.iter_mut() {
            part.insert(field.clone(), Value::Object(Map::new()));
        }
        let by_port = BY_PORT.contains(&field.as_str());
        for (key, entry) in value.as_object().into_iter().flatten() {
            let production = if by_port { key.rsplit_once('/').map(|(part, _)| part) } else { Some(key.as_str()) };
            if let Some(&index) = production.and_then(|part| index.get(part)) {
                if let Some(Value::Object(object)) = parts[index].get_mut(field) {
                    object.insert(key.clone(), entry.clone());
                }
            }
        }
    }
    parts.into_iter().map(Value::Object).collect()
}

/// Gives the state with `count` productions for the venue list `venues` again. A key with no production here is left out.
/// Why: it undoes `keyed` after the patch is applied, also when the venue list changed in between.
pub fn listed(state: &Value, venues: &[String], slice: i64, count: usize) -> Value {
    let mut listed_state = state.clone();
    let keys = production_keys(count, venues);
    let index: HashMap<&str, usize> = keys.iter().enumerate().map(|(index, key)| (key.as_str(), index)).collect();
    if let Some(facilities) = listed_state.get("facilities").and_then(|value| value.as_object()).cloned() {
        listed_state["facilities"] = Value::Array(keys.iter().map(|key| facilities.get(key).cloned().unwrap_or(Value::Null)).collect());
    }
    rename(&mut listed_state, "facMeta", |key| index.get(key).map(|index| index.to_string()));
    for field in BY_PORT {
        rename(&mut listed_state, field, |key| port_of(&index, slice, key).map(|port| port.to_string()));
    }
    listed_state
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::difference;
    use serde_json::json;

    /// Gives a venue list of these keys. Why: the tests use short lists.
    fn list(names: &[&str]) -> Vec<String> {
        names.iter().map(|name| name.to_string()).collect()
    }

    #[test]
    fn round_trips() {
        let venues = list(&["sports.a", "places.b"]);
        let state = json!({"facilities": [{"x": 1}, null, {"x": 3}], "facMeta": {"0": {"name": "A"}, "2": {"name": "SPARE 3"}},
            "meta": {"1": {"n": 1}, "8": {"n": 8}}, "talent": {"5": {"mic": true}}, "extKeys": {}, "panelModels": {}});
        let keyed_state = keyed(&state, &venues, 4);
        assert_eq!(keyed_state["facilities"]["spare.3"], json!({"x": 3}));
        assert_eq!(keyed_state["meta"]["places.b/4"], json!({"n": 8}));
        assert_eq!(keyed_state["talent"]["places.b/1"], json!({"mic": true}));
        assert_eq!(listed(&keyed_state, &venues, 4, 3), state);
    }

    #[test]
    fn a_new_venue_at_the_front_keeps_the_patch_on_its_venue() {
        let old = list(&["sports.a", "places.b"]);
        let new = list(&["venue.new", "sports.a", "places.b"]);
        let base_old = json!({"facilities": [{"x": 0}, {"x": 0}, null], "facMeta": {}, "meta": {}});
        let now = json!({"facilities": [{"x": 0}, {"x": 7}, null], "facMeta": {"1": {"name": "B!"}}, "meta": {"5": {"who": "me"}}});
        let patch = difference::difference(&keyed(&now, &old, 4), &keyed(&base_old, &old, 4)).unwrap();
        // The next start: one more venue at production 0, every other venue one later.
        let base_new = json!({"facilities": [{"x": 0}, {"x": 0}, {"x": 0}], "facMeta": {}, "meta": {}});
        let got = listed(&difference::apply(&keyed(&base_new, &new, 4), &patch), &new, 4, 3);
        assert_eq!(got["facilities"], json!([{"x": 0}, {"x": 0}, {"x": 7}]), "places.b moved from 1 to 2, and its change with it");
        assert_eq!(got["facMeta"], json!({"2": {"name": "B!"}}));
        assert_eq!(got["meta"], json!({"9": {"who": "me"}}), "port 1 of places.b is global port 2*4+1 now");
    }
}
