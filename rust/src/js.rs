// Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca).
//! The JavaScript (and Python) value rules that the engine's answers follow.
//!
//! The rules: whole numbers are integers, truthiness, int(), str().
//!
//! Why a separate file: the JSON of the engine must read exactly like the JSON of the browser engine (and of the Python
//! engine). `engine.rs`, `routing.rs`, `config.rs` and `host.rs` use these rules.

use serde_json::Value;

/// Gives a number as JSON.stringify writes it: a whole number has no ".0". Why: the replies must equal the browser's.
pub fn num(x: f64) -> Value {
    if x.is_finite() && x.fract() == 0.0 && x.abs() < 9.0e15 {
        Value::from(x as i64)
    } else {
        Value::from(x)
    }
}

/// Gives a client's value with each whole float as an integer (3.0 reads back as 3, as in JavaScript).
/// Why: the engine stores client values and must give them back as JavaScript does.
pub fn norm(v: Value) -> Value {
    match v {
        Value::Number(n) if !n.is_i64() && !n.is_u64() => n.as_f64().map(num).unwrap_or(Value::Number(n)),
        Value::Array(a) => Value::Array(a.into_iter().map(norm).collect()),
        Value::Object(o) => Value::Object(o.into_iter().map(|(k, v)| (k, norm(v))).collect()),
        v => v,
    }
}

/// Gives JavaScript truthiness (`!!x`). Why: the browser engine tests client values with `!!x`.
pub fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().map(|x| x != 0.0 && !x.is_nan()).unwrap_or(false),
        Value::String(s) => !s.is_empty(),
        _ => true,
    }
}

/// Gives JavaScript String(x) for a JSON value. Why: the browser engine makes names and keys with String(x).
pub fn js_string(v: &Value) -> String {
    match v {
        Value::Null => "null".into(),
        Value::Bool(b) => b.to_string(),
        Value::Number(_) => norm(v.clone()).to_string(),
        Value::String(s) => s.clone(),
        Value::Array(a) => {
            a.iter().map(|x| if x.is_null() { String::new() } else { js_string(x) }).collect::<Vec<_>>().join(",")
        }
        Value::Object(_) => "[object Object]".into(),
    }
}

/// Gives Python str(v) for the JSON value types that a client can send. Why: the Python engine's error texts use str().
pub fn py_str(v: &Value) -> String {
    match v {
        Value::Bool(true) => "True".into(),
        Value::Bool(false) => "False".into(),
        v => js_string(v),
    }
}

/// Reads an optional sign and digits as an integer. Why: `py_int`, `py_int_key` and `host_num` share this rule.
fn int_text(s: &str) -> Option<i64> {
    let t = s.trim();
    let digits = t.strip_prefix(['+', '-']).unwrap_or(t);
    if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    t.parse::<i64>().ok()
}

/// Gives Python int(x) for JSON keys and values (strings of digits, or numbers). Why: the Python engine reads ports with int().
pub fn py_int(x: &Value) -> Result<i64, String> {
    match x {
        Value::Number(n) => n
            .as_i64()
            .or_else(|| n.as_f64().filter(|f| f.is_finite()).map(|f| f.trunc() as i64))
            .ok_or_else(|| "cannot convert to int".to_string()),
        Value::Bool(b) => Ok(*b as i64),
        v => {
            let s = js_string(v);
            int_text(&s).ok_or_else(|| format!("invalid literal for int() with base 10: '{s}'"))
        }
    }
}

/// Gives Python int() of an object key. Why: JSON object keys are strings, and the engine reads them as numbers.
pub fn py_int_key(k: &str) -> Result<i64, String> {
    int_text(k).ok_or_else(|| format!("invalid literal for int() with base 10: '{k}'"))
}

/// Gives the host's num(): a number, or a string of digits, truncated to an integer. Why: the host reads ids with num().
pub fn host_num(x: &Value) -> Result<i64, String> {
    match x {
        Value::Number(n) => match n.as_i64() {
            Some(i) => Ok(i),
            None => n
                .as_f64()
                .filter(|f| f.is_finite())
                .map(|f| f.trunc() as i64)
                .ok_or_else(|| format!("invalid number {x}")),
        },
        Value::String(s) => int_text(s).ok_or_else(|| format!("invalid number {x}")),
        _ => Err(format!("invalid number {x}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn javascript_rules() {
        assert_eq!(num(1.0).to_string(), "1");
        assert_eq!(num(0.7).to_string(), "0.7");
        assert_eq!(num(-0.0).to_string(), "0");
        assert_eq!(norm(json!({"x": 3.0, "y": [1.5]})), json!({"x": 3, "y": [1.5]}));
        assert!(!truthy(&json!(0)) && !truthy(&json!("")) && truthy(&json!([])));
        assert_eq!(py_str(&json!(true)), "True");
        assert_eq!(py_str(&json!(2.5)), "2.5");
        assert_eq!(py_int(&json!("2")).unwrap(), 2);
        assert_eq!(py_int(&json!(" -7 ")).unwrap(), -7);
        assert!(py_int(&json!("x")).is_err());
        assert_eq!(host_num(&json!("12")).unwrap(), 12);
        assert!(host_num(&json!(null)).is_err());
    }
}
