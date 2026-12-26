//! quilt-save — .qzt file format, save/load cells
//!
//! A `.qzt` file is JSON. [`Qzt::load`] returns the whole file or an error that
//! names it and says where it is wrong. [`Qzt::save`] writes only what `load`
//! can read back unchanged, and replaces the old file in one step.

use quilt_cell::Cell;
use serde::de::{Error as _, MapAccess, SeqAccess, Visitor};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Map, Value};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Qzt {
    pub version: String,
    pub kind: String,
    pub name: String,
    pub description: String,
    pub cells: Vec<Cell>,
    pub edges: Vec<(String, String, f64)>,
}

impl Qzt {
    pub fn new(name: &str) -> Self {
        Self {
            version: VERSION.to_string(),
            kind: kind(),
            name: name.to_string(),
            description: "".to_string(),
            cells: vec![],
            edges: vec![],
        }
    }
    pub fn add_cell(&mut self, cell: Cell) {
        self.cells.push(cell);
    }
    pub fn add_edge(&mut self, from: &str, to: &str, weight: f64) {
        self.edges.push((from.to_string(), to.to_string(), weight));
    }

    /// Write the project to `path`.
    ///
    /// The text goes to a temporary file beside `path`, which is then renamed
    /// over it, so a failed save leaves the old file as it was. A symbolic link
    /// is followed, and the old file's permissions are kept.
    ///
    /// Fails with `InvalidData`, writing nothing, if a number is NaN or
    /// infinite (JSON cannot hold them) or if `version` or `kind` is not one
    /// that `load` accepts.
    pub fn save(&self, path: &str) -> io::Result<()> {
        check_header(&self.version, &self.kind)
            .and_then(|()| self.check_numbers())
            .map_err(|why| invalid(path, why))?;
        let text = serde_json::to_string_pretty(self).map_err(|e| invalid(path, e.to_string()))?;
        replace(Path::new(path), text.as_bytes()).map_err(|e| named(path, e))
    }

    /// Read a project from `path`.
    ///
    /// Fails with `InvalidData` if the file is damaged, is another format or
    /// version, or holds anything that would be lost: an unknown field, a
    /// repeated key or a repeated subscription.
    pub fn load(path: &str) -> io::Result<Self> {
        let data = std::fs::read_to_string(path).map_err(|e| named(path, e))?;
        parse(&data).map_err(|why| invalid(path, why))
    }

    pub fn cell_count(&self) -> usize {
        self.cells.len()
    }
    pub fn edge_count(&self) -> usize {
        self.edges.len()
    }

    fn check_numbers(&self) -> Result<(), String> {
        let finite = |n: f64, place: &dyn Fn() -> String| {
            if n.is_finite() {
                Ok(())
            } else {
                Err(format!("{} is {n}, which JSON cannot hold", place()))
            }
        };
        for (i, c) in self.cells.iter().enumerate() {
            let at = |field: String| format!("cells[{i}] (id {:?}).{field}", c.cell_id);
            for (name, map) in [("z_in", &c.z_in.data), ("z_out", &c.z_out.data)] {
                for (k, &n) in map {
                    finite(n, &|| at(format!("{name}[{k:?}]")))?;
                }
            }
            for (j, &n) in c.jepa.history.iter().enumerate() {
                finite(n, &|| at(format!("jepa.history[{j}]")))?;
            }
            for (name, n) in [
                ("double_entry.gamma", c.double_entry.gamma),
                ("double_entry.eta", c.double_entry.eta),
                ("vibe.position", c.vibe.position),
                ("vibe.velocity", c.vibe.velocity),
                ("vibe.acceleration", c.vibe.acceleration),
            ] {
                finite(n, &|| at(name.to_string()))?;
            }
            for (j, e) in c.graph.edges.iter().enumerate() {
                finite(e.2, &|| at(format!("graph.edges[{j}]")))?;
            }
        }
        for (j, e) in self.edges.iter().enumerate() {
            finite(e.2, &|| format!("edges[{j}]"))?;
        }
        Ok(())
    }
}

pub const MAGIC: &str = "QUILT-ZIP-TARGET";
pub const VERSION: &str = "1.0";

/// The `kind` written in a file: `MAGIC` in lower case.
fn kind() -> String {
    MAGIC.to_ascii_lowercase()
}

fn check_header(version: &str, found: &str) -> Result<(), String> {
    if found != kind() {
        return Err(format!("kind is {found:?}, not {:?}", kind()));
    }
    if version != VERSION {
        return Err(format!("version is {version:?}, not {VERSION:?}"));
    }
    Ok(())
}

