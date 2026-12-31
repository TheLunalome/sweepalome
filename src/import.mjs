#!/usr/bin/env node
// Turns a checksum file you already keep into a Sweepalome catalog, so drives you hashed
// years ago can be compared with `sweepalome merge` without plugging them in or hashing again.
// Read-only: it reads one checksum file and writes into a new folder.
import fs from 'node:fs';
import path from 'node:path';
import { ROLES, isDirectRun } from './lib.mjs';
import { prepareOutDir, writeCatalog } from './out.mjs';

const USAGE = `Usage: sweepalome import --from hashdeep --machine <name> --out <new dir> [--role <role>] checksums.txt

  --from hashdeep  a hashdeep file with size and sha256 columns, for example from:
                   hashdeep -c sha256 -r /mnt/drive > checksums.txt
  --machine <name> label for the machine or drive the checksums came from
  --role <role>    role for every file: ${ROLES.join(', ')} (default unknown)
  --out <dir>      new or empty folder; gets a private catalog.jsonl and a number-only summary.json
`;

// hashdeep: "%%%% HASHDEEP-1.0", "%%%% size,<hashes...>,filename", "## comment" lines, then rows.
// The filename is the last column and may itself contain commas.
export function fromHashdeep(text, { machine, role = 'unknown' }) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  if (!/^%%%% HASHDEEP-1\.0\s*$/.test(lines[0] || '')) throw new Error('Not a hashdeep file: the first line must be "%%%% HASHDEEP-1.0". Save it as UTF-8, not UTF-16.');
  const cols = /^%%%% (.+)$/.exec(lines[1] || '')?.[1].trim().split(',');
  if (!cols || cols.at(-1) !== 'filename') throw new Error('Missing hashdeep column line.');
  const iSize = cols.indexOf('size'), iSha = cols.indexOf('sha256');
  if (iSize < 0 || iSha < 0) throw new Error('This hashdeep file has no size or sha256 column. Make it with: hashdeep -c sha256 -r <folder>');
  const files = [];
  const seen = new Set();
  let skipped = 0, repeated = 0;
  for (const line of lines.slice(2)) {
    if (line.startsWith('%%%%')) throw new Error('This file holds more than one hashdeep run. Import each run separately.');
    if (!line || line.startsWith('#')) continue;
    const parts = [];
    let rest = line;
    for (let c = 0; c < cols.length - 1; c++) {
      const k = rest.indexOf(',');
      if (k < 0) { parts.length = 0; break; }
      parts.push(rest.slice(0, k));
      rest = rest.slice(k + 1);
    }
    const size = Number(parts[iSize]);
    const hash = (parts[iSha] || '').toLowerCase();
    if (!parts.length || !rest || !Number.isSafeInteger(size) || size < 0 || !/^[0-9a-f]{64}$/.test(hash)) { skipped++; continue; }
    // hashdeep lists a file twice when folder arguments overlap; one path is one copy.
    const p = path.posix.normalize(rest.replace(/\\/g, '/')).replace(/^([a-z]):/, (m, d) => d.toUpperCase() + ':');
    if (seen.has(p)) { repeated++; continue; }
    seen.add(p);
    files.push({ path: p, size, mtimeMs: 0, id: `hashdeep:${files.length}`, nlink: 1, role, machine, hash });
  }
  return { files, skipped, repeated };
}

export function main(argv) {
  if (argv.includes('--help') || argv.includes('-h')) { process.stdout.write(USAGE); return 0; }
  let from = '', machine = '', role = 'unknown', out = '';
  const inputs = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], v = () => { if (i + 1 >= argv.length) throw new Error(`${a} needs a value`); return argv[++i]; };
    if (a === '--from') from = v();
    else if (a === '--machine') machine = v();
    else if (a === '--role') role = v();
    else if (a === '--out') out = v();
    else if (a.startsWith('--')) throw new Error(`Unknown import option ${a}`);
    else inputs.push(a);
  }
  if (!from || !machine || !out || inputs.length !== 1) { process.stdout.write(USAGE); return 2; }
  if (from !== 'hashdeep') throw new Error(`Unknown --from ${from}. Supported: hashdeep`);
  if (!ROLES.includes(role)) throw new Error(`Unknown role ${role}`);
  const { files, skipped, repeated } = fromHashdeep(fs.readFileSync(inputs[0], 'utf8'), { machine, role });
  const outDir = prepareOutDir(out, []);
  writeCatalog(path.join(outDir, 'catalog.jsonl'), files);
  const summary = { tool: 'sweepalome-import', from, files: files.length, skipped, repeated };
  fs.writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify(summary, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  process.stderr.write(`Imported ${files.length} files${skipped ? `, skipped ${skipped} lines it could not read` : ''}${repeated ? `, ignored ${repeated} repeated paths` : ''}.\n`);
  return 0;
}

if (isDirectRun(import.meta.url)) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (e) { process.stderr.write(`sweepalome: ${e.message}\n`); process.exitCode = 1; }
}
