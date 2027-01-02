# Roadmap

Sweepalome's promise stays the same at every step: it only reads, and you decide what to do with the results.

What comes next is shaped by what homelab and data-hoarding users ask for. [Open an idea](https://github.com/TheLunalome/sweepalome/issues/new?template=idea.yml) or add a thumbs-up to an existing one; the most-wanted items move up.

## Shipped

- Read-only CLI scans on Windows, macOS and Linux, with single-file downloads
- Saved catalogs with full SHA-256 hashes, merged offline across machines and unplugged drives
- Roles (primary, media, backup, downloads, scratch) and keep rules
- hashdeep import, so drives you already hashed join without a rescan
- Browser viewer: demo, small folder scans, two-file check and catalog comparison, all local

## Next

1. **Docker image** for Unraid, TrueNAS, Synology and Proxmox hosts, with drives mounted read-only.
2. **Only-copy report:** files that exist in one place only, so you can see what has no backup.
3. **Package managers:** Homebrew and Scoop.
4. **Signed downloads** for Windows and macOS.

## Later

- Find storage across the network: shares, pools and mounted drives on each host (ZFS, Btrfs, mergerfs, Unraid arrays, SMB, NFS)
- Offline check-in: scan a drive automatically when it comes back online
- Similar photos and videos, using czkawka's engines
- More checksum formats, such as rhash and sha256sum with sizes

## Not planned

- Deleting, moving or hardlinking files. Cleanup stays with you, after review.
- Cloud uploads, accounts or telemetry.
