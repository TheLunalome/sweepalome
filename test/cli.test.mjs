import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mergeCatalogs, catalogRow } from '../src/lib.mjs';
import { prepareOutDir, literal } from '../src/out.mjs';
import { parseArgs } from '../src/scan.mjs';

function sample(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sample space-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, 'example-private');
  fs.mkdirSync(root);
  for (const f of ['one.tmp', 'two.txt']) fs.writeFileSync(path.join(root, f), 'sample text');
  const run = (cli, ...args) => spawnSync(process.execPath,
    [fileURLToPath(new URL('../src/' + cli + '.mjs', import.meta.url)), ...args],
    { cwd: base, encoding: 'utf8' });
  return { root, base, run };
}

test('default report contains only numbers, even when labels and filenames are supplied', t => {
  const { root, base, run } = sample(t);
  const result = run('scan', '--root', root, '--out', 'out', '--machine', 'secret-label');
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stderr + result.stdout, /example-private|secret-label|one\.tmp/);
  assert.deepEqual(fs.readdirSync(path.join(base,'out')), ['summary.json']);
  const summary = JSON.parse(fs.readFileSync(path.join(base,'out','summary.json')));
  assert.equal(summary.groups, 1);
  assert.ok(Object.values(summary).every(Number.isFinite));
});

test('two labeled detail scans merge, repeated device labels fail', t => {
  const { root, base, run } = sample(t);
  for (const machine of ['left','right']) {
    const result = run('scan', '--root', root, '--out', machine, '--machine', machine, '--details', '--hash-all');
    assert.equal(result.status, 0, result.stderr);
  }
  const catalog = 'left/catalog.jsonl';
  assert.equal(run('merge', '--out', 'bad', catalog, catalog).status, 1);
  const result = run('merge','--out','merged',catalog,'right/catalog.jsonl');
  assert.equal(result.status, 0, result.stderr);
  const data = JSON.parse(fs.readFileSync(path.join(base,'merged','merge.json')));
  assert.equal(data.duplicates.crossMachine, 1);
  assert.ok(data.groups[0].copies.some(c => c.status === 'review'));
});

test('output cannot enter a scan via junction, symlink or dot-prefixed name', t => {
  const {base,root} = sample(t);
  const link = path.join(base,'alias');
  fs.symlinkSync(root, link, process.platform === 'win32' ? 'junction' : 'dir');
  for (const p of [path.join(link,'out'), path.join(root,'..notes')]) {
    assert.throws(() => prepareOutDir(p,[{path:root}]), /inside/);
    assert.ok(!fs.existsSync(p));
  }
  assert.throws(() => prepareOutDir(path.join(base,'out'),[{path:root},{path:root}]), /Overlapping/);
});

test('invalid hashing limits fail before scanning', () => {
  for (const flag of ['--jobs','--chunk','--min-size'])
    for (const n of ['-2','0','NaN','1.5']) assert.throws(() => parseArgs([flag,n]), /Invalid/);
});

test('catalog preserves incomplete reads and shared storage', () => {
  const file = {size: 10, hash:'a'.repeat(64), id:'1:1', path:'/a', nlink:1, role:'primary'};
  for (const state of ['changed','unreadable','sharedBlocks']) {
    const other = {...file,id:'1:2',path:'/b',role:'unknown',[state]:true};
    const merged = mergeCatalogs([file, other].map(catalogRow));
    assert.equal(merged.duplicates.reclaimableBytes,0);
  }
});

