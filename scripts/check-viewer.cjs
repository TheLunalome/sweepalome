const {chromium}=require('playwright-core'),path=require('path'),fs=require('fs'),{pathToFileURL}=require('url'),assert=require('node:assert/strict'),{execFileSync}=require('child_process');
(async()=>{
const base=fs.mkdtempSync(path.join(require('os').tmpdir(),'sweep-web-'));
const run=(...args)=>execFileSync(process.execPath,[path.resolve('src/cli.mjs'),...args],{cwd:base});
const catalogs=[];
for(const [d,role,name] of [['Studio','primary','coast.mov'],['Pocket','unknown','final.mov'],['Vault','backup','old.mov']]){
 fs.mkdirSync(path.join(base,d));fs.writeFileSync(path.join(base,d,name),'test footage');
 run('scan','--machine',d,'--root',d,'--out',d+'-cat','--role',role,'--details','--hash-all');
 fs.renameSync(path.join(base,d),path.join(base,d+'-offline'));catalogs.push(d+'-cat/catalog.jsonl');
}
run('merge','--out','report',...catalogs);
const browser=await chromium.launch({channel:process.env.BROWSER||'chrome'});try{
const p=await browser.newPage({viewport:{width:1440,height:1350},reducedMotion:'reduce'});
p.setDefaultTimeout(6000);const errors=[];p.on('pageerror',e=>{console.error(e.message);errors.push(e.message)});p.on('request',r=>{if(!r.url().startsWith('file:'))errors.push(r.url())});
await p.goto(pathToFileURL(path.resolve('docs/index.html')).href);
const select=async(i,name,str)=>p.setInputFiles('#local'+i,{name,mimeType:'text/plain',buffer:Buffer.from(str)});
await select(0,'first.txt','abc');
await p.waitForSelector('#slot0:has-text("ba7816bf")',{timeout:3000});
await select(1,'renamed.txt','abc');
await p.waitForSelector('#result:has-text("Match ·")',{timeout:3000});
await select(1,'first.txt','abd');
await p.waitForSelector('#result:has-text("Different content")',{timeout:3000});
await p.click('#clear');assert.equal(await p.locator('#result').innerText(),'Compare size and SHA-256');
await p.evaluate(()=>window.scrollTo(0,0));
for(const width of [320,390,768,870,1024,1440]){
 await p.setViewportSize({width,height:width===320?568:844});
 assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'width '+width);
await p.locator('#try').focus();await p.keyboard.press('Enter');
 assert.equal(await p.locator('#metrics').textContent().then(s=>s.includes('16 GiB')),true);
 await p.keyboard.press('Enter');
 assert.match(await p.textContent('#metrics'),/8 GiB/);
 assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 if(width<=390)assert.ok(await p.locator('.backup').first().evaluate(b=>b.getBoundingClientRect().bottom<=innerHeight));
 await p.fill('#filter','dsc_');assert.equal(await p.locator('#groups details').count(),1);
 assert.match(await p.innerText('#scope'),/0 B to review.*8 GiB overall/);
 await p.click('#open');
}
await p.evaluate(require('axe-core').source);
async function audit(){
 const v=await p.evaluate(async()=>(await axe.run(document,{runOnly:['wcag2a','wcag2aa','wcag21aa']})).violations.map(x=>[x.id,x.nodes.slice(0,2).map(n=>[n.target,n.failureSummary])]));
 if(v.length)errors.push(v);
}
await audit();await p.click('#try');await p.click('#role');await audit();await p.click('#open');
await p.click('#start');
const saved=[];
for(const drive of ['Desk','USB','Archive']){
 const dir=path.join(base,drive);
 fs.mkdirSync(dir);
 fs.writeFileSync(path.join(dir,drive+'.txt'),'same bytes');
 p.once('dialog',d=>d.accept(drive));
 await p.setInputFiles('#folder',dir);
 await p.waitForSelector('#message:has-text("Scan complete")');
 const dl=p.waitForEvent('download');
 await p.locator('#sources .source').last().locator('button').first().click();
 const file=path.join(base,drive+'.jsonl');
 await (await dl).saveAs(file);saved.push(file);
 fs.renameSync(dir,dir+'-offline');
}
assert.match(await p.innerText('#metrics'),/20 B/);
await p.locator('#sources input').last().check();
assert.match(await p.innerText('#metrics'),/10 B/);
await audit();
await p.setInputFiles('#catalogs',saved[0]);
await p.waitForSelector('#message:has-text("Duplicate drive")');
assert.equal(await p.locator('.source').count(),3);
await p.setViewportSize({width:320,height:568});
assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
await p.click('#open');assert.doesNotMatch(await p.innerText('body'),/Desk.txt/);
await p.setInputFiles('#file',saved);
await p.waitForSelector('.copy');
assert.match(await p.innerText('#metrics'),/20 B/);
await p.locator('.source').last().getByRole('button',{name:/Remove/}).click();
assert.equal(await p.locator('.source').count(),2);
await p.click('#open');
await p.setViewportSize({width:1440,height:844});
run('merge','--out','browser-merge',...saved);
assert.equal(JSON.parse(fs.readFileSync(path.join(base,'browser-merge/merge.json'))).duplicates.reclaimableBytes,20);

const report=path.join(base,'report/merge.json');
for(const input of [catalogs.map(c=>path.join(base,c)),report]){
 await p.setInputFiles('#file',input);
 await p.waitForSelector('#report:visible');assert.equal(await p.locator('.copy').count(),3);assert.equal(await p.locator('.backup').count(),1);
 await p.fill('#filter','final.mov');assert.equal(await p.locator('#groups details').count(),1);
 await p.click('#open');assert.doesNotMatch(await p.innerText('body'),/final\.mov/);
}
const x=JSON.parse(fs.readFileSync(report));
const load=async m=>p.setInputFiles('#file',{name:'merge.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(m))});
x.groups[0].copies[0].paths=['<img src=x onerror=alert()>'];x.groups=Array(35).fill(x.groups[0]);
await load(x);await p.click('#more');assert.equal(await p.locator('#groups details').count(),35);assert.equal(await p.locator('img').count(),0);
await p.click('#open');await load({});await p.waitForSelector('#err:not(:empty)');
x.groups=x.groups.slice(0,1);
x.groups[0].copies[0].paths=Array.from({length:150000},(_,i)=>'link-'+i);
const big=path.join(base,'big.json');
fs.writeFileSync(big,JSON.stringify(x).padEnd(32*2**20));
await p.setInputFiles('#file',big);await p.waitForSelector('#report:visible');
assert.equal(await p.locator('bdi').count(),22);
await p.click('.copies button');assert.equal(await p.locator('bdi').count(),42);
await p.fill('#filter','link-149999');assert.match(await p.innerText('.copies'),/link-149999/);
await p.click('#open');fs.appendFileSync(big,' ');
await p.setInputFiles('#file',big);await p.waitForSelector('#err:has-text("32 MiB")');
const aliases=path.join(base,'links.jsonl');
const row={mc:'Disk',p:'a',s:10,m:0,n:150000,id:'1',r:'primary',h:'a'.repeat(64)};
const fd=fs.openSync(aliases,'w');
for(let i=0;i<150000;i+=1000)fs.writeSync(fd,Array.from({length:1000},(_,j)=>JSON.stringify({...row,p:String(i+j)})+'\n').join(''));
fs.writeSync(fd,JSON.stringify({...row,id:'2',n:1,p:'other'}));fs.closeSync(fd);
await p.setInputFiles('#file',aliases);await p.waitForSelector('#report:visible',{timeout:30000});
assert.equal(await p.locator('.copy').count(),2);
assert.equal(await p.locator('bdi').count(),21);
await p.click('#open');await p.setInputFiles('#file',[aliases,aliases]);await p.waitForSelector('#message:has-text("32 MiB")');
assert.deepEqual(errors,[]);console.log('PASS: folder scan, export, reimport, removal, duplicate labels, browser-to-CLI, offline CLI catalogs + report, SHA-256, keyboard, 6 viewports, roles, filter, close, hostile input, 150k aliases, 32 MiB boundary, axe, network.');
}finally{await browser.close();fs.rmSync(base,{recursive:true,force:true})}})()
