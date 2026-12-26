# quilt-save

The `.qzt` file format. Save/load cells. The cell is portable.

- `load` returns the whole file or an error. The error names the file and says where it is wrong. Unknown fields, repeated keys, and other versions are errors.
- `save` writes a temporary file and renames it over the old one.
- JSON has no NaN or infinity. `save` refuses them and writes nothing.

## License
MIT

## Install

```bash
cargo add quilt-save@0.6.2
```

**Latest release:** [0.6.2](https://docs.rs/quilt-save/0.6.2) · [source](https://github.com/SuperInstance/quilt) · [changelog](https://github.com/SuperInstance/quilt/blob/main/CHANGELOG.md)

## Version history

| Version | Released | What changed |
|---|---|---|
| 0.6.2 | 2026-12-25 | Licence: MIT, everywhere and only MIT. Visitor-facing README. |
| 0.6.0 | 2026-08-21 | See the changelog. |
