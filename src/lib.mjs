// Sweepalome scanner core: a read-only inventory of duplicate files and junk.
// It walks folders with lstat, hashes in stages (size, then head and tail, then the whole file),
// treats hardlinks as one copy, applies keep rules, and suggests what could go.
// It never deletes, moves, renames or writes anything inside a scanned folder. The only writer is
// out.mjs, which writes the report into a new, empty folder outside every scanned root.
// Zero dependencies: Node 22 built-ins only.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// True when this module is the script Node was started with, also through npm's bin symlinks.
export function isDirectRun(moduleUrl) {
  if (!process.argv[1] || !moduleUrl || !String(moduleUrl).startsWith('file:')) return false;
  try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(moduleUrl)); }
  catch { return false; }
}

export const VERSION = 1;
// Marker file at the top of every quarantine folder. Scans skip any folder that holds it.
export const QUARANTINE_MARKER = '.sweepalome-quarantine';

export const ROLES = ['primary', 'media', 'unknown', 'scratch', 'downloads', 'backup'];

// Folders that are never read. Snapshots and backup stores hold copies on purpose, recycle bins are
// already on their way out, and reading PBS chunks would touch their access times, which its
// garbage collection uses to decide what is still in use.
export const DEFAULT_SKIP = [
  '**/.zfs/**', '**/#snapshot/**', '**/@eaDir/**', '**/#recycle/**', '**/.chunks/**',
  '**/.git/objects/**', '**/$RECYCLE.BIN/**', '**/System Volume Information/**',
  '/proc/**', '/sys/**', '/dev/**', '/run/**',
];

// File kinds for include and exclude rules, by extension.
export const FILE_KINDS = {
  photos: ['jpg', 'jpeg', 'png', 'heic', 'heif', 'gif', 'webp', 'tif', 'tiff', 'bmp', 'raw', 'dng', 'cr2', 'cr3', 'nef', 'arw', 'orf', 'rw2', 'raf'],
  video: ['mp4', 'mkv', 'mov', 'avi', 'm4v', 'wmv', 'webm', 'mts', 'm2ts', 'ts', 'mpg', 'mpeg', '3gp'],
  audio: ['mp3', 'flac', 'm4a', 'aac', 'wav', 'ogg', 'opus', 'wma', 'aiff', 'alac'],
  documents: ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp', 'txt', 'md', 'rtf', 'epub'],
  archives: ['zip', '7z', 'rar', 'tar', 'gz', 'tgz', 'xz', 'bz2', 'zst', 'iso', 'dmg'],
  assets: ['psd', 'psb', 'ai', 'eps', 'svg', 'blend', 'fbx', 'obj', 'glb', 'gltf', 'unitypackage', 'uasset', 'ttf', 'otf', 'woff', 'woff2', 'aep', 'prproj', 'drp', 'kra', 'xcf', 'sketch', 'fig'],
  code: ['js', 'mjs', 'ts', 'py', 'rs', 'go', 'java', 'c', 'cpp', 'h', 'cs', 'rb', 'php', 'sh', 'ps1'],
};

// Presets fill in rules before your own rules file, so anything you set wins.
export const PRESETS = {
  safe: {},
  photos: { include: ['photos'] },
  media: { include: ['video', 'audio'], minSize: 1048576 },
  documents: { include: ['documents'] },
  assets: { include: ['assets', 'photos', 'video', 'audio'] },
};

function extSet(list, key) {
  if (!list) return null;
  if (!Array.isArray(list)) throw new Error(`${key} must be a list of kinds or extensions`);
  if (!list.length) return null;
  const out = new Set();
  for (const x of list) {
    const v = String(x).toLowerCase();
    if (FILE_KINDS[v]) FILE_KINDS[v].forEach((e) => out.add(e));
    else if (/^\.?[a-z0-9]+$/.test(v)) out.add(v.replace(/^\./, ''));
    else throw new Error(`Unknown kind or extension "${x}" in ${key}. Kinds: ${Object.keys(FILE_KINDS).join(', ')}`);
  }
  return out;
}

