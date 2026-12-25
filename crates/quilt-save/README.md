# quilt-save

The `.qzt` file format. Save/load cells. The cell is portable.

- `load` returns the whole file or an error. The error names the file and says where it is wrong. Unknown fields, repeated keys, and other versions are errors.
- `save` writes a temporary file and renames it over the old one.
- JSON has no NaN or infinity. `save` refuses them and writes nothing.

## License
MIT
