// Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca).
//! The parity test: the Tap engine against the browser engine (and the Python engine before it).
//!
//! - The test runs the parity script of the MicroCOM simulator (test/local-parity.test.ts) through this engine.
//! - The steps are in fixtures/local-parity.steps.json.
//! - It compares each reply and broadcast with the recorded trace of the simulator
//!   (fixtures/local-parity.trace.json, copied from the simulator), by the sha256 of its canonical JSON.
//! - Set MICROCOM_TRACE_OUT=<file> to write the whole trace of this engine, for a diff against the TS engine.
//!
//! Why a separate file: an integration test uses only the public API of the crate. The Tap engine and the browser
//! engine must stay one engine.

use serde_json::{json, Value};
use std::collections::BTreeSet;
use wbs_microcom::host::{station_view, view_scope, Host, Role, ADMIN};

/// The steps with requests that this engine does not do (history, near, heard, panellink).
/// They answer {"t": "error", "message": "not in the Tap engine"}. Why: the test expects that error for these steps.
const NOT_PORTED_STEPS: [usize; 4] = [56, 57, 58, 59];

/// Gives the events as [kind, text, facility] only. Why: ids and times differ between runs.
fn strip_events(evs: &Value) -> Value {
    Value::Array(evs.as_array().unwrap().iter().map(|e| json!([e["kind"], e["text"], e["facility"]])).collect())
}

/// Gives the snapshot of the engine with the events stripped. Why: the trace records snapshots in this form.
fn snap(h: &Host) -> Value {
    let mut s = h.engine.snapshot();
    s["events"] = strip_events(&s["events"]);
    s
}

/// Runs the steps on a classic engine and gives (initial snapshot, step outputs, final snapshot).
/// Why: the test compares these three parts with the trace.
fn run(steps: &[Value]) -> (Value, Vec<Value>, Value) {
    let mut h = Host::with_profile(None, wbs_microcom::profile::Profile::classic());
    h.engine.events.clear();
    h.engine.outbox.clear();
    let initial = snap(&h);
    let mut out = Vec::new();
    for step in steps {
        h.engine.outbox.clear();
        let mut reply = Value::Null;
        if let Some(gid) = step.get("view").and_then(|v| v.as_i64()) {
            let mut v =
                station_view(&json!({"t": "snapshot", "state": h.engine.snapshot()}), gid, &view_scope(&h.engine, gid))
                    .unwrap();
            v["state"]["events"] = strip_events(&v["state"]["events"]);
            reply = v;
        } else if step.get("flush").is_some() {
            h.engine.flush();
        } else {
            let role = match step.get("role").and_then(|r| r.as_i64()) {
                Some(g) => Role { admin: false, gid: Some(g) },
                None => ADMIN,
            };
            reply = match h.handle(role, &step["msg"]) {
                Ok(r) => r.unwrap_or(Value::Null),
                Err(_) => json!({"t": "error"}),
            };
        }
        let published: Vec<Value> = std::mem::take(&mut h.engine.outbox)
            .into_iter()
            .map(|m| match m["t"].as_str() {
                Some("event") => json!({"t": "event", "e": [m["e"]["kind"], m["e"]["text"], m["e"]["facility"]]}),
                Some("snapshot") => {
                    let mut m = m;
                    m["state"]["events"] = strip_events(&m["state"]["events"]);
                    m
                }
                _ => m,
            })
            .collect();
        out.push(json!({"reply": reply, "published": published}));
    }
    let fin = snap(&h);
    (initial, out, fin)
}

/// Gives JSON with sorted keys (the simulator's canon()). Why: the digests must not depend on the key order.
fn canon(v: &Value) -> String {
    match v {
        Value::Array(a) => format!("[{}]", a.iter().map(canon).collect::<Vec<_>>().join(",")),
        Value::Object(o) => {
            let keys: BTreeSet<&String> = o.keys().collect();
            let parts: Vec<String> =
                keys.iter().map(|k| format!("{}:{}", serde_json::to_string(k).unwrap(), canon(&o[*k]))).collect();
            format!("{{{}}}", parts.join(","))
        }
        v => serde_json::to_string(v).unwrap(),
    }
}

