import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {PassThrough} from 'node:stream';
import {pathToFileURL} from 'node:url';
import {hiddenToken} from '../lib/tokens.mjs';
import {once} from 'node:events';
import {execFileSync,spawnSync} from 'node:child_process';
import {parseEnv} from 'node:util';
import {repo,upsertEnvFile,checkDirWritable,inspectPython} from '../shared.mjs';
import {inspectWebNode,discoverPython} from '../lib/runtime-env.mjs';
import {classifyError,download,networkHint,proxyEnv} from '../lib/network.mjs';
import {setupSteps} from '../lib/setup-state.mjs';
import {probePort,portLabel} from '../lib/ports.mjs';
import {diagnoseServiceFailure,redactor} from '../lib/diagnose.mjs';

function temp(t){
  const dir=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'studio-deploy-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:5}));
  return dir;
}
function fixture(t){
  const dir=temp(t),tree=path.join(dir,'repo');
  fs.mkdirSync(tree);
  fs.cpSync(path.join(repo,'scripts'),path.join(tree,'scripts'),{recursive:true});
  fs.copyFileSync(path.join(repo,'.env.example'),path.join(tree,'.env.example'));
  const root=path.join(dir,'data');
  const cli=(args,{script='studio',env={},input}={})=>spawnSync(process.execPath,[path.join(tree,'scripts',script+'.mjs'),...args],{cwd:tree,encoding:'utf8',windowsHide:true,input,timeout:90000,env:{...process.env,STUDIO_ROOT:root,...env}});
  return {tree,root,cli};
}
test('signed host probe diagnoses Team ID and selects a working standalone Node',t=>{
  const root=temp(t),current=path.join(root,'ChatGPT.app','Contents','node'),standalone=path.join(root,'node');
  fs.mkdirSync(path.dirname(current),{recursive:true});fs.writeFileSync(current,'');fs.writeFileSync(standalone,'');
  const info=inspectWebNode(root,{STUDIO_NODE_BIN:standalone,PATH:''},{platform:'darwin',current,home:root,spawn:(bin,args)=>args[0]==='--version'?{stdout:'v22.18.0'}:bin===current?{status:1,stderr:'ERR_DLOPEN_FAILED: different Team IDs'}:{status:0}});
  assert.equal(info.executable,standalone);assert.equal(info.signedHost,true);
  assert.equal(info.attempts[0].reason,'native_signature');
  assert.match(diagnoseServiceFailure('web','ERR_DLOPEN_FAILED'),/brew install node@22/);
});
test('write probe on existing ancestor, outside-repo alternatives and atomic dotenv preservation',t=>{
  const base=temp(t),tree=path.join(base,'repo'),denied=path.join(base,'denied');
  fs.mkdirSync(tree);fs.mkdirSync(denied);
  const probe=checkDirWritable(path.join(denied,'new'),tree,d=>{if(d===denied) throw Object.assign(Error(),{code:'EPERM'});});
  assert.deepEqual([probe.ok,probe.reason],[false,'EPERM']);assert.ok(probe.alternatives.includes(path.join(base,'AIGC-Studio')));
  const file=path.join(tree,'.env.local');
  fs.writeFileSync(file,'# keep\r\nOTHER="multi\r\nSTUDIO_ROOT=inside"\r\nSTUDIO_ROOT=old # comment\r\n');
  upsertEnvFile(file,{STUDIO_ROOT:base});
  const content=fs.readFileSync(file,'utf8');
  assert.ok(content.includes(' # comment'));assert.ok(content.includes('# keep\r\n'));assert.equal(parseEnv(content).STUDIO_ROOT,base);
  assert.equal(parseEnv(content).OTHER,'multi\nSTUDIO_ROOT=inside');
});
test('Python discovers repo-local and explicit interpreters without PATH',t=>{
  const base=temp(t),py=path.join(base,'.studio-tools/python/cpython-3.12/bin/python3');
  fs.mkdirSync(path.dirname(py),{recursive:true});fs.writeFileSync(py,'');
  const opts={home:base,platform:'darwin',spawn:(bin)=>({status:0,stdout:'3.12.1\n'+bin})};
  assert.equal(discoverPython(base,{PATH:''},opts).source,'studio-tools');
  assert.equal(discoverPython(base,{PATH:'',STUDIO_PYTHON_BIN:py},opts).source,'STUDIO_PYTHON_BIN');
});
test('DNS takes priority over pip resolver follow-on errors',()=>{
  const msg="NameResolutionError: Failed to resolve 'pypi.org'\nCould not find a version that satisfies the requirement Pillow";
  assert.equal(classifyError(msg),'dns');assert.match(networkHint(msg,'PyPI'),/DNS \/ PyPI/);
  for(const [msg,reason] of [['ETIMEDOUT','timeout'],['407 proxy','proxy'],['EACCES','permission'],['404','not_found'],['odd','unknown']]) assert.equal(classifyError(msg),reason);
  assert.equal(proxyEnv('http://localhost:8080').HTTPS_PROXY,'http://localhost:8080');
});
test('resumable download handles Range, ignored Range, completed 416 and ETA',async t=>{
  const base=temp(t),file=path.join(base,'demo.part'),ranges=[];
  let mode=206;
  const server=http.createServer((req,res)=>{
    ranges.push(req.headers.range);
    if(mode===416) res.writeHead(416,{'Content-Range':'bytes */6'}).end();
    else if(mode===206) res.writeHead(206,{'Content-Range':'bytes 3-5/6'}).end('def');
    else res.writeHead(200,{'Content-Length':6}).end('abcdef');
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>server.close());const url='http://127.0.0.1:'+server.address().port,logs=[];
  const run=()=>download(url,file,{env:{},log:s=>logs.push(s)});
  fs.writeFileSync(file,'abc');await run();assert.equal(ranges[0],'bytes=3-');
  mode=416;await run();mode=200;await run();assert.equal(fs.readFileSync(file,'utf8'),'abcdef');
  assert.ok(logs.some(line=>line.includes('MB/s') && line.includes('预计剩余时间')));
});
test('port permission, foreign listener and orphaned studio are distinct',async()=>{
  const bind=code=>async()=>{throw Object.assign(Error(),{code});};
  const denied=await probePort(10000,'web',null,{bind:bind('EPERM')});
  assert.match(portLabel(denied),/权限受限/);assert.doesNotMatch(portLabel(denied),/被占用/);
  for(const ours of [true,false]){
    const r=await probePort(10000,'web',null,{bind:bind('EADDRINUSE'),health:async()=>ours,owner:()=>({pid:123,command:'other'})});
    assert.equal(r.state,ours?'running_ours':'occupied');if(!ours) assert.equal(r.pid,123);
  }
});

function put(tree,name,data){
  const dest=path.join(tree,name);
  fs.mkdirSync(path.dirname(dest),{recursive:true});
  fs.writeFileSync(dest,data);
  return dest;
}

test('release-check accepts the nine video workflows and three helpers and rejects invalid Friend routes',t=>{
  const {tree,cli}=fixture(t);
  const profiles=path.join(tree,'engine','profiles');
  const save=(id,data)=>put(profiles,id+'.profile.json',JSON.stringify({id,...data}));
  const comfy={backend:'remote_http',template:'workflow.api.json'};
  const tela={backend:'tela',tela:{checkpoint:'weights'},default_target:'cloud:auto',target_chain:['cloud:quality','cloud:primary']};
  put(profiles,comfy.template,'{}');
  for(const resolution of ['480p','768p','1080p']){
    save('cloud_u32_'+resolution,comfy);
    save('tela_w4a8_pika_'+resolution,tela);
    save('tela_fl2va_w4a8_'+resolution,tela);
  }
  for(const id of ['relayvsr_2k','h3_image_t2i','h3_image_edit']) save(id,{template:comfy.template});
  save('local_only',{...tela,enabled:false,default_target:'local:tela',target_chain:['local:tela']});
  const valid=cli(['release-check']);
  assert.equal(valid.status,0,valid.stdout+valid.stderr);
  assert.match(valid.stdout,/好友发布版开放 · 12 套/);

  const id='tela_w4a8_pika_480p';
  for(const [overrides,diagnostic] of [
    [{default_target:'local:tela'},/\[拦截\].*local:tela/],
    [{target_chain:['cloud:primary','local:tela']},/\[拦截\].*local:tela/],
    [{tela:{checkpoint:'  '}},/\[缺失\].*tela\.checkpoint/],
    [{backend:'other',template:comfy.template},/\[拦截\].*other/],
    [{backend:'remote_http',template:'missing.api.json'},/\[缺失\].*missing\.api\.json/],
  ]){
    save(id,{...tela,...overrides});
    const invalid=cli(['release-check']);
    assert.equal(invalid.status,1,invalid.stdout+invalid.stderr);
    assert.match(invalid.stdout,diagnostic);
  }
});

function venvFixture(tree){
  const py=inspectPython();
  assert.ok(py.ok,'lifecycle integration requires Python >=3.10');
  execFileSync(py.cmd[0],[...py.cmd.slice(1),'-m','venv','--without-pip',path.join(tree,'engine/.venv')],{windowsHide:true});
}
test('setup reconciles files, retries a failed step and force preserves demo',async t=>{
  const repo=temp(t),calls=[],output=[],artifacts={engine:()=>true,bridge:()=>true,demo:()=>true};
  const options={root:repo,repo,artifacts,actions:{engine:()=>calls.push('engine'),bridge:()=>calls.push('bridge'),demo:()=>assert.fail('demo overwritten')},log:m=>output.push(m)};
  const file=put(repo,'.studio-logs/setup-state.json',JSON.stringify({steps:{bridge:'failed'}}));
  await setupSteps(options);
  assert.deepEqual(calls,['bridge']);
  calls.length=0;
  await setupSteps(options);assert.deepEqual(calls,[]);
  await setupSteps({...options,force:true});assert.deepEqual(calls,['engine','bridge']);
  assert.equal(JSON.parse(fs.readFileSync(file)).steps.bridge,'done');
  assert.ok(output.some(s=>s.includes('保留现有 zhiqing-demo')));
});
test('setup CLI persists absolute root, resumes from artifacts, and refuses EPERM before install',t=>{
  const {tree,cli,root}=fixture(t);
  const preload=put(tree,'denied.mjs',"import fs from 'node:fs'; const write=fs.writeFileSync;fs.writeFileSync=(f,...a)=>{if(String(f).includes('.studio-write-') && String(f).includes('denied'))throw Object.assign(Error('blocked'),{code:'EPERM'});return write(f,...a)};");
  const denied=path.join(path.dirname(tree),'denied');
  fs.mkdirSync(denied);
  const failure=cli(['setup','--studio-root',denied],{env:{NODE_OPTIONS:'--import "'+pathToFileURL(preload).href+'"'}});
  assert.equal(failure.status,1);assert.match(failure.stderr,/EPERM.*setup --studio-root/);
  assert.ok(!fs.existsSync(path.join(tree,'.env.local')));
  venvFixture(tree);
  put(tree,'mock/PIL.py','');
  put(tree,'workbench/bridge/node_modules/zod/package.json','{}');
  put(tree,'workbench/bridge/node_modules/@modelcontextprotocol/sdk/package.json','{}');
  put(tree,'workbench/web/node_modules/vite/bin/vite.js','');
  const selected=path.join(path.dirname(tree),'creative space');
  const demo=put(selected,'projects/zhiqing-demo/existing.txt','keep');
  const result=cli(['setup','--studio-root',selected,'--skip-network-check','--resume'],{env:{PYTHONPATH:path.join(tree,'mock')}});
  assert.equal(result.status,0,result.stderr);
  assert.equal(parseEnv(fs.readFileSync(path.join(tree,'.env.local'),'utf8')).STUDIO_ROOT,selected);
  assert.ok(cli(['status']).stdout.includes(selected));
  assert.equal(parseEnv(fs.readFileSync(path.join(tree,'.env.local'),'utf8')).STUDIO_PYTHON_BIN || '', '');
  assert.equal(fs.readFileSync(demo,'utf8'),'keep');assert.equal(fs.existsSync(root),false);
  assert.match(result.stdout,/\[已完成\].*zhiqing-demo/);
});
test('MCP failure shows sanitized JSON and pasteable Codex TOML',t=>{
  const {tree,cli}=fixture(t);
  // Stub only the registration child. The real client config is never opened.
  const stub=put(tree,'mcp-denied.mjs',"import cp from 'node:child_process';import {syncBuiltinESMExports} from 'node:module';const spawn=cp.spawnSync;cp.spawnSync=(cmd,...a)=>['codex','cmd.exe'].includes(cmd)?{status:1,stderr:'EPERM Operation not permitted SECRET-CLI-OUTPUT'}:spawn(cmd,...a);syncBuiltinESMExports();");
  const result=cli(['--client','codex'],{script:'install-mcp',env:{NODE_OPTIONS:'--import "'+pathToFileURL(stub).href+'"',WORKBENCH_BRIDGE_URL:'https://example.invalid/?token=SECRET-URL'}});
  assert.equal(result.status,1);assert.match(result.stderr,/权限不足，无法写入配置.*config\.toml/);
  assert.match(result.stderr,/"mcpServers"/);assert.match(result.stderr,/\[mcp_servers\.aigc-workbench\]/);
  assert.doesNotMatch(result.stderr,/SECRET-|example\.invalid/);
});
test('set-remote securely accepts env, file, stdin and legacy mode',t=>{
  const {tree,cli}=fixture(t);
  const secret='test-opaque-sensitive',file=put(tree,'token.txt',secret+'\n');
  for(const [flags,opts] of [
    [['--autodl-token-env','TEST_AUTODL'],{env:{TEST_AUTODL:secret}}],
    [['--autodl-token-file',file],{}],
    [['--autodl-token-stdin'],{input:secret+'\r\n'}],
    [['--autodl-token',secret],{}],
    [['--token-env','TEST_STATIC'],{env:{TEST_STATIC:secret}}],
  ]){
    const r=cli(['set-remote',...flags],opts);
    assert.equal(r.status,0,r.stderr);
    assert.ok(!(r.stderr+r.stdout).includes(secret));
    const config=parseEnv(fs.readFileSync(path.join(tree,'.env.local'),'utf8'));
    assert.equal(config[flags[0]==='--token-env'?'REMOTE_COMFY_TOKEN':'AUTODL_TOKEN'],secret);
    if(flags[0]==='--autodl-token') assert.match(r.stderr,/轮换/);
  }
});
test('status distinguishes static cloud and AutoDL; diagnose emits redacted tail and tool/port inventory',t=>{
  const {tree,cli}=fixture(t);
  const secret='test-opaque-value', uuid='pro-deadbeef123456', domain='test-gpu.cloud.invalid';
  const env={AUTODL_TOKEN:secret,AUTODL_PRIMARY_INSTANCE_UUID:uuid,AUTODL_IDLE_SHUTDOWN_MINUTES:'17',AUTODL_CONCURRENCY_MODE:'parallel',WORKBENCH_BRIDGE_PORT:'1',WORKBENCH_WEB_PORT:'2',H3_ENGINE_PORT:'3'};
  const status=cli(['status'],{env});
  assert.equal(status.status,0,status.stderr);assert.match(status.stdout,/AutoDL Pro API: 已配置（主实例 pro-\*+/);
  assert.match(status.stdout,/17 分钟（报错保机）/);assert.match(status.stdout,/双机并发/);assert.match(status.stdout,/静态 ComfyUI 地址: 未配置/);
  assert.doesNotMatch(status.stdout,/PRIMARY 未配置|BACKUP 未配置|deadbeef/);
  put(tree,'.studio-logs/web.log',['excluded','AUTODL_TOKEN='+secret,'Authorization: Bearer unknown-auth','host https://'+domain+'/a '+uuid,'REMOTE_COMFY_TOKEN="unconfigured-token"'].join('\n'));
  const diag=cli(['diagnose','--json','--lines','4'],{env});
  assert.equal(diag.status,0,diag.stderr);
  const report=JSON.parse(diag.stdout);assert.equal(report.ports.length,3);assert.equal(report.logs.web.split('\n').length,4);
  for(const value of [secret,uuid,domain,'unknown-auth','unconfigured-token','excluded']) assert.ok(!diag.stdout.includes(value),value);
});
async function availablePorts(){
  const servers=[],ports=[];
  try {
    for(let i=0;i<3;i++){
      const server=http.createServer();
      server.listen(0,'127.0.0.1');await once(server,'listening');
      servers.push(server);ports.push(server.address().port);
    }
    return ports;
  }finally {await Promise.all(servers.map(s=>new Promise(resolve=>s.close(resolve))));}
}
test('real CLI rolls back two detached services, tracks keep-partial and stops them',async t=>{
  const {tree,cli}=fixture(t);
  venvFixture(tree);
  put(tree,'engine/src/server.py',[
    'import os','from http.server import BaseHTTPRequestHandler, HTTPServer',
    'class Handler(BaseHTTPRequestHandler):',
    '    def do_GET(self):','        self.send_response(200)','        self.end_headers()',
    '        self.wfile.write(b\'{"ok":true,"engine":"h3-engine"}\')',
    "HTTPServer(('127.0.0.1',int(os.environ['H3_ENGINE_PORT'])),Handler).serve_forever()",
  ].join('\n'));
  put(tree,'workbench/bridge/src/index.ts',"import http from 'node:http';http.createServer((req,res)=>res.end(JSON.stringify({ok:true,service:'aigc-studio-bridge'}))).listen(Number(process.env.WORKBENCH_BRIDGE_PORT),'127.0.0.1');");
  put(tree,'workbench/web/node_modules/vite/bin/vite.js',"console.error('ERR_DLOPEN_FAILED libraries have different Team IDs');process.exit(1);");
  const ports=await availablePorts();
  const env={H3_ENGINE_PORT:String(ports[0]),WORKBENCH_BRIDGE_PORT:String(ports[1]),WORKBENCH_WEB_PORT:String(ports[2])};
  const runtime=put(tree,'.studio-runtime.json','{"processes":[{"name":"web","pid":2000000000}]}');
  try {
    const restricted=put(tree,'no-identity.mjs',"import cp from 'node:child_process';import {syncBuiltinESMExports} from 'node:module';const original=cp.spawnSync;cp.spawnSync=(cmd,args,opts)=>cmd==='ps'||args.some(a=>String(a).includes('(Get-Process -Id'))?{status:1,stdout:''}:original(cmd,args,opts);syncBuiltinESMExports();");
    const failed=cli(['start'],{env:{...env,NODE_OPTIONS:'--import "'+pathToFileURL(restricted).href+'"'}});
    assert.equal(failed.status,1,failed.stderr);assert.match(failed.stderr,/Team ID/);assert.match(failed.stderr,/已自动回滚并清理已启动的 engine、bridge/);
    assert.equal(fs.existsSync(runtime),false);
    for(const port of ports) assert.equal((await probePort(port,'web')).state,'free');
    const kept=cli(['start','--keep-partial'],{env});
    assert.equal(kept.status,1,kept.stderr);
    const partial=JSON.parse(fs.readFileSync(runtime));
    assert.equal(partial.status,'partial');assert.deepEqual(partial.processes.map(s=>s.name),['engine','bridge']);
    assert.equal((await probePort(ports[0],'engine')).state,'running_ours');
    const stop=cli(['stop'],{env});assert.equal(stop.status,0,stop.stderr);
    assert.equal(fs.existsSync(runtime),false);
    for(const port of ports) assert.equal((await probePort(port,'web')).state,'free');
  }finally {if(fs.existsSync(runtime)) cli(['stop'],{env});}
});

test('hidden prompt masks keystrokes and restores terminal mode',async()=>{
  const input=new PassThrough(),output=[];
  input.isTTY=true;input.isRaw=false;input.setRawMode=mode=>{input.isRaw=mode;};
  const done=hiddenToken(input,{write:s=>output.push(s)});
  input.write('abcd\x7fE\r');
  assert.equal(await done,'abcE');
  assert.equal(input.isRaw,false);assert.match(output.join(''),/\*{4}/);
  assert.ok(!output.join('').includes('abcd'));input.destroy();
});
test('strict redaction handles auth headers, plain remote hosts and Bearer values',()=>{
  const scrub=redactor({REMOTE_COMFY_AUTH_HEADER:'X-Studio-Auth'});
  for(const [line,secret] of [
    ['X-Studio-Auth: invisible-value','invisible-value'],
    ['HTTPSConnectionPool(host="cloud.private", port=443)','cloud.private'],
    ['connect to gpu.example.net','gpu.example.net'],
    ['Authorization: Bearer abc.def','abc.def'],
    ['{"password": "private value"}','private value'],
  ]) assert.ok(!scrub(line).includes(secret));
  assert.equal(scrub('listening on http://127.0.0.1:17373'), 'listening on http://127.0.0.1:17373');
  assert.ok(!scrub('http://127.0.0.1:17373/?token=leak').includes('leak'));
});
test('curl proxy path preserves interrupted bytes and resumes through the proxy',async t=>{
  const file=path.join(temp(t),'archive.part'),requests=[];
  const proxy=http.createServer((req,res)=>{
    requests.push([req.url,req.headers.range]);
    if(requests.length===1){
      res.writeHead(200,{'Content-Length':'6'});res.write('abc');
      setTimeout(()=>res.destroy(),100);
    }else res.writeHead(206,{'Content-Range':'bytes 3-5/6','Content-Length':'3'}).end('def');
  });
  proxy.listen(0,'127.0.0.1');await once(proxy,'listening');
  t.after(()=>proxy.close());
  const url='http://fixture.invalid/archive';
  const env={...process.env,...proxyEnv('http://127.0.0.1:'+proxy.address().port),NO_PROXY:'',no_proxy:''};
  const get=()=>download(url,file,{env,log:()=>{}});
  await assert.rejects(get);
  assert.equal(fs.readFileSync(file,'utf8'),'abc');
  await get();
  assert.deepEqual(requests,[[url,undefined],[url,'bytes=3-']]);
  assert.equal(fs.readFileSync(file,'utf8'),'abcdef');
});
test('real native probe follows pnpm-style private Rollup dependency and optional WASM shim',t=>{
  const {tree}=fixture(t),web=path.join(tree,'workbench/web');
  put(web,'node_modules/vite/package.json','{"name":"vite"}');
  const pkg='node_modules/vite/node_modules/rollup';
  put(web,pkg+'/package.json','{"main":"dist/native.js"}');
  put(web,pkg+'/dist/native.js',"module.exports=require('@rollup/rollup-fixture');");
  put(web,pkg+'/node_modules/@rollup/rollup-fixture/index.js',"throw Object.assign(Error('incompatible Team IDs'),{code:'ERR_DLOPEN_FAILED'});");
  put(web,'node_modules/@rollup/wasm-node/dist/native.js','module.exports={};');
  const probe=path.join(tree,'scripts/lib/native-probe.cjs'),shim=path.join(tree,'scripts/lib/rollup-wasm-preload.cjs');
  const result=spawnSync(process.execPath,[probe,web],{encoding:'utf8'});
  assert.notEqual(result.status,0);assert.match(result.stderr,/ERR_DLOPEN_FAILED/);
  const wasm=spawnSync(process.execPath,['--require',shim,probe,web],{encoding:'utf8',env:{...process.env,STUDIO_ROLLUP_WASM:'1'}});
  assert.equal(wasm.status,0,wasm.stderr);
  put(web,'node_modules/@tailwindcss/oxide/index.js',"throw Error('code signature');");
  const oxide=spawnSync(process.execPath,['--require',shim,probe,web],{encoding:'utf8',env:{...process.env,STUDIO_ROLLUP_WASM:'1'}});
  assert.notEqual(oxide.status,0);assert.match(oxide.stderr,/code signature/);
});

test('missing Python triggers uv install in repo when home writes are denied',t=>{
  const {tree}=fixture(t),bin=path.join(tree,'fixture-bin'),home=path.join(tree,'fixture-home');
  fs.mkdirSync(home);
  const uv=put(bin,process.platform==='win32'?'uv.exe':'uv','');
  fs.chmodSync(uv,0o755);
  const driver=put(tree,'exercise-uv.mjs',[
    "import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import cp from 'node:child_process';import {syncBuiltinESMExports} from 'node:module';",
    "const repo=process.cwd(),home=path.join(repo,'fixture-home'), original=fs.writeFileSync;os.homedir=()=>home;",
    "fs.writeFileSync=(f,...a)=>{if(path.dirname(f)===home)throw Object.assign(Error(),{code:'EPERM'});return original(f,...a);};",
    "const py=path.join(repo,'.studio-tools/python/cpython-3.12/bin/python3');",
    "cp.spawnSync=(cmd,args,{env})=>{if(args[0]==='python'&&args[1]==='install'){",
    "if(env.UV_PYTHON_INSTALL_DIR!==path.join(repo,'.studio-tools/python') || args[2]!=='3.12') throw Error('bad uv install target');",
    "fs.mkdirSync(path.dirname(py),{recursive:true});original(py,'');return {status:0};}",
    "if(cmd===py)return {status:0,stdout:'3.12.0\\n'+py};return {status:1,stdout:''};};syncBuiltinESMExports();",
    "const {ensurePython}=await import('./scripts/lib/bootstrap.mjs');const pyInfo=await ensurePython(repo,{PATH:path.join(repo,'fixture-bin')});",
    "if(pyInfo.source!=='studio-tools'||pyInfo.executable!==py)throw Error('installed interpreter not rediscovered');",
  ].join('\n'));
  const result=spawnSync(process.execPath,[driver],{cwd:tree,encoding:'utf8',windowsHide:true});
  assert.equal(result.status,0,result.stderr);assert.match(result.stdout,/uv python install 3.12/);
});

test('signed-host setup bootstraps a checksum-verified repo-local Node without Homebrew',t=>{
  const {tree}=fixture(t);
  put(tree,'payload/node-fixture/bin/node','fixture');
  const archive=path.join(tree,'fixture.tar.gz');
  execFileSync('tar',['-czf',archive,'-C',path.join(tree,'payload'),'node-fixture'],{windowsHide:true});
  const host=put(tree,'ChatGPT.app/Contents/bin/node','fixture');
  const driver=put(tree,'exercise-node.mjs',[
    "import fs from 'node:fs';import path from 'node:path';import cp from 'node:child_process';import {createHash} from 'node:crypto';import {syncBuiltinESMExports} from 'node:module';",
    "const repo=process.cwd(),host=process.argv[2],bundle=fs.readFileSync(path.join(repo,'fixture.tar.gz'));",
    "const digest=createHash('sha256').update(bundle).digest('hex'),name='node-v22.18.0-darwin-'+process.arch+'.tar.gz';",
    "const dest=path.join(repo,'.studio-tools/node/bin/node'),real=cp.spawnSync;",
    "cp.spawnSync=(cmd,args,opts)=>{if(cmd==='tar')return real(cmd,args,{...opts,env:process.env});",
    "if(cmd!==host && cmd!==dest)return {status:1,stdout:''};if(args[0]==='--version')return {status:0,stdout:'v22.18.0'};",
    "return cmd===dest?{status:0}:{status:1,stderr:'ERR_DLOPEN_FAILED different Team IDs'};};syncBuiltinESMExports();",
    "globalThis.fetch=async url=>{if(url.endsWith('SHASUMS256.txt')) return new Response(digest+'  '+name+'\\n');if(url.endsWith(name))return new Response(bundle);throw Error('unexpected URL');};",
    "const {ensureNode}=await import('./scripts/lib/bootstrap.mjs');Object.defineProperty(process,'platform',{value:'darwin'});Object.defineProperty(process,'execPath',{value:host});",
    "const env={PATH:''},node=await ensureNode(repo,env);if(!node.ok||node.executable!==dest||env.STUDIO_NODE_BIN!==dest)throw Error('missing verified node');",
  ].join('\n'));
  const r=spawnSync(process.execPath,[driver,host],{cwd:tree,encoding:'utf8',windowsHide:true});
  assert.equal(r.status,0,r.stderr);assert.ok(fs.existsSync(path.join(tree,'.studio-tools/node/bin/node')));
});

test('forced setup installs private dependencies when branch launcher shares directories',t=>{
  const {tree,root,cli}=fixture(t),base=path.dirname(tree);
  venvFixture(tree);
  const privateVenv=path.join(tree,'engine/.venv'),sharedVenv=path.join(base,'shared-venv');
  fs.renameSync(privateVenv,sharedVenv);
  const link=(target,dest)=>fs.symlinkSync(target,dest,process.platform==='win32'?'junction':'dir');
  link(sharedVenv,privateVenv);
  put(tree,'mock/PIL.py','');
  for(const name of ['bridge','web']){
    const shared=path.join(base,name),dir=path.join(tree,'workbench',name);
    put(shared,'marker','preserve');
    fs.mkdirSync(dir,{recursive:true});
    link(shared,path.join(dir,'node_modules'));
  }
  const kept=put(root,'projects/zhiqing-demo/user-edit','preserve');
  const stub=put(tree,'installers.mjs',[
    "import fs from 'node:fs';import path from 'node:path';import cp from 'node:child_process';import {syncBuiltinESMExports} from 'node:module';",
    "const original=cp.spawnSync;cp.spawnSync=(cmd,args,opts)=>{if(args.includes('install')&&args.includes('pip'))return {status:0};",
    "if(args.includes('install') && ['cmd.exe','pnpm','npm'].includes(cmd)){",
    "const files=path.basename(opts.cwd)==='bridge'?['zod/package.json','@modelcontextprotocol/sdk/package.json']:['vite/bin/vite.js'];",
    "for(const name of files){const f=path.join(opts.cwd,'node_modules',name);fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,'{}');}return {status:0};}",
    "return original(cmd,args,opts);};syncBuiltinESMExports();",
  ].join('\n'));
  const result=cli(['setup','--force','--skip-network-check'],{env:{PYTHONPATH:path.join(tree,'mock'),NODE_OPTIONS:'--import "'+pathToFileURL(stub).href+'"'}});
  assert.equal(result.status,0,result.stderr);
  for(const name of ['bridge','web']){
    assert.deepEqual(fs.readdirSync(path.join(base,name)),['marker']);
    assert.equal(fs.lstatSync(path.join(tree,'workbench',name,'node_modules')).isSymbolicLink(),false);
  }
  assert.equal(fs.lstatSync(privateVenv).isSymbolicLink(),false);assert.equal(fs.readFileSync(kept,'utf8'),'preserve');
});

