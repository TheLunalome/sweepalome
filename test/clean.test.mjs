import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { planFromReport, applyPlan, restoreBatch, listBatches, purgeCandidates, purgeBatches, purgeSafety, confirmApply, ACTIONS, confirmPurge, cleanMain } from '../src/clean.mjs';

const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));

// photos (primary) holds the keeper, scratch holds a plain duplicate, vault (backup) holds a backup copy.
function setup(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'clean-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const d = (n) => { const p = path.join(base, n); fs.mkdirSync(p, { recursive: true }); return p; };
  const photos = d('photos'), scratch = d('scratch'), vault = d('vault');
  const body = Buffer.alloc(4096, 7);
  fs.writeFileSync(path.join(photos, 'beach.jpg'), body);
  fs.writeFileSync(path.join(scratch, 'beach copy.jpg'), body);
  fs.writeFileSync(path.join(vault, 'beach.jpg'), body);
  fs.writeFileSync(path.join(scratch, 'unique.jpg'), Buffer.alloc(100, 1));
  const r = spawnSync(process.execPath, [cli, 'scan', '--root', photos, '--role', 'primary', '--root', scratch, '--role', 'scratch',
    '--root', vault, '--role', 'backup', '--machine', 'pc', '--details', '--hash-all', '--out', path.join(base, 'scan')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const report = JSON.parse(fs.readFileSync(path.join(base, 'scan', 'report.json'), 'utf8'));
  return { base, photos, scratch, vault, report, q: path.join(base, 'quarantine') };
}

const answers = (...a) => async () => a.shift();

test('plan lists only the plain duplicate, never the keeper or the backup copy', (t) => {
  const { report } = setup(t);
  const plan = planFromReport(report);
  assert.equal(plan.files, 1);
  assert.match(plan.items[0].paths[0], /scratch\/beach copy\.jpg$/);
  assert.match(plan.items[0].keeper, /photos\/beach\.jpg$/);
});

test('every confirmation must be exact', async (t) => {
  const { report } = setup(t);
  const plan = planFromReport(report);
  assert.equal(await confirmApply(plan, answers('2', 'MOVE', 'y')), false);
  assert.equal(await confirmApply(plan, answers('1', 'move', 'y')), false);
  assert.equal(await confirmApply(plan, answers('1', 'MOVE', 'n')), false);
  assert.equal(await confirmApply(plan, answers('1', 'MOVE', 'yes')), true);
});

test('apply moves to quarantine, restore puts it back, keeper and backup untouched', async (t) => {
  const { scratch, photos, vault, report, q } = setup(t);
  const dup = path.join(scratch, 'beach copy.jpg');
  const r = await applyPlan(planFromReport(report), { quarantine: q });
  assert.equal(r.moved, 1);
  assert.equal(fs.existsSync(dup), false);
  assert.ok(fs.existsSync(path.join(photos, 'beach.jpg')));
  assert.ok(fs.existsSync(path.join(vault, 'beach.jpg')));
  assert.equal(listBatches(q).length, 1);
  const back = await restoreBatch(r.dir);
  assert.equal(back.restored, 1);
  assert.ok(fs.existsSync(dup));
  assert.equal(listBatches(q).length, 0);
});

test('a changed duplicate or a missing keeper is skipped', async (t) => {
  const { scratch, photos, report, q } = setup(t);
  fs.writeFileSync(path.join(scratch, 'beach copy.jpg'), Buffer.alloc(4096, 8));
  let r = await applyPlan(planFromReport(report), { quarantine: q });
  assert.equal(r.moved, 0);
  assert.equal(r.skipped, 1);
  fs.writeFileSync(path.join(scratch, 'beach copy.jpg'), Buffer.alloc(4096, 7));
  fs.rmSync(path.join(photos, 'beach.jpg'));
  r = await applyPlan(planFromReport(report), { quarantine: q });
  assert.equal(r.moved, 0);
  assert.ok(fs.existsSync(path.join(scratch, 'beach copy.jpg')), 'last remaining copy stays');
});

test('restore never overwrites a file that came back', async (t) => {
  const { scratch, report, q } = setup(t);
  const dup = path.join(scratch, 'beach copy.jpg');
  const r = await applyPlan(planFromReport(report), { quarantine: q });
  fs.writeFileSync(dup, 'new file');
  const back = await restoreBatch(r.dir);
  assert.equal(back.restored, 0);
  assert.equal(fs.readFileSync(dup, 'utf8'), 'new file');
});

test('purge needs age and its own confirmations', async (t) => {
  const { report, q } = setup(t);
  await applyPlan(planFromReport(report), { quarantine: q });
  assert.equal(purgeCandidates(q, 30).length, 0, 'fresh batches are kept 30 days');
  const old = purgeCandidates(q, 30, Date.now() + 31 * 86400000);
  assert.equal(old.length, 1);
  const checked = await purgeSafety(old);
  assert.equal(await confirmPurge(checked, answers('1', 'purge', 'y')), false);
  assert.equal(await confirmPurge(checked, answers('1', 'PURGE', 'y')), true);
  assert.deepEqual(await purgeBatches(checked), { batches: 1, files: 1, held: 0 });
  assert.equal(listBatches(q).length, 0);
});

test('purge keeps a quarantined copy whose keeper is gone', async (t) => {
  const { report, q, photos } = setup(t);
  await applyPlan(planFromReport(report), { quarantine: q });
  fs.rmSync(path.join(photos, 'beach.jpg'));
  const checked = await purgeSafety(purgeCandidates(q, 0, Date.now() + 1000));
  assert.equal(checked[0].safe.length, 0);
  assert.equal(checked[0].held.length, 1);
  assert.equal(await confirmPurge(checked, answers('0', 'PURGE', 'y')), false, 'nothing safe to purge');
  assert.equal(listBatches(q).length, 1);
});

test('purge checks each keeper again right before deleting', async (t) => {
  const { report, q, photos } = setup(t);
  await applyPlan(planFromReport(report), { quarantine: q });
  const checked = await purgeSafety(purgeCandidates(q, 0, Date.now() + 1000));
  assert.equal(checked[0].safe.length, 1);
  fs.rmSync(path.join(photos, 'beach.jpg'));
  assert.deepEqual(await purgeBatches(checked), { batches: 1, files: 0, held: 1 });
  assert.equal(listBatches(q).length, 1);
});

test('a keeper reached through a symlink is never moved as its own duplicate', async (t) => {
  const { report, q, photos, scratch } = setup(t);
  const plan = planFromReport(report);
  // After the scan, replace scratch with a link to photos, so the "copy" path now names the keeper.
  const copyName = path.basename(plan.items[0].paths[0]);
  fs.renameSync(path.join(photos, 'beach.jpg'), path.join(photos, copyName));
  fs.rmSync(scratch, { recursive: true });
  fs.symlinkSync(photos, scratch);
  plan.items[0].keeper = path.join(photos, copyName);
  const r = await applyPlan(plan, { quarantine: q });
  assert.equal(r.moved, 0);
  assert.ok(fs.existsSync(path.join(photos, copyName)));
});

test('a hardlink of the keeper is never moved', async (t) => {
  const { report, q, photos, scratch } = setup(t);
  const plan = planFromReport(report);
  fs.rmSync(plan.items[0].paths[0]);
  fs.linkSync(path.join(photos, 'beach.jpg'), plan.items[0].paths[0]);
  const r = await applyPlan(plan, { quarantine: q });
  assert.equal(r.moved, 0);
  assert.ok(fs.existsSync(path.join(scratch, 'beach copy.jpg')));
});

test('a quarantine folder inside a scanned root is refused, and scans skip quarantine folders', async (t) => {
  const { report, scratch, base, photos, vault } = setup(t);
  await assert.rejects(applyPlan(planFromReport(report), { quarantine: path.join(scratch, 'q') }), /overlaps/);
  await assert.rejects(applyPlan(planFromReport(report), { quarantine: base }), /overlaps/);
  assert.ok(fs.existsSync(path.join(scratch, 'beach copy.jpg')));
  const q = path.join(base, 'quarantine');
  await applyPlan(planFromReport(report), { quarantine: q });
  const r = spawnSync(process.execPath, [cli, 'scan', '--root', photos, '--root', q, '--root', vault, '--role', 'backup', '--details', '--hash-all', '--out', path.join(base, 'scan2')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const again = planFromReport(JSON.parse(fs.readFileSync(path.join(base, 'scan2', 'report.json'), 'utf8')));
  assert.equal(again.files, 0, 'quarantined copies are never seen again');
});

test('a pending entry left by a crash is still restorable', async (t) => {
  const { report, q, scratch } = setup(t);
  const r = await applyPlan(planFromReport(report), { quarantine: q });
  const mf = path.join(r.dir, 'manifest.json');
  const m = JSON.parse(fs.readFileSync(mf, 'utf8'));
  m.entries[0].pending = true;
  fs.writeFileSync(mf, JSON.stringify(m));
  const back = await restoreBatch(r.dir);
  assert.equal(back.restored, 1);
  assert.ok(fs.existsSync(path.join(scratch, 'beach copy.jpg')));
});

test('clean without --apply changes nothing, and --apply without a terminal refuses', async (t) => {
  const { scratch, base, q } = setup(t);
  const rep = path.join(base, 'scan', 'report.json');
  const dry = spawnSync(process.execPath, [cli, 'clean', '--report', rep], { encoding: 'utf8' });
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /Dry run: 1 files/);
  const noTty = spawnSync(process.execPath, [cli, 'clean', '--report', rep, '--apply', '--quarantine', q], { encoding: 'utf8', input: '1\nMOVE\ny\n' });
  assert.equal(noTty.status, 1);
  assert.match(noTty.stderr, /interactive terminal/);
  assert.ok(fs.existsSync(path.join(scratch, 'beach copy.jpg')));
  assert.equal(await cleanMain(['--report', rep, '--apply', '--quarantine', q], answers('1', 'MOVE', 'no')), 1);
  assert.ok(fs.existsSync(path.join(scratch, 'beach copy.jpg')));
});

test('hardlink action keeps every path working, and restore puts the original back', async (t) => {
  const { report, q, scratch, photos } = setup(t);
  const dup = path.join(scratch, 'beach copy.jpg');
  const r = await applyPlan(planFromReport(report), { quarantine: q, action: 'hardlink' });
  assert.equal(r.moved, 1);
  const a = fs.statSync(dup), b = fs.statSync(path.join(photos, 'beach.jpg'));
  assert.equal(a.ino, b.ino, 'the duplicate path is now a hardlink to the keeper');
  assert.equal(fs.readdirSync(scratch).filter((n) => n.startsWith('.sweepalome-link-')).length, 0);
  assert.equal(listBatches(q)[0].entries[0].replacedWith, 'hardlink');
  const back = await restoreBatch(r.dir);
  assert.equal(back.restored, 1);
  assert.notEqual(fs.statSync(dup).ino, b.ino, 'the original file is back, not the link');
});

test('reflink action skips cleanly where the drive cannot reflink', async (t) => {
  const { report, q, scratch } = setup(t);
  const before = fs.statSync(path.join(scratch, 'beach copy.jpg')).ino;
  const r = await applyPlan(planFromReport(report), { quarantine: q, action: 'reflink' });
  if (r.moved) return; // this drive supports reflinks
  assert.equal(r.skipped, 1);
  assert.equal(fs.statSync(path.join(scratch, 'beach copy.jpg')).ino, before, 'nothing changed');
  assert.equal(fs.readdirSync(scratch).filter((n) => n.startsWith('.sweepalome-link-')).length, 0);
});

test('unknown actions are refused', async (t) => {
  const { report, q } = setup(t);
  assert.deepEqual(ACTIONS, ['quarantine', 'hardlink', 'reflink']);
  await assert.rejects(applyPlan(planFromReport(report), { quarantine: q, action: 'delete' }), /Unknown action/);
});

test('backup copies are only planned with --touch-backups, and at least 2 copies always survive', async (t) => {
  const { report, base, photos, vault } = setup(t);
  assert.equal(planFromReport(report).backupFiles, 0);
  // Three copies (keeper, scratch, vault). Moving scratch leaves 2, so the backup stays at min 2.
  assert.equal(planFromReport(report, { touchBackups: true }).backupFiles, 0);
  assert.throws(() => planFromReport(report, { touchBackups: true, minCopies: 1 }), /2 or more/);
  // A second backup copy lets one go.
  fs.copyFileSync(path.join(vault, 'beach.jpg'), path.join(vault, 'beach again.jpg'));
  const r = spawnSync(process.execPath, [cli, 'scan', '--root', photos, '--role', 'primary', '--root', vault, '--role', 'backup',
    '--machine', 'pc', '--details', '--hash-all', '--out', path.join(base, 'scan3')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const rep3 = JSON.parse(fs.readFileSync(path.join(base, 'scan3', 'report.json'), 'utf8'));
  const plan = planFromReport(rep3, { touchBackups: true });
  assert.equal(plan.backupFiles, 1);
  assert.equal(await confirmApply(plan, answers('1', 'MOVE', 'nope', 'y')), false, 'BACKUPS must be typed');
  assert.equal(await confirmApply(plan, answers('1', 'MOVE', 'BACKUPS', 'y')), true);
});

test('touch-backups never takes a backup copy that a protect or keepCopies rule covers', async (t) => {
  const { base, photos, vault } = setup(t);
  for (const n of ['b1', 'b2', 'b3']) { fs.mkdirSync(path.join(vault, n)); fs.copyFileSync(path.join(vault, 'beach.jpg'), path.join(vault, n, 'beach.jpg')); }
  fs.rmSync(path.join(vault, 'beach.jpg'));
  const rules = path.join(base, 'rules.json');
  fs.writeFileSync(rules, JSON.stringify({ protect: ['**/b1/**'], keepCopies: ['**/b2/**'] }));
  const r = spawnSync(process.execPath, [cli, 'scan', '--root', photos, '--role', 'primary', '--root', vault, '--role', 'backup',
    '--machine', 'pc', '--details', '--hash-all', '--rules', rules, '--out', path.join(base, 'scan4')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const plan = planFromReport(JSON.parse(fs.readFileSync(path.join(base, 'scan4', 'report.json'), 'utf8')), { touchBackups: true });
  const moved = plan.items.flatMap((i) => i.paths);
  assert.ok(moved.every((p) => !/\/b1\/|\/b2\//.test(p)), moved.join(', '));
  assert.equal(plan.backupFiles, 1, 'only the unprotected b3 copy');
});
