# Contributing

Thanks for helping. Sweepalome has two promises that every change keeps:

1. **Read-only scans, confirmed cleanup.** Scanning never changes a user's files. Only `clean --apply` moves files, after typed confirmations, into a restorable quarantine. Nothing deletes without `purge` and its own confirmations.
2. **Private by default.** Default reports hold numbers only. Paths, labels and hashes appear only with `--details`.

## Good first steps

- Look for issues labelled `good first issue` or `help wanted`.
- For a new feature, open an issue first so we can agree on the shape.
- Prefer an existing, well-kept open-source tool over new code when one already does the job.

## Making a change

1. Use Node.js 22 or newer. There are no packages to install.
2. Run `node --test` before and after your change.
3. Add a regression test that uses synthetic files only.
4. Keep pull requests small and explain why the change is needed.

AI-assisted changes are welcome when you've read the result and can explain it. Please say so in the pull request.

## Reporting bugs

Use a small synthetic reproduction. Never attach a real catalog, `merge.md`, `merge.json` or `--details` output: they contain your file names, sizes and machine labels.

Security problems go through [SECURITY.md](SECURITY.md), not public issues.
