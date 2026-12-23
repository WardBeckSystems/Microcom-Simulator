// Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca).
//! The DSP (Digital Signal Processing) chunks of the productions: which venues are active and may use the mix engine.
//!
//! - All 150 productions are always defined (names, keys, `SUB MIC`/`AUX`). That is configuration only: no DSP.
//! - A venue becomes active when it is visited (a key in it is pressed, MASTER CONTROL picks it). It then asks for a
//!   DSP chunk. The chunk is granted while the budget has room; else it is refused (the engine logs a fault).
//! - An active venue with no live key for `IDLE_SECONDS` gives its chunk back. Its configuration stays.
//! - The pool of prepared chunks grows ahead of the chunks in use by the factor `GROW` (docs/ELASTIC-DSP.md §3.1), so
//!   the next venue takes a chunk that is already prepared.
//!
//! Why (user, 2026-12-12): "If the user visits the venue it 'ask for a chunk of dsp'", "it should grow ONLY if there
//! is something assigned", "it should always grow by 1.X". Why a separate file: the claim and release of chunks is
//! one job, apart from the routing (`routing.rs`) and the mix (`mix.rs`). Tap #17.

use std::collections::BTreeMap;

/// The factor of the pool: prepared chunks = in use × GROW. Why: ELASTIC-DSP §3.1 (a factor of 1.5).
pub const GROW: f64 = 1.5;
/// The smallest pool when a venue is active. Why: ELASTIC-DSP §3.1 (floor = 2), so one show has one spare.
pub const FLOOR: usize = 2;
/// The time with no live key before a venue gives its chunk back, in seconds. Why: ELASTIC-DSP §3.3 (idle 5 minutes).
pub const IDLE_SECONDS: f64 = 300.0;

/// The answer to a claim. Why: the engine logs a fault for a refused claim.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Claim {
    /// The venue holds a chunk (new or already held).
    Granted,
    /// The budget is spent; the venue has no chunk.
    Refused,
}

/// The chunks of the venues. Why: the engine asks it which productions the mix includes.
#[derive(Clone, Debug)]
pub struct Chunks {
    /// The active productions (0-based) and the time each was last used, in seconds since 1970.
    active: BTreeMap<usize, f64>,
    /// The number of chunks prepared (in use + spare).
    prepared: usize,
    /// The most chunks the engine may hold at once.
    budget: usize,
}

/// Gives the pool size for `in_use` chunks: `max(FLOOR, ⌈in_use × GROW⌉)`, and 0 when none is in use.
/// Why: ELASTIC-DSP §3.1; nothing assigned costs nothing.
pub fn target(in_use: usize) -> usize {
    if in_use == 0 {
        return 0;
    }
    FLOOR.max((in_use as f64 * GROW).ceil() as usize)
}

impl Chunks {
    /// Makes an empty pool with a budget of `budget` chunks. Why: a fresh Tap spends no DSP on the intercom.
    pub fn new(budget: usize) -> Chunks {
        Chunks { active: BTreeMap::new(), prepared: 0, budget }
    }

    /// Asks for a chunk for `production` at time `now`. A venue that holds one is marked used.
    /// Why: a visit to a venue asks for its chunk before its first sample.
    pub fn claim(&mut self, production: usize, now: f64) -> Claim {
        if let Some(last_used) = self.active.get_mut(&production) {
            *last_used = now;
            return Claim::Granted;
        }
        if self.active.len() >= self.budget {
            return Claim::Refused;
        }
        self.active.insert(production, now);
        self.resize();
        Claim::Granted
    }

    /// Gives back the chunks of the venues idle for `IDLE_SECONDS` at `now`. `live(production)` is true while a key of that production is down.
    /// A live venue is marked used and keeps its chunk. Gives the productions released.
    /// Why: an idle venue must not hold DSP; a live venue is never taken.
    pub fn release_idle(&mut self, now: f64, live: impl Fn(usize) -> bool) -> Vec<usize> {
        let mut gone = Vec::new();
        for (&production, last_used) in self.active.iter_mut() {
            if live(production) {
                *last_used = now;
            } else if now - *last_used >= IDLE_SECONDS {
                gone.push(production);
            }
        }
        for production in &gone {
            self.active.remove(production);
        }
        if !gone.is_empty() {
            self.resize();
        }
        gone
    }

    /// Sets the pool size: grows to `target`, shrinks only below in use × GROW², never past the budget.
    /// Why: ELASTIC-DSP §3.1 hysteresis, so a venue that comes and goes does not grow and shrink the pool each time.
    fn resize(&mut self) {
        let in_use_count = self.active.len();
        let want = target(in_use_count).min(self.budget.max(in_use_count));
        let high = if in_use_count == 0 { 0 } else { (in_use_count as f64 * GROW * GROW).ceil() as usize };
        if self.prepared < want || self.prepared > high.max(want) {
            self.prepared = want;
        }
    }

    /// Gives true when `production` holds a chunk. Why: the mix includes only active venues.
    pub fn holds(&self, production: usize) -> bool {
        self.active.contains_key(&production)
    }

    /// Gives the active productions, in order. Why: the status and the saved state list them.
    pub fn in_use(&self) -> Vec<usize> {
        self.active.keys().copied().collect()
    }

    /// Gives the number of chunks prepared (in use + spare). Why: the status shows the pool.
    pub fn prepared(&self) -> usize {
        self.prepared
    }

    /// Gives the most chunks the engine may hold. Why: the status shows the budget.
    pub fn budget(&self) -> usize {
        self.budget
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_fresh_pool_spends_nothing() {
        let chunks = Chunks::new(150);
        assert!(chunks.in_use().is_empty());
        assert_eq!(chunks.prepared(), 0);
    }

    #[test]
    fn the_pool_grows_by_the_factor() {
        let mut chunks = Chunks::new(150);
        chunks.claim(0, 0.0);
        assert_eq!(chunks.prepared(), 2);
        for production in 1..4 {
            chunks.claim(production, 0.0);
        }
        assert_eq!(chunks.prepared(), 6);
        for production in 4..10 {
            chunks.claim(production, 0.0);
        }
        assert_eq!(chunks.prepared(), 15);
    }

    #[test]
    fn a_full_budget_refuses_and_an_idle_venue_gives_its_chunk_back() {
        let mut chunks = Chunks::new(2);
        assert_eq!(chunks.claim(0, 0.0), Claim::Granted);
        assert_eq!(chunks.claim(1, 0.0), Claim::Granted);
        assert_eq!(chunks.claim(2, 0.0), Claim::Refused);
        assert_eq!(chunks.prepared(), 2, "never past the budget");
        // Venue 0 has a live key: it keeps its chunk. Venue 1 is idle: it gives it back.
        assert_eq!(chunks.release_idle(IDLE_SECONDS, |production| production == 0), vec![1]);
        assert_eq!(chunks.claim(2, IDLE_SECONDS), Claim::Granted);
        assert_eq!(chunks.in_use(), vec![0, 2]);
    }
}
