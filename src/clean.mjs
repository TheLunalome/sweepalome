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
import { fullHash, human, isDirectRun, QUARANTINE_MARKER } from './lib.mjs';

const MANIFEST = 'manifest.json';

// ---------- planning (read-only) ----------

// touchBackups lets cleanup also take copies on drives marked as backups, but only while at least
// minCopies (2 or more) copies of that file survive. It is off unless you ask for it.
export function planFromReport(report, { touchBackups = false, minCopies = 2 } = {}) {
  if (!Number.isSafeInteger(minCopies) || minCopies < 2) throw new Error('--min-copies must be 2 or more, so the last copy is never touched');
  if (!report || report.tool !== 'sweepalome-scan' || !Array.isArray(report.groups))
    throw new Error('Expected report.json from "sweepalome scan --details".');
  const roots = (report.roots || []).map((r) => r.path);
  const items = [];
  for (const g of report.groups) {
    const keeper = g.copies.find((c) => c.status === 'keep');
    if (!keeper) continue;
    let left = g.copies.length;
    for (const c of g.copies) {
      if (c.status !== 'toss' || c.role === 'backup') continue;
      items.push({ hash: g.hash, size: g.size, keeper: keeper.paths[0], paths: c.paths.slice() });
      left--;
    }
    if (!touchBackups) continue;
    for (const c of g.copies) {
      if (left <= minCopies) break;
      // A protect or keepCopies rule always wins, even with --touch-backups.
      if (c.status !== 'backup' || c.role !== 'backup' || c.machine !== keeper.machine || c.protected || c.keepCopy) continue;
      items.push({ hash: g.hash, size: g.size, keeper: keeper.paths[0], paths: c.paths.slice(), backup: true });
      left--;
    }
  }
  const backupFiles = items.filter((i) => i.backup).reduce((n, i) => n + i.paths.length, 0);
  const files = items.reduce((n, i) => n + i.paths.length, 0);
  const bytes = items.reduce((n, i) => n + i.size, 0);
  return { machine: report.machine || '', roots, items, files, bytes, backupFiles };
}

export function renderPlan(plan, limit = 200) {
  const L = [`Dry run: ${plan.files} files, ${human(plan.bytes)} would move to quarantine. Nothing has changed.`];
  if (plan.backupFiles) L.push(`${plan.backupFiles} of them are on backup drives, because you used --touch-backups.`);
  L.push('');
  let shown = 0;
  for (const it of plan.items) {
    for (const p of it.paths) {
      if (shown++ >= limit) break;
      L.push(`  ${it.backup ? '[backup] ' : ''}${p}  (${human(it.size)}, same as ${it.keeper})`);
    }
  }
  if (plan.files > limit) L.push(`  ... and ${plan.files - limit} more`);
  return L.join('\n') + '\n';
}

// ---------- moving safely ----------

// Returns the file's identity when it is a regular file with this size and hash, else null.
async function sameContent(p, size, hash) {
  try {
    const st = fs.lstatSync(p);
    if (!st.isFile() || st.size !== size) return null;
    if ((await fullHash(p)).hash !== hash) return null;
    return { dev: st.dev, ino: st.ino, real: fs.realpathSync(p) };
  } catch { return null; }
}

// Two paths are one file when they resolve to the same place or share an inode.
const sameFile = (a, b) => a.real === b.real || (a.ino !== 0 && a.dev === b.dev && a.ino === b.ino);

// Unlike existsSync, this sees a dangling symlink too.
const occupied = (p) => { try { fs.lstatSync(p); return true; } catch { return false; } };

const inside = (child, parent) => {
  const rel = path.relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
};

// True when p sits in a Sweepalome quarantine folder.
function inQuarantine(p) {
  let start = path.resolve(p);
  try { start = fs.realpathSync(start); } catch {}
  for (let d = path.dirname(start); ; d = path.dirname(d)) {
    if (occupied(path.join(d, QUARANTINE_MARKER))) return true;
    if (path.dirname(d) === d) return false;
  }
}

