//! Rules, globs and defaults, matching src/lib.mjs so both engines list the same files.

use regex::{Regex, RegexBuilder};
use serde_json::Value;
use std::collections::HashSet;

pub const ROLES: [&str; 6] = ["primary", "media", "unknown", "scratch", "downloads", "backup"];
pub const QUARANTINE_MARKER: &str = ".sweepalome-quarantine";

const DEFAULT_SKIP: &[&str] = &[
    "**/.zfs/**", "**/#snapshot/**", "**/@eaDir/**", "**/#recycle/**", "**/.chunks/**",
    "**/.git/objects/**", "**/$RECYCLE.BIN/**", "**/System Volume Information/**",
    "/proc/**", "/sys/**", "/dev/**", "/run/**",
];

const DEFAULT_JUNK: &[(&str, &str)] = &[
    ("**/Thumbs.db", "os-litter"), ("**/.DS_Store", "os-litter"), ("**/._*", "os-litter"),
    ("**/desktop.ini", "os-litter"), ("**/*.tmp", "temp"), ("**/~$*", "temp"),
    ("**/*.crdownload", "partial-download"), ("**/*.part", "partial-download"),
    ("**/*.!qB", "partial-download"), ("**/*.dmp", "crash-dump"),
    ("**/*.log.[0-9]", "old-log"), ("**/*.log.*.gz", "old-log"),
];

const DEFAULT_JUNK_DIRS: &[(&str, &str)] = &[
    ("**/node_modules", "rebuildable"), ("**/__pycache__", "rebuildable"), ("**/.pytest_cache", "rebuildable"),
];

const SUSPICIOUS_EXT: &[&str] = &["exe", "scr", "lnk", "bat", "cmd", "msi", "com", "pif", "vbs", "ps1"];
const SUSPICIOUS_UNDER: &[&str] = &["**/torrents/**", "**/downloads/**", "**/media/**", "**/tv/**", "**/movies/**", "**/anime/**"];

pub fn file_kind(name: &str) -> Option<&'static [&'static str]> {
    Some(match name {
        "photos" => &["jpg", "jpeg", "png", "heic", "heif", "gif", "webp", "tif", "tiff", "bmp", "raw", "dng", "cr2", "cr3", "nef", "arw", "orf", "rw2", "raf"],
        "video" => &["mp4", "mkv", "mov", "avi", "m4v", "wmv", "webm", "mts", "m2ts", "ts", "mpg", "mpeg", "3gp"],
        "audio" => &["mp3", "flac", "m4a", "aac", "wav", "ogg", "opus", "wma", "aiff", "alac"],
        "documents" => &["pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods", "odp", "txt", "md", "rtf", "epub"],
        "archives" => &["zip", "7z", "rar", "tar", "gz", "tgz", "xz", "bz2", "zst", "iso", "dmg"],
        "assets" => &["psd", "psb", "ai", "eps", "svg", "blend", "fbx", "obj", "glb", "gltf", "unitypackage", "uasset", "ttf", "otf", "woff", "woff2", "aep", "prproj", "drp", "kra", "xcf", "sketch", "fig"],
        "code" => &["js", "mjs", "ts", "py", "rs", "go", "java", "c", "cpp", "h", "cs", "rb", "php", "sh", "ps1"],
        _ => return None,
    })
}

pub fn preset(name: &str) -> Option<Value> {
    Some(match name {
        "safe" => serde_json::json!({}),
        "photos" => serde_json::json!({ "include": ["photos"] }),
        "media" => serde_json::json!({ "include": ["video", "audio"], "minSize": 1048576 }),
        "documents" => serde_json::json!({ "include": ["documents"] }),
        "assets" => serde_json::json!({ "include": ["assets", "photos", "video", "audio"] }),
        _ => return None,
    })
}

/// Same translation as globToRegex in lib.mjs: * inside one folder, ** across folders, ? one
/// character, [..] a class, case ignored.
pub fn glob_to_regex(glob: &str) -> Regex {
    let g: Vec<char> = glob.replace('\\', "/").chars().collect();
    let mut src = String::from("^");
    let mut i = 0;
    while i < g.len() {
        let c = g[i];
        if c == '*' {
            if g.get(i + 1) == Some(&'*') {
                i += 1;
                if g.get(i + 1) == Some(&'/') { i += 1; src.push_str("(?:.*/)?"); } else { src.push_str(".*"); }
            } else {
                src.push_str("[^/]*");
            }
        } else if c == '?' {
            src.push_str("[^/]");
        } else if c == '[' {
            match g[i..].iter().position(|&x| x == ']') {
                Some(off) if off > 0 => {
                    let inner: String = g[i + 1..i + off].iter().collect();
                    // Rust classes treat &&, -- and ~~ as set operations; JS reads them as plain characters.
                    let inner = inner.replace('\\', "\\\\").replace("&&", "&\\&").replace("~~", "~\\~").replace("[", "\\[");
                    src.push('[');
                    src.push_str(&inner);
                    src.push(']');
                    i += off;
                }
                _ => src.push_str("\\["),
            }
        } else {
            let s = c.to_string();
            src.push_str(&regex::escape(&s));
        }
        i += 1;
    }
    src.push('$');
    // A class JS accepts but Rust can't compile (like [] or [^]) falls back to matching the text literally.
    RegexBuilder::new(&src).case_insensitive(true).build()
        .unwrap_or_else(|_| RegexBuilder::new(&format!("^{}$", regex::escape(&glob.replace('\\', "/")))).case_insensitive(true).build().unwrap())
}

