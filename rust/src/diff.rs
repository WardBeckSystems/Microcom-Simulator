// Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca).
//! The patch of the changes that the operator made, and only those changes.
//!
//! - microcom.json keeps a patch against the venues' programming. The engine builds that programming again at each start.
//! - The patch is a JSON merge patch (RFC 7386). A list with a different length or content goes in whole.
//! - The exception is the top-level `facilities` list: the patch has one entry for each changed production
//!   ({"<index>": patch}).
//! - The browser engine (src/local/diff.ts) does the same.
//!
//! Why (user, 2026-12-12): "how much of this is a delta from the starting point … instead of the same thing over and
//! over". Why a separate file: the patch is one job. `host.rs` uses it to load and save the state.

use serde_json::{Map, Value};

/// Wraps an object or null as {"$": value}. Why: `apply` must not read a whole value as a patch of its own.
fn whole(v: &Value) -> Value {
    if v.is_object() || v.is_null() { Value::Object(Map::from_iter([("$".to_string(), v.clone())])) } else { v.clone() }
}

/// Gives the patch that changes `base` into `now`, or None when they are equal.
///
/// A key that is not in `now` is null in the patch. Why: the host saves only this patch to microcom.json.
pub fn diff(now: &Value, base: &Value) -> Option<Value> {
    if now == base {
        return None;
    }
    let (Value::Object(n), Value::Object(b)) = (now, base) else { return Some(whole(now)) };
    let mut p = Map::new();
    for (k, v) in n {
        match b.get(k) {
            Some(bv) => {
                if let Some(d) = diff(v, bv) {
                    p.insert(k.clone(), d);
                }
            }
            None => {
                p.insert(k.clone(), whole(v));
            }
        }
    }
    for k in b.keys() {
        if !n.contains_key(k) {
            p.insert(k.clone(), Value::Null);
        }
    }
    Some(Value::Object(p))
}

/// Gives `base` with `patch` applied. Why: the host applies the saved patch to the venues' programming at start.
pub fn apply(base: &Value, patch: &Value) -> Value {
    match patch {
        Value::Object(p) if p.len() == 1 && p.contains_key("$") => p["$"].clone(),
        Value::Object(p) => {
            let mut out = base.as_object().cloned().unwrap_or_default();
            for (k, v) in p {
                if v.is_null() {
                    out.remove(k);
                } else {
                    let cur = out.get(k).cloned().unwrap_or(Value::Null);
                    out.insert(k.clone(), apply(&cur, v));
                }
            }
            Value::Object(out)
        }
        _ => patch.clone(),
    }
}

/// Gives one patch from patches of disjoint parts of a state: the entries of each top-level field are put together.
/// Why: the host keeps one patch for each production (Microcom-Simulator#1). A save puts them together, and the result
/// is the patch of the whole state.
pub fn merge<'a>(patches: impl IntoIterator<Item = &'a Value>) -> Value {
    let mut out = Map::new();
    for p in patches {
        for (field, v) in p.as_object().into_iter().flatten() {
            match (out.get_mut(field), v) {
                (Some(Value::Object(o)), Value::Object(x)) => o.extend(x.iter().map(|(k, v)| (k.clone(), v.clone()))),
                _ => {
                    out.insert(field.clone(), v.clone());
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
    let mut s = state.clone();
    if let Some(fs) = s.get("facilities").and_then(|f| f.as_array()).cloned() {
        s["facilities"] = Value::Object(fs.into_iter().enumerate().map(|(i, f)| (i.to_string(), f)).collect());
    }
    s
}

/// Gives the state with `facilities` as a list of `n` again. Why: it undoes `facilities_keyed` after `apply`.
pub fn facilities_listed(state: &Value, n: usize) -> Value {
    let mut s = state.clone();
    if let Some(fs) = s.get("facilities").and_then(|f| f.as_object()).cloned() {
        s["facilities"] = Value::Array((0..n).map(|i| fs.get(&i.to_string()).cloned().unwrap_or(Value::Null)).collect());
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn round_trips() {
        let base = json!({"a": 1, "b": {"c": [1, 2], "d": "x", "n": null}, "e": [0, 0], "gone": 3});
        let now = json!({"a": 1, "b": {"c": [1, 3], "d": "x", "n": 5}, "e": [0, 0], "new": {"z": null}, "nul": null});
        let p = diff(&now, &base).unwrap();
        assert_eq!(apply(&base, &p), now);
        assert_eq!(diff(&base, &base), None);
        // A value that changes to null.
        let now2 = json!({"a": null, "b": base["b"], "e": [0, 0], "gone": 3});
        assert_eq!(apply(&base, &diff(&now2, &base).unwrap()), now2);
    }
}
