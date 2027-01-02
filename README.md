# Sweepalome

**Find duplicates across drives you never plug in together.** Scan one drive, unplug it, and scan the next. Compare the saved catalogs offline. Sweepalome never deletes, moves or links your files.

[Try the three-drive demo](https://thelunalome.github.io/sweepalome/) · [Download v1.0.0](https://github.com/TheLunalome/sweepalome/releases/tag/v1.0.0) · [Get the offline viewer](https://github.com/TheLunalome/sweepalome/releases/download/v1.0.0/Sweepalome.html)

![Sweepalome sample report showing three unplugged drives and renamed copies of a movie](docs/preview.png)

## Try it in a minute

Open [Sweepalome](https://thelunalome.github.io/sweepalome/) or the downloaded HTML file and choose **Try the three-drive demo**. Mark Vault as a backup. The estimate drops from 16 GiB to 8 GiB because you supplied the intent. No files change.

For small folders, choose **Scan a folder**. Give each drive a unique label. Save each snapshot outside the scanned folder before closing. **Add saved catalogs** brings it back later. Check **Backup drive** only for a dedicated backup. Browser scans count paths separately and cannot identify hardlinks. Limits are 2,000 files and 512 MiB per scan, 64 MiB per file.

For a quick comparison, choose **Try two files**. Make a copy of a small file, rename it and select both versions. Compare the fingerprints, then try changing one byte. The browser reads up to 64 MiB per file locally. Use the CLI for larger collections and hardlink detection.

**Open catalogs** reads one detailed `merge.json` or several `catalog.jsonl` files selected together, up to 32 MiB combined. Use a different machine label for every drive and a single snapshot per label. See [the offline example](docs/offline.md). The sample is fictional. File contents, names and fingerprints stay in your browser. Close the tab when finished and keep paths and fingerprints out of public screenshots.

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
7. **Web dashboard** with one view of every catalog.

Nothing on this list ships until it's in a release. Cleanup will always stay something you do yourself, after review.

## Install

Download the file for your system from [Releases](https://github.com/TheLunalome/sweepalome/releases), unpack it and run `sweepalome`. Intel Macs can run from source for now. The builds aren't code-signed yet, so Windows SmartScreen and macOS Gatekeeper may warn the first time.

Or run from source with Node.js 22 or newer. No packages to install:

```sh
git clone https://github.com/TheLunalome/sweepalome
cd sweepalome
node src/cli.mjs --help
```

## First scan

Point it at a folder you control and pick a new output folder outside it.

```sh
sweepalome scan --root ./photos --out ../first-scan
```

Open `first-scan/summary.json` for file and byte counts, read errors, duplicate groups and bytes worth reviewing. This default report holds numbers only. Add `--details` for **private** reports with paths, device labels and hashes. See [data handling](SECURITY.md).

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

The merge writes private `merge.md` and `merge.json`. Use one recent catalog per machine or drive. Two names for one physical disk inflate the totals. Ordinary scans skip hashing files with a unique size, so those can't match across catalogs without `--hash-all`.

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
| GUI | Planned | Yes | Yes | No |

Use czkawka or dupeGuru when everything is on one machine and you want a GUI today. Use Sweepalome when your storage is spread out.

## Contributing

Bug reports, ideas and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md). Never attach a real catalog or detailed report to a public issue; they contain your file names.

MIT license.
