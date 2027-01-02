#!/usr/bin/env node
// Sweepalome merge: reads catalog.jsonl files from several machines and finds the same file on
// more than one of them (matched by size and full hash). Read-only; writes merge.json and merge.md
// into a new folder, or just numeric totals with --summary-only.
//
import { isDirectRun } from './lib.mjs';
import { literal } from './out.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { mergeCatalogs, human } from './lib.mjs';

export function readCatalog(file) {
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

export function renderMerge(m) {
  const L = ['# Sweepalome merge', '', `Machines: ${literal(m.machines.join(', ') || '(unlabelled)')}. Files: ${m.files}. Read-only.`, ''];
  L.push(`Duplicate groups: ${m.duplicates.groups}, across machines: ${m.duplicates.crossMachine}, ${human(m.duplicates.reclaimableBytes)} to review.`);
  if (m.unhashed) L.push('', `${m.unhashed} files have no full hash, so they could not be matched across machines. Scan again with --hash-all to include them.`);
  const sc = m.singleCopies;
  if (sc && m.machines.length > 1) {
    L.push('', '## Only one copy', '', `${sc.files} files (${human(sc.bytes)}) exist on only one machine or drive. If that drive fails, they are gone.`);
    if (sc.unsure) L.push('', `${sc.unsure} more files (${human(sc.unsureBytes)}) may be single copies: a file of the same size elsewhere was never hashed. Scan again with --hash-all to be sure.`);
    L.push('');
    for (const x of sc.byMachine) L.push(`- ${literal(x.machine || '?')}: ${x.files} files, ${human(x.bytes)}`);
    if (sc.biggest.length) {
      L.push('', 'Biggest:');
      for (const x of sc.biggest.slice(0, 20)) L.push(`- ${human(x.size)} [${literal(x.machine || '?')}] ${literal(x.path)}`);
    }
    L.push('', '## Duplicates');
  }
  L.push('');
  for (const g of m.groups.slice(0, 40)) {
    L.push(`### ${human(g.size)} x ${g.copyCount} (${g.verdict})`);
    for (const c of g.copies) L.push(`- **${c.status}** [${literal(c.machine || '?')}] ${literal(c.paths[0])}: ${c.why}`);
    L.push('');
  }
  return L.join('\n') + '\n';
}

const USAGE = 'Usage: sweepalome merge --out <new dir> [--summary-only] [--rules rules.json] catalog.jsonl ...\n';

export function main(argv) {
  if (argv.includes('--help') || argv.includes('-h')) { process.stdout.write(USAGE); return 0; }
  let out = '', rulesFile = '';
  let summaryOnly = false;
  const files = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--summary-only') summaryOnly = true;
    else if (argv[i] === '--out') out = argv[++i];
    else if (argv[i] === '--rules') rulesFile = argv[++i];
    else if (argv[i].startsWith('--')) throw new Error('Unknown merge option');
    else files.push(argv[i]);
  }
  if (!out || files.length < 1) { process.stdout.write(USAGE); return 2; }
  const rules = rulesFile ? JSON.parse(fs.readFileSync(rulesFile, 'utf8')) : {};
  const labels = new Set();
  const rows = files.flatMap(file => {
    const batch = readCatalog(file);
    if (!batch.length) return [];
    const label = batch[0].mc;
    if (!label || labels.has(label) || batch.some(row => row.mc !== label))
      throw new Error('Supply one catalog per distinct --machine label.');
    labels.add(label);
    return batch;
  });
  const m = mergeCatalogs(rows, rules);
  if (fs.existsSync(out) && fs.readdirSync(out).length) throw new Error(`Output folder ${out} is not empty.`);
  fs.mkdirSync(out, { recursive: true, mode: 0o700 });
  const write = (name, data) => fs.writeFileSync(path.join(out, name), data, { flag: 'wx', mode: 0o600 });
  if (summaryOnly) {
    // Explicitly select totals so future detail fields stay out of this report.
    const { groups, crossMachine, reclaimableBytes } = m.duplicates;
    const totals = { machines: m.machines.length, files: m.files, unhashed: m.unhashed,
      groups, crossMachine, reclaimableBytes,
      ...(m.machines.length > 1 ? { singleCopyFiles: m.singleCopies.files, singleCopyBytes: m.singleCopies.bytes,
        singleCopyUnsure: m.singleCopies.unsure } : {}) };
    write('summary.json', JSON.stringify(totals, null, 2) + '\n');
  } else {
    write('merge.json', JSON.stringify(m, null, 2) + '\n');
    write('merge.md', renderMerge(m));
  }
  process.stderr.write(`Merged ${m.files} files from ${m.machines.length} machines: ${m.duplicates.crossMachine} groups across machines, ${m.singleCopies.files} files with only one copy.\n`);
  return 0;
}

if (isDirectRun(import.meta.url)) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (e) { process.stderr.write(`sweepalome: ${e.message}\n`); process.exitCode = 1; }
}
