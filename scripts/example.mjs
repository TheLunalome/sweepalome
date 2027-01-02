import {mkdtempSync,writeFileSync,mkdirSync,renameSync,existsSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';

const root=mkdtempSync(join(tmpdir(),'sweepalome-example-'));
const run=(...args)=>execFileSync(process.execPath,[fileURLToPath(new URL('../src/cli.mjs',import.meta.url)),...args],{cwd:root});
const catalogs=[];
for(const [drive,name,role] of [['Studio','Coastline.mov','primary'],['Pocket','final_v3.mov','unknown'],['Vault','August.mov','backup']]){
  mkdirSync(join(root,drive));
  writeFileSync(join(root,drive,name),Buffer.alloc(1024*1024,42));
  run('scan','--root',drive,'--role',role,'--machine',drive,'--hash-all','--details','--out',drive+'-scan');
  renameSync(join(root,drive),join(root,drive+'-offline'));
  assert.equal(existsSync(join(root,drive)),false);
  catalogs.push(drive+'-scan/catalog.jsonl');
}
run('merge','--out','comparison',...catalogs);
const report=JSON.parse(readFileSync(join(root,'comparison','merge.json'),'utf8'));
assert.equal(report.duplicates.reclaimableBytes,1048576);
assert.deepEqual(report.groups[0].copies.map(c=>c.status),['keep','review','backup']);
console.log(root);