function realOrResolved(p) {
  let cur = path.resolve(p), tail = '';
  while (!fs.existsSync(cur)) { tail = path.join(path.basename(cur), tail); const up = path.dirname(cur); if (up === cur) break; cur = up; }
  try { return path.join(fs.realpathSync(cur), tail); } catch { return path.resolve(p); }
}

// The quarantine must not overlap any scanned root, or a later scan could pick a quarantined copy as the keeper.
export function checkQuarantine(quarantine, roots) {
  const q = realOrResolved(quarantine);
  for (const r of roots) {
    const rr = realOrResolved(r);
    if (inside(q, rr) || inside(rr, q)) throw new Error(`Quarantine folder ${q} overlaps the scanned folder ${rr}. Pick a folder outside every scanned root.`);
  }
  return q;
}

// rename when possible; across drives copy, check the copy, then unlink the original.
async function moveFile(from, to, hash) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  // link() fails with EEXIST instead of replacing, so nothing at `to` is ever overwritten.
  let linked = false;
  try { fs.linkSync(from, to); linked = true; fs.unlinkSync(from); return; }
  catch (e) {
    if (linked) {
      // The second name exists but the original could not be removed (a file open on Windows, for example): take the new name back off.
      const a = fs.lstatSync(from), b = fs.lstatSync(to);
      if (a.dev === b.dev && a.ino === b.ino) fs.unlinkSync(to);
      throw e;
    }
    if (e.code === 'EEXIST') throw new Error(`Refusing to overwrite ${to}`);
    if (e.code === 'ENOENT') throw e;
    // Any other link error (no hardlinks on FAT, FUSE, SMB): fall through to rename or copy.
  }
  if (occupied(to)) throw new Error(`Refusing to overwrite ${to}`);
  try { fs.renameSync(from, to); return; } catch (e) { if (e.code !== 'EXDEV') throw e; }
  const st = fs.statSync(from);
  fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
  if ((await fullHash(to)).hash !== hash) { fs.rmSync(to, { force: true }); throw new Error(`Copy check failed for ${from}`); }
  fs.utimesSync(to, st.atime, st.mtime);
  fs.unlinkSync(from);
}

const batchId = () => new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '') + '-' + crypto.randomBytes(3).toString('hex');

export const ACTIONS = ['quarantine', 'hardlink', 'reflink'];

// Makes a hardlink or reflink of the keeper at a temporary name beside the copy, and checks it.
async function makeLink(action, keeper, beside, hash) {
  const tmp = path.join(path.dirname(beside), `.sweepalome-link-${crypto.randomBytes(4).toString('hex')}`);
  if (action === 'hardlink') fs.linkSync(keeper, tmp);
  else fs.copyFileSync(keeper, tmp, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE_FORCE);
  if ((await fullHash(tmp)).hash !== hash) { fs.rmSync(tmp, { force: true }); throw new Error(`Link check failed beside ${beside}`); }
  return tmp;
}

