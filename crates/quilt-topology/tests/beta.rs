//! β₁ against a second way of counting it: E minus the rank over GF(2) of the
//! vertex-edge incidence matrix.

use quilt_topology::Graph;
use std::collections::{BTreeMap, HashMap};

fn beta(graphs: &[(&str, Graph)]) -> i64 {
    let all: HashMap<String, &Graph> = graphs.iter().map(|(k, g)| (k.to_string(), g)).collect();
    graphs[0].1.beta_1(&all)
}

fn graph(edges: &[(&str, &str)]) -> Graph {
    let mut g = Graph::new();
    for (other, kind) in edges {
        g.add_edge(other, kind, 1.0);
    }
    g
}

#[test]
fn an_edge_to_an_absent_cell_is_not_a_cycle() {
    assert_eq!(beta(&[("a", graph(&[("gone", "k")]))]), 0);
}

#[test]
fn one_link_written_on_both_ends_is_one_link() {
    let both = [("a", graph(&[("b", "k")])), ("b", graph(&[("a", "k")]))];
    assert_eq!(beta(&both), 0);
}

#[test]
fn parallel_links_and_self_links_are_cycles() {
    assert_eq!(
        beta(&[("a", graph(&[("b", "k"), ("b", "k")])), ("b", graph(&[]))]),
        1
    );
    assert_eq!(
        beta(&[
            ("a", graph(&[("b", "k"), ("b", "other")])),
            ("b", graph(&[]))
        ]),
        1
    );
    assert_eq!(beta(&[("a", graph(&[("a", "k")]))]), 1);
}

fn slow(n: usize, records: &[(usize, usize, u8)]) -> i64 {
    // (low end, high end, kind) -> times recorded by each end.
    let mut links: BTreeMap<(usize, usize, u8), [usize; 2]> = BTreeMap::new();
    for &(from, to, kind) in records {
        if from < n && to < n {
            let side = usize::from(from > to);
            links.entry((from.min(to), from.max(to), kind)).or_default()[side] += 1;
        }
    }
    let mut columns = Vec::new();
    for (&(a, b, _), &[x, y]) in &links {
        for _ in 0..x.max(y) {
            columns.push((1u64 << a) ^ (1u64 << b));
        }
    }
    let edges = columns.len() as i64;
    let mut rank = 0;
    for bit in 0..n {
        if let Some(i) = columns.iter().position(|c| c & (1 << bit) != 0) {
            let pivot = columns.swap_remove(i);
            for c in &mut columns {
                if *c & (1 << bit) != 0 {
                    *c ^= pivot;
                }
            }
            rank += 1;
        }
    }
    edges - rank
}

#[test]
fn matches_the_slow_count_on_random_graphs() {
    let mut s = 0x1234_5678_9abc_def1u64;
    let mut next = |m: usize| {
        s ^= s << 13;
        s ^= s >> 7;
        s ^= s << 17;
        (s % m as u64) as usize
    };
    for round in 0..5000 {
        let n = next(6);
        let records: Vec<_> = (0..next(10))
            .filter(|_| n > 0)
            .map(|_| (next(n), next(n + 2), next(2) as u8))
            .collect();
        let graphs: Vec<Graph> = (0..n)
            .map(|v| {
                let mut g = Graph::new();
                for &(from, to, kind) in &records {
                    if from == v {
                        g.add_edge(&to.to_string(), &kind.to_string(), 1.0);
                    }
                }
                g
            })
            .collect();
        let all: HashMap<String, &Graph> = graphs
            .iter()
            .enumerate()
            .map(|(i, g)| (i.to_string(), g))
            .collect();
        let got = Graph::new().beta_1(&all);
        assert_eq!(got, slow(n, &records), "round {round}: n={n} {records:?}");
    }
}