export const DEFAULT_JUNK = [
  { pattern: '**/Thumbs.db', kind: 'os-litter' },
  { pattern: '**/.DS_Store', kind: 'os-litter' },
  { pattern: '**/._*', kind: 'os-litter' },
  { pattern: '**/desktop.ini', kind: 'os-litter' },
  { pattern: '**/*.tmp', kind: 'temp' },
  { pattern: '**/~$*', kind: 'temp' },
  { pattern: '**/*.crdownload', kind: 'partial-download' },
  { pattern: '**/*.part', kind: 'partial-download' },
  { pattern: '**/*.!qB', kind: 'partial-download' },
  { pattern: '**/*.dmp', kind: 'crash-dump' },
  { pattern: '**/*.log.[0-9]', kind: 'old-log' },
  { pattern: '**/*.log.*.gz', kind: 'old-log' },
];

// Whole folders that can be rebuilt. Reported as one item each, never read file by file.
export const DEFAULT_JUNK_DIRS = [
  { pattern: '**/node_modules', kind: 'rebuildable' },
  { pattern: '**/__pycache__', kind: 'rebuildable' },
  { pattern: '**/.pytest_cache', kind: 'rebuildable' },
];

export const DEFAULT_SUSPICIOUS = {
  extensions: ['exe', 'scr', 'lnk', 'bat', 'cmd', 'msi', 'com', 'pif', 'vbs', 'ps1'],
  under: ['**/torrents/**', '**/downloads/**', '**/media/**', '**/tv/**', '**/movies/**', '**/anime/**'],
};

// ---------- paths and globs ----------

export const norm = (p) => String(p || '').replace(/\\/g, '/');

// * matches inside one folder, ** across folders, ? one character. Case is ignored, because a rule
// that protects a folder should still protect it when Windows spells it differently.
export function globToRegex(glob) {
  const g = norm(glob);
  let src = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*') {
      if (g[i + 1] === '*') {
        i++;
        if (g[i + 1] === '/') { i++; src += '(?:.*/)?'; } else src += '.*';
      } else src += '[^/]*';
    } else if (c === '?') src += '[^/]';
    else if (c === '[') {
      const end = g.indexOf(']', i);
      if (end > i) { src += '[' + g.slice(i + 1, end).replace(/\\/g, '\\\\') + ']'; i = end; } else src += '\\[';
    } else src += c.replace(/[.+^${}()|\\]/g, '\\$&');
  }
  return new RegExp('^' + src + '$', 'i');
}

function compileList(list) {
  return (list || []).map((e) => {
    const o = typeof e === 'string' ? { pattern: e } : { ...e };
    o.rx = globToRegex(o.pattern);
    return o;
  });
}
const firstMatch = (list, p) => list.find((e) => e.rx.test(p));
const anyMatch = (list, p) => list.some((e) => e.rx.test(p));

// ---------- rules ----------

// Rules file shape (all keys optional):
// { skip: [glob], protect: [glob], keepCopies: [glob], prefer: [glob], roles: [{pattern, role}],
//   junk: [{pattern, kind}], junkDirs: [{pattern, kind}], suspicious: {extensions, under},
//   minSize: bytes, noDefaults: false }
export function compileRules(raw = {}) {
  const r = raw || {};
  const useDefaults = !r.noDefaults;
  const roles = (r.roles || []).map((x) => {
    if (!ROLES.includes(x.role)) throw new Error(`Unknown role "${x.role}". Use one of: ${ROLES.join(', ')}`);
    return x;
  });
  const sus = { ...DEFAULT_SUSPICIOUS, ...(r.suspicious || {}) };
  return {
    skip: compileList([...(useDefaults ? DEFAULT_SKIP : []), ...(r.skip || [])]),
    protect: compileList(r.protect),
    keepCopies: compileList(r.keepCopies),
    prefer: compileList(r.prefer),
    roles: compileList(roles),
    junk: compileList([...(useDefaults ? DEFAULT_JUNK : []), ...(r.junk || [])]),
    junkDirs: compileList([...(useDefaults ? DEFAULT_JUNK_DIRS : []), ...(r.junkDirs || [])]),
    suspiciousExt: new Set((sus.extensions || []).map((e) => String(e).toLowerCase().replace(/^\./, ''))),
    suspiciousUnder: compileList(sus.under),
    minSize: Number.isFinite(r.minSize) ? r.minSize : 1,
    maxSize: Number.isFinite(r.maxSize) ? r.maxSize : Infinity,
    include: extSet(r.include, 'include'),
    exclude: extSet(r.exclude, 'exclude'),
  };
}

