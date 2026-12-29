// Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca).
//! The MicroCOM II configuration of one production (facility).
//!
//! It holds the bus names, terminal keys, groups, call and camera arrays, ISOs, IFBs (Interruptible Foldback), relays and the EPC (Electronic Pegboard)
//! table. Its JSON (JavaScript Object Notation) has the shape that the browser engine and the MicroCOM III screen use (`FacilityJson`).
//!
//! Why a separate file: the configuration and its JSON are one job. `engine.rs`, `routing.rs` and `demo.rs` use it.

use crate::javascript::{python_integer, python_integer_key};
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;

/// The value of an empty entry in the MicroCOM tables. Why: MCOM.EXE writes 0xff for "no bus".
pub const EMPTY: i64 = 0xff;

/// Gives the shape of a terminal type: (key count, key offset, block count, name) (specification 05 §6.10 and specification 02).
/// Why: the engine and the screens need the number of keys of each panel type.
pub fn terminal(type_code: &str) -> Option<(usize, usize, usize, &'static str)> {
    Some(match type_code {
        "0" => (40, 6, 1, ""),
        "1" => (10, 6, 1, "M7880"),
        "2" => (20, 6, 2, "M7880/81"),
        "3" => (6, 2, 1, "M7880B"),
        "4" => (16, 12, 2, "M7880D"),
        "5" => (36, 6, 4, "M7880/F"),
        "6" => (36, 12, 4, "M7880D/F"),
        "7" => (10, 6, 1, "M7882/83"),
        "8" => (12, 8, 1, "M7884/85"),
        "9" => (6, 2, 1, "M7840"),
        _ => return None,
    })
}

/// Gives the numbers from `first` to `last` as text. Why: `key_labels` makes runs of numbered keys.
fn number_texts(first: i64, last: i64) -> impl Iterator<Item = String> {
    (first..=last).map(|number| number.to_string())
}

/// Gives the physical key label of each slot for a terminal type (specification 04 §2.2), or None for an unknown type.
/// Why: the panels and the screens show the key labels.
pub fn key_labels(type_code: &str) -> Option<Vec<String>> {
    let letter_keys = || ["A", "B", "C", "D"].into_iter().map(String::from);
    let blank = |count: usize| std::iter::repeat_n(String::new(), count);
    let second = || (1..=16).map(|number| format!("2:{number}"));
    Some(match type_code {
        "1" | "7" => number_texts(1, 6).chain(letter_keys()).collect(),
        "2" => number_texts(1, 6).chain(letter_keys()).chain(number_texts(7, 16)).collect(),
        "3" => ["1", "2"].into_iter().map(String::from).chain(letter_keys()).collect(),
        "9" => ["#0", "#9", "#1", "#2", "#3", "#4"].into_iter().map(String::from).collect(),
        "4" => number_texts(1, 12).chain(letter_keys()).collect(),
        "8" => number_texts(1, 8).chain(letter_keys()).collect(),
        "5" => number_texts(1, 6).chain(letter_keys()).chain(blank(10)).chain(second()).collect(),
        "6" => number_texts(1, 12).chain(letter_keys()).chain(blank(4)).chain(second()).collect(),
        "0" => number_texts(1, 40).collect(),
        _ => return None,
    })
}

/// Gives the name of a phantom code from its family (attribute byte -> prefix, digits), for example `GRP1`.
/// Why: keys to groups, arrays, conferences, events and ISOs show these names.
pub fn phantom_name(attribute: i64, code: i64) -> Option<String> {
    let (prefix, digits) = match attribute {
        0xc1 => ("GRP", 1),
        0xc4 => ("CA", 2),
        0xc3 => ("CMA", 1),
        0xc5 => ("CNF", 1),
        0xc6 => ("EV", 2),
        0xcb => ("IS", 2),
        _ => return None,
    };
    Some(format!("{prefix}{code:0digits$}"))
}

/// One row of the EPC (pegboard) table: input, output, type, external trigger and comment.
/// Why: the routing makes permanent, inhibit and external routes from these rows.
#[derive(Clone, Debug, PartialEq)]
pub struct Epc {
    pub input: i64,
    pub out: i64,
    pub type_code: i64,
    pub external_trigger: i64,
    pub comment: String,
}

