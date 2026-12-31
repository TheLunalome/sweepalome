import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fromHashdeep } from '../src/import.mjs';
import { mergeCatalogs } from '../src/lib.mjs';

const H = (c) => c.repeat(64);
const sample = [
  '%%%% HASHDEEP-1.0',
  '%%%% size,md5,sha256,filename',
  '## Invoked from: /example',
  '## ',
  `10,${'a'.repeat(32)},${H('1')},/drive/photos/a, with comma.jpg`,
  `20,${'b'.repeat(32)},${H('2')},D:\\backup\\b.jpg`,
  'not,a,valid,row',
  `10,${'a'.repeat(32)},${H('1')},/drive/photos/a, with comma.jpg`,
  '',
].join('\n');

test('hashdeep rows become catalog files, commas in names and Windows paths included', () => {
  const { files, skipped, repeated } = fromHashdeep('\uFEFF' + sample.replace(/\n/g, '\r\n'), { machine: 'usb', role: 'backup' });
  assert.equal(skipped, 1);
  assert.equal(repeated, 1);
  assert.deepEqual(files.map((f) => [f.path, f.size, f.hash, f.machine, f.role]), [
    ['/drive/photos/a, with comma.jpg', 10, H('1'), 'usb', 'backup'],
    ['D:/backup/b.jpg', 20, H('2'), 'usb', 'backup'],
  ]);
  assert.notEqual(files[0].id, files[1].id);
});

test('one file written two ways by hashdeep counts once', () => {
  const rows = [`5,${H('3')},./usb/x.jpg`, `5,${H('3')},usb/x.jpg`, `6,${H('4')},c:\\a\\y.jpg`, `6,${H('4')},C:/a/y.jpg`];
  const { files, repeated } = fromHashdeep(['%%%% HASHDEEP-1.0', '%%%% size,sha256,filename', ...rows].join('\n'), { machine: 'x' });
  assert.deepEqual(files.map((f) => f.path), ['usb/x.jpg', 'C:/a/y.jpg']);
  assert.equal(repeated, 2);
});

test('rejects files that are not hashdeep or lack sha256', () => {
  assert.throws(() => fromHashdeep('hello', { machine: 'x' }), /Not a hashdeep file/);
  assert.throws(() => fromHashdeep('%%%% HASHDEEP-1.0\n%%%% size,md5,filename\n', { machine: 'x' }), /no size or sha256/);
  assert.throws(() => fromHashdeep(sample + '%%%% HASHDEEP-1.0\n', { machine: 'x' }), /more than one hashdeep run/);
});

test('an imported drive matches a scanned machine in merge', () => {
  const { files } = fromHashdeep(sample, { machine: 'usb' });
  const scanned = { p: '/nas/a.jpg', s: 10, m: 1, id: '1:1', n: 1, r: 'primary', mc: 'nas', h: H('1') };
  const rows = [scanned, ...files.map((f) => ({ p: f.path, s: f.size, m: 0, id: f.id, n: 1, r: f.role, mc: f.machine, h: f.hash }))];
  const m = mergeCatalogs(rows);
  assert.equal(m.duplicates.crossMachine, 1);
});

test('import CLI writes a private catalog and a number-only summary', (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'import-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  fs.writeFileSync(path.join(base, 'sums.txt'), sample);
  const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
  const r = spawnSync(process.execPath, [cli, 'import', '--from', 'hashdeep', '--machine', 'usb', '--out', 'out', 'sums.txt'], { cwd: base, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(fs.readdirSync(path.join(base, 'out')).sort(), ['catalog.jsonl', 'summary.json']);
  const summary = JSON.parse(fs.readFileSync(path.join(base, 'out', 'summary.json'), 'utf8'));
  assert.deepEqual(summary, { tool: 'sweepalome-import', from: 'hashdeep', files: 2, skipped: 1, repeated: 1 });
  assert.doesNotMatch(fs.readFileSync(path.join(base, 'out', 'summary.json'), 'utf8'), /drive|backup/);
  const bad = spawnSync(process.execPath, [cli, 'import', '--from', 'fclones', '--machine', 'x', '--out', 'o2', 'sums.txt'], { cwd: base, encoding: 'utf8' });
  assert.equal(bad.status, 1);
});
