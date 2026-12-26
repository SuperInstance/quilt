use quilt_cell::{Cell, DoubleEntry, Z_in};

fn at(x: f64) -> Z_in {
    Z_in::new().insert("x", x)
}

#[test]
fn a_change_is_a_surprise_against_the_state_before() {
    let mut cell = Cell::new("c").with_z_in(at(1.0));
    cell.tick();
    let before = cell.z_in.clone();
    cell.z_in = at(1000.0);
    assert_eq!(cell.tick_against(&before), 999.0);
    assert_eq!(cell.z_out.data["surprise"], 999.0);
    assert_eq!(cell.jepa.history, vec![0.0, 999.0]);
    assert_eq!(cell.tick_count, 2);
    assert_eq!(cell.murmur.outbox.back().unwrap(), "tick:c:999");
}

/// `tick` is what the Python cell does too. This holds it still.
#[test]
fn tick_still_compares_the_present_with_itself() {
    let mut cell = Cell::new("c").with_z_in(at(1.0));
    assert_eq!(cell.tick(), 0.0);
    cell.z_in = at(1000.0);
    assert_eq!(cell.tick(), 0.0);
}

#[test]
fn a_nan_input_does_not_enter_the_history() {
    let mut cell = Cell::new("c").with_z_in(at(f64::NAN));
    assert!(cell.tick().is_nan());
    assert!(cell.jepa.history.is_empty());
}

#[test]
fn the_outbox_can_be_emptied() {
    let mut cell = Cell::new("c");
    cell.tick();
    cell.tick();
    assert_eq!(cell.murmur.take_outbox(), ["tick:c:0", "tick:c:0"]);
    assert!(cell.murmur.outbox.is_empty());
}

#[test]
fn try_new_refuses_what_new_hides() {
    for (g, e) in [
        (f64::NAN, 1.0),
        (-1.0, 2.0),
        (1.0, f64::INFINITY),
        (0.0, 0.0),
    ] {
        assert!(DoubleEntry::try_new(g, e).is_none(), "{g} {e}");
    }
    for (g, e) in [(1.0, 3.0), (0.0, 2.0), (f64::MAX, f64::MAX), (5e-324, 0.0)] {
        let de = DoubleEntry::try_new(g, e).unwrap();
        assert!((de.budget() - 1.0).abs() < 1e-12, "{g} {e}: {de:?}");
    }
}
