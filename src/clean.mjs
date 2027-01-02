#!/usr/bin/env node
// Confirmed cleanup for duplicates that a scan marked "toss". Nothing is ever removed in one step:
//   1. `sweepalome clean` shows a dry run of exactly what would move. Nothing changes.
//   2. `sweepalome clean --apply` asks you to type the file count, then MOVE, then yes.
//      Each file is checked again (size and SHA-256, keeper still present and identical)
//      and moved into a quarantine folder with a manifest. A 15-second undo follows.
//   3. `sweepalome restore` puts a batch back. `sweepalome purge` permanently removes
//      quarantined batches older than 30 days, after its own typed confirmations.
// Backup, protected, review, relink and keeper copies are never touched.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { fullHash, human, isDirectRun } from './lib.mjs';

const MANIFEST = 'manifest.json';

// ---------- planning (read-only) ----------

export function planFromReport(report) {
  if (!report || report.tool !== 'sweepalome-scan' || !Array.isArray(report.groups))
    throw new Error('Expected report.json from "sweepalome scan --details".');
  const items = [];
  for (const g of report.groups) {
    const keeper = g.copies.find((c) => c.status === 'keep');
    if (!keeper) continue;
    for (const c of g.copies) {
      if (c.status !== 'toss' || c.role === 'backup') continue;
      items.push({ hash: g.hash, size: g.size, keeper: keeper.paths[0], paths: c.paths.slice() });
    }
  }
  const files = items.reduce((n, i) => n + i.paths.length, 0);
  const bytes = items.reduce((n, i) => n + i.size, 0);
  return { machine: report.machine || '', items, files, bytes };
}

export function renderPlan(plan, limit = 200) {
  const L = [`Dry run: ${plan.files} files, ${human(plan.bytes)} would move to quarantine. Nothing has changed.`, ''];
  let shown = 0;
  for (const it of plan.items) {
    for (const p of it.paths) {
      if (shown++ >= limit) break;
      L.push(`  ${p}  (${human(it.size)}, same as ${it.keeper})`);
    }
  }
  if (plan.files > limit) L.push(`  ... and ${plan.files - limit} more`);
  return L.join('\n') + '\n';
}

// ---------- moving safely ----------

async function sameContent(p, size, hash) {
  try {
    const st = fs.lstatSync(p);
    if (!st.isFile() || st.size !== size) return false;
    return (await fullHash(p)).hash === hash;
  } catch { return false; }
}

// rename when possible; across drives copy, check the copy, then unlink the original.
async function moveFile(from, to, hash) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  if (fs.existsSync(to)) throw new Error(`Refusing to overwrite ${to}`);
  try { fs.renameSync(from, to); return; } catch (e) { if (e.code !== 'EXDEV') throw e; }
  fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
  if ((await fullHash(to)).hash !== hash) { fs.rmSync(to, { force: true }); throw new Error(`Copy check failed for ${from}`); }
  fs.unlinkSync(from);
}

const batchId = () => new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '') + '-' + crypto.randomBytes(3).toString('hex');

export async function applyPlan(plan, { quarantine, log = () => {} }) {
  const id = batchId();
  const dir = path.join(path.resolve(quarantine), id);
  fs.mkdirSync(path.join(dir, 'files'), { recursive: true, mode: 0o700 });
  const manifest = { tool: 'sweepalome-quarantine', batch: id, createdAt: new Date().toISOString(), machine: plan.machine, entries: [] };
  const save = () => fs.writeFileSync(path.join(dir, MANIFEST), JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 });
  save();
  let skipped = 0, n = 0;
  for (const it of plan.items) {
    if (!(await sameContent(it.keeper, it.size, it.hash))) { skipped += it.paths.length; log(`skip: keeper missing or changed for ${it.keeper}`); continue; }
    for (const p of it.paths) {
      if (path.resolve(p) === path.resolve(it.keeper)) { skipped++; continue; }
      if (!(await sameContent(p, it.size, it.hash))) { skipped++; log(`skip: changed or missing ${p}`); continue; }
      const stored = path.join(dir, 'files', String(++n));
      try {
        await moveFile(p, stored, it.hash);
        manifest.entries.push({ original: p, stored: path.relative(dir, stored), size: it.size, hash: it.hash, keeper: it.keeper });
        save();
      } catch (e) { skipped++; log(`skip: ${e.message}`); }
    }
  }
  return { batch: id, dir, moved: manifest.entries.length, bytes: manifest.entries.reduce((s, e) => s + e.size, 0), skipped };
}

