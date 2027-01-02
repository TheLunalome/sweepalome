# Reproducing a disconnected comparison

Use Node.js 22 or newer in a local source checkout. Run `node scripts/example.mjs`. It creates a new temporary directory with three 1 MiB test files containing identical bytes under different names. It scans each separately, renames each original folder and checks that the original path is absent before merging. This simulates disconnection. Nothing touches your media.

Open docs/index.html and choose **Open catalogs**. In the temporary directory printed by the script, select comparison/merge.json. Expect Studio as keeper, Pocket for review and Vault as backup, with 1 MiB to review. Search final_v3 to find the group by its alternate name. Close the report. To compare the raw catalogs yourself, copy the three catalog.jsonl files into one directory under distinct names ending in .jsonl and select them together. The example leaves its temporary folder for your inspection. Keep it private since reports include local paths.

The built-in sample uses fictional sizes and digest values for a different 8 GiB example. For real catalogs, the Backup drive checkbox applies the backup role to that entire snapshot for this comparison and subsequent downloads. Unchecking restores original per-file roles. A saved backup catalog retains the role. Detailed merge reports have fixed decisions. Browser folder scans treat each path separately, even for hardlinks. Browser capture dates come from the scanning device. The CLI captures backup roles at scan time. Use a detailed CLI merge for custom merge rules. The browser uses default rules plus flags stored in the rows.

## What the viewer can prove

Matching size and full SHA-256 identify matching recorded content. A snapshot cannot show whether a disk is healthy, connected or unchanged today. A keep rule or backup role supplies intent. Review bytes count candidates and give no guarantee of free space. Never rely on the report alone to remove anything.

The browser accepts one nonempty label per catalog, distinct across files, without a vertical bar. It rejects repeated paths and inconsistent identities. Scan with --hash-all. Files without usable full hashes cannot be compared. The viewer reads up to 32 MiB combined into memory. Parsed objects use more memory than the input. For larger sets use the CLI.

## Engineering tradeoff

A single offline HTML file is easy to carry and needs no web service. It could drift from the CLI. The build takes the grouping and planning functions directly from src/lib.mjs, with a generated-file check. Paths and copies are shown in batches of 20. Reducing minimum depth and preference one value at a time avoids overflowing the JavaScript argument stack on large hardlink sets.

Run `node scripts/build-viewer.mjs` after editing scripts/viewer.html or the grouping functions. Verify with `node scripts/build-viewer.mjs --check` and `node --test`. For browser checks install Chrome and run `npm install --no-save --ignore-scripts playwright-core@1.66.1 axe-core@4.14.1`, then `node scripts/check-viewer.cjs`. These test-only dependencies are absent from the viewer. The browser checks exercise real scan output, a 150,000-path catalog, the report size boundary, untrusted text, role changes, keyboard actions, accessible color contrast and outbound requests.