test('Markdown renders user strings as literal text', () => {
  assert.doesNotMatch(literal('x\n![test](sample) <img>'), /\n|!\[|<img>/);
});

test('merge summary reports coverage without writing private details', t => {
  const { root, base, run } = sample(t);
  fs.writeFileSync(path.join(root, 'unique.txt'), 'different size');
  for (const machine of ['private-left', 'private-right']) {
    const scan = run('scan', '--root', root, '--out', machine, '--machine', machine, '--details');
    assert.equal(scan.status, 0, scan.stderr);
  }
  const result = run('merge', '--summary-only', '--out', 'summary',
    'private-left/catalog.jsonl', 'private-right/catalog.jsonl');
  assert.equal(result.status, 0, result.stderr);
  const dir = path.join(base, 'summary');
  assert.deepEqual(fs.readdirSync(dir), ['summary.json']);
  const raw = fs.readFileSync(path.join(dir, 'summary.json'), 'utf8');
  assert.doesNotMatch(raw + result.stderr + result.stdout, /private-|example-private|one\.tmp|[a-f0-9]{64}/);
  const data = JSON.parse(raw);
  assert.ok(Object.values(data).every(Number.isFinite));
  assert.equal(data.machines, 2);
  assert.equal(data.files, 6);
  assert.equal(data.unhashed, 2);
  assert.equal(data.groups, 1);
  assert.equal(data.crossMachine, 1);
  assert.ok('singleCopyFiles' in data && 'singleCopyUnsure' in data);
});

test('single entry point runs scan and merge and reports its version', t => {
  const { root, base, run } = sample(t);
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const v = run('cli', '--version');
  assert.equal(v.status, 0, v.stderr);
  assert.equal(v.stdout.trim(), pkg.version);
  assert.equal(run('cli', 'unknown-command').status, 2);
  const s = run('cli', 'scan', '--root', root, '--out', 'one', '--machine', 'a', '--details', '--hash-all');
  assert.equal(s.status, 0, s.stderr);
  const m = run('cli', 'merge', '--summary-only', '--out', 'totals', path.join(base, 'one', 'catalog.jsonl'));
  assert.equal(m.status, 0, m.stderr);
  assert.deepEqual(fs.readdirSync(path.join(base, 'totals')), ['summary.json']);
});

test('runs through a symlinked bin, as npm installs it, and merge has --help', t => {
  const { base } = sample(t);
  const h = spawnSync(process.execPath, [fileURLToPath(new URL('../src/cli.mjs', import.meta.url)), 'merge', '--help'], { encoding: 'utf8' });
  assert.equal(h.status, 0);
  assert.match(h.stdout, /Usage: sweepalome merge/);
  if (process.platform === 'win32') return;
  const link = path.join(base, 'sweepalome-link.mjs');
  fs.symlinkSync(fileURLToPath(new URL('../src/cli.mjs', import.meta.url)), link);
  const v = spawnSync(process.execPath, [link, '--version'], { encoding: 'utf8' });
  assert.equal(v.status, 0, v.stderr);
  assert.match(v.stdout, /^\d+\.\d+\.\d+/);
});

test('merge lists files that exist on only one machine', () => {
  const row = (mc, p, h, size = 100) => catalogRow({ path: p, size, mtimeMs: 1, id: `${mc}:${p}`, nlink: 1, role: 'unknown', machine: mc, hash: h });
  const m = mergeCatalogs([
    row('nas', '/photos/a.jpg', 'a'.repeat(64)),
    row('usb', '/old/a renamed.jpg', 'a'.repeat(64)),
    row('nas', '/photos/only-here.jpg', 'b'.repeat(64), 500),
    row('nas', '/photos/only-here copy.jpg', 'b'.repeat(64), 500),
    row('usb', '/old/only-usb.mov', 'c'.repeat(64), 900),
  ]);
  assert.equal(m.singleCopies.files, 2, 'two contents live on one machine only; a copy on the same drive does not count');
  assert.equal(m.singleCopies.bytes, 1400);
  assert.deepEqual(m.singleCopies.byMachine.map((x) => [x.machine, x.files]), [['usb', 1], ['nas', 1]]);
  assert.equal(m.singleCopies.biggest[0].path, '/old/only-usb.mov');
  assert.equal(m.singleCopies.biggest[1].copiesOnThatDrive, 2);
});

test('single copies count unhashed files by size, and flag unsure ones', () => {
  const row = (mc, p, size, h = '', extra = {}) => catalogRow({ path: p, size, mtimeMs: 1, id: `${mc}:${p}`, nlink: 1, role: 'unknown', machine: mc, hash: h, ...extra });
  const m = mergeCatalogs([
    row('nas', '/a', 777),                       // unhashed, no 777-byte file elsewhere: certain
    row('nas', '/b', 300, 'b'.repeat(64)),       // hashed, but usb has an unhashed 300-byte file: unsure
    row('usb', '/c', 300),                       // unhashed, nas has a 300-byte file: unsure
    row('usb', '/Thumbs.db', 50, '', { junk: 'os-litter' }),
  ]);
  assert.equal(m.singleCopies.files, 1);
  assert.equal(m.singleCopies.biggest[0].path, '/a');
  assert.equal(m.singleCopies.unsure, 2);
});
