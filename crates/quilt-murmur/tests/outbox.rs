use quilt_murmur::Murmur;

#[test]
fn the_outbox_can_be_emptied() {
    let mut m = Murmur::new();
    m.gossip("t", "1");
    m.gossip("t", "2");
    assert_eq!(
        m.take_outbox(),
        [("t".into(), "1".into()), ("t".into(), "2".into())]
    );
    assert_eq!(m.pending(), 0);
}
