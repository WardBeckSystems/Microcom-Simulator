// Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca).
//! The JavaScript (and Python) value rules that the engine's answers follow.
//!
//! The rules: whole numbers are integers, truthiness, `int()`, `str()`.
//!
//! Why a separate file: the JSON (JavaScript Object Notation) of the engine must read exactly like the JSON of the browser engine (and of the Python
//! engine). `engine.rs`, `routing.rs`, `configuration.rs` and `host.rs` use these rules.

use serde_json::Value;

/// Gives a number as JSON.stringify writes it: a whole number has no ".0". Why: the replies must equal the browser's.
pub fn javascript_number(number: f64) -> Value {
    if number.is_finite() && number.fract() == 0.0 && number.abs() < 9.0e15 {
        Value::from(number as i64)
    } else {
        Value::from(number)
    }
}

/// Gives a client's value with each whole float as an integer (3.0 reads back as 3, as in JavaScript).
/// Why: the engine stores client values and must give them back as JavaScript does.
pub fn normalise(value: Value) -> Value {
    match value {
        Value::Number(number) if !number.is_i64() && !number.is_u64() => number.as_f64().map(javascript_number).unwrap_or(Value::Number(number)),
        Value::Array(array) => Value::Array(array.into_iter().map(normalise).collect()),
        Value::Object(object) => Value::Object(object.into_iter().map(|(key, value)| (key, normalise(value))).collect()),
        value => value,
    }
}

/// Gives JavaScript truthiness (`!!value`). Why: the browser engine tests client values with `!!value`.
pub fn truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(flag) => *flag,
        Value::Number(number) => number.as_f64().map(|float| float != 0.0 && !float.is_nan()).unwrap_or(false),
        Value::String(text) => !text.is_empty(),
        _ => true,
    }
}

/// Gives JavaScript `String(value)` for a JSON value. Why: the browser engine makes names and keys with `String(value)`.
pub fn javascript_string(value: &Value) -> String {
    match value {
        Value::Null => "null".into(),
        Value::Bool(flag) => flag.to_string(),
        Value::Number(_) => normalise(value.clone()).to_string(),
        Value::String(text) => text.clone(),
        Value::Array(array) => {
            array.iter().map(|item| if item.is_null() { String::new() } else { javascript_string(item) }).collect::<Vec<_>>().join(",")
        }
        Value::Object(_) => "[object Object]".into(),
    }
}

/// Gives Python `str(value)` for the JSON value types that a client can send. Why: the Python engine's error texts use `str()`.
pub fn python_string(value: &Value) -> String {
    match value {
        Value::Bool(true) => "True".into(),
        Value::Bool(false) => "False".into(),
        value => javascript_string(value),
    }
}

/// Reads an optional sign and digits as an integer. Why: `python_integer`, `python_integer_key` and `host_number` share this rule.
fn integer_text(text: &str) -> Option<i64> {
    let trimmed = text.trim();
    let digits = trimmed.strip_prefix(['+', '-']).unwrap_or(trimmed);
    if digits.is_empty() || !digits.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    trimmed.parse::<i64>().ok()
}

/// Gives Python `int(value)` for JSON keys and values (strings of digits, or numbers). Why: the Python engine reads ports with `int()`.
pub fn python_integer(value: &Value) -> Result<i64, String> {
    match value {
        Value::Number(number) => number
            .as_i64()
            .or_else(|| number.as_f64().filter(|float| float.is_finite()).map(|float| float.trunc() as i64))
            .ok_or_else(|| "cannot convert to int".to_string()),
        Value::Bool(flag) => Ok(*flag as i64),
        other => {
            let text = javascript_string(other);
            integer_text(&text).ok_or_else(|| format!("invalid literal for int() with base 10: '{text}'"))
        }
    }
}

/// Gives Python `int()` of an object key. Why: JSON object keys are strings, and the engine reads them as numbers.
pub fn python_integer_key(key: &str) -> Result<i64, String> {
    integer_text(key).ok_or_else(|| format!("invalid literal for int() with base 10: '{key}'"))
}

/// Gives the browser host's `num()`: a number, or a string of digits, truncated to an integer. Why: the host reads ids with it.
pub fn host_number(value: &Value) -> Result<i64, String> {
    match value {
        Value::Number(number) => match number.as_i64() {
            Some(integer) => Ok(integer),
            None => number
                .as_f64()
                .filter(|float| float.is_finite())
                .map(|float| float.trunc() as i64)
                .ok_or_else(|| format!("invalid number {value}")),
        },
        Value::String(text) => integer_text(text).ok_or_else(|| format!("invalid number {value}")),
        _ => Err(format!("invalid number {value}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn javascript_rules() {
        assert_eq!(javascript_number(1.0).to_string(), "1");
        assert_eq!(javascript_number(0.7).to_string(), "0.7");
        assert_eq!(javascript_number(-0.0).to_string(), "0");
        assert_eq!(normalise(json!({"x": 3.0, "y": [1.5]})), json!({"x": 3, "y": [1.5]}));
        assert!(!truthy(&json!(0)) && !truthy(&json!("")) && truthy(&json!([])));
        assert_eq!(python_string(&json!(true)), "True");
        assert_eq!(python_string(&json!(2.5)), "2.5");
        assert_eq!(python_integer(&json!("2")).unwrap(), 2);
        assert_eq!(python_integer(&json!(" -7 ")).unwrap(), -7);
        assert!(python_integer(&json!("x")).is_err());
        assert_eq!(host_number(&json!("12")).unwrap(), 12);
        assert!(host_number(&json!(null)).is_err());
    }
}
