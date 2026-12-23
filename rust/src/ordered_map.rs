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
pub struct OrderedMap<Key, Item> {
    slots: Vec<Option<(Key, Item)>>,
    index: HashMap<Key, usize>,
}

impl<Key: Hash + Eq + Clone, Item> Default for OrderedMap<Key, Item> {
    fn default() -> Self {
        Self { slots: Vec::new(), index: HashMap::new() }
    }
}

impl<Key: Hash + Eq + Clone, Item> OrderedMap<Key, Item> {
    /// Makes an empty map. Why: the engine makes its maps with `new`.
    pub fn new() -> Self {
        Self::default()
    }

    /// Gives the number of keys. Why: the status reply counts the items.
    pub fn entry_count(&self) -> usize {
        self.index.len()
    }

    /// Gives true when the map has no keys. Why: clippy asks for it beside `entry_count`.
    pub fn is_empty(&self) -> bool {
        self.index.is_empty()
    }

    /// Gives true when the map has the key. Why: the engine checks a key before it adds one.
    pub fn contains_key(&self, key: &Key) -> bool {
        self.index.contains_key(key)
    }

    /// Gives the value of a key. Why: the engine reads entries by key.
    pub fn get(&self, key: &Key) -> Option<&Item> {
        self.index.get(key).and_then(|&slot| self.slots[slot].as_ref()).map(|(_, value)| value)
    }

    /// Gives the value of a key to change it. Why: the engine changes entries in place.
    pub fn find_mutable(&mut self, key: &Key) -> Option<&mut Item> {
        match self.index.get(key) {
            Some(&slot) => self.slots[slot].as_mut().map(|(_, value)| value),
            None => None,
        }
    }

    /// Sets the value of a key. A new key goes last; a key that is there keeps its position.
    /// Why: this is the rule of `Map.set` in JavaScript.
    pub fn set(&mut self, key: Key, value: Item) {
        if let Some(&slot) = self.index.get(&key) {
            self.slots[slot] = Some((key, value));
        } else {
            self.index.insert(key.clone(), self.slots.len());
            self.slots.push(Some((key, value)));
        }
    }

    /// Removes a key and gives its value. Why: the engine removes routes and sessions.
    ///
    /// When more than half of the slots are empty (and there are more than 64), the map compacts its slots.
    pub fn remove(&mut self, key: &Key) -> Option<Item> {
        let slot = self.index.remove(key)?;
        let removed = self.slots[slot].take().map(|(_, value)| value);
        if self.slots.len() > 64 && self.index.len() * 2 < self.slots.len() {
            self.compact();
        }
        removed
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
        for (key, value) in slots.into_iter().flatten() {
            self.index.insert(key.clone(), self.slots.len());
            self.slots.push(Some((key, value)));
        }
    }

    /// Gives the entries in order. Why: replies list the entries in insertion order.
    pub fn entries(&self) -> impl Iterator<Item = (&Key, &Item)> {
        self.slots.iter().filter_map(|slot| slot.as_ref().map(|(key, value)| (key, value)))
    }

    /// Gives the values in order. Why: as `entries`, for the values only.
    pub fn values(&self) -> impl Iterator<Item = &Item> {
        self.entries().map(|(_, value)| value)
    }

    /// Gives the values in order, to change them. Why: the engine changes all the entries in one pass.
    pub fn values_mutable(&mut self) -> impl Iterator<Item = &mut Item> {
        self.slots.iter_mut().filter_map(|slot| slot.as_mut().map(|(_, value)| value))
    }

    /// Gives the keys in order. Why: as `entries`, for the keys only.
    pub fn keys(&self) -> impl Iterator<Item = &Key> {
        self.entries().map(|(key, _)| key)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_javascript_map_order() {
        let mut map = OrderedMap::new();
        map.set(3, 'a');
        map.set(1, 'b');
        map.set(2, 'c');
        map.set(3, 'd');
        assert_eq!(map.entries().map(|(key, value)| (*key, *value)).collect::<Vec<_>>(), vec![(3, 'd'), (1, 'b'), (2, 'c')]);
        map.remove(&1);
        map.set(1, 'e');
        assert_eq!(map.keys().copied().collect::<Vec<_>>(), vec![3, 2, 1]);
        for key in 10..200 {
            map.set(key, 'x');
        }
        for key in 10..190 {
            map.remove(&key);
        }
        assert_eq!(map.entry_count(), 13);
        assert_eq!(map.keys().take(4).copied().collect::<Vec<_>>(), vec![3, 2, 1, 190]);
    }
}
