//! sweepalome-rs: the Rust scan engine. It writes the same catalog.jsonl as
//! `sweepalome scan --details --hash-all`, so `sweepalome merge` and the browser viewer read it
//! unchanged. It only reads files. Walking uses walkdir, hashing uses sha2 on rayon threads;
//! the code here is the glue that keeps the output identical to the Node version.

mod rules;

use clap::Parser;
use rayon::prelude::*;
use rules::{Rules, QUARANTINE_MARKER, ROLES};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use walkdir::WalkDir;

#[derive(Parser)]
#[command(name = "sweepalome-rs", version, about = "Scan folders into a Sweepalome catalog (read-only). Preview of the Rust engine.")]
struct Args {
    /// Folder to scan. Repeat for more. Give a role after the path with a colon: /data/photos:primary
    #[arg(long = "root", required = true)]
    roots: Vec<String>,
    /// New or empty folder outside every root, for catalog.jsonl and summary.json
    #[arg(long)]
    out: PathBuf,
    /// Label for this machine or drive in the catalog
    #[arg(long, default_value = "")]
    machine: String,
    /// JSON rules file, same format as the Node version
    #[arg(long)]
    rules: Option<PathBuf>,
    /// Starting rules: safe, photos, media, documents, assets (the rules file wins)
    #[arg(long)]
    preset: Option<String>,
    /// Head and tail size for the partial hash
    #[arg(long, default_value_t = 65536)]
    chunk: u64,
    /// Ignore smaller files when hashing (default 1)
    #[arg(long)]
    min_size: Option<u64>,
    /// An earlier catalog.jsonl of the same folders. Files whose path, size, time and identity are
    /// unchanged reuse its hashes instead of being read again.
    #[arg(long)]
    previous: Option<PathBuf>,
    /// Follow into other filesystems
    #[arg(long)]
    cross_fs: bool,
}

struct FileRec {
    path: String,
    size: u64,
    mtime_ms: i64,
    id: String,
    nlink: u64,
    role: String,
    junk: String,
    protected: bool,
    keep_copy: bool,
    real: PathBuf,
    hash: String,
    partial: String,
    changed: bool,
    unreadable: bool,
}

#[derive(Serialize)]
struct Row<'a> {
    p: &'a str,
    s: u64,
    m: i64,
    id: &'a str,
    n: u64,
    r: &'a str,
    mc: &'a str,
    h: &'a str,
    ph: &'a str,
    j: &'a str,
    pr: u8,
    kc: u8,
    #[serde(skip_serializing_if = "std::ops::Not::not", serialize_with = "one")]
    ch: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not", serialize_with = "one")]
    ur: bool,
}

fn one<S: serde::Serializer>(_: &bool, s: S) -> Result<S::Ok, S::Error> { s.serialize_u8(1) }

// Like Node's walk: forward slashes on Windows; on POSIX a backslash is a legal filename character.
fn norm(p: &Path) -> String {
    let s = p.to_string_lossy();
    if cfg!(windows) { s.replace('\\', "/") } else { s.into_owned() }
}

// ---------- identity: dev:ino like Node's fs.lstat, path: when the filesystem has no inodes ----------

#[cfg(unix)]
fn identity(md: &fs::Metadata, _p: &Path, path: &str) -> (String, u64, u64) {
    use std::os::unix::fs::MetadataExt;
    let id = if md.ino() != 0 { format!("{}:{}", md.dev(), md.ino()) } else { format!("path:{path}") };
    (id, md.nlink(), md.dev())
}

#[cfg(windows)]
fn identity(_md: &fs::Metadata, p: &Path, path: &str) -> (String, u64, u64) {
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT};
    let f = OpenOptions::new().access_mode(0).custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT).open(p);
    if let Ok(f) = f {
        let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
        if unsafe { GetFileInformationByHandle(f.as_raw_handle() as _, &mut info) } != 0 {
            let ino = ((info.nFileIndexHigh as u64) << 32) | info.nFileIndexLow as u64;
            let dev = info.dwVolumeSerialNumber as u64;
            let id = if ino != 0 { format!("{dev}:{ino}") } else { format!("path:{path}") };
            return (id, info.nNumberOfLinks as u64, dev);
        }
    }
    (format!("path:{path}"), 1, 0)
}

