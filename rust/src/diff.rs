// Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca).
//! What the operator changed, and only that (user, 2026-12-12: "how much of this is a delta from the starting point …
//! instead of the same thing over and over"): microcom.json keeps a patch against the venues' programming, which is
//! built again at every start. A JSON merge patch (RFC 7386) where lists of a different length or content are
//! replaced whole, except the top level's facilities, patched production by production ({"<index>": patch}).
//! The browser engine (src/local/diff.ts) does the same.

use serde_json::{Map, Value};

/// A value put in whole: an object or null wrapped as {"$": value}, so it is not read as a patch of its own.
fn whole(v: &Value) -> Value {
    if v.is_object() || v.is_null() { Value::Object(Map::from_iter([("$".to_string(), v.clone())])) } else { v.clone() }
}

/// The patch that turns `base` into `now` (None: no change). A key gone from `now` is null in the patch.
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

/// `base` with `patch` applied.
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

/// facilities as {"<index>": facility} so a production's change patches that production alone
pub fn facilities_keyed(state: &Value) -> Value {
    let mut s = state.clone();
    if let Some(fs) = s.get("facilities").and_then(|f| f.as_array()).cloned() {
        s["facilities"] = Value::Object(fs.into_iter().enumerate().map(|(i, f)| (i.to_string(), f)).collect());
    }
    s
}

/// back from facilities_keyed: a list of `n`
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
        // a value that becomes null
        let now2 = json!({"a": null, "b": base["b"], "e": [0, 0], "gone": 3});
        assert_eq!(apply(&base, &diff(&now2, &base).unwrap()), now2);
    }
}
