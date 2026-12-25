# quilt

**Quilt — a reactive, typed, cellular runtime. 8-primitive cell.**

The cell is the system. A `quilt` cell has 8 primitives:

1. `Z_in` — input space
2. `Z_out` — output space
3. `JEPA` — Joint Embedding Predictive Architecture
4. `DoubleEntry` — conservation: γ + η = budget
5. `Vibe` — position/velocity/acceleration
6. `GC` — 3-phase garbage collection
7. `Murmur` — gossip protocol
8. `Graph` — substrate topology

## Install

```toml
[dependencies]
quilt = "0.6"
```

## Use

```rust
use quilt::{Cell, Z_in, Z_out, Jepa, DoubleEntry, Vibe, Gc, Murmur, Graph};

let mut cell = Cell::new("my-cell")
    .with_z_in(Z_in::new().insert("x", 1.0))
    .with_jepa(Jepa::new(|state| {
        let mut next = state.clone();
        next.insert("y".to_string(), 2.0);
        next
    }));

let surprise = cell.tick();
println!("Surprise: {}", surprise);
```

## 51 Bridges

51 bridges connecting Quilt to 700+ real repos across 18 substrate implementations. See [`quilt-cell-bridges`](https://pypi.org/project/quilt-cell-bridges/).

## The Watch

> The cell is the system. The work is the work. The work is the watch.

## License

MIT
