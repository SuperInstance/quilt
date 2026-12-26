# quilt-jepa

The **JEPA** primitive of a Quilt cell. Joint Embedding Predictive Architecture.

Predict the next state. Observe the actual. Surprise = ||predicted - actual||, the distance between the two. A key missing on one side counts as 0. `predict` returns the state it was given, so bring your own forecast. NaN and infinite results are returned but left out of the history.

## Install

```bash
cargo add quilt-jepa@0.6.2
```

## Use

```rust
use quilt_jepa::Jepa;
use std::collections::HashMap;

let mut j = Jepa::new();
let predicted = HashMap::from([("x".to_string(), 1.0)]);
let actual = HashMap::from([("x".to_string(), 4.0)]);
let surprise = j.observe(&predicted, &actual);  // 3.0
```

## License

MIT

**Latest release:** [0.6.2](https://docs.rs/quilt-jepa/0.6.2) · [source](https://github.com/SuperInstance/quilt) · [changelog](https://github.com/SuperInstance/quilt/blob/main/CHANGELOG.md)

## Version history

| Version | Released | What changed |
|---|---|---|
| 0.6.2 | 2026-12-25 | Licence: MIT, everywhere and only MIT. Visitor-facing README. |
| 0.6.0 | 2026-08-21 | See the changelog. |
