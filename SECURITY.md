# Data handling

Run as an ordinary user against trusted, stable directories. Use a private output folder on a local disk. Avoid folders modified by untrusted users during a scan. Directory checks cannot prevent all concurrent filesystem changes. Reads can change access times or fetch cloud placeholders.

The default summary contains aggregate numbers. The terminal may show paths on errors. Detailed reports, merge results and catalogs can reveal filenames, machine labels, file sizes, timestamps and hashes. Treat them as sensitive. Never attach them to a public issue. Use synthetic reproductions. Read only trusted catalogs and rules.

The program has no telemetry, upload or automatic update step. It can read network-mounted paths you supply. The optional Linux extent check runs filefrag from your PATH.

## Reporting a vulnerability

Please report security problems privately with GitHub's "Report a vulnerability" button on the Security tab, not in a public issue. Include the version (`sweepalome --version`), your platform and a synthetic reproduction.
