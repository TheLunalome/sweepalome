// Checks that the Rust engine (rust/, binary sweepalome-rs) writes the same catalog rows as
// `sweepalome scan --details --hash-all`. Runs only when SWEEPALOME_RS points at a built binary.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const rs = process.env.SWEEPALOME_RS;
const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));

function tree(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'parity-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const w = (p, data) => { const f = path.join(base, p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); return f; };
  const big = Buffer.alloc(300000); for (let i = 0; i < big.length; i++) big[i] = (i * 7) % 251;
  w('lab/photos/beach.jpg', big);
  w('lab/photos/backups/beach.jpg', big);
  w('lab/Downloads/setup.exe', 'MZ');
  w('lab/downloads/film.mkv', big.subarray(0, 250000));
  w('lab/notes/a.txt', 'same');
  w('lab/notes/b.txt', 'same');
  w('lab/notes/tiny.txt', 'x');
  w('lab/notes/.DS_Store', 'junk');
  w('lab/notes/old.log.1', 'log');
  w('lab/app/node_modules/pkg/index.js', 'skip me');
  w('lab/.zfs/snapshot/s1/beach.jpg', big);
  w('lab/q/.sweepalome-quarantine', '');
  w('lab/q/files/1', big);
  w('lab/keep/originals/raw.dng', 'raw');
  w('lab/empty.bin', '');
  w('lab/notes/old.bak', 'backup junk');
  w('lab/private/secret.txt', 'skipped folder');
  w('lab/ünïcode name.txt', 'unicode');
  if (process.platform !== 'win32') w('lab/back\\slash.txt', 'a backslash is a legal filename character on POSIX');
  try { fs.linkSync(path.join(base, 'lab/notes/a.txt'), path.join(base, 'lab/notes/a-link.txt')); } catch {}
  try { fs.symlinkSync(path.join(base, 'lab/notes/a.txt'), path.join(base, 'lab/notes/link.txt')); } catch {}
  fs.writeFileSync(path.join(base, 'rules.json'), JSON.stringify({
    protect: ['**/originals/**'], keepCopies: ['**/backups/**'], roles: [{ pattern: '**/downloads/**', role: 'downloads' }], minSize: 2,
    junk: ['**/*.bak'], skip: ['**/private'],
  }));
  return base;
}

const rows = (file) => Object.fromEntries(fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => { const r = JSON.parse(l); return [r.p, r]; }));

test('Rust scan writes the same catalog as the Node scan', { skip: !rs && 'set SWEEPALOME_RS to the sweepalome-rs binary' }, (t) => {
  const base = tree(t);
  const lab = path.join(base, 'lab');
  const node = spawnSync(process.execPath, [cli, 'scan', '--root', lab, '--role', 'primary', '--machine', 'pc', '--details', '--hash-all',
    '--chunk', '65536', '--rules', path.join(base, 'rules.json'), '--out', path.join(base, 'node')], { encoding: 'utf8' });
  assert.equal(node.status, 0, node.stderr);
  const r = spawnSync(rs, ['--root', `${path.join(base, 'x', '..', 'lab')}${path.sep}:primary`, '--machine', 'pc', '--chunk', '65536', '--rules', path.join(base, 'rules.json'), '--out', path.join(base, 'rust')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const a = rows(path.join(base, 'node', 'catalog.jsonl'));
  const b = rows(path.join(base, 'rust', 'catalog.jsonl'));
  assert.deepEqual(Object.keys(b).sort(), Object.keys(a).sort(), 'same files listed');
  for (const p of Object.keys(a)) assert.deepEqual(b[p], a[p], `row for ${p}`);
  assert.ok(Object.keys(a).some((p) => p.endsWith('beach.jpg') && a[p].ph), 'big files carry a partial hash');
  // The Node merge reads the Rust catalog unchanged.
  const m = spawnSync(process.execPath, [cli, 'merge', '--out', path.join(base, 'merged'), path.join(base, 'rust', 'catalog.jsonl')], { encoding: 'utf8' });
  assert.equal(m.status, 0, m.stderr);
});

test('Rust scan refuses an output folder inside a root', { skip: !rs && 'set SWEEPALOME_RS' }, (t) => {
  const base = tree(t);
  const r = spawnSync(rs, ['--root', path.join(base, 'lab'), '--out', path.join(base, 'lab', 'out')], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /inside a scanned folder/);
});

test('Rust scan refuses an output folder that reaches into a root through ..', { skip: !rs && 'set SWEEPALOME_RS' }, (t) => {
  const base = tree(t);
  const r = spawnSync(rs, ['--root', path.join(base, 'lab'), '--out', path.join(base, 'nope', '..', 'lab', 'out')], { encoding: 'utf8' });
  assert.equal(r.status, 1, r.stderr);
  assert.ok(!fs.existsSync(path.join(base, 'lab', 'out')));
  assert.ok(!fs.existsSync(path.join(base, 'nope')));
});

test('Rust rescan with --previous reuses unchanged hashes and rehashes changed files', { skip: !rs && 'set SWEEPALOME_RS' }, (t) => {
  const base = tree(t);
  const lab = path.join(base, 'lab');
  const scan = (out, prev) => spawnSync(rs, ['--root', lab, '--machine', 'pc', '--out', path.join(base, out), ...(prev ? ['--previous', path.join(base, prev, 'catalog.jsonl')] : [])], { encoding: 'utf8' });
  assert.equal(scan('one').status, 0);
  const edited = path.join(lab, 'notes', 'b.txt');
  fs.writeFileSync(edited, 'changed now');
  fs.utimesSync(edited, new Date(), new Date(Date.now() + 5000));
  const r = scan('two', 'one');
  assert.equal(r.status, 0, r.stderr);
  const three = scan('three');
  assert.equal(three.status, 0, three.stderr);
  const a = rows(path.join(base, 'two', 'catalog.jsonl')), b = rows(path.join(base, 'three', 'catalog.jsonl'));
  assert.deepEqual(a, b, 'a cached rescan matches a fresh one');
  const sum = JSON.parse(fs.readFileSync(path.join(base, 'two', 'summary.json'), 'utf8'));
  assert.ok(sum.reusedHashes > 5, `reused ${sum.reusedHashes}`);
  assert.notEqual(a[edited.split(path.sep).join('/')]?.h ?? a[edited]?.h, rows(path.join(base, 'one', 'catalog.jsonl'))[edited]?.h);
});

test('Rust rescan never reuses hashes from another machine label', { skip: !rs && 'set SWEEPALOME_RS' }, (t) => {
  const base = tree(t);
  const lab = path.join(base, 'lab');
  assert.equal(spawnSync(rs, ['--root', lab, '--machine', 'driveA', '--out', path.join(base, 'a')]).status, 0);
  const r = spawnSync(rs, ['--root', lab, '--machine', 'driveB', '--out', path.join(base, 'b'), '--previous', path.join(base, 'a', 'catalog.jsonl')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(fs.readFileSync(path.join(base, 'b', 'summary.json'), 'utf8')).reusedHashes, 0);
});