function readManifest(dir) {
  const m = JSON.parse(fs.readFileSync(path.join(dir, MANIFEST), 'utf8'));
  if (m.tool !== 'sweepalome-quarantine' || !Array.isArray(m.entries)) throw new Error(`Not a Sweepalome quarantine batch: ${dir}`);
  return m;
}

export function listBatches(quarantine) {
  const root = path.resolve(quarantine);
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root).filter((d) => fs.existsSync(path.join(root, d, MANIFEST)))
    .map((d) => ({ dir: path.join(root, d), ...readManifest(path.join(root, d)) }));
}

export async function restoreBatch(dir, { log = () => {} } = {}) {
  const m = readManifest(dir);
  let restored = 0, skipped = 0;
  for (const e of m.entries.filter((x) => !x.restored)) {
    const from = path.join(dir, e.stored);
    if (fs.existsSync(e.original)) { skipped++; log(`skip: something already exists at ${e.original}`); continue; }
    try { await moveFile(from, e.original, e.hash); e.restored = new Date().toISOString(); restored++; }
    catch (err) { skipped++; log(`skip: ${err.message}`); }
  }
  fs.writeFileSync(path.join(dir, MANIFEST), JSON.stringify(m, null, 2) + '\n', { mode: 0o600 });
  if (m.entries.every((x) => x.restored)) fs.rmSync(dir, { recursive: true, force: true });
  return { restored, skipped };
}

export function purgeCandidates(quarantine, olderThanDays, now = Date.now()) {
  const cutoff = now - olderThanDays * 86400000;
  return listBatches(quarantine).filter((b) => Date.parse(b.createdAt) <= cutoff);
}

export function purgeBatches(batches) {
  let files = 0;
  for (const b of batches) { files += b.entries.filter((e) => !e.restored).length; fs.rmSync(b.dir, { recursive: true, force: true }); }
  return { batches: batches.length, files };
}

// ---------- prompts ----------

function lineAsk(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
  return new Promise((res) => rl.question(question, (a) => { rl.close(); res(a.trim()); }));
}

// Waits up to `seconds` for the u key. Resolves true if pressed.
export function undoWindow(seconds, { input = process.stdin, out = process.stderr } = {}) {
  return new Promise((resolve) => {
    let left = seconds, done = false;
    const raw = input.isTTY && typeof input.setRawMode === 'function';
    const finish = (v) => {
      if (done) return; done = true;
      clearInterval(timer); input.removeListener('data', onData);
      if (raw) input.setRawMode(false);
      input.pause(); out.write('\n'); resolve(v);
    };
    const onData = (d) => { const k = String(d).toLowerCase(); if (k.includes('u')) finish(true); else if (k.includes('\u0003')) finish(false); };
    const tick = () => { out.write(`\rPress U to undo (${left}s) `); if (left-- <= 0) finish(false); };
    if (raw) input.setRawMode(true);
    input.resume(); input.on('data', onData);
    const timer = setInterval(tick, 1000); tick();
  });
}

// The three confirmations. Returns true only if every answer is exact.
export async function confirmApply(plan, ask) {
  if (!plan.files) return false;
  if ((await ask(`Type the number of files to move (${plan.files}): `)) !== String(plan.files)) return false;
  if ((await ask('Type MOVE to move them into quarantine: ')) !== 'MOVE') return false;
  return /^(y|yes)$/i.test(await ask(`Last check: move ${plan.files} files (${human(plan.bytes)})? [y/N] `));
}

export async function confirmPurge(batches, ask) {
  const files = batches.reduce((n, b) => n + b.entries.filter((e) => !e.restored).length, 0);
  if (!files) return false;
  if ((await ask(`Type the number of files to delete permanently (${files}): `)) !== String(files)) return false;
  if ((await ask('This cannot be undone. Type PURGE: ')) !== 'PURGE') return false;
  return /^(y|yes)$/i.test(await ask(`Last check: permanently delete ${files} files? [y/N] `));
}

// ---------- CLI ----------

const USAGE = `Usage:
  sweepalome clean --report <scan>/report.json [--quarantine <dir>] [--apply]
  sweepalome restore --quarantine <dir> [--batch <id>]
  sweepalome purge --quarantine <dir> [--older-than-days 30]

clean without --apply is a dry run. --apply asks three times before moving anything,
then gives you 15 seconds to undo. Moved files stay in the quarantine folder until you
restore them or purge them. Only copies marked "toss" are ever moved.
`;