// Whether a file is in scope for the include, exclude and size rules. Out-of-scope files are not listed at all.
export function inScope(rules, p, size) {
  if (size > rules.maxSize) return false;
  if (!rules.include && !rules.exclude) return true;
  const base = p.slice(p.lastIndexOf('/') + 1), dot = base.lastIndexOf('.');
  const ext = dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
  if (rules.exclude && rules.exclude.has(ext)) return false;
  return !rules.include || rules.include.has(ext);
}

export const isSkipped = (rules, p, isDir) => anyMatch(rules.skip, p) || (isDir && anyMatch(rules.skip, p + '/'));
export const isProtected = (rules, p) => anyMatch(rules.protect, p);

export function roleOf(rules, p, rootRole) {
  const m = firstMatch(rules.roles, p);
  return m ? m.role : (rootRole || 'unknown');
}

export function junkKindOf(rules, p) {
  const base = p.slice(p.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  const ext = dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
  if (ext && rules.suspiciousExt.has(ext) && anyMatch(rules.suspiciousUnder, p)) return 'suspicious-executable';
  const m = firstMatch(rules.junk, p);
  return m ? (m.kind || 'junk') : '';
}

// ---------- reading without changing anything ----------

const O_NOATIME = fs.constants.O_NOATIME || 0;

// Opens for reading only. On Linux it asks the kernel not to update the access time, so backup
// tools that look at atime see nothing new. That only works on files you own, so it falls back.
async function openRead(p) {
  if (O_NOATIME) {
    try { return await fsp.open(p, (fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0)) | O_NOATIME); } catch (e) {
      if (e.code !== 'EPERM' && e.code !== 'EINVAL') throw e;
    }
  }
  return fsp.open(p, (fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0)));
}

async function readAt(fh, buf, len, pos) {
  let got = 0;
  while (got < len) {
    const { bytesRead } = await fh.read(buf, got, len - got, pos + got);
    if (!bytesRead) break;
    got += bytesRead;
  }
  return got;
}

// Head and tail of the file. Cheap, and catches most files that share a size but not content.
export async function partialHash(p, size, chunk) {
  const fh = await openRead(p);
  try {
    const h = crypto.createHash('sha256');
    const n = Math.min(chunk, size);
    const buf = Buffer.alloc(Math.max(n, 1));
    h.update(buf.subarray(0, await readAt(fh, buf, n, 0)));
    if (size > chunk) {
      const t = Math.min(chunk, size - chunk);
      h.update(buf.subarray(0, await readAt(fh, buf, t, size - t)));
    }
    h.update('|' + size);
    return h.digest('hex');
  } finally { await fh.close(); }
}

export async function fullHash(p) {
  const fh = await openRead(p);
  try {
    const h = crypto.createHash('sha256');
    const buf = Buffer.alloc(1 << 20);
    let pos = 0;
    for (;;) {
      const got = await readAt(fh, buf, buf.length, pos);
      if (!got) break;
      h.update(buf.subarray(0, got));
      pos += got;
      if (got < buf.length) break;
    }
    return { hash: h.digest('hex'), bytes: pos };
  } finally { await fh.close(); }
}

export async function pool(items, n, fn) {
  let i = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(n, items.length)) }, async () => {
    while (i < items.length) { const k = i++; await fn(items[k], k); }
  });
  await Promise.all(workers);
}