fn parse(data: &str) -> Result<Qzt, String> {
    let text = |e: serde_json::Error| e.to_string();
    let Unique(file) = serde_json::from_str(data).map_err(text)?;
    // Say "wrong format" before complaining about the fields of another one.
    if let (Some(v), Some(k)) = (file["version"].as_str(), file["kind"].as_str()) {
        check_header(v, k)?;
    }
    let project: Qzt = serde_json::from_str(data).map_err(text)?;
    nothing_dropped(&file, &serde_json::to_value(&project).map_err(text)?, "")?;
    Ok(project)
}

/// Serde skips fields it does not know, so compare what was read with what
/// would be written back.
fn nothing_dropped(read: &Value, kept: &Value, at: &str) -> Result<(), String> {
    match (read, kept) {
        (Value::Object(read), Value::Object(kept)) => {
            for (key, value) in read {
                let here = if at.is_empty() {
                    key.clone()
                } else {
                    format!("{at}.{key}")
                };
                match kept.get(key) {
                    Some(k) => nothing_dropped(value, k, &here)?,
                    None => return Err(format!("unknown field {here}")),
                }
            }
        }
        (Value::Array(read), Value::Array(kept)) => {
            if read.len() != kept.len() {
                return Err(format!("repeated entry in {at}"));
            }
            for (i, (r, k)) in read.iter().zip(kept).enumerate() {
                nothing_dropped(r, k, &format!("{at}[{i}]"))?;
            }
        }
        _ => {}
    }
    Ok(())
}

/// A JSON value in which no object repeats a key.
struct Unique(Value);

impl<'de> Deserialize<'de> for Unique {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = Unique;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("JSON")
            }
            fn visit_unit<E>(self) -> Result<Unique, E> {
                Ok(Unique(Value::Null))
            }
            fn visit_bool<E>(self, v: bool) -> Result<Unique, E> {
                Ok(Unique(v.into()))
            }
            fn visit_i64<E>(self, v: i64) -> Result<Unique, E> {
                Ok(Unique(v.into()))
            }
            fn visit_u64<E>(self, v: u64) -> Result<Unique, E> {
                Ok(Unique(v.into()))
            }
            fn visit_f64<E>(self, v: f64) -> Result<Unique, E> {
                Ok(Unique(v.into()))
            }
            fn visit_str<E>(self, v: &str) -> Result<Unique, E> {
                Ok(Unique(v.into()))
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut a: A) -> Result<Unique, A::Error> {
                let mut items = Vec::new();
                while let Some(Unique(v)) = a.next_element()? {
                    items.push(v);
                }
                Ok(Unique(Value::Array(items)))
            }
            fn visit_map<A: MapAccess<'de>>(self, mut a: A) -> Result<Unique, A::Error> {
                let mut map = Map::new();
                while let Some(key) = a.next_key::<String>()? {
                    let Unique(value) = a.next_value()?;
                    if map.insert(key.clone(), value).is_some() {
                        return Err(A::Error::custom(format!("duplicate key {key:?}")));
                    }
                }
                Ok(Unique(Value::Object(map)))
            }
        }
        d.deserialize_any(V)
    }
}

fn invalid(path: &str, why: String) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, format!("{path}: {why}"))
}

fn named(path: &str, e: io::Error) -> io::Error {
    io::Error::new(e.kind(), format!("{path}: {e}"))
}

/// Write `bytes` to a temporary file beside `path`, then rename it over `path`.
fn replace(path: &Path, bytes: &[u8]) -> io::Result<()> {
    static COUNT: AtomicU64 = AtomicU64::new(0);
    let target = std::fs::canonicalize(path).unwrap_or_else(|_| PathBuf::from(path));
    let old = std::fs::metadata(&target).ok();
    if let Some(old) = &old {
        if !old.is_file() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "not a regular file",
            ));
        }
        if old.permissions().readonly() {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
    }
    let dir = match target.parent() {
        Some(p) if !p.as_os_str().is_empty() => p,
        _ => Path::new("."),
    };
    let (temp, mut file) = loop {
        let n = COUNT.fetch_add(1, Ordering::Relaxed);
        let temp = dir.join(format!(".qzt-{}-{n}.tmp", std::process::id()));
        let mut new = std::fs::OpenOptions::new();
        match new.write(true).create_new(true).open(&temp) {
            Ok(file) => break (temp, file),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e),
        }
    };
    let done = old
        .map_or(Ok(()), |m| file.set_permissions(m.permissions()))
        .and_then(|()| file.write_all(bytes))
        .and_then(|()| file.sync_all());
    drop(file);
    let done = done.and_then(|()| std::fs::rename(&temp, &target));
    if done.is_err() {
        let _ = std::fs::remove_file(&temp);
    }
    done
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn test_qzt() {
        let mut q = Qzt::new("test");
        q.add_cell(Cell::new("a"));
        q.add_cell(Cell::new("b"));
        q.add_edge("a", "b", 1.0);
        assert_eq!(q.cell_count(), 2);
        assert_eq!(q.edge_count(), 1);
    }
}