impl Epc {
    /// Gives the row as JSON. Why: the configuration JSON lists the EPC rows.
    pub fn json(&self) -> Value {
        json!({"in": self.input, "out": self.out, "type": self.type_code, "ext": self.external_trigger, "comment": self.comment})
    }
}

/// The configuration of one production. Why: the engine keeps one for each production and routes from it.
#[derive(Clone, Debug)]
pub struct FacilityConfiguration {
    pub size: i64,
    pub mnemonic: BTreeMap<i64, String>,
    pub attribute: BTreeMap<i64, i64>,
    pub term: BTreeMap<i64, String>,
    pub description: BTreeMap<i64, String>,
    pub overlay: BTreeMap<i64, String>,
    pub keypad: Vec<String>,
    pub phantom: Vec<String>,
    pub relay_out: Vec<i64>,
    pub relay_mask: Vec<String>,
    pub ifb_bus: Vec<i64>,
    pub ifb_program: Vec<i64>,
    pub ifb_mode: i64,
    pub program_limit: i64,
    pub camera_array: Vec<i64>,
    pub camera_flags: Vec<i64>,
    pub iso: Vec<i64>,
    pub call: Vec<Vec<i64>>,
    pub epc: Vec<Epc>,
    pub keys: BTreeMap<i64, Vec<[i64; 2]>>,
    pub groups: BTreeMap<i64, Vec<i64>>,
}

impl Default for FacilityConfiguration {
    fn default() -> Self {
        Self {
            size: 0,
            mnemonic: BTreeMap::new(),
            attribute: BTreeMap::new(),
            term: BTreeMap::new(),
            description: BTreeMap::new(),
            overlay: BTreeMap::new(),
            keypad: vec!["....".into(); 18],
            phantom: vec![String::new(); 60],
            relay_out: vec![0; 12],
            relay_mask: vec!["ff".repeat(30); 12],
            ifb_bus: vec![0; 48],
            ifb_program: vec![0; 48],
            ifb_mode: 0,
            program_limit: 0,
            camera_array: vec![0; 96],
            camera_flags: vec![0; 8],
            iso: vec![0; 24],
            call: vec![vec![0; 24]; 12],
            epc: Vec::new(),
            keys: BTreeMap::new(),
            groups: BTreeMap::new(),
        }
    }
}

/// The fields of a configuration, in FacilityJson order. Why: the JSON must keep the browser engine's key order.
pub const FIELDS: [&str; 21] = [
    "size",
    "mnemonic",
    "attr",
    "term",
    "desc",
    "overlay",
    "keypad",
    "phantom",
    "relay_out",
    "relay_mask",
    "ifb_bus",
    "ifb_pgm",
    "ifb_mode",
    "pgm_limit",
    "cam",
    "cam_flags",
    "iso",
    "call",
    "epc",
    "keys",
    "groups",
];
/// Gives a map as a JSON object with string keys. Why: JSON keys are strings.
fn map_json<Entry, ToJson: Fn(&Entry) -> Value>(map: &BTreeMap<i64, Entry>, to_json: ToJson) -> Value {
    Value::Object(map.iter().map(|(key, entry)| (key.to_string(), to_json(entry))).collect())
}

/// Reads an integer, or gives an error that names the field. Why: client values must be checked.
fn integer_of(value: &Value, what: &str) -> Result<i64, String> {
    match value {
        Value::Number(number) => number
            .as_i64()
            .or_else(|| number.as_f64().filter(|number| number.fract() == 0.0).map(|number| number as i64))
            .ok_or_else(|| format!("{what} must be whole numbers")),
        _ => Err(format!("{what} must be whole numbers")),
    }
}

/// Reads a string, or gives an error that names the field. Why: client values must be checked.
fn string_of(value: &Value, what: &str) -> Result<String, String> {
    value.as_str().map(String::from).ok_or_else(|| format!("{what} must be strings"))
}

