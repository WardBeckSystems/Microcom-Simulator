// Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca).
//! The profile: how the matrix is cut into virtual productions (facilities).
//!
//! - Each production has 64 ports: 24 panels, 8 IFB/Mic, 16 remotes and 16 utility ports.
//! - The default is the venues' matrix: 150 productions (9600 ports). Each production is the venue with the same number (venues.rs).
//! - `classic` is the matrix of MicroCOM II: 2048 ports in 32 productions.
//!
//! Why (user, 2026-12-12): "call it a nice 150 places". Why a separate file: the port numbers and names are one job.
//! The engine, the routing, the configuration and the demo use them.

use serde_json::{json, Value};

/// One section of a production: its port kind, its number of ports and its label. Why: the ports get kinds and names from it.
pub struct Section {
    pub kind: &'static str,
    pub count: i64,
    pub label: &'static str,
}

/// One port of the matrix: global id, production, local bus number, kind and label. Why: replies name each port.
#[derive(Clone, Debug)]
pub struct Port {
    pub global_port_id: i64,
    pub facility: usize,
    pub local: i64,
    pub kind: &'static str,
    pub label: String,
}

/// The shape of the matrix and the list of all its ports. Why: all the engine's port numbers come from it.
pub struct Profile {
    pub name: &'static str,
    pub prefix: &'static str,
    pub ports: i64,
    pub slice: i64,
    pub facilities: usize,
    pub sections: Vec<Section>,
    pub mcom_size: i64,
    pub tcp_base: i64,
    /// True: the productions are the venues (venues.rs). False: the productions are the classic demo's PROD01 …
    pub venues: bool,
    pub port_list: Vec<Port>,
}

/// The number of productions in the venues' matrix. Why: the user asked for 150 places.
pub const VENUE_PRODUCTIONS: i64 = 150;

/// Gives a number with 2 digits (`07`). Why: production and port names use 2 digits.
pub fn pad2(number: i64) -> String {
    format!("{number:02}")
}

/// Gives a number with 3 digits (`007`). Why: some names in the replies use 3 digits.
pub fn pad3(number: i64) -> String {
    format!("{number:03}")
}

impl Default for Profile {
    fn default() -> Self {
        Self::new()
    }
}

impl Profile {
    /// Gives the default profile: the venues' matrix, 150 productions of 64 ports. Why: the Tap runs the venues.
    pub fn new() -> Self {
        Self::build("WBS virtual MicroCOM II venues", VENUE_PRODUCTIONS * 64, true)
    }

    /// Gives the profile of MicroCOM II: 2048 ports in 32 productions. Why: the classic demo and the parity traces use it.
    pub fn classic() -> Self {
        Self::build("WBS virtual MicroCOM II", 2048, false)
    }

    /// Makes a profile and its port list. Why: `new` and `classic` differ only in name, size and venues.
    fn build(name: &'static str, ports: i64, venues: bool) -> Self {
        let sections = vec![
            Section { kind: "panel", count: 24, label: "PNL" },
            Section { kind: "ifb", count: 8, label: "IFB" },
            Section { kind: "remote", count: 16, label: "RMT" },
            Section { kind: "util", count: 16, label: "UTL" },
        ];
        let slice = 64i64;
        let mut profile = Profile {
            name,
            prefix: "PROD",
            ports,
            slice,
            facilities: (ports / slice) as usize,
            sections,
            mcom_size: 96,
            tcp_base: 7000,
            venues,
            port_list: Vec::new(),
        };
        let used: i64 = profile.sections.iter().map(|section| section.count).sum();
        let mut kinds: Vec<(&'static str, String)> = Vec::new();
        for section in &profile.sections {
            for index in 0..section.count {
                kinds.push((section.kind, format!("{}{}", section.label, pad2(index + 1))));
            }
        }
        for index in 0..(slice - used) {
            kinds.push(("spare", format!("SPR{}", pad2(index + 1))));
        }
        for production in 0..profile.facilities {
            for (index, (kind, section_label)) in kinds.iter().enumerate() {
                let local = index as i64 + 1;
                let label = format!("{} {}", profile.facility_name(production as i64), section_label);
                profile.port_list.push(Port { global_port_id: production as i64 * slice + local, facility: production, local, kind, label });
            }
        }
        profile
    }

    /// Gives the name of `production` (0-based), for example `PROD01`. Why: port labels and replies use it.
    pub fn facility_name(&self, production: i64) -> String {
        format!("{}{}", self.prefix, pad2(production + 1))
    }

    /// Gives the port with global id `global_port_id`, or an error when it is out of range. Why: each message names ports by id.
    pub fn port(&self, global_port_id: i64) -> Result<&Port, String> {
        if !(1..=self.ports).contains(&global_port_id) {
            return Err(format!("port {global_port_id} out of range 1..{}", self.ports));
        }
        Ok(&self.port_list[(global_port_id - 1) as usize])
    }

    /// Gives the global port of a MicroCOM bus number in a production, or None outside the slice.
    /// Why: the configuration stores local bus numbers, and the routes use global ports.
    pub fn global_port_id(&self, facility: i64, local: i64) -> Option<i64> {
        if (1..=self.slice).contains(&local) && facility >= 0 && facility < self.facilities as i64 {
            Some(facility * self.slice + local)
        } else {
            None
        }
    }

    /// Gives the profile as JSON (JavaScript Object Notation) for the hello message. Why: the clients size their screens from it.
    pub fn describe(&self) -> Value {
        let sections: Vec<Value> =
            self.sections.iter().map(|section| json!({"kind": section.kind, "count": section.count, "label": section.label})).collect();
        let mut description = json!({"name": self.name, "facilityPrefix": self.prefix, "ports": self.ports, "slice": self.slice,
            "facilities": self.facilities, "sections": sections, "mcomSize": self.mcom_size, "tcpBase": self.tcp_base});
        if self.venues {
            description["venues"] = json!(true); // The classic profile keeps its old description.
        }
        description
    }
}