// filefrag -v prints one line per extent; "shared" in the flags means the blocks are shared with
// another file (a reflink or a snapshot). Works on Btrfs and XFS. On ZFS use zpool's bclone numbers.
export function parseFilefrag(text) {
  let extents = 0, shared = 0;
  for (const line of String(text || '').split('\n')) {
    if (!/^\s*\d+:\s/.test(line)) continue;
    extents++;
    if (/\bshared\b/.test(line)) shared++;
  }
  return { extents, shared };
}

function filefrag(p) {
  return new Promise((resolve) => {
    execFile('filefrag', ['-v', '--', p], { timeout: 15000, maxBuffer: 4 << 20 }, (err, stdout) => {
      resolve(err ? null : parseFilefrag(stdout));
    });
  });
}

// ---------- walking ----------

const idOf = (st, p) => (st.ino && st.ino !== 0n ? `${st.dev}:${st.ino}` : `path:${p}`);

export async function walk(roots, rules, opts = {}, log = () => {}) {
  const files = [];
  const junkDirs = [];
  const errors = [];
  const t = { dirs: 0, files: 0, bytes: 0, symlinks: 0, special: 0, skippedDirs: 0, otherFs: 0 };
  for (const root of roots) {
    const rootPath = path.resolve(root.path);
    let rst;
    try { rst = await fsp.lstat(rootPath, { bigint: true }); } catch (e) { errors.push({ path: norm(rootPath), code: e.code || 'ERR' }); continue; }
    if (!rst.isDirectory()) { errors.push({ path: norm(rootPath), code: 'NOTDIR' }); continue; }
    if (isSkipped(rules, norm(rootPath), true)) { t.skippedDirs++; continue; }
    const stack = [rootPath];
    while (stack.length) {
      const dir = stack.pop();
      t.dirs++;
      let entries;
      try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch (e) { errors.push({ path: norm(dir), code: e.code || 'ERR' }); continue; }
      // A Sweepalome quarantine folder holds files that are already on their way out: never read it.
      if (entries.some((e) => e.name === QUARANTINE_MARKER)) { t.skippedDirs++; continue; }
      for (const ent of entries) {
        const full = path.join(dir, ent.name);
        // A backslash is a legal filename character on POSIX.
        const p = path.sep === '/' ? full : norm(full);
        let st;
        try { st = await fsp.lstat(full, { bigint: true }); } catch (e) { errors.push({ path: p, code: e.code || 'ERR' }); continue; }
        if (st.isSymbolicLink()) { t.symlinks++; continue; }
        if (st.isDirectory()) {
          if (isSkipped(rules, p, true)) { t.skippedDirs++; continue; }
          if (!opts.crossFs && st.dev !== rst.dev) { t.otherFs++; continue; }
          const jd = firstMatch(rules.junkDirs, p);
          if (jd) { junkDirs.push({ path: p, kind: jd.kind || 'rebuildable', root: rootPath, rootRole: root.role }); continue; }
          stack.push(full);
          continue;
        }
        if (!st.isFile()) { t.special++; continue; }
        if (isSkipped(rules, p, false)) continue;
        const size = Number(st.size);
        if (!inScope(rules, p, size)) { t.outOfScope = (t.outOfScope || 0) + 1; continue; }
        t.files++; t.bytes += size;
        files.push({
          path: p, size, mtimeMs: Number(st.mtimeMs), id: idOf(st, p), nlink: Number(st.nlink),
          root: norm(rootPath), role: roleOf(rules, p, root.role),
          protected: isProtected(rules, p), junk: junkKindOf(rules, p),
          keepCopy: anyMatch(rules.keepCopies, p),
        });
        if (opts.progressEvery && t.files % opts.progressEvery === 0) log(`walked ${t.files} files`);
      }
    }
  }
  return { files, junkDirs, errors, totals: t };
}

// Size of a rebuildable folder, lstat only.
export async function dirSize(dir) {
  let bytes = 0, count = 0;
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop();
    let entries;
    try { entries = await fsp.readdir(d, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const f = path.join(d, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) { stack.push(f); continue; }
      try { const st = await fsp.lstat(f); bytes += st.size; count++; } catch { /* vanished */ }
    }
  }
  return { bytes, count };
}