/// Reads a list, or gives an error that names the field. Why: client values must be checked.
fn list_of<'value>(value: &'value Value, what: &str) -> Result<&'value Vec<Value>, String> {
    value.as_array().ok_or_else(|| format!("{what} must be a list"))
}

/// Reads a list of integers. Why: most list fields hold bus numbers.
fn integers(value: &Value, what: &str) -> Result<Vec<i64>, String> {
    list_of(value, what)?.iter().map(|item| integer_of(item, what)).collect()
}

/// Reads a key entry [type, target]. Why: each key of a terminal is a pair.
fn pair(value: &Value) -> Result<[i64; 2], String> {
    match value.as_array().map(|entry| entry.as_slice()) {
        Some([code, attribute]) => Ok([integer_of(code, "keys")?, integer_of(attribute, "keys")?]),
        _ => Err("keys must be lists of [code, attr] pairs".into()),
    }
}

/// Reads one EPC row from JSON. Why: the client sends the EPC table as JSON.
fn epc_of(value: &Value) -> Result<Epc, String> {
    let object = value.as_object().ok_or("epc entries must be {in, out, type, ext, comment}")?;
    let number_at = |name: &str| object.get(name).map(|item| integer_of(item, "epc")).unwrap_or(Ok(0));
    Ok(Epc {
        input: number_at("in")?,
        out: number_at("out")?,
        type_code: number_at("type")?,
        external_trigger: number_at("ext")?,
        comment: object.get("comment").and_then(|item| item.as_str()).unwrap_or("").to_string(),
    })
}

/// One change of a field: its name (for the refusals), the new value, and whether it merges (see `set_field`).
struct Change<'change> {
    field: &'change str,
    value: &'change Value,
    merge: bool,
}

/// Sets one field of a configuration.
type FieldSetter = fn(&mut FacilityConfiguration, Change) -> Result<(), String>;

/// The setter of each field, by its name, in the order of `FIELDS`. Why: `set_field` looks the name up here.
const FIELD_SETTERS: [(&str, FieldSetter); 21] = [
    ("size", |configuration, change| set_number(&mut configuration.size, change)),
    ("mnemonic", |configuration, change| set_map(&mut configuration.mnemonic, change, string_of)),
    ("attr", |configuration, change| set_map(&mut configuration.attribute, change, integer_of)),
    ("term", |configuration, change| set_map(&mut configuration.term, change, string_of)),
    ("desc", |configuration, change| set_map(&mut configuration.description, change, string_of)),
    ("overlay", |configuration, change| set_map(&mut configuration.overlay, change, string_of)),
    ("keypad", |configuration, change| set_list(&mut configuration.keypad, change, string_of)),
    ("phantom", |configuration, change| set_list(&mut configuration.phantom, change, string_of)),
    ("relay_out", |configuration, change| set_list(&mut configuration.relay_out, change, integer_of)),
    ("relay_mask", |configuration, change| set_list(&mut configuration.relay_mask, change, string_of)),
    ("ifb_bus", |configuration, change| set_list(&mut configuration.ifb_bus, change, integer_of)),
    ("ifb_pgm", |configuration, change| set_list(&mut configuration.ifb_program, change, integer_of)),
    ("ifb_mode", |configuration, change| set_number(&mut configuration.ifb_mode, change)),
    ("pgm_limit", |configuration, change| set_number(&mut configuration.program_limit, change)),
    ("cam", |configuration, change| set_list(&mut configuration.camera_array, change, integer_of)),
    ("cam_flags", |configuration, change| set_list(&mut configuration.camera_flags, change, integer_of)),
    ("iso", |configuration, change| set_list(&mut configuration.iso, change, integer_of)),
    ("call", |configuration, change| set_list(&mut configuration.call, change, integers)),
    // The EPC table takes any number of rows.
    ("epc", |configuration, change| set_table(&mut configuration.epc, change, |row, _| epc_of(row))),
    ("keys", |configuration, change| set_map(&mut configuration.keys, change, |item, field| list_of(item, field)?.iter().map(pair).collect())),
    ("groups", |configuration, change| set_map(&mut configuration.groups, change, integers)),
];

/// Reads one entry of a map or a list; the second argument is the field's name, for the refusal.
type EntryReader<Entry> = fn(&Value, &str) -> Result<Entry, String>;

