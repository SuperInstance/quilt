# quilt-topology

The **Graph** primitive of a Quilt cell. Substrate topology. β₁ = E - V + C.

`beta_1` reads the graph as undirected. A link is two cells and an edge kind. Write it on either end or both: it is one link. Write it twice on one end and it is two, which make a cycle. Edges to cells that are not in the map are left out. So are weights, `parents` and `children`.

## License
MIT

## Install

```bash
cargo add quilt-topology@0.6.2
```

**Latest release:** [0.6.2](https://docs.rs/quilt-topology/0.6.2) · [source](https://github.com/SuperInstance/quilt) · [changelog](https://github.com/SuperInstance/quilt/blob/main/CHANGELOG.md)

## Version history

| Version | Released | What changed |
|---|---|---|
| 0.6.2 | 2026-12-25 | Licence: MIT, everywhere and only MIT. Visitor-facing README. |
| 0.6.0 | 2026-08-21 | See the changelog. |
