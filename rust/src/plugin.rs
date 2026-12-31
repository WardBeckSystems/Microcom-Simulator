// Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca).
//! The HTTP (HyperText Transfer Protocol) API (Application Programming Interface) of MICROCOM: /api/microcom (the operator sessions of the engine over HTTP).
//!
//! Why a separate file: the API is one job, apart from the engine (`engine.rs`) and its sessions (`host.rs`).
//! `lib.rs` re-exports `plug`; the Tap host calls it.

use serde_json::{json, Value};
use wbs_plugin::reply::{json_error, loads_object, query_value};
use wbs_plugin::{Plugin, Reply, RouteResult};

/// The plugin. Why: `wbs_plugin::register` needs one value that implements `Plugin`.
struct Microcom;

/// Gives 200 with compact JSON (JavaScript Object Notation). Why: the snapshots are large, so the reply has no spaces.
fn reply(value: &Value) -> Reply {
    Reply::Json(200, serde_json::to_vec(value).unwrap_or_default())
}

/// Gives 404 for an unknown connection. Why: the client must open a new connection after a timeout.
fn no_such(id: u64) -> Reply {
    json_error(404, &format!("no MicroCOM connection {id}: open a new one"))
}

/// Reads a connection id from a number or a string. Why: clients send the id in both forms.
fn id_of(value: Option<&Value>) -> Option<u64> {
    match value? {
        Value::Number(number) => number.as_u64(),
        Value::String(text) => text.trim().parse().ok(),
        _ => None,
    }
}

impl Plugin for Microcom {
    wbs_plugin::endpoints!();
    fn name(&self) -> &'static str {
        "microcom"
    }
    fn devices(&self) -> Vec<wbs_plugin::Device> {
        crate::devices()
    }
    fn start(&self) {
        crate::start();
    }
    fn get(&self, path: &str, query: &str) -> Option<RouteResult> {
        match path {
            "/api/microcom" => Some(Ok(reply(&crate::host().status()))),
            "/api/microcom/poll" => Some(Ok(match query_value(query, "id").and_then(|text| text.trim().parse::<u64>().ok()) {
                None => json_error(400, "poll needs ?id=<connection>"),
                Some(id) => match crate::host().poll(id) {
                    Some(messages) => reply(&json!({"msgs": messages})),
                    None => no_such(id),
                },
            })),
            _ => None,
        }
    }
    fn post(&self, path: &str, body: &str) -> Option<RouteResult> {
        if !matches!(path, "/api/microcom/open" | "/api/microcom/send" | "/api/microcom/close") {
            return None;
        }
        let fields = match loads_object(body) {
            Ok(fields) => fields,
            Err(error) => return Some(Ok(json_error(400, &error))),
        };
        Some(Ok(match path {
            "/api/microcom/open" => {
                let (id, messages) = crate::host().open();
                reply(&json!({"id": id, "msgs": messages}))
            }
            _ => match id_of(fields.get("id")) {
                None => json_error(400, "send {\"id\": <connection>, ...}"),
                Some(id) if path.ends_with("/close") => {
                    crate::host().close(id);
                    reply(&json!({"ok": true}))
                }
                Some(id) => match fields.get("data") {
                    None => json_error(400, "send {\"id\": n, \"data\": <message>}"),
                    Some(data) => match crate::host().send(id, data) {
                        Some(messages) => reply(&json!({"msgs": messages})),
                        None => no_such(id),
                    },
                },
            },
        }))
    }
}

/// The application, as it declares itself (wbs_plugin::shape): its name, model, domain and the MXL (Media eXchange Layer) flows it makes.
///
/// Why: the SDP (Session Description Protocol) and the NMOS (Networked Media Open Specifications) senders tag each flow with its application, its domain and the domain's shape.
pub static APP: wbs_plugin::shape::App = wbs_plugin::shape::App { name: "MICROCOM", model: "M7003", domain: wbs_plugin::shape::Domain::Intercom, flows: &["wbs-microcom-0", "wbs-microcom-1", "wbs-microcom-2", "wbs-microcom-3", "wbs-microcom-4", "wbs-microcom-5", "wbs-microcom-6", "wbs-microcom-7", "wbs-microcom-8", "wbs-microcom-9"] };

/// Plugs the MicroCOM matrix engine into the host, and its intercom output flows into the signal paths.
/// Why: the Tap host calls this at start to add /api/microcom; the AES67 SDPs and the signal map read the hops.
pub fn plug() {
    wbs_plugin::shape::declare(&APP);
    wbs_plugin::register(&Microcom);
    wbs_plugin::path::provide(crate::audio::hop);
}

#[cfg(test)]
mod tests {
    #[test]
    fn declares_itself() {
        wbs_plugin::shape::declare(&super::APP);
        let application = wbs_plugin::shape::app_of("wbs-microcom-12").expect("wbs-microcom-12 has its app");
        assert_eq!((application.name, application.domain), ("MICROCOM", wbs_plugin::shape::Domain::Intercom));
    }
}
