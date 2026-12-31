#!/usr/bin/env node
// One entry point for the scan and merge commands, used by `npx` and the release downloads.
// Read-only like the commands it runs: it never deletes, moves or links files.
import fs from 'node:fs';
import { isDirectRun } from './lib.mjs';
import { main as scanMain } from './scan.mjs';
import { main as mergeMain } from './merge.mjs';
import { main as importMain } from './import.mjs';

/* global __SWEEPALOME_VERSION__ */
export function version() {
  if (typeof __SWEEPALOME_VERSION__ !== 'undefined') return __SWEEPALOME_VERSION__;
  try { return JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version; }
  catch { return 'unknown'; }
}

const HELP = `Usage: sweepalome <command> [options]

Commands:
  scan     catalog folders or a drive and report duplicates (run "sweepalome scan --help")
  merge    compare saved catalogs offline, even after the drives are unplugged
           (run "sweepalome merge --help")
  import   turn a hashdeep checksum file into a catalog you can merge (run "sweepalome import --help")

Options:
  --help, -h     show this help
  --version, -v  show the version

Sweepalome only reads files. It never deletes, moves or links anything.
`;

export async function main(argv) {
  const [cmd, ...rest] = argv;
  if (cmd === 'scan') return scanMain(rest);
  if (cmd === 'merge') return mergeMain(rest);
  if (cmd === 'import') return importMain(rest);
  if (cmd === '--version' || cmd === '-v') { process.stdout.write(version() + '\n'); return 0; }
  process.stdout.write(HELP);
  if (!cmd || cmd === '--help' || cmd === '-h' || cmd === 'help') return 0;
  process.stderr.write(`sweepalome: unknown command ${cmd}\n`);
  return 2;
}

const direct = typeof __SWEEPALOME_VERSION__ !== 'undefined'
  || (isDirectRun(import.meta.url));
if (direct) {
  Promise.resolve().then(() => main(process.argv.slice(2))).then(
    (c) => { process.exitCode = c; },
    (e) => { process.stderr.write(`sweepalome: ${e.message}\n`); process.exitCode = 1; });
}
