use quilt_jepa::Jepa;
use std::collections::HashMap;

fn map(v: &[f64]) -> HashMap<String, f64> {
    v.iter()
        .enumerate()
        .map(|(i, &x)| (i.to_string(), x))
        .collect()
}

#[test]
fn one_nan_does_not_spoil_the_mean() {
    let mut j = Jepa::new();
    j.observe(&map(&[0.0]), &map(&[2.0]));
    assert!(j.observe(&map(&[0.0]), &map(&[f64::NAN])).is_nan());
    assert_eq!(
        j.observe(&map(&[0.0]), &map(&[f64::INFINITY])),
        f64::INFINITY
    );
    assert_eq!(j.mean_surprise(), 2.0);
    assert_eq!(j.history, vec![2.0]);
}

#[test]
fn the_same_infinity_twice_is_no_surprise() {
    let mut j = Jepa::new();
    assert_eq!(
        j.observe(&map(&[f64::INFINITY]), &map(&[f64::INFINITY])),
        0.0
    );
}

#[test]
fn very_large_and_very_small_differences_keep_their_size() {
    for unit in [1e200, 1e-200] {
        let got = Jepa::new().observe(&map(&[0.0, 0.0]), &map(&[3.0 * unit, 4.0 * unit]));
        assert!((got / (5.0 * unit) - 1.0).abs() < 1e-12, "{unit}: {got}");
    }
}
