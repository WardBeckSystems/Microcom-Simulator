// Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca).
//! The saved state keyed by venue, not by production number.
//!
//! - A production has the key of its venue, "<rack>.<key>" (data/venues.json). A spare production has "spare.<n>"
//!   (n = 1-based production number, as its name SPARE n).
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

/// Gives the key of each of `n` productions: the venue key, then "spare.<n>". Why: `keyed` and `listed` use one list.
pub fn production_keys(n: usize, venues: &[String]) -> Vec<String> {
    (0..n).map(|i| venues.get(i).cloned().unwrap_or_else(|| format!("spare.{}", i + 1))).collect()
}

/// Gives the venue keys ("<rack>.<key>") of data/venues.json, in production order. Why: the host keys its state with them.
pub fn venue_keys() -> Vec<String> {
    crate::venues::all().iter().map(|v| format!("{}.{}", v.rack, v.key)).collect()
}

/// Gives the port key "<production key>/<local>" of global port `gid`, or None outside the productions.
/// Why: `keyed` renames the port maps with it.
fn port_key(keys: &[String], slice: i64, gid: i64) -> Option<String> {
    if gid < 1 || slice < 1 {
        return None;
    }
    let f = ((gid - 1) / slice) as usize;
    Some(format!("{}/{}", keys.get(f)?, (gid - 1) % slice + 1))
}

/// Gives the global port of a port key, or None when its production is not in the list. Why: `listed` undoes `port_key`.
fn port_of(index: &HashMap<&str, usize>, slice: i64, k: &str) -> Option<i64> {
    let (p, local) = k.rsplit_once('/')?;
    let local: i64 = local.parse().ok().filter(|l| (1..=slice).contains(l))?;
    Some(*index.get(p)? as i64 * slice + local)
}

/// Renames the keys of the object at `field` with `f`; a key that `f` drops is left out. Why: one loop for all fields.
fn rename(s: &mut Value, field: &str, f: impl Fn(&str) -> Option<String>) {
    if let Some(o) = s.get(field).and_then(|v| v.as_object()).cloned() {
        s[field] = Value::Object(o.into_iter().filter_map(|(k, v)| f(&k).map(|k| (k, v))).collect::<Map<_, _>>());
    }
}

/// Gives the state keyed by venue. Why: `host.rs` saves the patch of this form.
pub fn keyed(state: &Value, venues: &[String], slice: i64) -> Value {
    let mut s = state.clone();
    let n = s.get("facilities").and_then(|f| f.as_array()).map(|a| a.len()).unwrap_or(0);
    let keys = production_keys(n, venues);
    if let Some(fs) = s.get("facilities").and_then(|f| f.as_array()).cloned() {
        s["facilities"] = Value::Object(keys.iter().cloned().zip(fs).collect());
    }
    rename(&mut s, "facMeta", |k| keys.get(k.parse::<usize>().ok()?).cloned());
    for field in BY_PORT {
        rename(&mut s, field, |k| port_key(&keys, slice, k.parse().ok()?));
    }
    s
}

/// Gives the saved state of one production (`Engine::production_state`) keyed by venue, as `keyed` gives it for the
/// whole state. `keys` are the production keys (`production_keys`).
/// Why: the host makes the patch of one changed production from it (Microcom-Simulator#1).
pub fn keyed_production(part: &Value, f: usize, keys: &[String], slice: i64) -> Value {
    let mut s = part.clone();
    if let Some(k) = keys.get(f) {
        s["facilities"] = Value::Object(Map::from_iter([(k.clone(), part.get("facilities").cloned().unwrap_or(Value::Null))]));
    }
    rename(&mut s, "facMeta", |k| keys.get(k.parse::<usize>().ok()?).cloned());
    for field in BY_PORT {
        rename(&mut s, field, |k| port_key(keys, slice, k.parse().ok()?));
    }
    s
}

