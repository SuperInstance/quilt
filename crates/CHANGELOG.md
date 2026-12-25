# Changelog: Rust crates

## 0.6.1

quilt-cell, quilt-jepa, quilt-murmur, quilt-save, quilt-topology. The first
version with its source in this repository.

### quilt-save

- `load` fails on a damaged, foreign or partly readable file. In 0.6.0 it
  returned an empty project named "loaded", and saving that destroyed the file.
- `save` refuses NaN and infinity. In 0.6.0 they were written as `null`, and
  the file then loaded as empty.
- `save` refuses a `version` or `kind` that `load` does not accept.
- `save` writes a temporary file and renames it.
- Numbers load back bit for bit. In 0.6.0 the last bit could change.

### quilt-cell

- New: `Cell::tick_against`, the surprise against a state you give it.
  `Cell::tick` is unchanged and still reports 0.
- New: `Murmur::take_outbox`, `DoubleEntry::try_new`.
- Surprise: NaN and infinite results stay out of the history; equal infinities
  differ by 0; very large and very small differences keep their size.
- README example compiles.

### quilt-jepa

- The same surprise fixes. The docs now say distance, not squared distance.

### quilt-murmur

- New: `Murmur::take_outbox`.

### quilt-topology

- `beta_1` no longer counts edges to absent cells, or counts a link twice when
  both ends record it.