// ---------- hashing in stages ----------

export async function hashStages(files, opts = {}, log = () => {}) {
  const chunk = opts.chunk || 65536;
  const jobs = opts.jobs || 4;
  const minSize = opts.minSize ?? 1;
  const stats = { sizeGroups: 0, partialHashed: 0, fullHashed: 0, changed: 0, readErrors: 0, bytesRead: 0 };
  const errors = [];
  // One representative per physical copy: hardlinks share their data, so read it once.
  const reps = new Map();
  for (const f of files) {
    if (f.size < minSize) continue;
    if (!reps.has(f.id)) reps.set(f.id, f);
  }
  const bySize = new Map();
  for (const f of reps.values()) {
    if (!bySize.has(f.size)) bySize.set(f.size, []);
    bySize.get(f.size).push(f);
  }
  let need = [];
  for (const g of bySize.values()) if (g.length > 1 || opts.hashAll) { stats.sizeGroups += g.length > 1 ? 1 : 0; need.push(...g); }

  const safe = async (f, fn) => {
    try { await fn(); } catch (e) { stats.readErrors++; errors.push({ path: f.path, code: e.code || 'READ' }); f.unreadable = true; }
  };
  const check = async (f) => {
    const st = await fsp.lstat(f.path, { bigint: true });
    if (!st.isFile() || idOf(st, f.path) !== f.id || Number(st.size) !== f.size || Number(st.mtimeMs) !== f.mtimeMs) { f.changed = true; stats.changed++; }
  };

  // Stage 2: head and tail, only for files that share a size with another copy.
  const small = (f) => f.size <= chunk * 2;
  await pool(need.filter((f) => !small(f)), jobs, (f) => safe(f, async () => {
    f.partial = await partialHash(f.path, f.size, chunk);
    stats.partialHashed++; stats.bytesRead += Math.min(f.size, chunk * 2);
  }));
  // Stage 3: whole file, for small files and for partial collisions (or everything with --hash-all).
  const byPartial = new Map();
  for (const f of need) {
    if (small(f) || !f.partial) continue;
    const k = f.size + ':' + f.partial;
    if (!byPartial.has(k)) byPartial.set(k, []);
    byPartial.get(k).push(f);
  }
  const full = need.filter((f) => !f.unreadable && (small(f) || opts.hashAll || (byPartial.get(f.size + ':' + f.partial) || []).length > 1));
  await pool(full, jobs, (f) => safe(f, async () => {
    const r = await fullHash(f.path);
    f.hash = r.hash; stats.fullHashed++; stats.bytesRead += r.bytes;
    await check(f);
  }));
  // Every hardlink of a copy gets the copy's hash.
  for (const f of files) {
    const rep = reps.get(f.id);
    if (rep && rep !== f) { f.partial = rep.partial; f.hash = rep.hash; f.changed = rep.changed; f.unreadable = rep.unreadable; }
  }
  log(`hashed: ${stats.partialHashed} partial, ${stats.fullHashed} full`);
  return { stats, errors };
}

// ---------- grouping and keep rules ----------

// Turns files into copies: one copy per physical file (hardlinks of one copy share an id).
export function copiesOf(files) {
  const byId = new Map();
  for (const f of files) {
    const key = (f.machine ? f.machine + '|' : '') + f.id;
    if (!byId.has(key)) byId.set(key, { id: key, machine: f.machine || '', size: f.size, nlink: f.nlink, mtimeMs: f.mtimeMs, paths: [], files: [], sharedBlocks: false });
    const c = byId.get(key);
    c.paths.push(f.path); c.files.push(f);
    if (f.sharedBlocks) c.sharedBlocks = true;
    c.mtimeMs = Math.min(c.mtimeMs, f.mtimeMs);
  }
  return [...byId.values()];
}

const roleRank = (r) => { const i = ROLES.indexOf(r); return i < 0 ? 2 : i; };

