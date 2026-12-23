// Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca).
//! The build step of the crate: it writes the endpoint catalogue of this plugin.
//!
//! Why a separate file: Cargo runs `build.rs` before it compiles the crate. `wbs_plugin::endpoints!()` in
//! `src/plugin.rs` reads the catalogue that this step writes.

/// Writes the endpoint catalogue. Why: the plugin lists its own API (Application Programming Interface) paths, so the host needs no list of them.
fn main() {
    wbs_plugin_build::endpoints();
}