/// Replaces a number.
fn set_number(setting: &mut i64, change: Change) -> Result<(), String> {
    *setting = python_integer(change.value)?;
    Ok(())
}

/// Merges {bus: value} into a map (null deletes), or replaces the map. The entries before a bad one stay changed.
fn set_map<Entry>(map: &mut BTreeMap<i64, Entry>, change: Change, read: EntryReader<Entry>) -> Result<(), String> {
    let field = change.field;
    let entries = change.value.as_object().ok_or_else(|| format!("{field} must be an object of {{bus: value}}"))?;
    if !change.merge {
        map.clear();
    }
    for (key, item) in entries {
        let number_key = python_integer_key(key)?;
        if item.is_null() {
            map.remove(&number_key);
        } else {
            map.insert(number_key, read(item, field)?);
        }
    }
    Ok(())
}

/// Replaces a list whole. With `merge` the new list must have the old length.
fn set_list<Entry>(list: &mut Vec<Entry>, change: Change, read: EntryReader<Entry>) -> Result<(), String> {
    let length = list.len();
    if change.merge && change.value.as_array().map(Vec::len) != Some(length) {
        return Err(format!("{} must be a list of {length}", change.field));
    }
    set_table(list, change, read)
}

/// Replaces a list whole, of any length. With `merge`, a value that is not a list is refused with the old length.
fn set_table<Entry>(table: &mut Vec<Entry>, change: Change, read: EntryReader<Entry>) -> Result<(), String> {
    let field = change.field;
    if change.merge && !change.value.is_array() {
        return Err(format!("{field} must be a list of {}", table.len()));
    }
    *table = list_of(change.value, field)?.iter().map(|item| read(item, field)).collect::<Result<_, _>>()?;
    Ok(())
}

impl FacilityConfiguration {
    /// Gives the configuration as JSON in FacilityJson order. Why: snapshots and microcom.json use this form.
    pub fn to_json(&self) -> Value {
        let text_map = |map: &BTreeMap<i64, String>| map_json(map, |item| json!(item));
        let mut object = Map::new();
        object.insert("size".into(), json!(self.size));
        object.insert("mnemonic".into(), text_map(&self.mnemonic));
        object.insert("attr".into(), map_json(&self.attribute, |item| json!(item)));
        object.insert("term".into(), text_map(&self.term));
        object.insert("desc".into(), text_map(&self.description));
        object.insert("overlay".into(), text_map(&self.overlay));
        object.insert("keypad".into(), json!(self.keypad));
        object.insert("phantom".into(), json!(self.phantom));
        object.insert("relay_out".into(), json!(self.relay_out));
        object.insert("relay_mask".into(), json!(self.relay_mask));
        object.insert("ifb_bus".into(), json!(self.ifb_bus));
        object.insert("ifb_pgm".into(), json!(self.ifb_program));
        object.insert("ifb_mode".into(), json!(self.ifb_mode));
        object.insert("pgm_limit".into(), json!(self.program_limit));
        object.insert("cam".into(), json!(self.camera_array));
        object.insert("cam_flags".into(), json!(self.camera_flags));
        object.insert("iso".into(), json!(self.iso));
        object.insert("call".into(), json!(self.call));
        object.insert("epc".into(), Value::Array(self.epc.iter().map(Epc::json).collect()));
        object.insert("keys".into(), map_json(&self.keys, |item| json!(item)));
        object.insert("groups".into(), map_json(&self.groups, |item| json!(item)));
        Value::Object(object)
    }

    /// Makes a configuration from its saved JSON. Fields that are not there keep their defaults; bad fields are skipped.
    /// Why: the host loads the configurations from microcom.json.
    pub fn from_json(saved: &Map<String, Value>) -> FacilityConfiguration {
        let mut configuration = FacilityConfiguration::default();
        for field in FIELDS {
            if let Some(value) = saved.get(field) {
                let _ = configuration.set_field(field, value, false);
            }
        }
        configuration
    }