/// Splits a state keyed by venue into one part for each production of `keys`: each part has every field of the state,
/// with only the entries of its production. A key of no production is left out.
/// Why: the host keeps the venues' programming in parts, to compare one changed production with its own part.
pub fn split(state: &Value, keys: &[String]) -> Vec<Value> {
    let index: HashMap<&str, usize> = keys.iter().enumerate().map(|(i, k)| (k.as_str(), i)).collect();
    let mut parts: Vec<Map<String, Value>> = vec![Map::new(); keys.len()];
    for (field, v) in state.as_object().into_iter().flatten() {
        for p in parts.iter_mut() {
            p.insert(field.clone(), Value::Object(Map::new()));
        }
        let by_port = BY_PORT.contains(&field.as_str());
        for (k, x) in v.as_object().into_iter().flatten() {
            let prod = if by_port { k.rsplit_once('/').map(|(p, _)| p) } else { Some(k.as_str()) };
            if let Some(&i) = prod.and_then(|p| index.get(p)) {
                if let Some(Value::Object(o)) = parts[i].get_mut(field) {
                    o.insert(k.clone(), x.clone());
                }
            }
        }
    }
    parts.into_iter().map(Value::Object).collect()
}

/// Gives the state with `n` productions for the venue list `venues` again. A key with no production here is left out.
/// Why: it undoes `keyed` after the patch is applied, also when the venue list changed in between.
pub fn listed(state: &Value, venues: &[String], slice: i64, n: usize) -> Value {
    let mut s = state.clone();
    let keys = production_keys(n, venues);
    let index: HashMap<&str, usize> = keys.iter().enumerate().map(|(i, k)| (k.as_str(), i)).collect();
    if let Some(fs) = s.get("facilities").and_then(|f| f.as_object()).cloned() {
        s["facilities"] = Value::Array(keys.iter().map(|k| fs.get(k).cloned().unwrap_or(Value::Null)).collect());
    }
    rename(&mut s, "facMeta", |k| index.get(k).map(|i| i.to_string()));
    for field in BY_PORT {
        rename(&mut s, field, |k| port_of(&index, slice, k).map(|g| g.to_string()));
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::diff;
    use serde_json::json;

    /// Gives a venue list of these keys. Why: the tests use short lists.
    fn list(k: &[&str]) -> Vec<String> {
        k.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn round_trips() {
        let v = list(&["sports.a", "places.b"]);
        let st = json!({"facilities": [{"x": 1}, null, {"x": 3}], "facMeta": {"0": {"name": "A"}, "2": {"name": "SPARE 3"}},
            "meta": {"1": {"n": 1}, "8": {"n": 8}}, "talent": {"5": {"mic": true}}, "extKeys": {}, "panelModels": {}});
        let k = keyed(&st, &v, 4);
        assert_eq!(k["facilities"]["spare.3"], json!({"x": 3}));
        assert_eq!(k["meta"]["places.b/4"], json!({"n": 8}));
        assert_eq!(k["talent"]["places.b/1"], json!({"mic": true}));
        assert_eq!(listed(&k, &v, 4, 3), st);
    }

    #[test]
    fn a_new_venue_at_the_front_keeps_the_patch_on_its_venue() {
        let old = list(&["sports.a", "places.b"]);
        let new = list(&["venue.new", "sports.a", "places.b"]);
        let base_old = json!({"facilities": [{"x": 0}, {"x": 0}, null], "facMeta": {}, "meta": {}});
        let now = json!({"facilities": [{"x": 0}, {"x": 7}, null], "facMeta": {"1": {"name": "B!"}}, "meta": {"5": {"who": "me"}}});
        let patch = diff::diff(&keyed(&now, &old, 4), &keyed(&base_old, &old, 4)).unwrap();
        // The next start: one more venue at production 0, every other venue one later.
        let base_new = json!({"facilities": [{"x": 0}, {"x": 0}, {"x": 0}], "facMeta": {}, "meta": {}});
        let got = listed(&diff::apply(&keyed(&base_new, &new, 4), &patch), &new, 4, 3);
        assert_eq!(got["facilities"], json!([{"x": 0}, {"x": 0}, {"x": 7}]), "places.b moved from 1 to 2, and its change with it");
        assert_eq!(got["facMeta"], json!({"2": {"name": "B!"}}));
        assert_eq!(got["meta"], json!({"9": {"who": "me"}}), "port 1 of places.b is global port 2*4+1 now");
    }
}
