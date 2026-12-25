//! quilt-jepa — the JEPA primitive of a Quilt cell.
//!
//! JEPA = Joint Embedding Predictive Architecture.
//! Predict the next state. Observe the actual.
//! Surprise = ||predicted - actual||, the Euclidean distance. A key missing on
//! one side counts as 0. `predict` returns the state it was given.
//! NaN and infinite results are returned but are not added to `history`.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Jepa {
    pub history: Vec<f64>,
}

impl Jepa {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn predict(&self, state: &HashMap<String, f64>) -> HashMap<String, f64> {
        state.clone() // identity prediction by default
    }
    pub fn observe(
        &mut self,
        predicted: &HashMap<String, f64>,
        actual: &HashMap<String, f64>,
    ) -> f64 {
        let mut surprise = 0.0;
        let mut scaled = 0.0_f64;
        let mut all_keys: Vec<&String> = predicted.keys().collect();
        for k in actual.keys() {
            if !all_keys.contains(&k) {
                all_keys.push(k);
            }
        }
        for k in all_keys {
            let p = predicted.get(k).copied().unwrap_or(0.0);
            let a = actual.get(k).copied().unwrap_or(0.0);
            // Equal values differ by nothing, also when both are infinite.
            let d = if p == a { 0.0 } else { p - a };
            surprise += d * d;
            scaled = scaled.hypot(d);
        }
        surprise = surprise.sqrt();
        // The squares overflowed or vanished; `hypot` keeps the size.
        if surprise.is_infinite() || surprise == 0.0 {
            surprise = scaled;
        }
        // A NaN or infinity in the history would spoil every mean after it.
        if surprise.is_finite() {
            self.history.push(surprise);
        }
        surprise
    }
    pub fn mean_surprise(&self) -> f64 {
        if self.history.is_empty() {
            return 0.0;
        }
        self.history.iter().sum::<f64>() / self.history.len() as f64
    }
    pub fn total_surprise(&self) -> f64 {
        self.history.iter().sum()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn test_jepa_identity() {
        let mut j = Jepa::new();
        let state: HashMap<String, f64> = [("x".to_string(), 1.0)].iter().cloned().collect();
        let s = j.observe(&state, &state);
        assert_eq!(s, 0.0);
    }
    #[test]
    fn test_jepa_surprise() {
        let mut j = Jepa::new();
        let p: HashMap<String, f64> = [("x".to_string(), 1.0)].iter().cloned().collect();
        let a: HashMap<String, f64> = [("x".to_string(), 4.0)].iter().cloned().collect();
        let s = j.observe(&p, &a);
        assert_eq!(s, 3.0); // sqrt((1-4)^2) = 3
    }
}

// Compile the README examples with the tests.
#[cfg(doctest)]
#[doc = include_str!("../README.md")]
struct ReadmeDoctests;