    /// Sets one field from JSON.
    ///
    /// - Maps take {bus: value}. With `merge`, they merge and null deletes; without it, they are replaced.
    /// - Lists and numbers are replaced whole.
    ///
    /// Why: the `config` message of a client changes one field.
    pub fn set_field(&mut self, field: &str, value: &Value, merge: bool) -> Result<(), String> {
        let (_, setter) = FIELD_SETTERS.iter().find(|(known, _)| *known == field).ok_or_else(|| format!("unknown configuration field '{field}'"))?;
        setter(self, Change { field, value, merge })
    }

    /// Gives true when bus `bus` is set in the input mask of relay `relay`. Why: the routing closes a relay only for
    /// the selected inputs.
    pub fn mask_bit(&self, relay: usize, bus: i64) -> bool {
        if !(1..=240).contains(&bus) {
            return false;
        }
        let Some(hexadecimal) = self.relay_mask.get(relay) else { return false };
        let byte_index = ((bus - 1) >> 3) as usize;
        let byte = hexadecimal
            .as_bytes()
            .get(byte_index * 2..byte_index * 2 + 2)
            .and_then(|digits| std::str::from_utf8(digits).ok())
            .and_then(|digits| u8::from_str_radix(digits, 16).ok())
            .unwrap_or(0);
        (byte >> ((bus - 1) & 7)) & 1 == 1
    }

    /// Gives the IFB (Interruptible Foldback) number from an 'IFnn' mnemonic (specification 03), else 0. Why: the IFB keys find their bus by this number.
    pub fn ifb_number_of(&self, bus: i64) -> i64 {
        let mnemonic: Vec<char> = self.mnemonic.get(&bus).map(|text| text.chars().collect()).unwrap_or_default();
        let head: String = mnemonic.iter().take(2).collect::<String>().to_uppercase();
        let digits: String = mnemonic.iter().skip(2).take(2).collect::<String>();
        let digits = digits.trim();
        if head == "IF" && !digits.is_empty() && digits.bytes().all(|digit| digit.is_ascii_digit()) {
            let number: i64 = digits.parse().unwrap_or(0);
            if (1..=48).contains(&number) {
                return number;
            }
        }
        0
    }
}

