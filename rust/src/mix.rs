// Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca).
//! The intercom mix: the crosspoint gains of the active venues as one table, and the mix of one block.
//!
//! - Each port is a source and a destination. A route is a crosspoint gain (`routing.rs`).
//! - The table holds only the destinations in an active venue (`chunks.rs`). A venue with no chunk costs no work.
//! - The engine makes a new table after each change, beside the audio. The audio side only reads a table; it does
//!   not allocate (the caller gives the output buffer).
//! - `SUB MIC` (port 33) and `AUX` (34) of an active venue read the Bit Spitter's descending sweep (`venues::SWEEP_PATTERN`).
//!   No route takes them anywhere by default.
//!
//! Why (user, 2026-12-12): "the intercom is a part of the same audio mix engine". Why a separate file: the mix is one
//! job, apart from the routing that makes the routes and the chunks that say which venues are active. Tap #17.

use crate::chunks::Chunks;
use crate::profile::Profile;
use crate::routing::Routes;
use crate::venues::{AUXILIARY, SUB_MICROPHONE, SWEEP_PATTERN};

/// One destination of the mix and its sources with their gains. Why: one entry is the work of one output per block.
#[derive(Clone, Debug, PartialEq)]
pub struct Destination {
    pub global_port_id: i64,
    pub sources: Vec<(i64, f32)>,
}

/// The mix table of the active venues. Why: the audio side reads one table per block, made off the audio thread.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct MixTable {
    pub destinations: Vec<Destination>,
}

impl MixTable {
    /// Makes the table from the routes: each route whose destination is in an active venue, in port order.
    /// Why: a route is a crosspoint gain; a venue with no chunk has no destinations in the mix.
    pub fn build(profile: &Profile, routes: &Routes, chunks: &Chunks) -> MixTable {
        let mut destinations: Vec<Destination> = Vec::new();
        let mut list: Vec<(i64, i64, f32)> = routes
            .entries()
            .filter(|(_, route)| profile.port(route.destination).map(|port| chunks.holds(port.facility)).unwrap_or(false))
            .map(|(_, route)| (route.destination, route.source, route.gain as f32))
            .collect();
        list.sort_by_key(|&(destination_port, source_port, _)| (destination_port, source_port));
        for (destination_port, source_port, gain) in list {
            match destinations.last_mut() {
                Some(last) if last.global_port_id == destination_port => last.sources.push((source_port, gain)),
                _ => destinations.push(Destination { global_port_id: destination_port, sources: vec![(source_port, gain)] }),
            }
        }
        MixTable { destinations }
    }

    /// Gives the entry of destination `global_port_id`, if the mix feeds it. Why: the output side looks up its port.
    pub fn destination(&self, global_port_id: i64) -> Option<&Destination> {
        self.destinations.binary_search_by_key(&global_port_id, |destination| destination.global_port_id).ok().map(|index| &self.destinations[index])
    }
}

impl Destination {
    /// Mixes one block into `out`: the sum of each source × its gain. A source with no audio (`input` gives None) adds
    /// nothing. `out` is cleared first. Why: the one mix step of an intercom output; it does not allocate.
    pub fn mix<'input>(&self, input: impl Fn(i64) -> Option<&'input [f32]>, out: &mut [f32]) {
        out.fill(0.0);
        for &(source, gain) in &self.sources {
            if let Some(samples) = input(source) {
                for (mixed, sample) in out.iter_mut().zip(samples) {
                    *mixed += sample * gain;
                }
            }
        }
    }
}

/// Gives the test feeds of the active venues: (port, Bit Spitter pattern) for `SUB MIC` and `AUX` of each.
/// Why (user): "each place has a sub microphone and an aux", fed by SWEEP DN; only active venues read a flow.
pub fn feeds(profile: &Profile, chunks: &Chunks) -> Vec<(i64, &'static str)> {
    let mut found = Vec::new();
    if !profile.venues {
        return found;
    }
    for production in chunks.in_use() {
        for bus in [SUB_MICROPHONE, AUXILIARY] {
            if let Some(port) = profile.global_port_id(production as i64, bus) {
                found.push((port, SWEEP_PATTERN));
            }
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::routing::Route;

    /// Gives a route map with one crosspoint. Why: the tests set one route by hand.
    fn one(source: i64, destination: i64, gain: f64) -> Routes {
        let mut routes = Routes::new();
        routes.set((source, destination), Route { source, destination, kind: "talk", via: "test".into(), gain });
        routes
    }

    #[test]
    fn a_crosspoint_moves_a_tone_at_its_gain_in_one_block() {
        let profile = Profile::new();
        let mut chunks = Chunks::new(150);
        chunks.claim(0, 0.0);
        let (source, destination) = (1, 2); // PNL01 talks to PNL02 in venue 1
        let table = MixTable::build(&profile, &one(source, destination, 0.5), &chunks);
        let tone: Vec<f32> = (0..48).map(|index| (index as f32 * 0.1).sin()).collect();
        let mut out = vec![9.0f32; 48];
        table.destination(destination).expect("PNL02 is fed").mix(|port| (port == source).then_some(tone.as_slice()), &mut out);
        for (mixed, sample) in out.iter().zip(&tone) {
            assert!((mixed - sample * 0.5).abs() < 1e-6);
        }
    }

    #[test]
    fn a_venue_with_no_chunk_has_no_mix_and_no_feeds() {
        let profile = Profile::new();
        let chunks = Chunks::new(150);
        assert!(MixTable::build(&profile, &one(1, 2, 1.0), &chunks).destinations.is_empty());
        assert!(feeds(&profile, &chunks).is_empty());
    }

    #[test]
    fn an_active_venue_feeds_sub_microphone_and_auxiliary_with_the_sweep() {
        let profile = Profile::new();
        let mut chunks = Chunks::new(150);
        chunks.claim(2, 0.0);
        assert_eq!(feeds(&profile, &chunks), vec![(2 * 64 + SUB_MICROPHONE, "sweepdown"), (2 * 64 + AUXILIARY, "sweepdown")]);
    }
}