// Decides, for one group of identical copies, which copy to keep and what each other copy is.
// Never says "delete": a copy is a toss candidate, a relink candidate, or kept for a stated reason.
export function planGroup(copies, rules) {
  const info = copies.map((c) => {
    const roles = c.files.map((f) => f.role);
    const role = roles.slice().sort((a, b) => roleRank(a) - roleRank(b))[0] || 'unknown';
    const prefer = c.paths.reduce((best, p) => { const i = rules.prefer.findIndex((e) => e.rx.test(p)); return i < 0 ? best : Math.min(best, i); }, Infinity);
    return {
      ...c, role, prefer,
      protected: c.files.some((f) => f.protected),
      intentional: c.files.some((f) => f.keepCopy || f.role === 'backup'),
      depth: c.paths.reduce((best, p) => Math.min(best, p.split('/').length), Infinity),
    };
  });
  info.sort((a, b) => (a.prefer - b.prefer) || (roleRank(a.role) - roleRank(b.role)) || (Number(b.protected) - Number(a.protected))
    || (a.depth - b.depth) || (a.mtimeMs - b.mtimeMs) || (a.paths[0] < b.paths[0] ? -1 : 1));
  const keeper = info[0];
  let reclaimable = 0, kept = 0;
  const out = info.map((c, i) => {
    let status, why;
    if (i === 0) { status = 'keep'; why = 'suggested keeper'; }
    else if (c.intentional) { status = 'backup'; why = 'intentional backup copy (keep rule or backup role)'; }
    else if (c.protected) { status = 'protected'; why = 'matches a protect rule'; }
    else if (c.sharedBlocks) { status = 'shared-blocks'; why = 'blocks already shared (reflink or clone); removing frees little'; }
    else if (c.nlink > c.paths.length) { status = 'linked-elsewhere'; why = `has ${c.nlink - c.paths.length} more hardlink(s) outside the scan; removing these paths frees nothing`; }
    else if (c.machine !== keeper.machine) { status = 'review'; why = 'different machine; verify whether this is a backup'; }
    else if (c.role === 'downloads' && c.id.split(':')[0] === keeper.id.split(':')[0]) { status = 'relink'; why = 'same device as keeper; review whether a hardlink is appropriate'; }
    else { status = 'toss'; why = 'identical to the keeper'; }
    if (status === 'toss' || status === 'relink' || status === 'review') reclaimable += c.size;
    else if (i > 0) kept += c.size;
    const keepCopy = c.files.some((f) => f.keepCopy);
    return { id: c.id, machine: c.machine, status, why, role: c.role, paths: c.paths, size: c.size,
      ...(c.protected ? { protected: true } : {}), ...(keepCopy ? { keepCopy: true } : {}) };
  });
  const verdict = reclaimable > 0 ? 'review' : out.some((c) => c.status === 'backup') ? 'intentional' : 'kept';
  return { keeper: keeper.paths[0], verdict, reclaimableBytes: reclaimable, keptExtraBytes: kept, copies: out };
}

export function duplicateGroups(files, rules) {
  const byHash = new Map();
  for (const f of files) {
    if (!f.hash || f.changed || f.unreadable) continue;
    const k = f.size + ':' + f.hash;
    if (!byHash.has(k)) byHash.set(k, []);
    byHash.get(k).push(f);
  }
  const groups = [];
  for (const [k, fs_] of byHash) {
    const copies = copiesOf(fs_);
    if (copies.length < 2) continue;
    const plan = planGroup(copies, rules);
    groups.push({ key: k, size: fs_[0].size, hash: fs_[0].hash, copyCount: copies.length, pathCount: fs_.length, ...plan });
  }
  groups.sort((a, b) => (b.reclaimableBytes - a.reclaimableBytes) || (b.size - a.size));
  return groups;
}

