import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { planFromReport, applyPlan, restoreBatch, listBatches, purgeCandidates, purgeBatches, confirmApply, confirmPurge, cleanMain } from '../src/clean.mjs';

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
  assert.equal(await confirmPurge(old, answers('1', 'purge', 'y')), false);
  assert.equal(await confirmPurge(old, answers('1', 'PURGE', 'y')), true);
  assert.deepEqual(purgeBatches(old), { batches: 1, files: 1 });
  assert.equal(listBatches(q).length, 0);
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
