# Sweepalome Rust engine (preview)

This folder holds the Rust rewrite of Sweepalome's scan engine. It is not released yet. The Node
version in `src/` is still the one you download and run.

`sweepalome-rs` writes the same `catalog.jsonl` as `sweepalome scan --details --hash-all`, row for
row, so `sweepalome merge` and the browser viewer read it unchanged. CI checks this on Linux,
macOS and Windows with `test/rust-parity.test.mjs`.

```sh
cargo build --release
./target/release/sweepalome-rs --root /volume1/photos:primary --machine nas --out ./nas-scan
```

It reuses walkdir for walking, sha2 for SHA-256 and rayon for parallel hashing. Like the Node
version it only reads files, skips snapshots, recycle bins and quarantine folders, and refuses an
output folder inside a scanned folder.

Rescans are fast: pass the last catalog with `--previous ./nas-scan/catalog.jsonl` and every file
whose path, size, modified time and identity are unchanged keeps its hash without being read again. Use the same `--machine` label as the last scan; rows
from another label are never reused, because rotated backup drives can look identical.
Like fclones' cache, this trusts the modified time; a file rewritten with the same size and a
forced-back timestamp would keep its old hash, so run a plain scan now and then.

Next: the server and API described in the roadmap.
