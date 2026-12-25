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
quilt-cell = "0.6"
```

## Use

```rust
use quilt_cell::{Cell, Z_in};

let mut cell = Cell::new("my-cell").with_z_in(Z_in::new().insert("x", 1.0));
cell.tick();

let before = cell.z_in.clone();
cell.z_in = Z_in::new().insert("x", 4.0);

let surprise = cell.tick_against(&before);
assert_eq!(surprise, 3.0);
```

## What works today

- `tick` predicts the present from the present, so its surprise is always 0. The Python cell does the same. Use `tick_against` with the state before, or with your own forecast.
- `GC` is a stub. It counts and collects nothing.
- `Murmur` holds messages. Nothing sends them. Empty the outbox with `take_outbox`.
- `jepa.history` grows by one each tick until you drain it. Both are saved with the cell.
- `nudge` is a force that stays on. It does not fade.
- `Graph` stores edges. β₁ is computed in `quilt-topology`.

## 51 Bridges

51 bridges connecting Quilt to 700+ real repos across 18 substrate implementations. See [`quilt-cell-bridges`](https://pypi.org/project/quilt-cell-bridges/).

## The Watch

> The cell is the system. The work is the work. The work is the watch.

## License

MIT
