//! quilt-jepa — the JEPA primitive of a Quilt cell.
//!
//! JEPA = Joint Embedding Predictive Architecture.
//! Predict the next state. Observe the actual. Surprise = ||predicted - actual||^2.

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
        let mut all_keys: Vec<&String> = predicted.keys().collect();
        for k in actual.keys() {
            if !all_keys.contains(&k) {
                all_keys.push(k);
            }
        }
        for k in all_keys {
            let p = predicted.get(k).copied().unwrap_or(0.0);
            let a = actual.get(k).copied().unwrap_or(0.0);
            surprise += (p - a).powi(2);
        }
        surprise = surprise.sqrt();
        self.history.push(surprise);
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