// Files whose content exists on only one machine or drive: if that drive dies, the file is gone.
// Matched on size plus full hash, so renamed copies elsewhere count as a second copy. A plain scan
// leaves files with a size unique on that machine unhashed, so sizes decide those: a file whose size
// appears on no other machine is certainly a single copy. When a possible match elsewhere has no hash,
// the file is counted as unsure instead.
export function singleCopies(files, rules, limit = 200) {
  const usable = files.filter((f) => !f.changed && !f.unreadable && !f.junk && f.size >= (rules.minSize || 1));
  const machinesBySize = new Map(), unhashedMachinesBySize = new Map();
  const addTo = (map, f) => { if (!map.has(f.size)) map.set(f.size, new Set()); map.get(f.size).add(f.machine); };
  for (const f of usable) { addTo(machinesBySize, f); if (!f.hash) addTo(unhashedMachinesBySize, f); }
  const elsewhere = (map, f) => [...(map.get(f.size) || [])].some((m) => m !== f.machine);
  const byHash = new Map();
  const items = [];
  for (const f of usable) {
    if (!f.hash) { items.push({ f, n: 1, sure: !elsewhere(machinesBySize, f) }); continue; }
    const k = f.size + ':' + f.hash;
    if (!byHash.has(k)) byHash.set(k, []);
    byHash.get(k).push(f);
  }
  for (const fs_ of byHash.values()) {
    if (new Set(fs_.map((f) => f.machine)).size !== 1) continue;
    items.push({ f: fs_[0], n: copiesOf(fs_).length, sure: !elsewhere(unhashedMachinesBySize, fs_[0]) });
  }
  const per = new Map();
  const list = [];
  let count = 0, bytes = 0, unsure = 0, unsureBytes = 0;
  for (const { f, n, sure } of items) {
    if (!sure) { unsure++; unsureBytes += f.size; continue; }
    count++; bytes += f.size;
    const m = per.get(f.machine) || { machine: f.machine, files: 0, bytes: 0 };
    m.files++; m.bytes += f.size; per.set(f.machine, m);
    list.push({ machine: f.machine, path: f.path, size: f.size, copiesOnThatDrive: n });
  }
  list.sort((a, b) => b.size - a.size);
  return { files: count, bytes, unsure, unsureBytes, byMachine: [...per.values()].sort((a, b) => b.bytes - a.bytes), biggest: list.slice(0, limit) };
}

export function hardlinkSets(files) {
  return copiesOf(files).filter((c) => c.paths.length > 1 || c.nlink > c.paths.length)
    .map((c) => ({ id: c.id, size: c.size, nlink: c.nlink, seen: c.paths.length, outside: Math.max(0, c.nlink - c.paths.length), paths: c.paths.slice(0, 20) }))
    .sort((a, b) => b.size - a.size);
}

export async function probeReflinks(groups) {
  if (process.platform !== 'linux') return { probed: 0, note: 'reflink probe runs on Linux only' };
  let probed = 0;
  for (const g of groups) {
    for (const c of g.copies) {
      const r = await filefrag(c.paths[0]);
      probed++;
      if (r && r.shared > 0) c.sharedExtents = r.shared;
    }
  }
  return { probed };
}

// ---------- the whole scan ----------

