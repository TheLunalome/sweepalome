#!/usr/bin/env node
// Builds a single-file download for the current platform with Node's own single executable
// application feature (https://nodejs.org/api/single-executable-applications.html).
// esbuild bundles src/cli.mjs, postject injects the bundle into a copy of this Node binary.
// Both tools are run with npx at pinned versions, so the project itself keeps no dependencies.
// Usage: node scripts/build-release.mjs [--require-node-license]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ESBUILD = 'esbuild@0.25.12';
const POSTJECT = 'postject@1.0.0-alpha.6';
const FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const os = { win32: 'windows', darwin: 'macos', linux: 'linux' }[process.platform] || process.platform;
const name = `sweepalome-${pkg.version}-${os}-${process.arch}`;
const dist = path.join(root, 'dist');
const stage = path.join(dist, name);
const exe = path.join(stage, process.platform === 'win32' ? 'sweepalome.exe' : 'sweepalome');
// npx is a .cmd file on Windows and needs a shell there; everything else runs without one.
const run = (cmd, args) => execFileSync(cmd, args, { cwd: root, stdio: 'inherit', shell: cmd === 'npx' && process.platform === 'win32' });

fs.rmSync(stage, { recursive: true, force: true });
fs.mkdirSync(stage, { recursive: true });

// 1. One CommonJS file, because Node 22 single executables start from a CommonJS script.
const bundle = path.join(dist, 'sweepalome.cjs');
run('npx', ['--yes', ESBUILD, 'src/cli.mjs', '--bundle', '--platform=node', '--target=node22',
  '--format=cjs', '--log-override:empty-import-meta=silent', '--outfile=dist/sweepalome.cjs']);
// The bundle can't read package.json at run time, so the version goes in as its first line.
fs.writeFileSync(bundle, `var __SWEEPALOME_VERSION__ = ${JSON.stringify(pkg.version)};\n` + fs.readFileSync(bundle, 'utf8').replace(/^#!.*\n/, ''));

// 2. The blob Node injects, then a copy of this Node binary to inject it into.
const config = path.join(dist, 'sea-config.json');
const blob = path.join(dist, 'sea-prep.blob');
fs.writeFileSync(config, JSON.stringify({ main: bundle, output: blob, disableExperimentalSEAWarning: true }));
run(process.execPath, ['--experimental-sea-config', config]);
fs.copyFileSync(process.execPath, exe);
fs.chmodSync(exe, 0o755);

// 3. macOS needs the old signature removed before injection and an ad-hoc signature after.
if (process.platform === 'darwin') run('codesign', ['--remove-signature', exe]);
const inject = ['--yes', POSTJECT, path.relative(root, exe), 'NODE_SEA_BLOB', path.relative(root, blob), '--sentinel-fuse', FUSE];
if (process.platform === 'darwin') inject.push('--macho-segment-name', 'NODE_SEA');
run('npx', inject);
if (process.platform === 'darwin') run('codesign', ['--sign', '-', exe]);

// 4. Licenses: ours, plus Node's, because the download contains the Node runtime.
for (const f of ['LICENSE', 'START-HERE.txt', 'README.md', 'SECURITY.md', 'rules.example.json']) fs.copyFileSync(path.join(root, f), path.join(stage, f));
run(process.execPath, ['scripts/build-viewer.mjs', '--check']);
fs.copyFileSync(path.join(root, 'docs', 'index.html'), path.join(stage, 'Sweepalome.html'));
fs.copyFileSync(path.join(root, 'docs', 'offline.md'), path.join(stage, 'offline.md'));
const nodeDir = path.dirname(process.execPath);
const nodeLicense = [path.join(nodeDir, 'LICENSE'), path.join(nodeDir, '..', 'LICENSE')].find(f => fs.existsSync(f));
if (nodeLicense) fs.copyFileSync(nodeLicense, path.join(stage, 'NODE-LICENSE'));
else if (process.argv.includes('--require-node-license')) throw new Error('Node LICENSE not found next to ' + process.execPath);
else console.warn('Node LICENSE not found; add NODE-LICENSE before publishing this build.');

// 5. Smoke test, then archive: zip on Windows, tar.gz elsewhere.
const check = execFileSync(exe, ['--version'], { encoding: 'utf8' }).trim();
if (check !== pkg.version) throw new Error(`Built binary reports ${check}, expected ${pkg.version}`);
const archive = process.platform === 'win32' ? `${name}.zip` : `${name}.tar.gz`;
fs.rmSync(path.join(dist, archive), { force: true });
// Windows' own bsdtar writes a zip with forward-slash entries that unpack anywhere.
const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
execFileSync(tar, process.platform === 'win32' ? ['-a', '-cf', archive, name] : ['-czf', archive, name], { cwd: dist, stdio: 'inherit' });
for (const f of [bundle, config, blob]) fs.rmSync(f, { force: true });
console.log(`Built dist/${archive}`);
