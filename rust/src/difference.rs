// Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca).
//! The patch of the changes that the operator made, and only those changes.
//!
//! - microcom.json keeps a patch against the venues' programming. The engine builds that programming again at each start.
//! - The patch is a JSON (JavaScript Object Notation) merge patch (RFC 7386). A list with a different length or content goes in whole.
//! - The exception is the top-level `facilities` list: the patch has one entry for each changed production
//!   ({"<index>": patch}).
//! - The browser engine (src/local/diff.ts) does the same.
//!
//! Why (user, 2026-12-12): "how much of this is a delta from the starting point … instead of the same thing over and
//! over". Why a separate file: the patch is one job. `host.rs` uses it to load and save the state.

use serde_json::{Map, Value};

/// Wraps an object or null as {"$": value}. Why: `apply` must not read a whole value as a patch of its own.
fn whole(value: &Value) -> Value {
    if value.is_object() || value.is_null() { Value::Object(Map::from_iter([("$".to_string(), value.clone())])) } else { value.clone() }
}

/// Gives the patch that changes `base` into `now`, or None when they are equal.
///
/// A key that is not in `now` is null in the patch. Why: the host saves only this patch to microcom.json.
pub fn difference(now: &Value, base: &Value) -> Option<Value> {
    if now == base {
        return None;
    }
    let (Value::Object(now_object), Value::Object(base_object)) = (now, base) else { return Some(whole(now)) };
    let mut patch = Map::new();
    for (key, value) in now_object {
        match base_object.get(key) {
            Some(base_value) => {
                if let Some(change) = difference(value, base_value) {
                    patch.insert(key.clone(), change);
                }
            }
            None => {
                patch.insert(key.clone(), whole(value));
            }
        }
    }
    for key in base_object.keys() {
        if !now_object.contains_key(key) {
            patch.insert(key.clone(), Value::Null);
        }
    }
    Some(Value::Object(patch))
}

/// Gives `base` with `patch` applied. Why: the host applies the saved patch to the venues' programming at start.
pub fn apply(base: &Value, patch: &Value) -> Value {
    match patch {
        Value::Object(patch) if patch.len() == 1 && patch.contains_key("$") => patch["$"].clone(),
        Value::Object(patch) => {
            let mut merged = base.as_object().cloned().unwrap_or_default();
            for (key, value) in patch {
                if value.is_null() {
                    merged.remove(key);
                } else {
                    let current = merged.get(key).cloned().unwrap_or(Value::Null);
                    merged.insert(key.clone(), apply(&current, value));
                }
            }
            Value::Object(merged)
        }
        _ => patch.clone(),
    }
}

/// Gives one patch from patches of disjoint parts of a state: the entries of each top-level field are put together.
/// Why: the host keeps one patch for each production (Microcom-Simulator#1). A save puts them together, and the result
/// is the patch of the whole state.
pub fn merge<'patch>(patches: impl IntoIterator<Item = &'patch Value>) -> Value {
    let mut out = Map::new();
    for patch in patches {
        for (field, value) in patch.as_object().into_iter().flatten() {
            match (out.get_mut(field), value) {
                (Some(Value::Object(existing)), Value::Object(added)) => existing.extend(added.iter().map(|(key, value)| (key.clone(), value.clone()))),
                _ => {
                    out.insert(field.clone(), value.clone());
                }
            }
        }
    }
    Value::Object(out)
}

/// Gives the state with `facilities` as {"<index>": facility}.
///
/// Why: a change in one production then gives a patch for that production only, not the whole list.
pub fn facilities_keyed(state: &Value) -> Value {
    let mut keyed = state.clone();
    if let Some(facilities) = keyed.get("facilities").and_then(|value| value.as_array()).cloned() {
        keyed["facilities"] = Value::Object(facilities.into_iter().enumerate().map(|(index, facility)| (index.to_string(), facility)).collect());
    }
    keyed
}

/// Gives the state with `facilities` as a list of `count` again. Why: it undoes `facilities_keyed` after `apply`.
pub fn facilities_listed(state: &Value, count: usize) -> Value {
    let mut listed = state.clone();
    if let Some(facilities) = listed.get("facilities").and_then(|value| value.as_object()).cloned() {
        listed["facilities"] = Value::Array((0..count).map(|index| facilities.get(&index.to_string()).cloned().unwrap_or(Value::Null)).collect());
    }
    listed
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn round_trips() {
        let base = json!({"a": 1, "b": {"c": [1, 2], "d": "x", "n": null}, "e": [0, 0], "gone": 3});
        let now = json!({"a": 1, "b": {"c": [1, 3], "d": "x", "n": 5}, "e": [0, 0], "new": {"z": null}, "nul": null});
        let patch = difference(&now, &base).unwrap();
        assert_eq!(apply(&base, &patch), now);
        assert_eq!(difference(&base, &base), None);
        // A value that changes to null.
        let nulled = json!({"a": null, "b": base["b"], "e": [0, 0], "gone": 3});
        assert_eq!(apply(&base, &difference(&nulled, &base).unwrap()), nulled);
    }
}