export async function scan({ roots, rules: rawRules = {}, machine = '', chunk = 65536, jobs = 4, hashAll = false, crossFs = false, probeReflinks: probe = false }, log = () => {}) {
  const rules = compileRules(rawRules);
  const startedAt = new Date().toISOString();
  const w = await walk(roots, rules, { crossFs, progressEvery: 50000 }, log);
  if (machine) for (const f of w.files) f.machine = machine;
  const h = await hashStages(w.files, { chunk, jobs, hashAll, minSize: rules.minSize }, log);
  let groups = duplicateGroups(w.files, rules);
  let reflink = null;
  if (probe) {
    reflink = await probeReflinks(groups);
    const sharedPaths = new Set();
    for (const g of groups) for (const c of g.copies) if (c.sharedExtents) c.paths.forEach((p) => sharedPaths.add(p));
    if (sharedPaths.size) {
      for (const f of w.files) if (sharedPaths.has(f.path)) f.sharedBlocks = true;
      groups = duplicateGroups(w.files, rules);
    }
    reflink.sharedCopies = sharedPaths.size;
  }
  const junkItems = [];
  for (const f of w.files) if (f.junk) junkItems.push({ path: f.path, kind: f.junk, size: f.size, role: f.role, protected: f.protected });
  for (const d of w.junkDirs) {
    const s = await dirSize(d.path);
    junkItems.push({ path: d.path, kind: d.kind, size: s.bytes, files: s.count, role: roleOf(rules, d.path, d.rootRole), protected: isProtected(rules, d.path) });
  }
  junkItems.sort((a, b) => b.size - a.size);
  const byKind = Object.create(null);
  for (const j of junkItems) {
    const k = byKind[j.kind] || (byKind[j.kind] = { count: 0, bytes: 0, protected: 0 });
    k.count++; k.bytes += j.size; if (j.protected) k.protected++;
  }
  const links = hardlinkSets(w.files);
  return {
    report: {
      tool: 'sweepalome-scan', version: VERSION, readOnly: true, machine, startedAt, finishedAt: new Date().toISOString(),
      roots: roots.map((r) => ({ path: norm(path.resolve(r.path)), role: r.role || 'unknown' })),
      options: { chunk, jobs, hashAll, crossFs, probeReflinks: probe, minSize: rules.minSize },
      totals: { ...w.totals, ...h.stats, errors: w.errors.length + h.errors.length },
      duplicates: {
        groups: groups.length,
        review: groups.filter((g) => g.verdict === 'review').length,
        reclaimableBytes: groups.reduce((s, g) => s + g.reclaimableBytes, 0),
        keptExtraBytes: groups.reduce((s, g) => s + g.keptExtraBytes, 0),
      },
      reflink,
      groups,
      hardlinks: { sets: links.length, bytesSaved: links.reduce((s, l) => s + l.size * Math.max(0, l.seen - 1), 0), top: links.slice(0, 200) },
      junk: { byKind, items: junkItems.slice(0, 1000) },
      errors: [...w.errors, ...h.errors].slice(0, 500),
    },
    files: w.files,
  };
}

// ---------- merging catalogs from several machines ----------

// rows: catalog lines from several machines. Copies match on size plus full hash.
export function mergeCatalogs(rows, rawRules = {}) {
  const rules = compileRules(rawRules);
  const files = rows.map((r) => ({
    path: r.p, size: r.s, mtimeMs: r.m, id: r.id, nlink: r.n, role: r.r || 'unknown', machine: r.mc || '', sharedBlocks: !!r.sb, changed: !!r.ch, unreadable: !!r.ur,
    hash: r.h || '', protected: !!r.pr || isProtected(rules, r.p), keepCopy: !!r.kc || anyMatch(rules.keepCopies, r.p), junk: r.j || '',
  }));
  const unhashed = files.filter((f) => !f.hash && f.size >= rules.minSize).length;
  const groups = duplicateGroups(files, rules);
  const crossMachine = groups.filter((g) => new Set(g.copies.map((c) => c.machine)).size > 1);
  const single = singleCopies(files, rules);
  return {
    tool: 'sweepalome-merge', version: VERSION, readOnly: true,
    machines: [...new Set(files.map((f) => f.machine))],
    files: files.length, unhashed,
    duplicates: { groups: groups.length, crossMachine: crossMachine.length, reclaimableBytes: groups.reduce((s, g) => s + g.reclaimableBytes, 0) },
    singleCopies: single,
    groups,
  };
}

export const catalogRow = (f) => ({
  p: f.path, s: f.size, m: Math.round(f.mtimeMs), id: f.id, n: f.nlink, r: f.role, mc: f.machine || '',
  h: f.hash || '', ph: f.partial || '', j: f.junk || '', pr: f.protected ? 1 : 0, kc: f.keepCopy ? 1 : 0,
  ...(f.sharedBlocks ? { sb: 1 } : {}), ...(f.changed ? { ch: 1 } : {}), ...(f.unreadable ? { ur: 1 } : {}),
});

export function human(bytes) {
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let n = Number(bytes) || 0, i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(i ? 1 : 0)} ${u[i]}`;
}