pub struct Entry { pub rx: Regex, pub value: String }

pub struct Rules {
    pub skip: Vec<Regex>,
    pub protect: Vec<Regex>,
    pub keep_copies: Vec<Regex>,
    pub roles: Vec<Entry>,
    pub junk: Vec<Entry>,
    pub junk_dirs: Vec<Entry>,
    pub suspicious_ext: HashSet<String>,
    pub suspicious_under: Vec<Regex>,
    pub min_size: u64,
    pub max_size: u64,
    pub include: Option<HashSet<String>>,
    pub exclude: Option<HashSet<String>>,
}

fn strings(v: &Value, key: &str) -> Result<Vec<String>, String> {
    match v.get(key) {
        None | Some(Value::Null) => Ok(vec![]),
        Some(Value::Array(a)) => a.iter().map(|x| match x {
            Value::String(s) => Ok(s.clone()),
            Value::Object(o) => o.get("pattern").and_then(|p| p.as_str()).map(String::from).ok_or(format!("{key} entries need a pattern")),
            _ => Err(format!("{key} must be a list")),
        }).collect(),
        _ => Err(format!("{key} must be a list")),
    }
}

fn entries(v: &Value, key: &str, field: &str, default_value: &str) -> Result<Vec<Entry>, String> {
    match v.get(key) {
        None | Some(Value::Null) => Ok(vec![]),
        Some(Value::Array(a)) => a.iter().map(|x| {
            let pattern = x.as_str().or_else(|| x.get("pattern").and_then(|p| p.as_str())).ok_or(format!("{key} entries need a pattern"))?;
            let value = x.get(field).and_then(|p| p.as_str()).unwrap_or(default_value).to_string();
            if key == "roles" && x.get(field).and_then(|p| p.as_str()).is_none() { return Err("Unknown role \"undefined\"".to_string()); }
            Ok(Entry { rx: glob_to_regex(pattern), value })
        }).collect(),
        _ => Err(format!("{key} must be a list")),
    }
}

fn ext_set(v: &Value, key: &str) -> Result<Option<HashSet<String>>, String> {
    let list = strings(v, key)?;
    if v.get(key).is_none() || list.is_empty() { return Ok(None); }
    let ext_rx = Regex::new(r"^\.?[a-z0-9]+$").unwrap();
    let mut out = HashSet::new();
    for x in list {
        let low = x.to_lowercase();
        if let Some(k) = file_kind(&low) { out.extend(k.iter().map(|e| e.to_string())); }
        else if ext_rx.is_match(&low) { out.insert(low.trim_start_matches('.').to_string()); }
        else { return Err(format!("Unknown kind or extension \"{x}\" in {key}")); }
    }
    Ok(Some(out))
}

fn num(v: &Value, key: &str) -> Option<u64> { v.get(key).and_then(|x| x.as_f64()).filter(|x| x.is_finite() && *x >= 0.0).map(|x| x as u64) }