// Absolute and with . and .. folded away, like Node's path.resolve, so checks can't be dodged with ../
fn resolve(p: &Path) -> std::io::Result<PathBuf> {
    use std::path::Component;
    let abs = std::path::absolute(p)?;
    let mut out = PathBuf::new();
    for c in abs.components() {
        match c {
            Component::ParentDir => { out.pop(); }
            Component::CurDir => {}
            other => out.push(other.as_os_str()),
        }
    }
    Ok(out)
}

fn mtime_ms(md: &fs::Metadata) -> i64 {
    match md.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()) {
        Some(d) => d.as_millis() as i64,
        None => md.modified().ok().and_then(|t| std::time::UNIX_EPOCH.duration_since(t).ok()).map(|d| -(d.as_millis() as i64)).unwrap_or(0),
    }
}

// ---------- reading without changing anything ----------

fn open_read(p: &Path) -> std::io::Result<File> {
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::fs::OpenOptionsExt;
        // O_NOATIME keeps access times untouched where allowed; O_NOFOLLOW refuses a swapped-in symlink.
        let noatime = OpenOptions::new().read(true).custom_flags(0o1000000 | 0o400000).open(p);
        match noatime {
            Ok(f) => return Ok(f),
            Err(e) if e.raw_os_error() == Some(1) || e.raw_os_error() == Some(22) => {}
            Err(e) => return Err(e),
        }
        return OpenOptions::new().read(true).custom_flags(0o400000).open(p);
    }
    #[cfg(any(target_os = "macos", target_os = "ios", target_os = "freebsd", target_os = "netbsd", target_os = "openbsd", target_os = "dragonfly"))]
    {
        use std::os::unix::fs::OpenOptionsExt;
        return OpenOptions::new().read(true).custom_flags(0x0100).open(p);
    }
    #[allow(unreachable_code)]
    File::open(p)
}

fn read_fill(f: &mut File, buf: &mut [u8]) -> std::io::Result<usize> {
    let mut got = 0;
    while got < buf.len() {
        let n = f.read(&mut buf[got..])?;
        if n == 0 { break; }
        got += n;
    }
    Ok(got)
}

fn partial_hash(p: &Path, size: u64, chunk: u64) -> std::io::Result<String> {
    let mut f = open_read(p)?;
    let mut h = Sha256::new();
    let n = chunk.min(size) as usize;
    let mut buf = vec![0u8; n.max(1)];
    let got = read_fill(&mut f, &mut buf[..n])?;
    h.update(&buf[..got]);
    if size > chunk {
        let t = chunk.min(size - chunk);
        f.seek(SeekFrom::Start(size - t))?;
        let got = read_fill(&mut f, &mut buf[..t as usize])?;
        h.update(&buf[..got]);
    }
    h.update(format!("|{size}").as_bytes());
    Ok(hex::encode(h.finalize()))
}

fn full_hash(p: &Path) -> std::io::Result<String> {
    let mut f = open_read(p)?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 { break; }
        h.update(&buf[..n]);
    }
    Ok(hex::encode(h.finalize()))
}

// ---------- walking ----------

#[derive(Default, Serialize)]
struct Totals { files: u64, bytes: u64, dirs: u64, symlinks: u64, special: u64, skipped_dirs: u64, other_fs: u64, out_of_scope: u64, junk_dirs: u64 }

fn is_dev_of(md: &fs::Metadata, p: &Path) -> u64 { identity(md, p, "").2 }

