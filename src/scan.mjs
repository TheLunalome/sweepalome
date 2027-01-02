#!/usr/bin/env node
// Sweepalome scan CLI. Read-only: walks folders, finds duplicates and junk, writes a report into
// a new folder outside the scanned roots. It never deletes or moves anything.
//
import fs from 'node:fs';
import { scan, human, ROLES, PRESETS, FILE_KINDS, isDirectRun } from './lib.mjs';
import { prepareOutDir, writeReport } from './out.mjs';

const HELP = `Usage: sweepalome scan --root <dir> [--role <role>] ... --out <new dir> [options]

  --root <dir>        folder to scan (repeat for more)
  --role <role>       role of the root just before it: ${ROLES.join(', ')}
  --out <dir>         new or empty folder outside every root for summary.json
  --machine <name>    label for this machine in the catalog (use a different alias per device)
  --details           include private paths and hashes in reports and catalog
  --rules <file>      JSON keep rules (see rules.example.json)
  --preset <name>     starting rules: ${Object.keys(PRESETS).join(', ')} (your --rules file wins)
  --include <kinds>   only these kinds or extensions, comma separated: ${Object.keys(FILE_KINDS).join(', ')}, or .ext
  --exclude <kinds>   leave out these kinds or extensions
  --max-size <bytes>  leave out files bigger than this
  --min-size <bytes>  ignore smaller files when hashing (default 1)
  --chunk <bytes>     head and tail size for the partial hash (default 65536)
  --hash-all          full hash of every file, so catalogs can be merged across machines
  --probe-reflinks    Linux: ask filefrag whether duplicate copies already share blocks
  --cross-fs          follow into other filesystems (off by default)
  --jobs <n>          files hashed at once (default 4)
`;

export function parseArgs(argv) {
  const o = { roots: [], rules: {}, chunk: 65536, jobs: 4 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], v = () => { if (i + 1 >= argv.length) throw new Error(`${a} needs a value`); return argv[++i]; };
    if (a === '--root') o.roots.push({ path: v(), role: 'unknown' });
    else if (a === '--role') { const r = v(); if (!ROLES.includes(r)) throw new Error(`Unknown role ${r}`); if (!o.roots.length) throw new Error('--role goes after a --root'); o.roots[o.roots.length - 1].role = r; }
    else if (a === '--out') o.out = v();
    else if (a === '--machine') o.machine = v();
    else if (a === '--rules') o.rulesFile = v();
    else if (a === '--preset') { o.preset = v(); if (!PRESETS[o.preset]) throw new Error(`Unknown preset ${o.preset}. Use one of: ${Object.keys(PRESETS).join(', ')}`); }
    else if (a === '--include') o.include = v().split(',').map((x) => x.trim()).filter(Boolean);
    else if (a === '--exclude') o.exclude = v().split(',').map((x) => x.trim()).filter(Boolean);
    else if (a === '--max-size') o.maxSize = Number(v());
    else if (a === '--min-size') o.minSize = Number(v());
    else if (a === '--chunk') o.chunk = Number(v());
    else if (a === '--jobs') o.jobs = Number(v());
    else if (a === '--details') o.details = true;
    else if (a === '--hash-all') o.hashAll = true;
    else if (a === '--probe-reflinks') o.probeReflinks = true;
    else if (a === '--cross-fs') o.crossFs = true;
    else if (a === '--help' || a === '-h') o.help = true;
    else throw new Error(`Unknown option ${a}`);
  }
  for (const [key, max] of [['jobs', 64], ['chunk', 16777216], ['minSize', Number.MAX_SAFE_INTEGER], ['maxSize', Number.MAX_SAFE_INTEGER]]) {
    if (o[key] !== undefined && (!Number.isSafeInteger(o[key]) || o[key] < 1 || o[key] > max))
      throw new Error('Invalid ' + key + ' (expected 1 to ' + max + ')');
  }
  if (o.rulesFile) o.rules = JSON.parse(fs.readFileSync(o.rulesFile, 'utf8'));
  if (o.preset) o.rules = { ...PRESETS[o.preset], ...o.rules };
  if (o.include) o.rules = { ...o.rules, include: o.include };
  if (o.exclude) o.rules = { ...o.rules, exclude: o.exclude };
  if (Number.isFinite(o.minSize)) o.rules = { ...o.rules, minSize: o.minSize };
  if (Number.isFinite(o.maxSize)) o.rules = { ...o.rules, maxSize: o.maxSize };
  return o;
}

export async function main(argv) {
  const o = parseArgs(argv);
  if (o.help || !o.roots.length || !o.out) { process.stdout.write(HELP); return o.help ? 0 : 2; }
  const outDir = prepareOutDir(o.out, o.roots);
  const log = (m) => process.stderr.write(m + '\n');
  const { report, files } = await scan({ roots: o.roots, rules: o.rules, machine: o.machine || '', chunk: o.chunk, jobs: o.jobs, hashAll: !!o.hashAll, crossFs: !!o.crossFs, probeReflinks: !!o.probeReflinks }, log);
  writeReport(outDir, report, files, !!o.details);
  log(`Done. ${report.totals.files} files, ${report.duplicates.groups} duplicate groups, ${human(report.duplicates.reclaimableBytes)} to review.`);
  return report.totals.errors || report.totals.changed ? 3 : 0;
}

if (isDirectRun(import.meta.url)) {
  main(process.argv.slice(2)).then((c) => { process.exitCode = c; }, (e) => { process.stderr.write(`sweepalome: ${e.message}\n`); process.exitCode = 1; });
}