pub fn compile(raw: &Value) -> Result<Rules, String> {
    let defaults = !raw.get("noDefaults").and_then(|x| x.as_bool()).unwrap_or(false);
    let mut skip: Vec<String> = if defaults { DEFAULT_SKIP.iter().map(|s| s.to_string()).collect() } else { vec![] };
    skip.extend(strings(raw, "skip")?);
    let roles = entries(raw, "roles", "role", "unknown")?;
    for r in &roles { if !ROLES.contains(&r.value.as_str()) { return Err(format!("Unknown role \"{}\"", r.value)); } }
    let mut junk: Vec<Entry> = if defaults { DEFAULT_JUNK.iter().map(|(p, k)| Entry { rx: glob_to_regex(p), value: k.to_string() }).collect() } else { vec![] };
    junk.extend(entries(raw, "junk", "kind", "junk")?);
    let mut junk_dirs: Vec<Entry> = if defaults { DEFAULT_JUNK_DIRS.iter().map(|(p, k)| Entry { rx: glob_to_regex(p), value: k.to_string() }).collect() } else { vec![] };
    junk_dirs.extend(entries(raw, "junkDirs", "kind", "rebuildable")?);
    let sus = raw.get("suspicious").cloned().unwrap_or(Value::Null);
    let sus_ext: Vec<String> = if sus.get("extensions").is_some() { strings(&sus, "extensions")? } else { SUSPICIOUS_EXT.iter().map(|s| s.to_string()).collect() };
    let sus_under: Vec<String> = if sus.get("under").is_some() { strings(&sus, "under")? } else { SUSPICIOUS_UNDER.iter().map(|s| s.to_string()).collect() };
    Ok(Rules {
        skip: skip.iter().map(|g| glob_to_regex(g)).collect(),
        protect: strings(raw, "protect")?.iter().map(|g| glob_to_regex(g)).collect(),
        keep_copies: strings(raw, "keepCopies")?.iter().map(|g| glob_to_regex(g)).collect(),
        roles,
        junk,
        junk_dirs,
        suspicious_ext: sus_ext.iter().map(|e| e.to_lowercase().trim_start_matches('.').to_string()).collect(),
        suspicious_under: sus_under.iter().map(|g| glob_to_regex(g)).collect(),
        min_size: num(raw, "minSize").unwrap_or(1),
        max_size: num(raw, "maxSize").unwrap_or(u64::MAX),
        include: ext_set(raw, "include")?,
        exclude: ext_set(raw, "exclude")?,
    })
}

fn any(list: &[Regex], p: &str) -> bool { list.iter().any(|r| r.is_match(p)) }

fn ext_of(p: &str) -> String {
    let base = &p[p.rfind('/').map(|i| i + 1).unwrap_or(0)..];
    match base.rfind('.') { Some(d) if d > 0 => base[d + 1..].to_lowercase(), _ => String::new() }
}

impl Rules {
    pub fn is_skipped(&self, p: &str, is_dir: bool) -> bool { any(&self.skip, p) || (is_dir && any(&self.skip, &format!("{p}/"))) }
    pub fn is_protected(&self, p: &str) -> bool { any(&self.protect, p) }
    pub fn keep_copy(&self, p: &str) -> bool { any(&self.keep_copies, p) }
    pub fn role_of<'a>(&'a self, p: &str, root_role: &'a str) -> &'a str {
        self.roles.iter().find(|e| e.rx.is_match(p)).map(|e| e.value.as_str()).unwrap_or(root_role)
    }
    pub fn junk_dir(&self, p: &str) -> bool { self.junk_dirs.iter().any(|e| e.rx.is_match(p)) }
    pub fn junk_kind(&self, p: &str) -> String {
        let ext = ext_of(p);
        if !ext.is_empty() && self.suspicious_ext.contains(&ext) && any(&self.suspicious_under, p) { return "suspicious-executable".into(); }
        self.junk.iter().find(|e| e.rx.is_match(p)).map(|e| e.value.clone()).unwrap_or_default()
    }
    pub fn in_scope(&self, p: &str, size: u64) -> bool {
        if size > self.max_size { return false; }
        if self.include.is_none() && self.exclude.is_none() { return true; }
        let ext = ext_of(p);
        if let Some(ex) = &self.exclude { if ex.contains(&ext) { return false; } }
        self.include.as_ref().map_or(true, |inc| inc.contains(&ext))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn globs_match_like_node() {
        assert!(glob_to_regex("**/.zfs/**").is_match("/tank/.zfs/snap/a"));
        assert!(glob_to_regex("**/Thumbs.db").is_match("/a/b/thumbs.DB"));
        assert!(glob_to_regex("**/*.log.[0-9]").is_match("/var/x.log.3"));
        assert!(!glob_to_regex("/a/*").is_match("/a/b/c"));
        assert!(glob_to_regex("/a/**").is_match("/a/b/c"));
        assert!(glob_to_regex("**/~$*").is_match("/d/~$doc.docx"));
    }
    #[test]
    fn scope_and_junk() {
        let r = compile(&serde_json::json!({ "include": ["photos", ".psd"], "exclude": ["png"] })).unwrap();
        assert!(r.in_scope("/a/IMG.JPG", 1));
        assert!(r.in_scope("/a/art.psd", 1));
        assert!(!r.in_scope("/a/x.png", 1));
        assert!(!r.in_scope("/a/movie.mkv", 1));
        let d = compile(&serde_json::json!({})).unwrap();
        assert_eq!(d.junk_kind("/x/downloads/setup.exe"), "suspicious-executable");
        assert_eq!(d.junk_kind("/x/.DS_Store"), "os-litter");
        assert!(compile(&serde_json::json!({ "include": ["nope!"] })).is_err());
    }
}
