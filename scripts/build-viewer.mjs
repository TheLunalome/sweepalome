import {readFileSync,writeFileSync} from 'node:fs';
const url=p=>new URL(p,import.meta.url);
const read=p=>readFileSync(url(p),'utf8').replace(/\r\n/g,'\n');
const src=read('../src/lib.mjs');
function section(a,b){
  const i=src.indexOf(a),j=src.indexOf(b,i);
  if(i<0||j<=i)throw Error('Missing merge source boundary '+a);
  return src.slice(i,j).replace(/^export /gm,'');
}
const core=section('export const VERSION','export function roleOf')+
 section('export function copiesOf','export function hardlinkSets')+
 section('export function mergeCatalogs','export const catalogRow');
const html=read('viewer.html').replace('/* SHARED MERGE */',()=>core);
if(process.argv.includes('--check')){
 if(read('../docs/index.html')!==html)throw Error('Run node scripts/build-viewer.mjs');
}else writeFileSync(url('../docs/index.html'),html);
