// Sweepalome scanner tests: finds duplicates and junk, respects keep rules, and changes nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  globToRegex, compileRules, junkKindOf, parseFilefrag, scan, mergeCatalogs, planGroup, copiesOf, partialHash,
} from '../src/lib.mjs';
import { prepareOutDir, writeReport } from '../src/out.mjs';
import { parseArgs } from '../src/scan.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const toolDir = path.join(here, '..', 'src');

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'sweepalome-')); }
function put(root, rel, data) {
  const f = path.join(root, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, data);
  return f;
}
// path, size, mtime, inode and content hash of every entry, to prove a scan changed nothing.
function snapshot(root) {
  const rows = [];
  const stack = [root];
  while (stack.length) {
    const d = stack.pop();
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const f = path.join(d, e.name);
      const st = fs.lstatSync(f);
      if (e.isSymbolicLink()) rows.push(['L', f, fs.readlinkSync(f)]);
      else if (e.isDirectory()) { rows.push(['D', f, st.mtimeMs]); stack.push(f); }
      else rows.push(['F', f, st.size, st.mtimeMs, st.ino, st.nlink, crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')]);
    }
  }
  return JSON.stringify(rows);
}

const big = (seed, n = 300000) => { const b = Buffer.alloc(n); for (let i = 0; i < n; i++) b[i] = (i * 31 + seed) & 255; return b; };

function buildTree() {
  const root = tmp();
  const movie = big(7);
  put(root, 'media/movies/Film (2024)/Film.mkv', movie);
  put(root, 'Downloads/Film.mkv', movie);
  put(root, 'Backups/Film.mkv', movie);
  put(root, 'scratch/old/Film copy.mkv', movie);
  // Same size, differs only in the middle: the partial hash matches, the full hash does not.
  const twin = Buffer.from(movie); twin[150000] ^= 0xff;
  put(root, 'scratch/Film-twin.mkv', twin);
  // A hardlink: one copy, two names.
  const a = put(root, 'docs/report.pdf', big(3, 5000));
  fs.linkSync(a, path.join(root, 'docs/report-link.pdf'));
  // Small duplicates under the partial-hash size.
  put(root, 'docs/notes.txt', 'same words');
  put(root, 'docs/archive/notes.txt', 'same words');
  put(root, 'Pictures/Family/notes.txt', 'same words');
  // Junk.
  put(root, 'Pictures/Thumbs.db', 'x');
  put(root, 'Downloads/setup.crdownload', 'partial');
  put(root, 'torrents/Show.S01E01/Show.S01E01.mkv.exe', 'MZ fake');
  put(root, 'tools/app.exe', 'MZ real tool');
  put(root, 'code/app/node_modules/pkg/index.js', 'module.exports = 1');
  put(root, 'code/app/node_modules/pkg/big.js', big(9, 2000));
  // Things that must never be read.
  put(root, '.zfs/snapshot/daily/Film.mkv', movie);
  put(root, 'pbs/.chunks/0001/abcd', movie);
  fs.symlinkSync(path.join(root, 'media'), path.join(root, 'media-link'), process.platform === 'win32' ? 'junction' : 'dir');
  return root;
}

const RULES = {
  protect: ['**/Pictures/Family/**'],
  roles: [
    { pattern: '**/media/**', role: 'media' },
    { pattern: '**/Downloads/**', role: 'downloads' },
    { pattern: '**/Backups/**', role: 'backup' },
    { pattern: '**/scratch/**', role: 'scratch' },
  ],
};

test('globs match folders, files and case-insensitively', () => {
  assert.ok(globToRegex('**/.zfs/**').test('/tank/.zfs/snapshot/a'));
  assert.ok(globToRegex('**/.zfs/**').test('/tank/.zfs/'));
  assert.ok(!globToRegex('**/.zfs/**').test('/tank/zfs/a'));
  assert.ok(globToRegex('**/Thumbs.db').test('C:/sample/Pictures/thumbs.db'));
  assert.ok(globToRegex('**/*.log.[0-9]').test('/var/log/syslog.log.1'));
  assert.ok(!globToRegex('docs/*.txt').test('docs/a/b.txt'));
  assert.ok(globToRegex('docs/**').test('docs/a/b.txt'));
  assert.ok(globToRegex('/proc/**').test('/proc/1/maps'));
});

test('junk kinds and suspicious executables only in download or media folders', () => {
  const r = compileRules({});
  assert.equal(junkKindOf(r, '/x/torrents/Show/Show.mkv.exe'), 'suspicious-executable');
  assert.equal(junkKindOf(r, '/x/tools/app.exe'), '');
  assert.equal(junkKindOf(r, '/x/a/.DS_Store'), 'os-litter');
  assert.equal(junkKindOf(r, '/x/a/file.part'), 'partial-download');
  assert.equal(junkKindOf(r, '/x/a/~$report.docx'), 'temp');
  assert.throws(() => compileRules({ roles: [{ pattern: '**', role: 'gold' }] }), /Unknown role/);
});

test('scan finds duplicates in stages, keeps the right copy and changes nothing', async () => {
  const root = buildTree();
  const before = snapshot(root);
  const { report, files } = await scan({ roots: [{ path: root }], rules: RULES, machine: 'test', chunk: 4096 });
  assert.equal(snapshot(root), before, 'the scan must not change any file');
  assert.equal(report.readOnly, true);

  const film = report.groups.find((g) => g.copies.some((c) => c.paths[0].endsWith('Film (2024)/Film.mkv')));
  assert.ok(film, 'movie group found');
  assert.equal(film.copyCount, 4, 'twin with a changed middle byte is not a duplicate');
  const st = Object.fromEntries(film.copies.map((c) => [c.paths[0].replace(root.replace(/\\/g, '/') + '/', ''), c.status]));
  assert.equal(st['media/movies/Film (2024)/Film.mkv'], 'keep');
  assert.equal(st['Backups/Film.mkv'], 'backup');
  assert.equal(st['Downloads/Film.mkv'], 'relink');
  assert.equal(st['scratch/old/Film copy.mkv'], 'toss');
  assert.equal(film.reclaimableBytes, 2 * 300000);
  assert.ok(!files.some((f) => f.path.endsWith('Film-twin.mkv') && f.hash && film.hash === f.hash));

  // Hardlinks are one copy, not a duplicate.
  assert.ok(!report.groups.some((g) => g.copies.some((c) => c.paths.some((p) => p.endsWith('report.pdf')))));
  assert.ok(report.hardlinks.top.some((h) => h.paths.some((p) => p.endsWith('report-link.pdf'))));

  // Small files: protected copy is never a toss candidate.
  const notes = report.groups.find((g) => g.copies.some((c) => c.paths[0].endsWith('docs/notes.txt')));
  assert.equal(notes.copyCount, 3);
  for (const c of notes.copies) if (c.paths[0].includes('Pictures/Family')) assert.notEqual(c.status, 'toss');

  // Skipped areas and symlinks are never read.
  assert.ok(!files.some((f) => f.path.includes('/.zfs/') || f.path.includes('/.chunks/') || f.path.includes('media-link')));
  assert.ok(report.totals.symlinks >= 1);

  // Junk.
  const kinds = report.junk.byKind;
  assert.equal(kinds['os-litter'].count, 1);
  assert.equal(kinds['partial-download'].count, 1);
  assert.equal(kinds['suspicious-executable'].count, 1);
  const nm = report.junk.items.find((j) => j.kind === 'rebuildable');
  assert.ok(nm.path.endsWith('node_modules'));
  assert.equal(nm.files, 2);
  assert.ok(!files.some((f) => f.path.includes('node_modules')), 'node_modules is summed, not read file by file');
});

test('partial hash catches head or tail changes without reading the middle', async () => {
  const root = tmp();
  const a = put(root, 'a.bin', big(1, 100000));
  const b2 = big(1, 100000); b2[99999] ^= 1;
  const b = put(root, 'b.bin', b2);
  assert.notEqual(await partialHash(a, 100000, 4096), await partialHash(b, 100000, 4096));
});

test('report writer refuses an output folder inside a root or one that is not empty', async () => {
  const root = buildTree();
  assert.throws(() => prepareOutDir(path.join(root, 'report'), [{ path: root }]), /inside a scanned folder/);
  const busy = tmp(); fs.writeFileSync(path.join(busy, 'x'), '1');
  assert.throws(() => prepareOutDir(busy, [{ path: root }]), /not empty/);
  const before = snapshot(root);
  const out = prepareOutDir(path.join(tmp(), 'out'), [{ path: root }]);
  const { report, files } = await scan({ roots: [{ path: root }], rules: RULES, machine: 'pc', chunk: 4096 });
  writeReport(out, report, files, true);
  assert.equal(snapshot(root), before);
  assert.deepEqual(fs.readdirSync(out).sort(), ['catalog.jsonl', 'report.json', 'report.md', 'summary.json']);
  const md = fs.readFileSync(path.join(out, 'report.md'), 'utf8');
  assert.match(md, /Read-only scan/);
  assert.match(md, /Suspicious executables/);
  assert.ok(!md.includes('\u2014'), 'no em dashes');
  assert.throws(() => writeReport(out, report, files, true), /EEXIST/);
});

test('source guard: scanner code has no call that deletes, moves or writes into roots', () => {
  const banned = /\b(unlink|unlinkSync|rm|rmSync|rmdir|rmdirSync|rename|renameSync|truncate|truncateSync|copyFile|copyFileSync|symlink|symlinkSync|link|linkSync|cp|cpSync|utimes|utimesSync|chmod|chown)\s*\(/;
  for (const f of ['lib.mjs', 'scan.mjs']) {
    const src = fs.readFileSync(path.join(toolDir, f), 'utf8');
    assert.ok(!banned.test(src), `${f} must not change files`);
    assert.ok(!/writeFile|appendFile|createWriteStream|openSync\(/.test(src), `${f} must not write`);
  }
  for (const f of ['out.mjs', 'merge.mjs']) {
    const src = fs.readFileSync(path.join(toolDir, f), 'utf8');
    assert.ok(!banned.test(src), `${f} must not change files`);
    for (const line of src.split('\n').filter((l) => /writeFileSync\(|openSync\(/.test(l))) assert.match(line, /'wx'/, `${f}: every write uses wx: ${line.trim()}`);
  }
  for (const f of fs.readdirSync(toolDir)) assert.ok(!fs.readFileSync(path.join(toolDir, f), 'utf8').includes('\u2014'), `${f}: no em dashes`);
});

test('filefrag output parser counts shared extents', () => {
  const text = `Filesystem type is: 9123683e
File size of /data/a.mkv is 9437184 (2304 blocks of 4096 bytes)
 ext:     logical_offset:        physical_offset: length:   expected: flags:
   0:        0..    1023:     269312..    270335:   1024:             shared
   1:     1024..    2303:     300000..    301279:   1280:     270336: last,shared,eof
/data/a.mkv: 2 extents found`;
  assert.deepEqual(parseFilefrag(text), { extents: 2, shared: 2 });
  assert.deepEqual(parseFilefrag('   0:   0..  9:  10..  19:  10:   last,eof'), { extents: 1, shared: 0 });
});

test('copies with more hardlinks outside the scan free nothing', () => {
  const rules = compileRules({});
  const files = [
    { path: '/a/x.mkv', size: 10, mtimeMs: 1, id: '1:1', nlink: 1, role: 'media' },
    { path: '/b/x.mkv', size: 10, mtimeMs: 2, id: '1:2', nlink: 3, role: 'unknown' },
  ];
  const plan = planGroup(copiesOf(files), rules);
  assert.equal(plan.keeper, '/a/x.mkv');
  assert.equal(plan.copies[1].status, 'linked-elsewhere');
  assert.equal(plan.reclaimableBytes, 0);
});

test('prefer rules choose the keeper', () => {
  const rules = compileRules({ prefer: ['/nas/**'] });
  const files = [
    { path: '/pc/a.jpg', size: 5, mtimeMs: 1, id: '1:1', nlink: 1, role: 'primary' },
    { path: '/nas/a.jpg', size: 5, mtimeMs: 9, id: '2:1', nlink: 1, role: 'unknown' },
  ];
  assert.equal(planGroup(copiesOf(files), rules).keeper, '/nas/a.jpg');
});

test('merge finds the same file across machines and keeps backups', () => {
  const h = 'a'.repeat(64);
  const rows = [
    { p: '/home/me/Pictures/b.jpg', s: 50, m: 1, id: '1:1', n: 1, r: 'primary', mc: 'pc', h },
    { p: '/storage/backup/b.jpg', s: 50, m: 2, id: '1:1', n: 1, r: 'backup', mc: 'nas', h },
    { p: '/data/torrents/b.jpg', s: 50, m: 3, id: '9:9', n: 1, r: 'downloads', mc: 'work', h },
    { p: '/data/other.bin', s: 7, m: 3, id: '9:8', n: 1, r: 'unknown', mc: 'work', h: '' },
  ];
  const m = mergeCatalogs(rows);
  assert.deepEqual(m.machines.sort(), ['nas', 'pc', 'work']);
  assert.equal(m.unhashed, 1);
  assert.equal(m.duplicates.crossMachine, 1);
  const g = m.groups[0];
  assert.equal(g.copyCount, 3, 'same id on two machines is two copies');
  const st = Object.fromEntries(g.copies.map((c) => [c.machine, c.status]));
  assert.deepEqual(st, { pc: 'keep', nas: 'backup', work: 'review' });
});

test('CLI arguments', () => {
  const o = parseArgs(['--root', '/a', '--role', 'media', '--root', '/b', '--out', '/o', '--hash-all', '--min-size', '1024']);
  assert.deepEqual(o.roots, [{ path: '/a', role: 'media' }, { path: '/b', role: 'unknown' }]);
  assert.equal(o.hashAll, true);
  assert.equal(o.rules.minSize, 1024);
  assert.throws(() => parseArgs(['--role', 'media']), /after a --root/);
  assert.throws(() => parseArgs(['--root', '/a', '--role', 'gold']), /Unknown role/);
});

test('include, exclude, presets and max size limit what is listed', async () => {
  const { compileRules, inScope, PRESETS } = await import('../src/lib.mjs');
  const photos = compileRules(PRESETS.photos);
  assert.equal(inScope(photos, '/a/IMG_1.JPG', 10), true);
  assert.equal(inScope(photos, '/a/movie.mkv', 10), false);
  const mixed = compileRules({ include: ['video', '.psd'], exclude: ['mkv'], maxSize: 100 });
  assert.equal(inScope(mixed, '/a/art.psd', 10), true);
  assert.equal(inScope(mixed, '/a/movie.mkv', 10), false);
  assert.equal(inScope(mixed, '/a/movie.mp4', 1000), false);
  assert.throws(() => compileRules({ include: ['nope!'] }), /Unknown kind/);
  assert.equal(inScope(compileRules({}), '/a/noext', 5), true);
});
