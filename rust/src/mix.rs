// Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca).
//! The intercom mix: the crosspoint gains of the active venues as one table, and the mix of one block.
//!
//! - Each port is a source and a destination. A route is a crosspoint gain (`routing.rs`).
//! - The table holds only the destinations in an active venue (`chunks.rs`). A venue with no chunk costs no work.
//! - The engine makes a new table after each change, beside the audio. The audio side only reads a table; it does
//!   not allocate (the caller gives the output buffer).
//! - SUB MIC (port 33) and AUX (34) of an active venue read the Bit Spitter's descending sweep (`venues::SWEEP_PATTERN`).
//!   No route takes them anywhere by default.
//!
//! Why (user, 2026-12-12): "the intercom is a part of the same audio mix engine". Why a separate file: the mix is one
//! job, apart from the routing that makes the routes and the chunks that say which venues are active. Tap #17.

use crate::chunks::Chunks;
use crate::profile::Profile;
use crate::routing::Routes;
use crate::venues::{AUX, SUB_MIC, SWEEP_PATTERN};

/// One destination of the mix and its sources with their gains. Why: one entry is the work of one output per block.
#[derive(Clone, Debug, PartialEq)]
pub struct Dest {
    pub gid: i64,
    pub sources: Vec<(i64, f32)>,
}

/// The mix table of the active venues. Why: the audio side reads one table per block, made off the audio thread.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct MixTable {
    pub dests: Vec<Dest>,
}

impl MixTable {
    /// Makes the table from the routes: each route whose destination is in an active venue, in port order.
    /// Why: a route is a crosspoint gain; a venue with no chunk has no destinations in the mix.
    pub fn build(profile: &Profile, routes: &Routes, chunks: &Chunks) -> MixTable {
        let mut dests: Vec<Dest> = Vec::new();
        let mut list: Vec<(i64, i64, f32)> = routes
            .iter()
            .filter(|(_, r)| profile.port(r.dst).map(|p| chunks.holds(p.facility)).unwrap_or(false))
            .map(|(_, r)| (r.dst, r.src, r.gain as f32))
            .collect();
        list.sort_by_key(|&(d, s, _)| (d, s));
        for (d, s, g) in list {
            match dests.last_mut() {
                Some(last) if last.gid == d => last.sources.push((s, g)),
                _ => dests.push(Dest { gid: d, sources: vec![(s, g)] }),
            }
        }
        MixTable { dests }
    }

    /// Gives the entry of destination `gid`, if the mix feeds it. Why: the output side looks up its port.
    pub fn dest(&self, gid: i64) -> Option<&Dest> {
        self.dests.binary_search_by_key(&gid, |d| d.gid).ok().map(|i| &self.dests[i])
    }
}

impl Dest {
    /// Mixes one block into `out`: the sum of each source × its gain. A source with no audio (`input` gives None) adds
    /// nothing. `out` is cleared first. Why: the one mix step of an intercom output; it does not allocate.
    pub fn mix<'a>(&self, input: impl Fn(i64) -> Option<&'a [f32]>, out: &mut [f32]) {
        out.fill(0.0);
        for &(src, g) in &self.sources {
            if let Some(x) = input(src) {
                for (o, v) in out.iter_mut().zip(x) {
                    *o += v * g;
                }
            }
        }
    }
}

/// Gives the test feeds of the active venues: (port, Bit Spitter pattern) for SUB MIC and AUX of each.
/// Why (user): "each place has a sub mic and an aux", fed by SWEEP DN; only active venues read a flow.
pub fn feeds(profile: &Profile, chunks: &Chunks) -> Vec<(i64, &'static str)> {
    let mut v = Vec::new();
    if !profile.venues {
        return v;
    }
    for f in chunks.in_use() {
        for b in [SUB_MIC, AUX] {
            if let Some(g) = profile.gid(f as i64, b) {
                v.push((g, SWEEP_PATTERN));
            }
        }
    }
    v
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::routing::Route;

    /// Gives a route map with one crosspoint. Why: the tests set one route by hand.
    fn one(src: i64, dst: i64, gain: f64) -> Routes {
        let mut r = Routes::new();
        r.set((src, dst), Route { src, dst, kind: "talk", via: "test".into(), gain });
        r
    }

    #[test]
    fn a_crosspoint_moves_a_tone_at_its_gain_in_one_block() {
        let p = Profile::new();
        let mut c = Chunks::new(150);
        c.claim(0, 0.0);
        let (src, dst) = (1, 2); // PNL01 talks to PNL02 in venue 1
        let t = MixTable::build(&p, &one(src, dst, 0.5), &c);
        let tone: Vec<f32> = (0..48).map(|i| (i as f32 * 0.1).sin()).collect();
        let mut out = vec![9.0f32; 48];
        t.dest(dst).expect("PNL02 is fed").mix(|g| (g == src).then_some(tone.as_slice()), &mut out);
        for (o, x) in out.iter().zip(&tone) {
            assert!((o - x * 0.5).abs() < 1e-6);
        }
    }

    #[test]
    fn a_venue_with_no_chunk_has_no_mix_and_no_feeds() {
        let p = Profile::new();
        let c = Chunks::new(150);
        assert!(MixTable::build(&p, &one(1, 2, 1.0), &c).dests.is_empty());
        assert!(feeds(&p, &c).is_empty());
    }

    #[test]
    fn an_active_venue_feeds_sub_mic_and_aux_with_the_sweep() {
        let p = Profile::new();
        let mut c = Chunks::new(150);
        c.claim(2, 0.0);
        assert_eq!(feeds(&p, &c), vec![(2 * 64 + SUB_MIC, "sweepdown"), (2 * 64 + AUX, "sweepdown")]);
    }
}
