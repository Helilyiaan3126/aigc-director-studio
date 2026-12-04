import fs from 'node:fs';
import {bridgeUrl} from './shared.mjs';
const [cmd,project,id,input,...extra]=process.argv.slice(2);
const usage='workbench-cli.mjs health | projects | digest PROJECT | canvas PROJECT CANVAS | apply-ops PROJECT CANVAS OPS_JSON_OR_FILE | update-card PROJECT CARD PATCH_JSON_OR_FILE | annotation PROJECT ID | resolve PROJECT ID REPLY | wait-annotation PROJECT';
function json(arg){return JSON.parse(fs.existsSync(arg)?fs.readFileSync(arg,'utf8').replace(/^\uFEFF/,''):arg);}
async function main(){
  if(!cmd || cmd==='--help') return console.log(usage);
  const count={health:0,projects:0,digest:1,canvas:2,'apply-ops':3,'update-card':3,annotation:2,resolve:3,'wait-annotation':1};
  if(!Object.hasOwn(count,cmd)||process.argv.length-3!==count[cmd]||extra.length) throw Error(usage);
  const base='/api/projects/'+encodeURIComponent(project);
  const card='/cards/'+encodeURIComponent(id);
  const canvas='/canvases/'+encodeURIComponent(id);
  const annotation='/annotations/'+encodeURIComponent(id);
  const routes={health:'/api/health',projects:'/api/projects',digest:base+'/context-digest',canvas:base+canvas,'apply-ops':base+canvas+'/ops','update-card':base+card,annotation:base+annotation,resolve:base+annotation,'wait-annotation':base+'/annotations/wait?timeoutSec=60'};
  let method='GET',body;
  if(cmd==='apply-ops'){const ops=json(input);if(!Array.isArray(ops))throw Error('ops 应为数组');method='POST';body={ops,source:'agent'};}
  if(cmd==='update-card'){method='PUT';body=json(input);}
  if(cmd==='resolve'){method='PATCH';body={status:'awaiting_review',reply:{author:'agent',message:input}};}
  const res=await fetch(bridgeUrl.replace(/\/+$/,'')+routes[cmd],{method,headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(cmd==='wait-annotation'?70000:15000)});
  if(!res.ok) throw Error('Bridge 返回 HTTP '+res.status);
  console.log(JSON.stringify(await res.json(),null,2));
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});

