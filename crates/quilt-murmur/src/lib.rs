//! quilt-murmur — the Murmur primitive of a Quilt cell.
//!
//! Gossip protocol for inter-cell communication.
//! The cell whispers to its neighbors. The cell listens to its neighbors.

use serde::{Deserialize, Serialize};
use std::collections::{HashSet, VecDeque};

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Murmur {
    pub subscriptions: HashSet<String>,
    pub inbox: VecDeque<(String, String)>,
    pub outbox: VecDeque<(String, String)>,
}

impl Murmur {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn subscribe(&mut self, topic: &str) {
        self.subscriptions.insert(topic.to_string());
    }
    pub fn unsubscribe(&mut self, topic: &str) {
        self.subscriptions.remove(topic);
    }
    pub fn gossip(&mut self, topic: &str, message: &str) {
        self.outbox
            .push_back((topic.to_string(), message.to_string()));
    }
    pub fn receive(&mut self, topic: &str, message: &str) {
        if self.subscriptions.contains(topic) {
            self.inbox
                .push_back((topic.to_string(), message.to_string()));
        }
    }
    pub fn listen(&mut self) -> Vec<(String, String)> {
        let msgs: Vec<_> = self.inbox.drain(..).collect();
        msgs
    }
    /// Remove and return the waiting messages, oldest first. Nothing sends
    /// them for you.
    pub fn take_outbox(&mut self) -> Vec<(String, String)> {
        self.outbox.drain(..).collect()
    }
    pub fn pending(&self) -> usize {
        self.outbox.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn test_murmur_basic() {
        let mut m = Murmur::new();
        m.subscribe("tick");
        m.gossip("tick", "hello");
        assert_eq!(m.pending(), 1);
        m.receive("tick", "world");
        assert_eq!(m.listen().len(), 1);
    }
}