// action "quarantine" moves each copy into quarantine. "hardlink" and "reflink" also put a link to the
// keeper where the copy was, so every path keeps working. The original stays in quarantine either way,
// so restore still works, and the space comes back when you purge.
export async function applyPlan(plan, { quarantine, action = 'quarantine', log = () => {} }) {
  if (!ACTIONS.includes(action)) throw new Error(`Unknown action ${action}. Use ${ACTIONS.join(', ')}.`);
  const root = checkQuarantine(quarantine, plan.roots || []);
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  if (!occupied(path.join(root, QUARANTINE_MARKER))) fs.writeFileSync(path.join(root, QUARANTINE_MARKER), 'Sweepalome quarantine. Scans skip this folder.\n', { flag: 'wx' });
  const id = batchId();
  const dir = path.join(root, id);
  fs.mkdirSync(path.join(dir, 'files'), { recursive: true, mode: 0o700 });
  const manifest = { tool: 'sweepalome-quarantine', batch: id, createdAt: new Date().toISOString(), machine: plan.machine, entries: [] };
  const save = () => fs.writeFileSync(path.join(dir, MANIFEST), JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 });
  save();
  let skipped = 0, n = 0;
  const keeperOk = (it) => (inQuarantine(it.keeper) ? null : sameContent(it.keeper, it.size, it.hash));
  for (const it of plan.items) {
    for (const p of it.paths) {
      // The keeper is checked again right before every move: it is the copy that must survive.
      const k = await keeperOk(it);
      if (!k) { skipped++; log(`skip: keeper missing or changed for ${it.keeper}`); continue; }
      if (inQuarantine(p)) { skipped++; log(`skip: already in a quarantine folder ${p}`); continue; }
      const c = await sameContent(p, it.size, it.hash);
      if (!c) { skipped++; log(`skip: changed or missing ${p}`); continue; }
      if (sameFile(c, k)) { skipped++; log(`skip: ${p} is the keeper itself (same file by another path)`); continue; }
      let tmp = '';
      if (action !== 'quarantine') {
        try { tmp = await makeLink(action, it.keeper, p, it.hash); }
        catch (e) { skipped++; log(`skip: could not ${action} ${p} to its keeper (${e.code || e.message}); nothing changed`); continue; }
      }
      const dropTmp = () => { if (tmp) fs.rmSync(tmp, { force: true }); };
      const stored = path.join(dir, 'files', String(++n));
      // Written before the move, so a crash never leaves an unlisted file in quarantine.
      const entry = { original: p, stored: path.relative(dir, stored), size: it.size, hash: it.hash, keeper: it.keeper, pending: true, ...(tmp ? { replacedWith: action, tmp } : {}) };
      manifest.entries.push(entry); save();
      try {
        await moveFile(p, stored, it.hash);
        if (!(await keeperOk(it))) {
          dropTmp();
          try { await moveFile(stored, p, it.hash); }
          catch (e) { skipped++; log(`WARNING: the keeper ${it.keeper} vanished after moving ${p}, and putting it back failed (${e.message}). It is safe at ${stored}. Run sweepalome restore to put it back.`); continue; }
          manifest.entries.pop(); save();
          skipped++; log(`skip: keeper vanished after moving ${p}, so it was put back`);
          continue;
        }
        if (tmp && action === 'reflink') {
          // A reflink is a new file: give it the duplicate's permissions and times, like the file it replaces.
          try { const st = fs.statSync(stored); fs.chmodSync(tmp, st.mode & 0o7777); fs.utimesSync(tmp, st.atime, st.mtime); try { fs.chownSync(tmp, st.uid, st.gid); } catch {} } catch {}
        }
        if (tmp) {
          // The path is free now; the link takes the copy's place.
          // link() refuses to replace, so a file that reappeared at p in the meantime is never overwritten.
          try { fs.linkSync(tmp, p); fs.unlinkSync(tmp); tmp = ''; delete entry.tmp; }
          catch (e) {
            dropTmp();
            try { await moveFile(stored, p, it.hash); manifest.entries.pop(); save(); skipped++; log(`skip: could not put the link at ${p} (${e.code}), so the copy was put back`); }
            catch (e2) { skipped++; log(`WARNING: could not put the link or the copy back at ${p} (${e2.message}). The copy is safe at ${stored}. Run sweepalome restore to put it back.`); }
            continue;
          }
        }
        delete entry.pending; save();
      } catch (e) {
        dropTmp();
        if (!occupied(stored)) { manifest.entries.pop(); save(); }
        skipped++; log(`skip: ${e.message}`);
      }
    }
  }
  const moved = manifest.entries.filter((e) => !e.pending);
  if (!manifest.entries.length) fs.rmSync(dir, { recursive: true, force: true });
  return { batch: id, dir, moved: moved.length, bytes: moved.reduce((s, e) => s + e.size, 0), skipped };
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
  const save = () => fs.writeFileSync(path.join(dir, MANIFEST), JSON.stringify(m, null, 2) + '\n', { mode: 0o600 });
  for (const e of m.entries.filter((x) => !x.restored)) {
    const from = path.join(dir, e.stored);
    // A pending entry whose file never arrived means the move did not happen: the original is still in place.
    if (e.pending && !occupied(from)) { e.restored = new Date().toISOString(); save(); continue; }
    if (e.tmp) { fs.rmSync(e.tmp, { force: true }); delete e.tmp; save(); }
    let aside = '';
    if (e.replacedWith && occupied(e.original)) {
      // Our link is still there with the same content: set it aside so the original can come back.
      if (!(await sameContent(e.original, e.size, e.hash))) { skipped++; log(`skip: ${e.original} changed since it was linked`); continue; }
      aside = e.original + `.sweepalome-aside-${crypto.randomBytes(3).toString('hex')}`;
      fs.renameSync(e.original, aside);
    }
    if (occupied(e.original)) { skipped++; log(`skip: something already exists at ${e.original}`); continue; }
    try {
      await moveFile(from, e.original, e.hash);
      if (aside) fs.rmSync(aside, { force: true });
      e.restored = new Date().toISOString(); restored++; save();
    } catch (err) {
      if (aside && !occupied(e.original)) fs.renameSync(aside, e.original);
      skipped++; log(`skip: ${err.message}`);
    }
  }
  save();
  if (m.entries.every((x) => x.restored)) fs.rmSync(dir, { recursive: true, force: true });
  return { restored, skipped };
}

