//! A .qzt file either loads as it was saved, or fails and says why.

use quilt_cell::{Cell, Z_in};
use quilt_save::Qzt;
use std::io::ErrorKind;
use std::path::PathBuf;

fn dir(name: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("quilt-save-{}-{}", std::process::id(), name));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

fn sample() -> Qzt {
    let mut q = Qzt::new("boat");
    q.add_cell(Cell::new("a").with_z_in(Z_in::new().insert("x", 1.5)));
    q.add_cell(Cell::new("b").with_z_in(Z_in::new().insert("y", 2.5)));
    q.add_edge("a", "b", 1.0);
    q
}

fn text_of(q: &Qzt, d: &std::path::Path) -> String {
    let p = d.join("sample.qzt");
    q.save(p.to_str().unwrap()).unwrap();
    std::fs::read_to_string(p).unwrap()
}

/// Loading `text` must fail, and the message must name the file and `what`.
fn refused(d: &std::path::Path, text: &str, what: &str) {
    let p = d.join("bad.qzt");
    std::fs::write(&p, text).unwrap();
    match Qzt::load(p.to_str().unwrap()) {
        Ok(q) => panic!(
            "loaded {:?} with {} cells from {text:.200}",
            q.name,
            q.cell_count()
        ),
        Err(e) => {
            assert_eq!(e.kind(), ErrorKind::InvalidData, "{e}");
            let m = e.to_string();
            assert!(m.contains("bad.qzt"), "no file name: {m}");
            assert!(m.contains(what), "no {what:?} in: {m}");
        }
    }
}

#[test]
fn damaged_files_are_refused() {
    let d = dir("damaged");
    let good = text_of(&sample(), &d);
    refused(&d, "garbage", "line 1");
    refused(&d, "", "line 1");
    refused(&d, "{}", "version");
    // Cut off anywhere (the sample is ASCII), it does not load.
    for end in 1..good.len() {
        refused(&d, &good[..end], "line");
    }
    refused(&d, &format!("{good}x"), "line");
    // One cell that cannot be read: say which line.
    let bad_cell = good.replacen("\"x\": 1.5", "\"x\": null", 1);
    assert_ne!(bad_cell, good);
    refused(&d, &bad_cell, "line");
}

#[test]
fn foreign_files_are_refused() {
    let d = dir("foreign");
    let good = text_of(&sample(), &d);
    let swap = |from: &str, to: &str| {
        let t = good.replacen(from, to, 1);
        assert_ne!(t, good, "{from}");
        t
    };
    refused(&d, &swap("\"1.0\"", "\"qzt-v0.7.0\""), "qzt-v0.7.0");
    refused(
        &d,
        &swap("quilt-zip-target", "shopping-list"),
        "shopping-list",
    );
    // Things this crate would drop on the next save.
    refused(
        &d,
        &swap("\"name\"", "\"owner\": \"me\",\n  \"name\""),
        "owner",
    );
    refused(
        &d,
        &swap("\"cell_id\"", "\"notes\": 1,\n      \"cell_id\""),
        "cells[0].notes",
    );
    refused(
        &d,
        &swap("\"x\": 1.5", "\"x\": 1.5, \"x\": 9.0"),
        "duplicate",
    );
}

#[test]
fn numbers_json_cannot_hold_are_refused_at_save() {
    let d = dir("nonfinite");
    let path = d.join("p.qzt");
    let path = path.to_str().unwrap();
    sample().save(path).unwrap();
    let before = std::fs::read(path).unwrap();
    for n in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        type Spoil = fn(&mut Qzt, f64);
        let spoil: [(&str, Spoil); 8] = [
            ("z_in", |q, n| {
                q.cells[1].z_in.data.insert("y".into(), n);
            }),
            ("z_out", |q, n| q.cells[1].z_out.emit("o", n)),
            ("history", |q, n| q.cells[1].jepa.history.push(n)),
            ("double_entry", |q, n| q.cells[1].double_entry.eta = n),
            ("position", |q, n| q.cells[1].vibe.position = n),
            ("acceleration", |q, n| q.cells[1].vibe.acceleration = n),
            ("graph", |q, n| q.cells[1].connect("a", "k", n)),
            ("edges", |q, n| q.add_edge("a", "b", n)),
        ];
        for (what, f) in spoil {
            let mut q = sample();
            f(&mut q, n);
            let e = q.save(path).expect_err(what);
            assert_eq!(e.kind(), ErrorKind::InvalidData, "{e}");
            assert!(e.to_string().contains(what), "no {what:?} in: {e}");
            assert_eq!(std::fs::read(path).unwrap(), before, "file was touched");
        }
    }
}

#[test]
fn save_does_not_write_what_load_would_refuse() {
    let d = dir("header");
    let p = d.join("p.qzt");
    let mut q = sample();
    q.version = "2.0".into();
    assert!(q.save(p.to_str().unwrap()).is_err());
    assert!(!p.exists());
}

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn number(&mut self) -> f64 {
        const EDGE: [f64; 8] = [
            0.0,
            -0.0,
            1.0,
            -1.5,
            f64::MAX,
            f64::MIN,
            f64::MIN_POSITIVE,
            5e-324,
        ];
        if self.next() % 3 < 1 {
            return EDGE[(self.next() % 8) as usize];
        }
        loop {
            let n = f64::from_bits(self.next());
            if n.is_finite() {
                return n;
            }
        }
    }
    fn name(&mut self) -> String {
        const PART: [&str; 14] = [
            "", "a", " ", "\"", "\\", "\n", "\0", "/", "é", "漁船", "🧵", "\u{2028}", "}", "null",
        ];
        (0..self.next() % 5)
            .map(|_| PART[(self.next() % 14) as usize])
            .collect()
    }
}