fn walk(roots: &[(PathBuf, String)], rules: &Rules, cross_fs: bool, errors: &mut Vec<(String, String)>, t: &mut Totals) -> Vec<FileRec> {
    let mut out = Vec::new();
    for (root, role) in roots {
        let rmd = match fs::symlink_metadata(root) { Ok(m) => m, Err(e) => { errors.push((norm(root), e.kind().to_string())); continue; } };
        if !rmd.is_dir() { errors.push((norm(root), "NOTDIR".into())); continue; }
        if rules.is_skipped(&norm(root), true) { t.skipped_dirs += 1; continue; }
        let root_dev = is_dev_of(&rmd, root);
        let marked = |d: &Path| fs::symlink_metadata(d.join(QUARANTINE_MARKER)).is_ok();
        let it = WalkDir::new(root).follow_links(false).into_iter().filter_entry(|e| {
            // Node cannot open names that aren't valid text, so it leaves them out; do the same.
            if e.depth() > 0 && e.file_name().to_str().is_none() { return false; }
            if !e.file_type().is_dir() { return true; }
            if e.depth() > 0 {
                let p = norm(e.path());
                if rules.is_skipped(&p, true) { return false; }
                if !cross_fs { if let Ok(m) = e.metadata() { if is_dev_of(&m, e.path()) != root_dev { return false; } } }
                if rules.junk_dir(&p) { return false; }
            }
            // A Sweepalome quarantine folder holds files that are already on their way out. Checked last,
            // so skipped folders and other filesystems are never looked into.
            !marked(e.path())
        });
        for ent in it {
            let ent = match ent { Ok(e) => e, Err(e) => { errors.push((e.path().map(norm).unwrap_or_default(), "ERR".into())); continue; } };
            let ft = ent.file_type();
            if ft.is_dir() { t.dirs += 1; continue; }
            if ft.is_symlink() { t.symlinks += 1; continue; }
            if !ft.is_file() { t.special += 1; continue; }
            let p = norm(ent.path());
            if rules.is_skipped(&p, false) { continue; }
            let md = match fs::symlink_metadata(ent.path()) { Ok(m) => m, Err(e) => { errors.push((p, e.kind().to_string())); continue; } };
            let size = md.len();
            if !rules.in_scope(&p, size) { t.out_of_scope += 1; continue; }
            t.files += 1;
            t.bytes += size;
            let (id, nlink, _) = identity(&md, ent.path(), &p);
            out.push(FileRec {
                role: rules.role_of(&p, role).to_string(), junk: rules.junk_kind(&p), protected: rules.is_protected(&p), keep_copy: rules.keep_copy(&p),
                path: p, size, mtime_ms: mtime_ms(&md), id, nlink, real: ent.path().to_path_buf(),
                hash: String::new(), partial: String::new(), changed: false, unreadable: false,
            });
        }
    }
    out
}

// ---------- output folder, same rules as Node: new or empty, outside every root ----------

fn inside(child: &Path, parent: &Path) -> bool { child.starts_with(parent) }

