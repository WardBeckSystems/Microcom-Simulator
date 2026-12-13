// Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca).
//! A map that keeps the insertion order, as a JavaScript Map does.
//!
//! - A set of a key that is in the map keeps its position.
//! - A remove keeps the order of the other keys.
//! - A key that is set again after a remove goes last.
//!
//! Why a separate file: the engine (`engine.rs`) and the routing (`routing.rs`) must iterate in the same order as the
//! browser engine, so that the replies are equal (`tests/parity.rs`).

use std::collections::HashMap;
use std::hash::Hash;

/// The ordered map. Why: a HashMap has no order, and the replies must have the browser engine's order.
#[derive(Clone, Debug)]
pub struct OMap<K, V> {
    slots: Vec<Option<(K, V)>>,
    index: HashMap<K, usize>,
}

impl<K: Hash + Eq + Clone, V> Default for OMap<K, V> {
    fn default() -> Self {
        Self { slots: Vec::new(), index: HashMap::new() }
    }
}

impl<K: Hash + Eq + Clone, V> OMap<K, V> {
    /// Makes an empty map. Why: the engine makes its maps with `new`.
    pub fn new() -> Self {
        Self::default()
    }

    /// Gives the number of keys. Why: the status reply counts the items.
    pub fn len(&self) -> usize {
        self.index.len()
    }

    /// Gives true when the map has no keys. Why: clippy asks for it beside `len`.
    pub fn is_empty(&self) -> bool {
        self.index.is_empty()
    }

    /// Gives true when the map has the key. Why: the engine checks a key before it adds one.
    pub fn contains_key(&self, k: &K) -> bool {
        self.index.contains_key(k)
    }

    /// Gives the value of a key. Why: the engine reads entries by key.
    pub fn get(&self, k: &K) -> Option<&V> {
        self.index.get(k).and_then(|&i| self.slots[i].as_ref()).map(|(_, v)| v)
    }

    /// Gives the value of a key to change it. Why: the engine changes entries in place.
    pub fn get_mut(&mut self, k: &K) -> Option<&mut V> {
        match self.index.get(k) {
            Some(&i) => self.slots[i].as_mut().map(|(_, v)| v),
            None => None,
        }
    }

    /// Sets the value of a key. A new key goes last; a key that is there keeps its position.
    /// Why: this is the rule of `Map.set` in JavaScript.
    pub fn set(&mut self, k: K, v: V) {
        if let Some(&i) = self.index.get(&k) {
            self.slots[i] = Some((k, v));
        } else {
            self.index.insert(k.clone(), self.slots.len());
            self.slots.push(Some((k, v)));
        }
    }

    /// Removes a key and gives its value. Why: the engine removes routes and sessions.
    ///
    /// When more than half of the slots are empty (and there are more than 64), the map compacts its slots.
    pub fn remove(&mut self, k: &K) -> Option<V> {
        let i = self.index.remove(k)?;
        let out = self.slots[i].take().map(|(_, v)| v);
        if self.slots.len() > 64 && self.index.len() * 2 < self.slots.len() {
            self.compact();
        }
        out
    }

    /// Removes all the keys. Why: a reset of the engine clears its maps.
    pub fn clear(&mut self) {
        self.slots.clear();
        self.index.clear();
    }

    /// Removes the empty slots and keeps the order. Why: a long life of adds and removes must not fill the memory.
    fn compact(&mut self) {
        let slots = std::mem::take(&mut self.slots);
        self.index.clear();
        for (k, v) in slots.into_iter().flatten() {
            self.index.insert(k.clone(), self.slots.len());
            self.slots.push(Some((k, v)));
        }
    }

    /// Gives the entries in order. Why: replies list the entries in insertion order.
    pub fn iter(&self) -> impl Iterator<Item = (&K, &V)> {
        self.slots.iter().filter_map(|s| s.as_ref().map(|(k, v)| (k, v)))
    }

    /// Gives the values in order. Why: as `iter`, for the values only.
    pub fn values(&self) -> impl Iterator<Item = &V> {
        self.iter().map(|(_, v)| v)
    }

    /// Gives the values in order, to change them. Why: the engine changes all the entries in one pass.
    pub fn values_mut(&mut self) -> impl Iterator<Item = &mut V> {
        self.slots.iter_mut().filter_map(|s| s.as_mut().map(|(_, v)| v))
    }

    /// Gives the keys in order. Why: as `iter`, for the keys only.
    pub fn keys(&self) -> impl Iterator<Item = &K> {
        self.iter().map(|(k, _)| k)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_javascript_map_order() {
        let mut m = OMap::new();
        m.set(3, 'a');
        m.set(1, 'b');
        m.set(2, 'c');
        m.set(3, 'd');
        assert_eq!(m.iter().map(|(k, v)| (*k, *v)).collect::<Vec<_>>(), vec![(3, 'd'), (1, 'b'), (2, 'c')]);
        m.remove(&1);
        m.set(1, 'e');
        assert_eq!(m.keys().copied().collect::<Vec<_>>(), vec![3, 2, 1]);
        for i in 10..200 {
            m.set(i, 'x');
        }
        for i in 10..190 {
            m.remove(&i);
        }
        assert_eq!(m.len(), 13);
        assert_eq!(m.keys().take(4).copied().collect::<Vec<_>>(), vec![3, 2, 1, 190]);
    }
}