/// Every field, with floats as bits and maps in order.
fn exact(q: &Qzt) -> String {
    use std::collections::{BTreeMap, BTreeSet};
    let map = |m: &std::collections::HashMap<String, f64>| {
        format!(
            "{:?}",
            m.iter()
                .map(|(k, v)| (k, v.to_bits()))
                .collect::<BTreeMap<_, _>>()
        )
    };
    let edges = |e: &[(String, String, f64)]| {
        format!(
            "{:?}",
            e.iter()
                .map(|(a, b, w)| (a, b, w.to_bits()))
                .collect::<Vec<_>>()
        )
    };
    let mut s = format!(
        "{:?}{:?}{:?}{:?}{}",
        q.version,
        q.kind,
        q.name,
        q.description,
        edges(&q.edges)
    );
    for c in &q.cells {
        let v = c.vibe;
        s += &format!(
            "|{:?}{:?}{}{}{:?}{:?}{:?}{:?}{:?}{:?}{}{}",
            c.cell_id,
            c.kind,
            map(&c.z_in.data),
            map(&c.z_out.data),
            c.jepa
                .history
                .iter()
                .map(|x| x.to_bits())
                .collect::<Vec<_>>(),
            [
                c.double_entry.gamma,
                c.double_entry.eta,
                v.position,
                v.velocity,
                v.acceleration
            ]
            .map(f64::to_bits),
            (&c.gc.phase, c.gc.merged, c.gc.decayed, c.gc.pruned),
            c.murmur.subscriptions.iter().collect::<BTreeSet<_>>(),
            (&c.murmur.inbox, &c.murmur.outbox),
            (&c.graph.parents, &c.graph.children),
            edges(&c.graph.edges),
            c.tick_count,
        );
    }
    s
}

#[test]
fn what_is_saved_loads_again_exactly() {
    let d = dir("roundtrip");
    let path = d.join("r.qzt");
    let path = path.to_str().unwrap();
    let mut r = Rng(0x9e37_79b9_7f4a_7c15);
    for round in 0..500 {
        let mut q = Qzt::new(&r.name());
        q.description = r.name();
        for _ in 0..r.next() % 4 {
            let mut c = Cell::new(&r.name()).with_kind(&r.name());
            for _ in 0..r.next() % 4 {
                c.z_in.data.insert(r.name(), r.number());
                c.z_out.emit(&r.name(), r.number());
                c.jepa.history.push(r.number());
                c.murmur.subscribe(&r.name());
                c.murmur.inbox.push_back(r.name());
                c.murmur.gossip(r.name());
                c.graph.parents.push(r.name());
                c.graph.children.push(r.name());
                c.connect(&r.name(), &r.name(), r.number());
            }
            c.double_entry.gamma = r.number();
            c.double_entry.eta = r.number();
            c.vibe.position = r.number();
            c.vibe.velocity = r.number();
            c.vibe.acceleration = r.number();
            c.gc.phase = r.name();
            c.gc.merged = r.next();
            c.tick_count = r.next();
            q.add_cell(c);
            q.add_edge(&r.name(), &r.name(), r.number());
        }
        q.save(path).unwrap();
        let back = Qzt::load(path).unwrap_or_else(|e| panic!("round {round}: {e}"));
        assert_eq!(exact(&back), exact(&q), "round {round}");
    }
}

#[test]
fn save_replaces_the_file_and_leaves_nothing_behind() {
    let d = dir("atomic");
    let path = d.join("p.qzt");
    std::fs::write(&path, "old").unwrap();
    // A second name for the old file: a rename leaves its contents alone.
    std::fs::hard_link(&path, d.join("old")).unwrap();
    sample().save(path.to_str().unwrap()).unwrap();
    assert_eq!(std::fs::read_to_string(d.join("old")).unwrap(), "old");
    assert_eq!(Qzt::load(path.to_str().unwrap()).unwrap().cell_count(), 2);
    assert_eq!(std::fs::read_dir(&d).unwrap().count(), 2);
    // Failing to replace (the target is a directory) removes the temporary file.
    std::fs::create_dir(d.join("sub")).unwrap();
    assert!(sample().save(d.join("sub").to_str().unwrap()).is_err());
    assert_eq!(std::fs::read_dir(&d).unwrap().count(), 3);
}

#[cfg(unix)]
#[test]
fn save_keeps_permissions_and_follows_a_link() {
    use std::os::unix::fs::{symlink, PermissionsExt};
    let d = dir("unix");
    let real = d.join("real.qzt");
    let link = d.join("link.qzt");
    sample().save(real.to_str().unwrap()).unwrap();
    std::fs::set_permissions(&real, std::fs::Permissions::from_mode(0o600)).unwrap();
    symlink(&real, &link).unwrap();
    Qzt::new("new").save(link.to_str().unwrap()).unwrap();
    assert!(std::fs::symlink_metadata(&link)
        .unwrap()
        .file_type()
        .is_symlink());
    assert_eq!(Qzt::load(real.to_str().unwrap()).unwrap().name, "new");
    assert_eq!(
        std::fs::metadata(&real).unwrap().permissions().mode() & 0o777,
        0o600
    );
}
