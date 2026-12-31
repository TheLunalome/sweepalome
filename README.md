# Sweepalome

Find identical files across directories or computers without deleting, moving or linking them. Scan locally, then compare catalogs offline. Requires Node.js 22 or newer. No package installation or network service is needed.

## First scan

From this folder, run the following against a directory you control. Use a new output directory outside the scan.

```sh
node src/scan.mjs --root ./test --out ../sample-summary
```

Open `summary.json` for file and byte counts, read errors, changes during hashing, duplicate groups and estimated bytes to review. This default output contains numbers only. Use `--details` to also create **private** reports with absolute paths, device labels and fingerprints. See [data handling](SECURITY.md).

## Compare two machines

On each machine, choose a unique alias and use `--details --hash-all`. Copy only the catalogs to a trusted computer for the last command. Here the two scans use local sample directories.

```sh
node src/scan.mjs --root ./library --role primary --out ./left --machine left --details --hash-all
node src/scan.mjs --root ./archive --role backup --out ./right --machine right --details --hash-all
node src/merge.mjs --out ./comparison left/catalog.jsonl right/catalog.jsonl
```

The merge writes private `merge.md` and `merge.json`. Use one recent catalog per machine. Separate aliases for one physical disk inflate totals. Ordinary scans skip hashing unique sizes, so those files cannot match across machines without `--hash-all`.

### Compare totals without saving paths

To check how many duplicate groups span machines before making a detailed report, run this command in place of the last command above.

```sh
node src/merge.mjs --summary-only --out ./totals left/catalog.jsonl right/catalog.jsonl
```

This writes only `summary.json`. It contains counts of machines, files, unhashed files above the size threshold, duplicate groups and groups spanning machines, plus estimated reclaimable bytes. If `unhashed` is positive, the comparison may have missed matches. Check scan errors and use `--hash-all` on both machines. Keep the input catalogs private.

## How to interpret results

- The scanner groups files by size, compares the beginning and end of large candidates, then requires equal full SHA-256 hashes. Empty files are skipped by default. Hardlinks to a single inode count as one copy.
- Pass `--rules rules.example.json` to use [example rules](rules.example.json). Globs match absolute paths case-insensitively. Use forward slashes and `**/` for any number of directories. `skip` excludes entries, `protect` and `keepCopies` preserve copies in the recommendations, and `prefer` helps select a keeper.
- A backup role or a protected path can still be scanned and hashed. Never use protection rules to hide sensitive content. Select only folders you want read.
- The default traversal skips symlinks, special files, common snapshot and trash folders and other filesystems. Some rebuildable folders are counted separately. On Linux, `--probe-reflinks` optionally invokes filefrag. Shared blocks, sparse files, compression and external links can change actual disk savings.
- All recommendations require review. Verify independent backups and file metadata before taking any action. The scanner never acts on a recommendation.

Run `node src/scan.mjs --help` for tuning. A scan exits 0 on success, 1 on a fatal error, 2 on missing arguments or 3 when files changed during hashing or read errors were recorded. Use a fresh output folder for each run.

## Development

Run `node --test` from this directory. The suite uses synthetic files, hardlinks and directory links. Contributions should include a regression test and preserve read-only scanning. Local source distributions work without npm publishing.

MIT license.