fn prepare_out(out: &Path, roots: &[(PathBuf, String)]) -> Result<(), String> {
    let abs = resolve(out).map_err(|e| e.to_string())?;
    let mut probe = abs.clone();
    while !probe.exists() { if !probe.pop() { break; } }
    let real_parent = fs::canonicalize(&probe).unwrap_or(probe.clone());
    let target = real_parent.join(abs.strip_prefix(&probe).unwrap_or(Path::new("")));
    for (r, _) in roots {
        let rr = fs::canonicalize(r).unwrap_or(r.clone());
        if inside(&target, &rr) || inside(&abs, r) { return Err(format!("Output folder {} is inside a scanned folder ({}). Pick a folder outside every root.", norm(&abs), norm(r))); }
    }
    if abs.exists() {
        if !abs.is_dir() { return Err(format!("Output path {} is a file.", norm(&abs))); }
        if fs::read_dir(&abs).map_err(|e| e.to_string())?.next().is_some() { return Err(format!("Output folder {} is not empty. Use a new folder so nothing is overwritten.", norm(&abs))); }
    } else {
        fs::create_dir_all(&abs).map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn write_new(path: &Path, data: &[u8]) -> std::io::Result<()> {
    let mut o = OpenOptions::new();
    o.write(true).create_new(true);
    #[cfg(unix)]
    { use std::os::unix::fs::OpenOptionsExt; o.mode(0o600); }
    o.open(path)?.write_all(data)
}

fn run() -> Result<(), String> {
    let a = Args::parse();
    let mut raw = match &a.preset {
        Some(name) => rules::preset(name).ok_or(format!("Unknown preset {name}. Use one of: safe, photos, media, documents, assets"))?,
        None => serde_json::json!({}),
    };
    if let Some(file) = &a.rules {
        let text = fs::read_to_string(file).map_err(|e| format!("{}: {e}", file.display()))?;
        let user: serde_json::Value = serde_json::from_str(&text).map_err(|e| format!("{}: {e}", file.display()))?;
        if let (Some(base), Some(over)) = (raw.as_object_mut(), user.as_object()) { for (k, v) in over { base.insert(k.clone(), v.clone()); } }
    }
    if let Some(n) = a.min_size { if n < 1 { return Err("Invalid minSize (expected 1 or more)".into()); } raw["minSize"] = serde_json::json!(n); }
    let rules = rules::compile(&raw)?;
    if a.chunk < 1 || a.chunk > 16_777_216 { return Err("Invalid chunk (expected 1 to 16777216)".into()); }
    let mut roots = Vec::new();
    for spec in &a.roots {
        let (p, role) = match spec.rsplit_once(':') {
            Some((p, r)) if ROLES.contains(&r) => (p.to_string(), r.to_string()),
            _ => (spec.clone(), "unknown".to_string()),
        };
        roots.push((resolve(Path::new(&p)).map_err(|e| e.to_string())?, role));
    }
    // Same as Node: overlapping roots would list files twice.
    let reals: Vec<PathBuf> = roots.iter().map(|(r, _)| fs::canonicalize(r).unwrap_or(r.clone())).collect();
    for i in 0..reals.len() { for j in 0..i { if inside(&reals[i], &reals[j]) || inside(&reals[j], &reals[i]) { return Err("Overlapping roots".into()); } } }
    // Hashes from an earlier catalog, keyed by what would change if the file did.
    let mut cache: HashMap<(String, u64, i64, String), String> = HashMap::new();
    if let Some(prev) = &a.previous {
        use std::io::BufRead;
        let reader = std::io::BufReader::new(File::open(prev).map_err(|e| format!("{}: {e}", prev.display()))?);
        for line in reader.lines() {
            let line = line.map_err(|e| format!("{}: {e}", prev.display()))?;
            if line.is_empty() { continue; }
            let v: serde_json::Value = serde_json::from_str(&line).map_err(|e| format!("{}: {e}", prev.display()))?;
            if v.get("ch").is_some() || v.get("ur").is_some() { continue; }
            let (Some(p), Some(sz), Some(m), Some(id), Some(h)) = (v["p"].as_str(), v["s"].as_u64(), v["m"].as_i64(), v["id"].as_str(), v["h"].as_str()) else { continue };
            if h.len() != 64 || !h.bytes().all(|b| b.is_ascii_hexdigit()) { continue; }
            // Only the same machine or drive label: two rotated backup drives can share paths, times and inode numbers.
            if v["mc"].as_str().unwrap_or("") != a.machine { continue; }
            cache.insert((p.to_string(), sz, m, id.to_string()), h.to_string());
        }
    }
    prepare_out(&a.out, &roots)?;
    let started = std::time::Instant::now();
    let mut errors = Vec::new();
    let mut t = Totals::default();
    let mut files = walk(&roots, &rules, a.cross_fs, &mut errors, &mut t);
    eprintln!("walked {} files", files.len());

    // One read per physical copy: hardlinks share their data. Every file at or over minSize gets a full hash.
    let mut rep_of: HashMap<String, usize> = HashMap::new();
    for (i, f) in files.iter().enumerate() { if f.size >= rules.min_size { rep_of.entry(f.id.clone()).or_insert(i); } }
    let mut reps: Vec<usize> = rep_of.values().copied().collect();
    reps.sort_unstable();
    let chunk = a.chunk;
    let cache = &cache;
    let reused = std::sync::atomic::AtomicU64::new(0);
    let reused = &reused;
    let results: Vec<(usize, String, String, bool, bool)> = reps.par_iter().map(|&i| {
        let f = &files[i];
        let partial = if f.size > chunk * 2 { match partial_hash(&f.real, f.size, chunk) { Ok(h) => h, Err(_) => return (i, String::new(), String::new(), false, true) } } else { String::new() };
        // The partial hash is always read again (it is small and depends on --chunk); the full hash
        // comes from the earlier catalog when nothing about the file changed.
        if let Some(h) = cache.get(&(f.path.clone(), f.size, f.mtime_ms, f.id.clone())) {
            reused.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            let changed = match fs::symlink_metadata(&f.real) {
                Ok(m) => !m.is_file() || identity(&m, &f.real, &f.path).0 != f.id || m.len() != f.size || mtime_ms(&m) != f.mtime_ms,
                Err(_) => true,
            };
            return (i, partial, h.clone(), changed, false);
        }
        let hash = match full_hash(&f.real) { Ok(h) => h, Err(_) => return (i, partial, String::new(), false, true) };
        // The file must still be the one we listed: same identity, size and time.
        let changed = match fs::symlink_metadata(&f.real) {
            Ok(m) => !m.is_file() || identity(&m, &f.real, &f.path).0 != f.id || m.len() != f.size || mtime_ms(&m) != f.mtime_ms,
            Err(_) => true,
        };
        (i, partial, hash, changed, false)
    }).collect();
    let mut read_errors = 0;
    for (i, partial, hash, changed, unreadable) in results {
        if unreadable { read_errors += 1; errors.push((files[i].path.clone(), "READ".into())); }
        let f = &mut files[i];
        f.partial = partial; f.hash = hash; f.changed = changed; f.unreadable = unreadable;
    }
    let by_id: HashMap<String, (String, String, bool, bool)> = rep_of.iter().map(|(id, &i)| (id.clone(), (files[i].partial.clone(), files[i].hash.clone(), files[i].changed, files[i].unreadable))).collect();
    for f in files.iter_mut() {
        if let Some((p, h, c, u)) = by_id.get(&f.id) { f.partial = p.clone(); f.hash = h.clone(); f.changed = *c; f.unreadable = *u; }
    }

    let out = resolve(&a.out).map_err(|e| e.to_string())?;
    let mut cat = Vec::with_capacity(files.len() * 200);
    for f in &files {
        let row = Row { p: &f.path, s: f.size, m: f.mtime_ms, id: &f.id, n: f.nlink, r: &f.role, mc: &a.machine, h: &f.hash, ph: &f.partial, j: &f.junk,
            pr: f.protected as u8, kc: f.keep_copy as u8, ch: f.changed, ur: f.unreadable };
        serde_json::to_writer(&mut cat, &row).map_err(|e| e.to_string())?;
        cat.push(b'\n');
    }
    write_new(&out.join("catalog.jsonl"), &cat).map_err(|e| e.to_string())?;
    let summary = serde_json::json!({
        "tool": "sweepalome-rs-scan", "readOnly": true, "files": t.files, "bytes": t.bytes, "hashed": rep_of.len(),
        "errors": errors.len(), "readErrors": read_errors, "reusedHashes": reused.load(std::sync::atomic::Ordering::Relaxed), "seconds": started.elapsed().as_secs_f64(),
    });
    write_new(&out.join("summary.json"), (serde_json::to_string_pretty(&summary).unwrap() + "\n").as_bytes()).map_err(|e| e.to_string())?;
    if a.previous.is_some() { eprintln!("reused {} hashes from the earlier catalog", reused.load(std::sync::atomic::Ordering::Relaxed)); }
    eprintln!("hashed {} files in {:.1}s; catalog in {}", rep_of.len(), started.elapsed().as_secs_f64(), norm(&out));
    Ok(())
}

fn main() {
    if let Err(e) = run() { eprintln!("sweepalome-rs: {e}"); std::process::exit(1); }
}
