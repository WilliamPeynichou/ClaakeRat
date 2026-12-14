//! Validation of an uploaded fiche bundle (see docs/BUNDLE.md).
//! Only the `fiche.json` envelope is read; everything else is stored as is.

use serde_json::Value;
use std::io::{Cursor, Read};

pub const MAX_FILES: usize = 200;
const MAX_PATH_LEN: usize = 200;
const KINDS: [&str; 3] = ["component", "page", "dna"];

pub struct File {
    pub path: String,
    pub content_type: &'static str,
    pub bytes: Vec<u8>,
}

pub struct Bundle {
    pub kind: String,
    pub title: String,
    pub source_url: String,
    pub doc: Value,
    pub files: Vec<File>,
    pub size_bytes: i64,
}

pub fn content_type(path: &str) -> Option<&'static str> {
    Some(match path.rsplit_once('.')?.1 {
        "md" | "txt" => "text/plain; charset=utf-8",
        "json" => "application/json",
        "png" => "image/png",
        "webp" => "image/webp",
        "jpg" => "image/jpeg",
        "svg" => "image/svg+xml",
        _ => return None,
    })
}

pub fn is_text(content_type: &str) -> bool {
    content_type.starts_with("text/") || content_type == "application/json"
}

fn check_path(path: &str) -> Result<&'static str, String> {
    let chars_ok = path
        .bytes()
        .all(|b| matches!(b, b'a'..=b'z' | b'0'..=b'9' | b'.' | b'_' | b'-' | b'/'));
    let segments_ok = path.split('/').all(|s| !s.is_empty() && s != "." && s != "..");
    if path.len() > MAX_PATH_LEN || !chars_ok || !segments_ok {
        return Err(format!(
            "unsafe path {path:?}: use lowercase letters, digits, '.', '_', '-' and '/', no leading '/' and no '..'"
        ));
    }
    content_type(path).ok_or_else(|| format!("file type not allowed: {path} (md, txt, json, png, webp, jpg, svg)"))
}

pub fn parse(zip_bytes: &[u8], max_unzipped: u64) -> Result<Bundle, String> {
    let mut archive = zip::ZipArchive::new(Cursor::new(zip_bytes)).map_err(|e| format!("not a valid ZIP file: {e}"))?;
    if archive.len() > MAX_FILES {
        return Err(format!("too many files: {} (max {MAX_FILES})", archive.len()));
    }
    let mut files: Vec<File> = Vec::new();
    let mut total: u64 = 0;
    for i in 0..archive.len() {
        let entry = archive
            .by_index(i)
            .map_err(|e| format!("cannot read ZIP entry {i}: {e}"))?;
        if entry.is_dir() {
            continue;
        }
        let path = entry.name().to_string();
        let content_type = check_path(&path)?;
        if files.iter().any(|f| f.path == path) {
            return Err(format!("duplicate path: {path}"));
        }
        let mut bytes = Vec::new();
        entry
            .take(max_unzipped - total + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| format!("cannot read {path}: {e}"))?;
        total += bytes.len() as u64;
        if total > max_unzipped {
            return Err(format!(
                "bundle too large once unzipped (max {} MB)",
                max_unzipped >> 20
            ));
        }
        if is_text(content_type) && std::str::from_utf8(&bytes).is_err() {
            return Err(format!("{path} is not valid UTF-8"));
        }
        files.push(File {
            path,
            content_type,
            bytes,
        });
    }
    for required in ["fiche.json", "resume.md", "fiche.md"] {
        if !files.iter().any(|f| f.path == required) {
            return Err(format!("missing required file: {required}"));
        }
    }
    let raw = &files
        .iter()
        .find(|f| f.path == "fiche.json")
        .expect("checked above")
        .bytes;
    // Postgres jsonb cannot store a NUL character.
    if raw.windows(6).any(|w| w == b"\\u0000") {
        return Err("fiche.json must not contain \\u0000".into());
    }
    let doc: Value = serde_json::from_slice(raw).map_err(|e| format!("fiche.json is not valid JSON: {e}"))?;
    if doc["schemaVersion"] != 1 {
        return Err("fiche.json: schemaVersion must be 1".into());
    }
    let kind = doc["kind"]
        .as_str()
        .filter(|k| KINDS.contains(k))
        .ok_or("fiche.json: kind must be component, page or dna")?
        .to_string();
    let title = doc["title"]
        .as_str()
        .ok_or("fiche.json: title must be a string")?
        .to_string();
    let source_url = doc["source"]["url"]
        .as_str()
        .ok_or("fiche.json: source.url must be a string")?
        .to_string();
    Ok(Bundle {
        kind,
        title,
        source_url,
        doc,
        files,
        size_bytes: total as i64,
    })
}
