#!/usr/bin/env node
// Sweepalome merge: reads catalog.jsonl files from several machines and finds the same file on
// more than one of them (matched by size and full hash). Read-only; writes merge.json and merge.md
// into a new folder.
//
import { pathToFileURL } from 'node:url';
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
  L.push('');
  for (const g of m.groups.slice(0, 40)) {
    L.push(`### ${human(g.size)} x ${g.copyCount} (${g.verdict})`);
    for (const c of g.copies) L.push(`- **${c.status}** [${literal(c.machine || '?')}] ${literal(c.paths[0])}: ${c.why}`);
    L.push('');
  }
  return L.join('\n') + '\n';
}

export function main(argv) {
  let out = '', rulesFile = '';
  const files = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out') out = argv[++i];
    else if (argv[i] === '--rules') rulesFile = argv[++i];
    else if (argv[i].startsWith('--')) throw new Error('Unknown merge option');
    else files.push(argv[i]);
  }
  if (!out || files.length < 1) { process.stdout.write('Usage: node src/merge.mjs --out <new dir> [--rules rules.json] catalog.jsonl ...\n'); return 2; }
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
  fs.writeFileSync(path.join(out, 'merge.json'), JSON.stringify(m, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  fs.writeFileSync(path.join(out, 'merge.md'), renderMerge(m), { flag: 'wx', mode: 0o600 });
  process.stderr.write(`Merged ${m.files} files from ${m.machines.length} machines: ${m.duplicates.crossMachine} groups across machines.\n`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (e) { process.stderr.write(`sweepalome: ${e.message}\n`); process.exitCode = 1; }
}