/// Gives `list.slice(start, end)` and never panics. Why: the Rust copy must act as JavaScript's slice on short lists.
pub fn slice<Item>(items: &[Item], start: usize, end: usize) -> &[Item] {
    let start = start.min(items.len());
    &items[start..end.min(items.len()).max(start)]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn labels_and_masks() {
        assert_eq!(key_labels("5").unwrap().len(), 36);
        assert_eq!(key_labels("6").unwrap()[16], "");
        assert_eq!(phantom_name(0xc4, 3).as_deref(), Some("CA03"));
        let mut configuration = FacilityConfiguration::default();
        assert!(configuration.mask_bit(0, 1) && configuration.mask_bit(0, 240) && !configuration.mask_bit(0, 241));
        configuration.relay_mask[1] = format!("02{}", "00".repeat(29));
        assert!(configuration.mask_bit(1, 2) && !configuration.mask_bit(1, 1));
        configuration.mnemonic.insert(25, "if07".into());
        assert_eq!(configuration.ifb_number_of(25), 7);
        let back = FacilityConfiguration::from_json(configuration.to_json().as_object().unwrap());
        assert_eq!(back.to_json(), configuration.to_json());
    }

    /// Each field name with a value for it, in the order of the JSON.
    const EACH_FIELD: [(&str, &str); 21] = [
        ("size", "3"),
        ("mnemonic", r#"{"5": "PGM"}"#),
        ("attr", r#"{"5": 193}"#),
        ("term", r#"{"5": "1"}"#),
        ("desc", r#"{"5": "Director"}"#),
        ("overlay", r#"{"5": "OVER"}"#),
        ("keypad", r#"["1234"]"#),
        ("phantom", r#"["GRP1"]"#),
        ("relay_out", "[4]"),
        ("relay_mask", r#"["0f"]"#),
        ("ifb_bus", "[6]"),
        ("ifb_pgm", "[7]"),
        ("ifb_mode", "1"),
        ("pgm_limit", "2"),
        ("cam", "[8]"),
        ("cam_flags", "[9]"),
        ("iso", "[10]"),
        ("call", "[[11]]"),
        ("epc", r#"[{"in": 1, "out": 2, "type": 3, "ext": 4, "comment": "door"}]"#),
        ("keys", r#"{"5": [[1, 2]]}"#),
        ("groups", r#"{"5": [1, 2]}"#),
    ];

    #[test]
    fn each_field_name_sets_its_own_field() {
        assert_eq!(EACH_FIELD.map(|(name, _)| name), FIELDS);
        for (name, text) in EACH_FIELD {
            let value: Value = serde_json::from_str(text).unwrap();
            let mut configuration = FacilityConfiguration::default();
            configuration.set_field(name, &value, false).unwrap();
            let mut expected = FacilityConfiguration::default().to_json();
            expected[name] = value;
            assert_eq!(configuration.to_json(), expected, "{name}");
        }
    }

    #[test]
    fn maps_merge_lists_keep_their_length_and_refusals_name_the_field() {
        let refusal = |name: &str, value: Value, merge: bool| FacilityConfiguration::default().set_field(name, &value, merge).unwrap_err();
        for name in ["mnemonic", "attr", "term", "desc", "overlay", "keys", "groups"] {
            assert_eq!(refusal(name, json!(1), true), format!("{name} must be an object of {{bus: value}}"));
            let mut configuration = FacilityConfiguration::default();
            let (_, text) = EACH_FIELD.iter().find(|(known, _)| *known == name).unwrap();
            let value: Value = serde_json::from_str(text).unwrap();
            configuration.set_field(name, &value, true).unwrap();
            configuration.set_field(name, &json!({}), true).unwrap();
            assert_eq!(configuration.to_json()[name], value, "{name} merged");
            configuration.set_field(name, &json!({"5": null}), true).unwrap();
            assert_eq!(configuration.to_json()[name], json!({}), "{name} deleted");
            configuration.set_field(name, &value, true).unwrap();
            configuration.set_field(name, &json!({}), false).unwrap();
            assert_eq!(configuration.to_json()[name], json!({}), "{name} replaced");
        }
        for (name, length) in [("keypad", 18), ("phantom", 60), ("relay_out", 12), ("relay_mask", 12), ("ifb_bus", 48), ("ifb_pgm", 48), ("cam", 96), ("cam_flags", 8), ("iso", 24), ("call", 12)] {
            assert_eq!(refusal(name, json!([]), true), format!("{name} must be a list of {length}"));
            assert_eq!(refusal(name, json!(1), true), format!("{name} must be a list of {length}"));
            assert_eq!(refusal(name, json!(1), false), format!("{name} must be a list"));
        }
        assert_eq!(refusal("epc", json!(1), true), "epc must be a list of 0");
        assert_eq!(refusal("epc", json!(1), false), "epc must be a list");
        assert!(FacilityConfiguration::default().set_field("epc", &json!([{}]), true).is_ok(), "the EPC table takes any length");
        for name in ["keypad", "phantom", "relay_mask"] {
            assert_eq!(refusal(name, json!([1]), false), format!("{name} must be strings"));
        }
        for name in ["relay_out", "ifb_bus", "ifb_pgm", "cam", "cam_flags", "iso"] {
            assert_eq!(refusal(name, json!(["x"]), false), format!("{name} must be whole numbers"));
        }
        assert_eq!(refusal("call", json!([1]), false), "call must be a list");
        assert_eq!(refusal("mnemonic", json!({"1": 2}), true), "mnemonic must be strings");
        assert_eq!(refusal("attr", json!({"1": "x"}), true), "attr must be whole numbers");
        assert_eq!(refusal("groups", json!({"1": 2}), true), "groups must be a list");
        assert_eq!(refusal("keys", json!({"1": [[1]]}), true), "keys must be lists of [code, attr] pairs");
        for name in ["size", "ifb_mode", "pgm_limit"] {
            assert_eq!(refusal(name, json!("x"), true), "invalid literal for int() with base 10: 'x'");
        }
        assert_eq!(refusal("nothing", json!(1), true), "unknown configuration field 'nothing'");
    }
}
