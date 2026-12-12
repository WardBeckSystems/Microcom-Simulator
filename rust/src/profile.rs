// Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca).
//! How the matrix is sliced into virtual productions (facilities), each 64 ports: 24 panels, 8 IFB/Mic, 16 remotes
//! and 16 utility ports. The default is the venues' matrix: 150 productions (9600 ports), production n venue n
//! (venues.rs; user, 2026-12-12: "call it a nice 150 places"); `classic` is MicroCOM II's 2048 ports in 32.

use serde_json::{json, Value};

pub struct Section {
    pub kind: &'static str,
    pub count: i64,
    pub label: &'static str,
}

#[derive(Clone, Debug)]
pub struct Port {
    pub gid: i64,
    pub facility: usize,
    pub local: i64,
    pub kind: &'static str,
    pub label: String,
}

pub struct Profile {
    pub name: &'static str,
    pub prefix: &'static str,
    pub ports: i64,
    pub slice: i64,
    pub facilities: usize,
    pub sections: Vec<Section>,
    pub mcom_size: i64,
    pub tcp_base: i64,
    /// the productions are the venues (venues.rs), else the classic demo's PROD01 …
    pub venues: bool,
    pub port_list: Vec<Port>,
}

/// productions in the venues' matrix
pub const VENUE_PRODUCTIONS: i64 = 150;

pub fn pad2(n: i64) -> String {
    format!("{n:02}")
}

pub fn pad3(n: i64) -> String {
    format!("{n:03}")
}

impl Default for Profile {
    fn default() -> Self {
        Self::new()
    }
}

impl Profile {
    /// The default profile: the venues' matrix, 150 productions of 64.
    pub fn new() -> Self {
        Self::build("WBS virtual MicroCOM II venues", VENUE_PRODUCTIONS * 64, true)
    }

    /// MicroCOM II's own: 2048 ports in 32 productions (the classic demo; the parity traces).
    pub fn classic() -> Self {
        Self::build("WBS virtual MicroCOM II", 2048, false)
    }

    fn build(name: &'static str, ports: i64, venues: bool) -> Self {
        let sections = vec![
            Section { kind: "panel", count: 24, label: "PNL" },
            Section { kind: "ifb", count: 8, label: "IFB" },
            Section { kind: "remote", count: 16, label: "RMT" },
            Section { kind: "util", count: 16, label: "UTL" },
        ];
        let slice = 64i64;
        let mut p = Profile {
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
        let used: i64 = p.sections.iter().map(|s| s.count).sum();
        let mut kinds: Vec<(&'static str, String)> = Vec::new();
        for s in &p.sections {
            for i in 0..s.count {
                kinds.push((s.kind, format!("{}{}", s.label, pad2(i + 1))));
            }
        }
        for i in 0..(slice - used) {
            kinds.push(("spare", format!("SPR{}", pad2(i + 1))));
        }
        for f in 0..p.facilities {
            for (i, (kind, lbl)) in kinds.iter().enumerate() {
                let local = i as i64 + 1;
                let label = format!("{} {}", p.fname(f as i64), lbl);
                p.port_list.push(Port { gid: f as i64 * slice + local, facility: f, local, kind, label });
            }
        }
        p
    }

    pub fn fname(&self, f: i64) -> String {
        format!("{}{}", self.prefix, pad2(f + 1))
    }

    pub fn port(&self, gid: i64) -> Result<&Port, String> {
        if !(1..=self.ports).contains(&gid) {
            return Err(format!("port {gid} out of range 1..{}", self.ports));
        }
        Ok(&self.port_list[(gid - 1) as usize])
    }

    /// Global port for a MicroCOM bus number in a facility (None if outside the slice).
    pub fn gid(&self, facility: i64, local: i64) -> Option<i64> {
        if (1..=self.slice).contains(&local) && facility >= 0 && facility < self.facilities as i64 {
            Some(facility * self.slice + local)
        } else {
            None
        }
    }

    pub fn describe(&self) -> Value {
        let sections: Vec<Value> =
            self.sections.iter().map(|s| json!({"kind": s.kind, "count": s.count, "label": s.label})).collect();
        let mut d = json!({"name": self.name, "facilityPrefix": self.prefix, "ports": self.ports, "slice": self.slice,
            "facilities": self.facilities, "sections": sections, "mcomSize": self.mcom_size, "tcpBase": self.tcp_base});
        if self.venues {
            d["venues"] = json!(true); // the classic profile describes itself as it always did
        }
        d
    }
}