function args(argv, spec) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') { o.help = true; continue; }
    const k = a.replace(/^--/, '');
    if (!(k in spec)) throw new Error(`Unknown option ${a}`);
    if (spec[k] === 'flag') o[k] = true;
    else { if (i + 1 >= argv.length) throw new Error(`${a} needs a value`); o[k] = argv[++i]; }
  }
  return o;
}

const needTTY = () => {
  if (!process.stdin.isTTY) throw new Error('Confirmations need an interactive terminal. Nothing was changed.');
};

export async function cleanMain(argv, ask = lineAsk) {
  const o = args(argv, { report: 'v', quarantine: 'v', apply: 'flag' });
  if (o.help || !o.report) { process.stdout.write(USAGE); return o.help ? 0 : 2; }
  const plan = planFromReport(JSON.parse(fs.readFileSync(o.report, 'utf8')));
  process.stdout.write(renderPlan(plan));
  if (!o.apply) { process.stdout.write('Run again with --apply and --quarantine <dir> to move them.\n'); return 0; }
  if (!o.quarantine) throw new Error('--apply needs --quarantine <dir>.');
  if (ask === lineAsk) needTTY();
  if (!(await confirmApply(plan, ask))) { process.stderr.write('Cancelled. Nothing was moved.\n'); return 1; }
  const r = await applyPlan(plan, { quarantine: o.quarantine, log: (m) => process.stderr.write(m + '\n') });
  process.stderr.write(`Moved ${r.moved} files (${human(r.bytes)}) to ${r.dir}. Skipped ${r.skipped}.\n`);
  if (r.moved && ask === lineAsk && (await undoWindow(15))) {
    const u = await restoreBatch(r.dir, { log: (m) => process.stderr.write(m + '\n') });
    process.stderr.write(`Undone: restored ${u.restored} files.\n`);
    return 0;
  }
  process.stderr.write(`To put them back later: sweepalome restore --quarantine ${o.quarantine} --batch ${r.batch}\n`);
  return 0;
}

export async function restoreMain(argv, ask = lineAsk) {
  const o = args(argv, { quarantine: 'v', batch: 'v' });
  if (o.help || !o.quarantine) { process.stdout.write(USAGE); return o.help ? 0 : 2; }
  const batches = listBatches(o.quarantine).filter((b) => !o.batch || b.batch === o.batch);
  if (!batches.length) { process.stderr.write('No matching quarantine batches.\n'); return 1; }
  const files = batches.reduce((n, b) => n + b.entries.filter((e) => !e.restored).length, 0);
  if (ask === lineAsk) needTTY();
  if (!/^(y|yes)$/i.test(await ask(`Restore ${files} files from ${batches.length} batch(es) to where they were? [y/N] `))) return 1;
  let total = 0;
  for (const b of batches) total += (await restoreBatch(b.dir, { log: (m) => process.stderr.write(m + '\n') })).restored;
  process.stderr.write(`Restored ${total} files.\n`);
  return 0;
}

export async function purgeMain(argv, ask = lineAsk) {
  const o = args(argv, { quarantine: 'v', 'older-than-days': 'v' });
  if (o.help || !o.quarantine) { process.stdout.write(USAGE); return o.help ? 0 : 2; }
  const days = o['older-than-days'] === undefined ? 30 : Number(o['older-than-days']);
  if (!Number.isFinite(days) || days < 0) throw new Error('--older-than-days must be 0 or more');
  const batches = purgeCandidates(o.quarantine, days);
  if (!batches.length) { process.stderr.write(`No quarantine batches older than ${days} days.\n`); return 0; }
  if (ask === lineAsk) needTTY();
  if (!(await confirmPurge(batches, ask))) { process.stderr.write('Cancelled. Nothing was deleted.\n'); return 1; }
  const r = purgeBatches(batches);
  process.stderr.write(`Permanently deleted ${r.files} files from ${r.batches} batch(es).\n`);
  return 0;
}

if (isDirectRun(import.meta.url)) {
  const [cmd, ...rest] = process.argv.slice(2);
  const f = { clean: cleanMain, restore: restoreMain, purge: purgeMain }[cmd];
  if (!f) { process.stdout.write(USAGE); process.exitCode = 2; }
  else f(rest).then((c) => { process.exitCode = c; }, (e) => { process.stderr.write(`sweepalome: ${e.message}\n`); process.exitCode = 1; });
}
