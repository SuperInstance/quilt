# quilt-murmur

The **Murmur** primitive of a Quilt cell. Gossip protocol for inter-cell communication.

Today it holds the queues and filters by topic. It does not send anything. Carry the messages yourself: `take_outbox` on one cell, `receive` on the next.

## License
MIT

## Install

```bash
cargo add quilt-murmur@0.6.2
```

**Latest release:** [0.6.2](https://docs.rs/quilt-murmur/0.6.2) · [source](https://github.com/SuperInstance/quilt) · [changelog](https://github.com/SuperInstance/quilt/blob/main/CHANGELOG.md)

## Version history

| Version | Released | What changed |
|---|---|---|
| 0.6.2 | 2026-12-25 | Licence: MIT, everywhere and only MIT. Visitor-facing README. |
| 0.6.0 | 2026-08-21 | See the changelog. |