/// Gives the SHA-256 of the data as hex. Why: the crate has no hash dependency, and the trace holds SHA-256 digests.
fn sha256(data: &[u8]) -> String {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98,
        0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
        0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8,
        0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
        0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819,
        0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
        0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];
    let mut h: [u32; 8] =
        [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    let mut msg = data.to_vec();
    let bits = (data.len() as u64) * 8;
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bits.to_be_bytes());
    for chunk in msg.chunks(64) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([chunk[4 * i], chunk[4 * i + 1], chunk[4 * i + 2], chunk[4 * i + 3]]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16].wrapping_add(s0).wrapping_add(w[i - 7]).wrapping_add(s1);
        }
        let mut v = h;
        for i in 0..64 {
            let s1 = v[4].rotate_right(6) ^ v[4].rotate_right(11) ^ v[4].rotate_right(25);
            let ch = (v[4] & v[5]) ^ (!v[4] & v[6]);
            let t1 = v[7].wrapping_add(s1).wrapping_add(ch).wrapping_add(K[i]).wrapping_add(w[i]);
            let s0 = v[0].rotate_right(2) ^ v[0].rotate_right(13) ^ v[0].rotate_right(22);
            let maj = (v[0] & v[1]) ^ (v[0] & v[2]) ^ (v[1] & v[2]);
            let t2 = s0.wrapping_add(maj);
            v = [t1.wrapping_add(t2), v[0], v[1], v[2], v[3].wrapping_add(t1), v[4], v[5], v[6]];
        }
        for i in 0..8 {
            h[i] = h[i].wrapping_add(v[i]);
        }
    }
    h.iter().map(|x| format!("{x:08x}")).collect()
}

/// Gives "sha256:<hex>" of the canonical JSON. Why: this is the form of the digests in the trace.
fn digest(v: &Value) -> String {
    format!("sha256:{}", sha256(canon(v).as_bytes()))
}

/// Checks `sha256` with two known digests. Why: a wrong hash makes each parity step fail.
#[test]
fn sha256_is_right() {
    assert_eq!(sha256(b"abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    assert_eq!(sha256(&[b'a'; 64]), "ffe054fe7ae0cb6dc65c3af9b61d5209f439851db43d0ba5997337df154668eb");
}

/// Checks that each reply and broadcast equals the browser engine's trace. Why: the two engines must stay one engine.
#[test]
fn answers_like_the_browser_engine() {
    let steps: Vec<Value> = serde_json::from_str(include_str!("fixtures/local-parity.steps.json")).unwrap();
    let rec: Value = serde_json::from_str(include_str!("fixtures/local-parity.trace.json")).unwrap();
    let trace = &rec["trace"];
    let (initial, out, fin) = run(&steps);
    if let Ok(p) = std::env::var("MICROCOM_TRACE_OUT") {
        std::fs::write(p, serde_json::to_string(&json!({"initial": initial, "steps_out": out, "final": fin})).unwrap())
            .unwrap();
    }
    assert_eq!(digest(&initial), trace["initial"], "the demo programming differs");
    let mut bad = Vec::new();
    for (i, s) in out.iter().enumerate() {
        let same = digest(s) == trace["steps"][i];
        if NOT_PORTED_STEPS.contains(&i) {
            assert_eq!(s["reply"]["message"], "not in the Tap engine", "step {i}");
            assert_eq!(s["published"], json!([]), "step {i}");
        } else if !same {
            bad.push(format!("step {i} {}", steps[i]));
        }
    }
    assert!(bad.is_empty(), "differs from the browser engine at:\n{}", bad.join("\n"));
    assert_eq!(digest(&fin), trace["final"], "the final state differs");
}
