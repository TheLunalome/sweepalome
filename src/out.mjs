// Sweepalome report writer. Writes scan results only into a new
// or empty output folder that sits outside every scanned root. Files open with flag 'wx', so an
// existing file is never overwritten.
import fs from 'node:fs';
import path from 'node:path';
import { human, catalogRow, norm } from './lib.mjs';

const inside = (child, parent) => {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
};

export function prepareOutDir(outDir, roots) {
  const out = path.resolve(outDir);
  let parent = out;
  while (!fs.existsSync(parent)) {
    if (path.dirname(parent) === parent) throw new Error('No accessible output parent');
    parent = path.dirname(parent);
  }
  const target = path.resolve(fs.realpathSync(parent), path.relative(parent, out));
  const seen = [];
  for (const r of roots) {
    if (!fs.lstatSync(r.path).isDirectory()) throw new Error('Expected a directory root');
    const real = fs.realpathSync(r.path);
    if (seen.some(p => inside(real, p) || inside(p, real))) throw new Error('Overlapping roots');
    seen.push(real);
    if (inside(target, real)) throw new Error('Output is inside a scanned folder');
    if (inside(out, r.path)) throw new Error(`Output folder ${norm(out)} is inside a scanned folder (${norm(path.resolve(r.path))}). Pick a folder outside every root.`);
  }
  if (fs.existsSync(out)) {
    if (!fs.statSync(out).isDirectory()) throw new Error(`Output path ${norm(out)} is a file.`);
    if (fs.readdirSync(out).length) throw new Error(`Output folder ${norm(out)} is not empty. Use a new folder so nothing is overwritten.`);
  } else fs.mkdirSync(out, { recursive: true, mode: 0o700 });
  return target;
}

const writeNew = (file, text) => fs.writeFileSync(file, text, { flag: 'wx', mode: 0o600 });

export function writeCatalog(file, files) {
  const fd = fs.openSync(file, 'wx', 0o600);
  try { for (const f of files) fs.writeSync(fd, JSON.stringify(catalogRow(f)) + '\n'); } finally { fs.closeSync(fd); }
}

// Treat paths, labels and rule names as plain text in Markdown.
export const literal = value => String(value).replace(/[\r\n\t]/g, ' ').replace(/[\\!#*_[\]()<>|&\x60~]/g, '\\$&');

export function renderMarkdown(rep) {
  const L = [];
  const t = rep.totals;
  L.push(`# Sweepalome scan${rep.machine ? ' of ' + literal(rep.machine) : ''}`, '');
  L.push(`Read-only scan. Nothing was deleted, moved or changed. ${rep.finishedAt}`, '');
  L.push('| What | Count | Size |', '|---|---|---|');
  L.push(`| Files walked | ${t.files} | ${human(t.bytes)} |`);
  L.push(`| Duplicate groups | ${rep.duplicates.groups} | |`);
  L.push(`| Groups to review | ${rep.duplicates.review} | ${human(rep.duplicates.reclaimableBytes)} could be freed |`);
  L.push(`| Extra copies kept on purpose | | ${human(rep.duplicates.keptExtraBytes)} |`);
  L.push(`| Hardlink sets (already one copy) | ${rep.hardlinks.sets} | ${human(rep.hardlinks.bytesSaved)} saved |`);
  const junkBytes = Object.values(rep.junk.byKind).reduce((s, k) => s + k.bytes, 0);
  L.push(`| Junk items | ${rep.junk.items.length} | ${human(junkBytes)} |`);
  L.push(`| Read errors | ${t.errors} | |`, '');
  L.push('Roots:', ...rep.roots.map((r) => `- ${literal(r.path)} (${r.role})`), '');
  L.push('## Biggest duplicate groups', '');
  for (const g of rep.groups.slice(0, 25)) {
    L.push(`### ${human(g.size)} x ${g.copyCount} copies, ${human(g.reclaimableBytes)} to review (${g.verdict})`);
    for (const c of g.copies) L.push(`- **${c.status}** ${literal(c.paths[0])}${c.paths.length > 1 ? ` (+${c.paths.length - 1} hardlinks)` : ''}: ${c.why}`);
    L.push('');
  }
  L.push('## Junk by kind', '', '| Kind | Items | Size | Protected |', '|---|---|---|---|');
  for (const [k, v] of Object.entries(rep.junk.byKind).sort((a, b) => b[1].bytes - a[1].bytes)) L.push(`| ${literal(k)} | ${v.count} | ${human(v.bytes)} | ${v.protected} |`);
  const sus = rep.junk.items.filter((j) => j.kind === 'suspicious-executable');
  if (sus.length) {
    L.push('', '## Suspicious executables in download or media folders', '', 'Often fake releases. Do not run them.', '');
    for (const j of sus.slice(0, 50)) L.push(`- ${literal(j.path)} (${human(j.size)})`);
  }
  L.push('', '## Biggest junk items', '');
  for (const j of rep.junk.items.slice(0, 25)) L.push(`- ${literal(j.kind)}: ${literal(j.path)} (${human(j.size)})${j.protected ? ' protected' : ''}`);
  if (rep.errors.length) { L.push('', '## Errors (first 20)', ''); for (const e of rep.errors.slice(0, 20)) L.push(`- ${e.code}: ${literal(e.path)}`); }
  L.push('', 'Statuses: keep = suggested keeper. toss = identical, could go after review. relink = review hardlink suitability. review = check separate devices for intentional backups. backup and protected = kept by your rules. linked-elsewhere = more hardlinks exist outside the scan, removing frees nothing. shared-blocks = already a reflink or clone.');
  return L.join('\n') + '\n';
}

export function writeReport(outDir, rep, files, details = false) {
  const { files: count, bytes, errors, changed } = rep.totals;
  const { groups, review, reclaimableBytes } = rep.duplicates;
  const summary = { files: count, bytes, errors, changed, groups, review, reclaimableBytes };
  writeNew(path.join(outDir, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
  if (!details) return;
  writeNew(path.join(outDir, 'report.json'), JSON.stringify(rep, null, 2) + '\n');
  writeNew(path.join(outDir, 'report.md'), renderMarkdown(rep));
  writeCatalog(path.join(outDir, 'catalog.jsonl'), files);
}
