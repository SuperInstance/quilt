//! quilt-topology — the Graph primitive of a Quilt cell.
//!
//! The cell is on a graph. The graph has vertices, edges, cycles.
//! β₁ = E - V + C (first Betti number: number of independent cycles).
//!
//! `beta_1` reads the graph as undirected. A link is the two cells and the
//! edge kind, and it may be written on either end or on both: that is still one
//! link. Writing it twice on the same end makes two links, which form a cycle.
//! Edges to cells that are not in the map are left out, as are weights,
//! `parents` and `children`.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Graph {
    pub parents: Vec<String>,
    pub children: Vec<String>,
    pub edges: Vec<(String, String, f64)>, // (other, kind, weight)
}

impl Graph {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn add_edge(&mut self, other: &str, kind: &str, weight: f64) {
        self.edges
            .push((other.to_string(), kind.to_string(), weight));
    }
    pub fn degree(&self) -> usize {
        self.edges.len()
    }
    pub fn beta_1(&self, all_cells: &HashMap<String, &Graph>) -> i64 {
        let v = all_cells.len() as i64;
        // (lower id, higher id, kind) -> times written on each of the two ends.
        let mut links: HashMap<(&str, &str, &str), [i64; 2]> = HashMap::new();
        for (id, g) in all_cells {
            for (other, kind, _) in &g.edges {
                if all_cells.contains_key(other) {
                    let (id, other) = (id.as_str(), other.as_str());
                    let end = usize::from(id > other);
                    links
                        .entry((id.min(other), id.max(other), kind.as_str()))
                        .or_default()[end] += 1;
                }
            }
        }
        let e: i64 = links.values().map(|n| n[0].max(n[1])).sum();
        // Count connected components
        let mut parent: HashMap<String, String> =
            all_cells.keys().map(|k| (k.clone(), k.clone())).collect();
        let find = |x: &str, parent: &mut HashMap<String, String>| -> String {
            let mut x = x.to_string();
            while parent[&x] != x {
                let p = parent[&x].clone();
                parent.insert(x.clone(), parent[&p].clone());
                x = parent[&x].clone();
            }
            x
        };
        for (id, g) in all_cells {
            for (other, _, _) in &g.edges {
                if all_cells.contains_key(other) {
                    let a = find(id, &mut parent);
                    let b = find(other, &mut parent);
                    if a != b {
                        parent.insert(a, b);
                    }
                }
            }
        }
        let comps: std::collections::HashSet<_> =
            all_cells.keys().map(|k| find(k, &mut parent)).collect();
        let c = comps.len() as i64;
        e - v + c
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn test_graph_add() {
        let mut g = Graph::new();
        g.add_edge("a", "murmur", 1.0);
        g.add_edge("b", "murmur", 1.0);
        assert_eq!(g.degree(), 2);
    }
}
