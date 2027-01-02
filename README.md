# Sweepalome

**Find every copy of every file across your homelab, even on drives that are unplugged.** Scan each server, PC, NAS share or USB drive once. Compare the saved catalogs whenever you like. Scans only read. Nothing moves unless you confirm it three times, and even then it goes to a quarantine folder you can undo.

[![Tests](https://github.com/TheLunalome/sweepalome/actions/workflows/test.yml/badge.svg)](https://github.com/TheLunalome/sweepalome/actions/workflows/test.yml)
[![Release](https://img.shields.io/github/v/release/TheLunalome/sweepalome)](https://github.com/TheLunalome/sweepalome/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

**[Try the live demo](https://thelunalome.github.io/sweepalome/)** (runs in your browser, nothing uploads) · **[Download](https://github.com/TheLunalome/sweepalome/releases/latest)** · [Roadmap](ROADMAP.md)

![Two drives scanned separately, then compared after one was unplugged](docs/demo.gif)

## Quick start

1. **Download** the file for your system from [the latest release](https://github.com/TheLunalome/sweepalome/releases/latest) and unpack it. There's nothing to install. Run the commands below from the unpacked folder as `./sweepalome` (`.\sweepalome.exe` on Windows), or put it on your PATH.
2. **Scan each drive** with its own name, while it's plugged in:

```sh
sweepalome scan --root /mnt/nas/photos --machine nas --hash-all --details --out ./nas
```

```sh
sweepalome scan --root /media/usb-blue --machine usb-blue --role backup --hash-all --details --out ./usb-blue
```

3. **Unplug the drive and compare** the catalogs later:

```sh
sweepalome merge --out ./comparison nas/catalog.jsonl usb-blue/catalog.jsonl
```

Open `comparison/merge.md`, or open the catalogs in the [browser viewer](https://thelunalome.github.io/sweepalome/) with **Open catalogs**.

### First run on macOS or Windows

The downloads aren't code-signed yet.

- **macOS:** if Gatekeeper blocks it, clear the download flag once:

```sh
xattr -d com.apple.quarantine ./sweepalome
```

- **Windows:** if SmartScreen warns, choose **More info**, then **Run anyway**. Check the zip against `SHA256SUMS.txt` from the release first:

```powershell
Get-FileHash .\sweepalome-1.0.0-windows-x64.zip -Algorithm SHA256
```

## Safe by design

- **Read-only scans.** `scan`, `merge` and `import` open files for reading only. Every result is advice for you to review.
- **Cleanup only when you confirm it.** `sweepalome clean` is a dry run until you add `--apply`, then you type the file count, type MOVE and confirm once more. Files go to a quarantine folder, with 15 seconds to undo on the spot and a `restore` command any time after.
- **Never the last copy, never a backup.** Cleanup only touches copies marked `toss`. It checks size and SHA-256 again right before each move, and skips the file if the kept copy is gone or changed. Backup and protected copies are never touched.
- **Permanent removal is separate.** `sweepalome purge` only removes quarantine batches older than 30 days, after its own typed confirmations.
- **Private by default.** A plain scan writes numbers only. Paths, drive labels and hashes appear only with `--details`, in new private files (mode 0600 on Linux and macOS).
- **Nothing leaves your machine.** No telemetry, no uploads, no account. The browser viewer works offline from one HTML file.
- **Backups stay backups.** Mark a drive with `--role backup` and its copies are counted as intended, not as waste.
- **Checked releases.** Every release ships SHA-256 checksums and GitHub build provenance, and every push runs a secret scan.

## Clean up duplicates (optional)

Start with a dry run. It lists exactly what would move and changes nothing:

```sh
sweepalome clean --report ./scan/report.json
```

When the list looks right, apply it. You'll type the file count, then MOVE, then confirm:

```sh
sweepalome clean --report ./scan/report.json --apply --quarantine ./quarantine
```

Press **U** within 15 seconds to undo. Later, put a batch back with:

```sh
sweepalome restore --quarantine ./quarantine
```

After 30 days, empty old batches for good, after another set of confirmations:

```sh
sweepalome purge --quarantine ./quarantine
```

Want every path to keep working? Replace each duplicate with a link to the kept copy instead:

```sh
sweepalome clean --report ./scan/report.json --apply --quarantine ./quarantine --action hardlink
```

Backup copies are off-limits by default. If a backup drive holds extra copies you want gone, add `--touch-backups`. Cleanup then also takes backup copies, but always leaves at least 2 copies of every file (raise it with `--min-copies 3`), and asks you to type BACKUPS too.

`--action reflink` does the same with copy-on-write clones on Btrfs, XFS, APFS, and ZFS 2.2+ with block cloning turned on (not on Windows). Either way the original still goes to quarantine first, so restore works, and the space comes back when you purge. Hardlinks need the duplicate and the kept copy on the same drive, and an edit through either path changes both; reflinks stay independent.

The report comes from `sweepalome scan --details`. Cleanup works on one machine's scan, so a copy on another drive is never moved from a merge. Put the quarantine folder on the same drive as the files to make moves instant.

## Browser version

Open the [live page](https://thelunalome.github.io/sweepalome/) or the `Sweepalome.html` file from a release and choose **Try the three-drive demo**. Mark Vault as a backup and the estimate drops from 16 GiB to 8 GiB, because you told it which copy is intentional.

**Scan a folder** works for small folders (up to 2,000 files and 512 MiB per scan). **Try two files** checks whether two files are identical. **Open catalogs** reads CLI catalogs or a `merge.json`, up to 32 MiB. Everything stays in your browser. Use the CLI for whole drives and hardlink detection. More in [the offline example](docs/offline.md).

## Why

Duplicate finders like czkawka, dupeGuru and fclones are great when every disk is plugged in at once. A homelab isn't like that. Files are spread over a NAS, a Proxmox host, two laptops and a box of USB drives, and some of them are offline most of the time. Sweepalome gives each place a small catalog, and you compare the catalogs whenever you like.

## What works in 1.0.0

| Feature | Status |
|---|---|
| Local browser folder scans, snapshot downloads and backup labels | Ships |
| Read-only CLI scan of any folders, drives or mounted shares on Windows, macOS and Linux | Ships |
| Per-machine or per-drive catalogs with full SHA-256 hashes | Ships |
| Compare catalogs offline, across machines and unplugged drives | Ships |
| Number-only reports by default, private detailed reports only when you ask | Ships |
| Roles (primary, media, backup, downloads, scratch) and keep rules | Ships |
| CLI hardlink detection, skips snapshot and trash folders, optional reflink check on Linux | Ships |
| Import hashdeep checksum files you already keep, so old drives join the comparison without a rescan | Ships (v0.3) |
| One download each for Windows, Apple Silicon Macs and Linux (x64 and arm64), no install needed | Ships |

## What's planned

Shaped by what people ask for on r/homelab, r/DataHoarder, r/selfhosted and the Unraid forums. Built on existing open-source tools wherever one already does the job. [Tell us what you want](../../issues/new/choose).

1. **Docker image** for Unraid, TrueNAS, Synology and Proxmox hosts.
2. **Find storage across your network:** list the shares, pools and mounted drives on each host (ZFS, Btrfs, mergerfs, Unraid arrays, SMB and NFS) so nothing gets missed.
3. **Offline storage check-in:** when a drive or machine comes back online, scan it and update its catalog automatically.
4. **Only-copy report:** files that exist in just one place, so you know what has no backup.
5. **Similar photos and videos** using czkawka's engines, not a homemade one.
6. **More checksum formats** such as `sha256sum` with sizes and rhash. fclones and czkawka results can't be imported as catalogs, because both skip hashing files whose size is unique on that machine, so those files could never match another drive.
7. **Dashboard** that keeps every catalog in one place over time (the browser viewer already opens several at once).

Nothing on this list ships until it's in a release. Cleanup will always stay something you do yourself, after review.

## Docker (Unraid, TrueNAS, Synology, Proxmox)

From the next release, an image for amd64 and arm64 is published at `ghcr.io/thelunalome/sweepalome`. Make an `out` folder first, then mount your data read-only:

```sh
mkdir -p out
```

```sh
docker run --rm --user "$(id -u):$(id -g)" -v /mnt/user:/data:ro -v "$PWD/out:/out" ghcr.io/thelunalome/sweepalome scan --root /data --machine unraid --hash-all --details --out /out/scan
```

## Run from source

Intel Macs and anyone who prefers source can run it with Node.js 22 or newer. No packages to install:

```sh
git clone https://github.com/TheLunalome/sweepalome
```

```sh
cd sweepalome && node src/cli.mjs --help
```

## First scan

Point it at a folder you control and pick a new output folder outside it.

```sh
sweepalome scan --root ./photos --out ../first-scan
```

Open `first-scan/summary.json` for file and byte counts, read errors, duplicate groups and bytes worth reviewing. This default report holds numbers only. Add `--details` for **private** reports with paths, device labels and hashes. See [data handling](SECURITY.md).

## Choose what gets scanned

Start from a preset, then narrow it:

```sh
sweepalome scan --root /volume1/photos --preset photos --out ./scan --details
```

Presets: `safe` (everything, the default), `photos`, `media` (video and audio over 1 MB), `documents`, `assets` (design and 3D files plus media). You can also pass `--include` or `--exclude` with kinds (`photos`, `video`, `audio`, `documents`, `archives`, `assets`, `code`) or extensions like `.psd`, and `--max-size` in bytes. A `--rules` file can hold the same keys (`include`, `exclude`, `maxSize`) next to keep rules, and it wins over the preset. See [rules.example.json](rules.example.json).

## Compare machines and offline drives

Scan each machine or drive with its own name, `--details` and `--hash-all`. Each scan writes a `catalog.jsonl`. Copy the catalogs to one trusted computer and merge them. The drives don't need to be connected for the merge.

```sh
sweepalome scan --root /mnt/nas/photos --role primary --machine nas --details --hash-all --out ./nas
```

```sh
sweepalome scan --root E:\ --role backup --machine usb-blue --details --hash-all --out .\usb-blue
```

```sh
sweepalome merge --out ./comparison nas/catalog.jsonl usb-blue/catalog.jsonl
```

The merge writes private `merge.md` and `merge.json`. It also lists **files with only one copy**: content that exists on a single machine or drive, with the biggest first. Those are the files you lose if that drive dies. Use one recent catalog per machine or drive. Two names for one physical disk inflate the totals. Ordinary scans skip hashing files with a unique size, so those can't match across catalogs without `--hash-all`.

### Compare totals without saving paths

To see how many duplicate groups span machines before you make a detailed report, add `--summary-only` to the merge:

```sh
sweepalome merge --summary-only --out ./totals nas/catalog.jsonl usb-blue/catalog.jsonl
```

This writes only `summary.json`: counts of machines, files, unhashed files above the size threshold, duplicate groups and groups spanning machines, plus estimated reclaimable bytes. If `unhashed` is above zero, the comparison may have missed matches. Check scan errors and use `--hash-all` on every scan.

## Already hashed your drives?

If you keep [hashdeep](https://github.com/jessek/hashdeep) checksum files, import them instead of rescanning. The file needs size and sha256 columns, which `hashdeep -c sha256 -r` writes.

```sh
sweepalome import --from hashdeep --machine usb-blue --role backup --out ./usb-blue checksums.txt
```

The import writes a private `catalog.jsonl` you can pass to `sweepalome merge` with any other catalog. Scan the other machines with `--hash-all`, or their files can't match. hashdeep files don't record hardlinks or skip snapshot folders, so leave `.zfs` and similar folders out when you run hashdeep.

## How it decides

- Files are grouped by size, large candidates are compared by their first and last bytes, then every match needs equal full SHA-256 hashes. Empty files are skipped by default. Hardlinks to one inode count as one copy.
- `--rules rules.example.json` loads [example rules](rules.example.json). Globs match absolute paths, ignore case, use forward slashes and `**/` for any depth. `skip` leaves entries out, `protect` and `keepCopies` keep copies in the advice, and `prefer` helps pick the copy to keep.
- Backup roles and protected paths are still read and hashed. Don't use rules to hide sensitive content; only point Sweepalome at folders you want read.
- Symlinks, special files, snapshot and trash folders and other filesystems are skipped by default. Rebuildable folders are counted separately. On Linux, `--probe-reflinks` asks `filefrag` whether copies already share blocks. Shared blocks, sparse files and compression can change real savings.
- Every result is advice to review. Check your backups and file details before you act. Sweepalome never acts on its own advice.

Run `sweepalome scan --help` for tuning. A scan exits 0 on success, 1 on a fatal error, 2 on missing arguments, or 3 when files changed while hashing or read errors were recorded. Use a new output folder for each run.

## How it compares

| | Sweepalome | czkawka | dupeGuru | fclones |
|---|---|---|---|---|
| Compare drives that are offline | Yes, via saved catalogs | No | No | No |
| Merge saved catalogs from many machines | Yes | No | No | No |
| Similar images | Planned (via czkawka) | Yes | Yes | No |
| Deletes or links files | Never | Yes, on request | Yes, on request | Yes, on request |
| GUI | Browser viewer | Yes | Yes | No |

Use czkawka or dupeGuru when everything is on one machine and you want a GUI today. Use Sweepalome when your storage is spread out.

## Contributing

Bug reports, ideas and pull requests are welcome. Good first issues are labelled `good first issue`. See the [roadmap](ROADMAP.md) for what's next. See [CONTRIBUTING.md](CONTRIBUTING.md). Never attach a real catalog or detailed report to a public issue; they contain your file names.

MIT license.