export function purgeCandidates(quarantine, olderThanDays, now = Date.now()) {
  const cutoff = now - olderThanDays * 86400000;
  return listBatches(quarantine).filter((b) => Date.parse(b.createdAt) <= cutoff);
}

// Splits a batch's unrestored entries into ones safe to delete and ones whose keeper is gone or changed.
// A quarantined copy whose keeper vanished may now be the only copy, so it is never purged.
export async function purgeSafety(batches) {
  const out = [];
  for (const b of batches) {
    const safe = [], held = [];
    for (const e of b.entries.filter((x) => !x.restored)) {
      if (e.pending && !occupied(path.join(b.dir, e.stored))) continue;
      const k = inQuarantine(e.keeper) ? null : await sameContent(e.keeper, e.size, e.hash);
      (k ? safe : held).push(e);
    }
    out.push({ ...b, safe, held });
  }
  return out;
}

export async function purgeBatches(checked) {
  let files = 0, held = 0;
  for (const b of checked) {
    const gone = new Set();
    for (const e of b.safe) {
      // Checked again right before each delete: the keeper may have gone while you typed the confirmations.
      const k = inQuarantine(e.keeper) ? null : await sameContent(e.keeper, e.size, e.hash);
      if (!k) { b.held.push(e); continue; }
      fs.rmSync(path.join(b.dir, e.stored), { force: true }); gone.add(e.stored); files++;
    }
    held += b.held.length;
    if (!b.held.length) { fs.rmSync(b.dir, { recursive: true, force: true }); continue; }
    const m = readManifest(b.dir);
    m.entries = m.entries.filter((e) => !gone.has(e.stored));
    fs.writeFileSync(path.join(b.dir, MANIFEST), JSON.stringify(m, null, 2) + '\n', { mode: 0o600 });
  }
  return { batches: checked.length, files, held };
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
export async function confirmApply(plan, ask, action = 'quarantine') {
  if (!plan.files) return false;
  const what = action === 'quarantine' ? 'move them into quarantine' : `replace them with ${action}s to the kept copy (originals go to quarantine)`;
  if ((await ask(`Type the number of files to move (${plan.files}): `)) !== String(plan.files)) return false;
  if ((await ask(`Type MOVE to ${what}: `)) !== 'MOVE') return false;
  if (plan.backupFiles && (await ask(`${plan.backupFiles} of these are backup copies. Type BACKUPS to include them: `)) !== 'BACKUPS') return false;
  return /^(y|yes)$/i.test(await ask(`Last check: ${action === 'quarantine' ? 'move' : action} ${plan.files} files (${human(plan.bytes)})? [y/N] `));
}

export async function confirmPurge(checked, ask) {
  const files = checked.reduce((n, b) => n + b.safe.length, 0);
  if (!files) return false;
  if ((await ask(`Type the number of files to delete permanently (${files}): `)) !== String(files)) return false;
  if ((await ask('This cannot be undone. Type PURGE: ')) !== 'PURGE') return false;
  return /^(y|yes)$/i.test(await ask(`Last check: permanently delete ${files} files? [y/N] `));
}

// ---------- CLI ----------

const USAGE = `Usage:
  sweepalome clean --report <scan>/report.json [--quarantine <dir>] [--apply] [--action quarantine|hardlink|reflink]
                   [--touch-backups [--min-copies 2]]
  sweepalome restore --quarantine <dir> [--batch <id>]
  sweepalome purge --quarantine <dir> [--older-than-days 30]

clean without --apply is a dry run. --apply asks three times before moving anything,
then gives you 15 seconds to undo. Moved files stay in the quarantine folder until you
restore them or purge them. Only copies marked "toss" are ever moved.
--action hardlink or reflink also puts a link to the kept copy where each duplicate was, so
every path keeps working. Hardlinks need the same drive, and an edit through either path changes
both. Reflinks are independent copies that share space; they need Btrfs, XFS, ZFS 2.2+ with block
cloning on, or APFS, and are not available on Windows.
Backup copies are never touched unless you add --touch-backups, which still keeps at least
--min-copies copies (2 or more) and asks you to type BACKUPS as well.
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
  const o = args(argv, { report: 'v', quarantine: 'v', apply: 'flag', action: 'v', 'touch-backups': 'flag', 'min-copies': 'v' });
  const action = o.action || 'quarantine';
  if (!ACTIONS.includes(action)) throw new Error(`--action must be one of ${ACTIONS.join(', ')}`);
  if (o.help || !o.report) { process.stdout.write(USAGE); return o.help ? 0 : 2; }
  if (o['min-copies'] !== undefined && !o['touch-backups']) throw new Error('--min-copies only applies with --touch-backups');
  const minCopies = o['min-copies'] === undefined ? 2 : /^\d+$/.test(o['min-copies']) ? Number(o['min-copies']) : NaN;
  const plan = planFromReport(JSON.parse(fs.readFileSync(o.report, 'utf8')), { touchBackups: !!o['touch-backups'], minCopies });
  process.stdout.write(renderPlan(plan));
  if (!o.apply) { process.stdout.write('Run again with --apply and --quarantine <dir> to move them.\n'); return 0; }
  if (!o.quarantine) throw new Error('--apply needs --quarantine <dir>.');
  checkQuarantine(o.quarantine, plan.roots);
  if (ask === lineAsk) needTTY();
  if (!(await confirmApply(plan, ask, action))) { process.stderr.write('Cancelled. Nothing was moved.\n'); return 1; }
  const r = await applyPlan(plan, { quarantine: o.quarantine, action, log: (m) => process.stderr.write(m + '\n') });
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
  const raw = o['older-than-days'];
  const days = raw === undefined ? 30 : /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isFinite(days)) throw new Error('--older-than-days must be a whole number, 0 or more');
  const batches = purgeCandidates(o.quarantine, days);
  if (!batches.length) { process.stderr.write(`No quarantine batches older than ${days} days.\n`); return 0; }
  const checked = await purgeSafety(batches);
  for (const b of checked) for (const e of b.held) process.stderr.write(`kept: ${e.original} (its keeper ${e.keeper} is missing or changed, so this may be the only copy)\n`);
  if (!checked.some((b) => b.safe.length)) { process.stderr.write('Nothing is safe to purge. Nothing was deleted.\n'); return 1; }
  if (ask === lineAsk) needTTY();
  if (!(await confirmPurge(checked, ask))) { process.stderr.write('Cancelled. Nothing was deleted.\n'); return 1; }
  const r = await purgeBatches(checked);
  process.stderr.write(`Permanently deleted ${r.files} files from ${r.batches} batch(es).${r.held ? ` Kept ${r.held} whose keeper is gone.` : ''}\n`);
  return 0;
}

if (isDirectRun(import.meta.url)) {
  const [cmd, ...rest] = process.argv.slice(2);
  const f = { clean: cleanMain, restore: restoreMain, purge: purgeMain }[cmd];
  if (!f) { process.stdout.write(USAGE); process.exitCode = 2; }
  else f(rest).then((c) => { process.exitCode = c; }, (e) => { process.stderr.write(`sweepalome: ${e.message}\n`); process.exitCode = 1; });
}
