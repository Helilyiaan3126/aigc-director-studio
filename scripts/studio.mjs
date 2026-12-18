import fs from 'node:fs';
import path from 'node:path';
import {networkInterfaces} from 'node:os';
import {createInterface} from 'node:readline/promises';
import {spawn,spawnSync,execFile} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {inspectWebNode,tsFlags} from './lib/runtime-env.mjs';
import {ensureNode,ensurePython,installCommand} from './lib/bootstrap.mjs';
import {download,networkPreflight,networkHint,proxyEnv} from './lib/network.mjs';
import {setupSteps} from './lib/setup-state.mjs';
import {alive,identity,probePort,portLabel,serviceHealth,stopTracked,waitPortsFree} from './lib/ports.mjs';
import {cloudConfigKeys,diagnosticReport,diagnoseServiceFailure,logTail,redactor} from './lib/diagnose.mjs';
import {probeLocalRuntime,resolveLocalGpuEnabled,setupLocalRuntime,TELA_MODELS} from './lib/local-runtime.mjs';
import {tokenChanges} from './lib/tokens.mjs';
import {parseArgs,parseEnv} from 'node:util';
import {repo,local,env,win,rootPath,userRoot,run,python,inspectPython,maskRemoteHost,archive,checkDirWritable,upsertEnvFile,atomicWrite} from './shared.mjs';

const [command,...args]=process.argv.slice(2);
if(command==='branch') {
  const {runCli}=await import('./branch-launcher.mjs');
  process.exit(await runCli(args));
}
const options=Object.fromEntries(['demo-zip','zip','primary','backup','token','autodl-token','autodl-primary','autodl-backup','idle-minutes','concurrency','preferred-slot','edition','local-gpu','local-video','local-image','delay-ms','url','target','studio-root','models-dir','hf-endpoint','proxy','lines','autodl-token-env','autodl-token-file','token-env'].map(k=>[k,{type:'string'}]));
for(const k of ['skip-demo','skip-local','skip-local-models','skip-models','force-stop','restart','help','all','json','skip-network-check','resume','force','keep-partial','lan','autodl-token-stdin','prompt-token']) options[k]={type:'boolean'};
let v;
try {({values:v}=parseArgs({args,options,allowPositionals:command==='check-workflow'}));}
catch {console.error('参数格式错误，请查看 node scripts/studio.mjs --help');process.exit(1);}
const usage='studio.mjs branch <list|create|start|stop|shortcut|remove> | doctor | diagnose [--lines N] [--json] | setup [--studio-root PATH] [--resume | --force] [--proxy URL] [--skip-network-check] [--demo-zip PATH | --skip-demo] [--skip-local | --skip-local-models] [--models-dir PATH] [--hf-endpoint URL] | setup-local [--models-dir PATH] [--skip-models] [--hf-endpoint URL] [--proxy URL] | start [--lan] [--keep-partial] | stop | status | health | check-workflow [profile|api.json ...] [--target local:video|local:image|cloud:primary|cloud:backup] [--all] [--json] | release-check | update [--force-stop] [--restart] [--delay-ms MS] | download-demo [--zip PATH] | set-remote [--edition pro|friend] [--local-gpu on|off] [--local-video URL] [--local-image URL] [--autodl-token-env VAR | --autodl-token-file PATH | --autodl-token-stdin | --prompt-token] [--token-env VAR] [--autodl-primary UUID] [--autodl-backup UUID] [--concurrency failover|parallel] [--preferred-slot primary|backup] [--idle-minutes N] [--primary URL] [--backup URL] [--token TOKEN]';
const p=(...a)=>path.join(repo,...a);
const runtime=p('.studio-runtime.json');
const updateStatusPath=p('.studio-logs','update-status.json');
const venv=p('engine','.venv',win?'Scripts':'bin',win?'python.exe':'python');
const ports=[env.H3_ENGINE_PORT||18199,env.WORKBENCH_BRIDGE_PORT||18373,env.WORKBENCH_WEB_PORT||18372].map(Number);
const urls=ports.map(n=>'http://127.0.0.1:'+n);
const lanHost=env.STUDIO_LAN_HOST?.trim() || (v.lan?'0.0.0.0':'');
if(lanHost && lanHost!=='0.0.0.0') urls[2]='http://'+lanHost+':'+ports[2];
const endpoints=[urls[0]+'/api/health',urls[1]+'/api/health',urls[2]+'/'];
const services=['engine','bridge','web'];
const webDir=p('workbench/web');
const readState=()=>fs.existsSync(runtime)?JSON.parse(fs.readFileSync(runtime,'utf8')):null;
const saveState=state=>atomicWrite(runtime,JSON.stringify(state,null,2));
const portInfo=(state=readState())=>Promise.all(ports.map((port,i)=>probePort(port,services[i],state?.processes.find(s=>s.name===services[i] && state.ports?.[i]===port))));
function rootAdvice(info) {
  return '数据目录无法写入（'+info.reason+'）。可运行 '+(info.alternatives.length?info.alternatives:['<可写的独立目录>']).map(dir=>'node scripts/studio.mjs setup --studio-root "'+dir+'"').join(' 或 ');
}
async function setupRoot(){
  let root=rootPath(v['studio-root'] || process.env.STUDIO_ROOT || env.STUDIO_ROOT);
  let info=checkDirWritable(root,repo);
  if(!info.ok && !v['studio-root'] && process.stdin.isTTY){
    console.log(rootAdvice(info));
    const rl=createInterface({input:process.stdin,output:process.stdout});
    try {const answer=await rl.question('请输入可写的数据目录：');root=rootPath(answer.trim());} finally {rl.close();}
    info=checkDirWritable(root,repo);
  }
  if(!info.ok) throw Error(rootAdvice(info));
  return userRoot(root);
}
function dependencies(name) {
  const dependencyDir=name==='engine'?p('engine','.venv'):p('workbench',name,'node_modules');
  const shared=fs.lstatSync(dependencyDir,{throwIfNoEntry:false})?.isSymbolicLink();
  if(name==='engine') {
    if(shared || !fs.existsSync(venv) || spawnSync(venv,['-c','import sys;sys.exit(sys.version_info < (3,10))'],{env,stdio:'ignore',windowsHide:true}).status!==0) {
      const [cmd,...a]=python();
      // A branch launcher may share its venv with the main checkout.
      const executable=shared?fs.realpathSync(cmd):cmd;
      if(shared) fs.unlinkSync(dependencyDir);
      run(executable,[...a,'-m','venv',dependencyDir]);
    }
    installCommand(venv,['-m','pip','install','-r',p('engine','requirements.txt')],{env,cwd:repo,service:'PyPI'});
  } else {
    if(shared) fs.unlinkSync(dependencyDir);
    const cwd=p('workbench',name);
    const check=win?['where.exe',['pnpm']]:['pnpm',['--version']];
    const install=(manager,...args)=>installCommand(win?'cmd.exe':manager,win?['/d','/c',manager,...args]:args,{env,cwd,service:'npm registry'});
    if(spawnSync(...check,{env,stdio:'ignore',windowsHide:true}).status===0){
      try {
        const flags=fs.existsSync(path.join(cwd,'pnpm-lock.yaml'))?['--frozen-lockfile']:[];
        install('pnpm','install',...flags);
        return;
      } catch(e) {console.log(e.message+' 尝试 npm。');}
    }
    // The web lock includes antd 6 alongside pro-components' antd 5 peer range.
    const peerFlags=name==='web'?['--legacy-peer-deps']:[];
    install('npm',fs.existsSync(path.join(cwd,'package-lock.json'))?'ci':'install',...peerFlags,'--no-audit','--no-fund');
  }
}
async function demo(root, supplied) {
  const projects=path.join(root,'projects');
  if(fs.lstatSync(path.join(projects,'zhiqing-demo'),{throwIfNoEntry:false})) return console.log('已保留现有 zhiqing-demo');
  const name='zhiqing-demo-v1.0.0.zip';
  let file=supplied?path.resolve(supplied):p('release-artifacts',name);
  let part;
  if(!supplied && !fs.existsSync(file)) {
    part=p('.studio-logs','downloads',name+'.part');
    const url='https://github.com/'+env.STUDIO_GITHUB_REPO+'/releases/download/'+encodeURIComponent(env.STUDIO_DEMO_RELEASE_TAG)+'/'+name;
    try {file=await download(url,part,{env});}
    catch(e){throw Error(networkHint(e,'GitHub')+' 已保留下载进度，再次运行 download-demo 即可续传。');}
  }
  archive('install',file,projects);
  const cfg=path.join(root,'studio.json');
  if(fs.existsSync(cfg)) {
    const parsed=JSON.parse(fs.readFileSync(cfg,'utf8'));
    if(parsed && (parsed.active_project==null || parsed.active_project==='')) {
      parsed.active_project='zhiqing-demo';
      atomicWrite(cfg,JSON.stringify(parsed,null,2));
    }
  }
  console.log(path.join(projects,'zhiqing-demo'));
  if(part) fs.unlinkSync(part);
}
async function probe(url,headers={}) {
  try {const res=await fetch(url,{headers,redirect:'error',signal:AbortSignal.timeout(2500)});await res.body?.cancel();return res.ok;}
  catch {return false;}
}
async function probeJson(url,headers={}) {
  try {
    const res=await fetch(url,{headers,redirect:'error',signal:AbortSignal.timeout(2500)});
    if(!res.ok) return {ok:false,data:null};
    return {ok:true,data:await res.json().catch(()=>null)};
  } catch {return {ok:false,data:null};}
}
function resolveEdition() {
  return (env.STUDIO_EDITION||'friend').trim().toLowerCase()==='pro'?'pro':'friend';
}
function showLocalRuntime(){
  const {hardware,tela}=probeLocalRuntime();
  const scrub=redactor(env);
  console.log('[配置] FEATURE_LOCAL_GPU='+resolveLocalGpuEnabled(env));
  console.log('[检测] 本机 GPU 与内存分级：'+scrub(hardware.tier+' · '+hardware.summary));
  if(!hardware.localRunnable) console.log('[提示] 本机显卡选项已灰置：'+scrub(hardware.reason||hardware.summary));
  console.log(tela.binaryReady?'[通过] TELA_BIN：'+scrub(tela.binaryPath):'[提示] TELA_BIN：未就绪');
  const count=TELA_MODELS.length;
  const missing=tela.missingModels||[];
  console.log((tela.modelsReady?'[通过] ':'[提示] ')+'TELA_MODELS（Tela W4A8）：'+
    (tela.modelsReady?count+'/'+count+' 已就绪':'缺少 '+missing.length+'/'+count+' · '+scrub(missing.join('、'))));
  if(resolveLocalGpuEnabled(env) && hardware.localRunnable && (!tela.binaryReady || !tela.modelsReady)){
    console.log('[提示] 运行 node scripts/studio.mjs setup-local 补齐本机 Tela 环境');
  }
}
function showCloudHint(){
  console.log(env.AUTODL_TOKEN?.trim()?'[提示] 云端显卡配置：已填 Token，请用 set-remote 补充实例 ID':
    '[提示] 云端显卡配置：未配置（无 Token 不产生云端资费；如需云端可运行 set-remote 写入）');
}
function localComfyEndpoints() {
  if(!resolveLocalGpuEnabled(env)) return {video:'',image:''};
  const url=(value,port)=>/^off$/i.test(value?.trim())?'':(value?.trim()||'http://127.0.0.1:'+port).replace(/\/$/,'');
  return {video:url(env.LOCAL_COMFY_VIDEO_URL,8188),image:url(env.LOCAL_COMFY_IMAGE_URL,8189)};
}
async function status() {
  console.log('STUDIO_ROOT',redactor(env)(rootPath()));
  const edition=resolveEdition();
  console.log('edition', edition==='pro'?'超测服 (pro · 本机+云端全量工作流)':'好友发布版 (friend)');
  if(command==='status') showLocalRuntime();
  const checks=endpoints.map((url,i)=>[services[i],url,{}]);
  const localComfy=localComfyEndpoints();
  if(localComfy.video) checks.push(['LOCAL_VIDEO', localComfy.video+'/system_stats', {}]);
  if(localComfy.image) checks.push(['LOCAL_IMAGE', localComfy.image+'/system_stats', {}]);
  for(const slot of ['PRIMARY','BACKUP']) {
    const url=env['REMOTE_COMFY_'+slot+'_URL']?.trim();
    const key=env.REMOTE_COMFY_AUTH_HEADER||'Authorization';
    const token=env.REMOTE_COMFY_TOKEN;
    if(url) checks.push([slot, url.replace(/\/$/,'')+'/history?max_items=1',token?{[key]:key.toLowerCase()==='authorization'?'Bearer '+token:token}:{}]);
  }
  const results=await Promise.all(checks.map(async ([label,url,headers])=>{
    if(!url) return [label,null,null];
    if(label==='bridge') {const r=await probeJson(url,headers);return [label,r.ok,r.data];}
    return [label,await probe(url,headers),null];
  }));
  for(const [label,ok] of results.filter(([label])=>!['PRIMARY','BACKUP'].includes(label))) console.log(label,ok?'在线':'无响应');
  const bridgeHealth=results[1]?.[2];
  if(bridgeHealth && typeof bridgeHealth.codexImageAvailable==='boolean') {
    console.log('codex_image', bridgeHealth.codexImageAvailable?'可用（默认优先 · 免云端显卡）':'未检测到（云端 H3 Image 需另行配置）');
  }
  const hasAutodlEnv=Boolean((env.AUTODL_TOKEN||'').trim() && ((env.AUTODL_PRIMARY_INSTANCE_UUID||'').trim() || (env.AUTODL_BACKUP_INSTANCE_UUID||'').trim()));
  const cloudPower=bridgeHealth?.cloudPower;
  const hasAutodl=hasAutodlEnv || Boolean(cloudPower?.configured);
  if(hasAutodl) {
    const slots=Array.isArray(cloudPower?.slots)?cloudPower.slots:[];
    const ids=['primary','backup'].flatMap((slot,i)=>{
      const id=env['AUTODL_'+slot.toUpperCase()+'_INSTANCE_UUID'] || slots.find(s=>s.slot===slot)?.maskedInstance;
      return id?[(i?'备实例 ':'主实例 ')+maskId(id)]:[];
    });
    console.log('AutoDL Pro API: 已配置'+(ids.length?'（'+ids.join(' / ')+'）':''));
    const idle=Number(cloudPower?.idleShutdownMinutes??env.AUTODL_IDLE_SHUTDOWN_MINUTES??20);
    console.log('自动关机: '+(Number.isFinite(idle)?idle:20)+' 分钟（报错保机）');
    const phase=cloudPower?.phase;
    const mode=(cloudPower?.concurrencyMode||env.AUTODL_CONCURRENCY_MODE)==='parallel'?'双机并发':'主备容灾';
    const phaseLabels={
      ready:'已开机就绪',
      waking:'开机中',
      waiting_comfy:'开机中（等待 ComfyUI 就绪）',
      stopping:'关机中',
      error:'开机异常',
      idle:'待机中（发片自动开机 · 空闲自动停表）',
      unconfigured:'未配置',
    };
    const phaseText=phaseLabels[phase]||(hasAutodlEnv && !bridgeHealth?'待机中（发片自动开机 · 空闲自动停表）':'状态未知');
    console.log('云端显卡状态: '+phaseText+' · '+mode);
  }
  const staticSlots=results.filter(([label])=>['PRIMARY','BACKUP'].includes(label));
  if(!staticSlots.length && !hasAutodl) showCloudHint();
  console.log('静态 ComfyUI 地址: '+(staticSlots.length?staticSlots.map(([name,ok])=>name+' '+(ok?'在线':'无响应')).join(' / '):'未配置'));
  if(command==='health') {
    const failed=results.some(([label,ok])=>{
      if(label==='LOCAL_VIDEO' || label==='LOCAL_IMAGE') return false;
      if(hasAutodl && (label==='PRIMARY' || label==='BACKUP')) return false;
      return ok===false;
    });
    if(failed) process.exitCode=1;
  }
}
function git(...args) {
  const r=spawnSync('git',args,{cwd:repo,encoding:'utf8',windowsHide:true});
  if(r.status!==0) throw Error('git '+args[0]+' 失败');
  return r.stdout.trim();
}
function currentBranch() {
  const r=spawnSync('git',['symbolic-ref','--short','HEAD'],{cwd:repo,encoding:'utf8',windowsHide:true});
  return (r.status===0 && r.stdout.trim()) ? r.stdout.trim() : 'main';
}
function versionCheck() {
  const branch=currentBranch();
  execFile('git',['ls-remote','origin','refs/heads/'+branch],{cwd:repo,timeout:2900,windowsHide:true,env:{...env,GIT_TERMINAL_PROMPT:'0'}},(err,out)=>{
    if(!err && out.trim()) {
      const head=spawnSync('git',['rev-parse','HEAD'],{cwd:repo,encoding:'utf8'}).stdout?.trim();
      if(head && head!==out.split(/\s/)[0]) console.log('发现工作台新版本（分支 '+branch+'），可在网页顶部点击「一键更新并重启」或运行 node scripts/studio.mjs update --force-stop --restart');
    }
  });
}
function writeUpdateStatus(payload) {
  const data=JSON.stringify({...payload,updatedAt:new Date().toISOString()},null,2);
  fs.mkdirSync(path.dirname(updateStatusPath),{recursive:true});
  const temp=updateStatusPath+'.'+process.pid+'.tmp';
  try {
    fs.writeFileSync(temp,data,'utf8');
    fs.renameSync(temp,updateStatusPath);
  } catch {
    try{fs.rmSync(temp,{force:true});}catch{}
    fs.writeFileSync(updateStatusPath,data,'utf8');
  }
}
async function stop(state,opts={}) {
  const remaining=await stopTracked(state,opts);
  if(remaining.length){
    saveState({...state,status:'partial',processes:remaining});
    throw Error('部分进程仍存活，已保留运行记录，请重新运行 stop。');
  }
  fs.rmSync(runtime,{force:true});
}
async function studioServiceHealth(port,name) {
  if(name==='web' && lanHost && lanHost!=='0.0.0.0') return probe(urls[2]);
  return serviceHealth(port,name);
}

async function start(root) {
  env.FEATURE_LOCAL_GPU=String(resolveLocalGpuEnabled(env));
  const previous=readState();
  if(previous) {
    const active=previous.processes.some(s=>{
      if(!alive(s.pid)) return false;
      const now=identity(s.pid);
      return !s.birth || !now || now===s.birth;
    });
    if((previous.status==='starting' && alive(previous.ownerPid)) || active) throw Error('已有运行记录，请先执行 status 或 stop');
    fs.rmSync(runtime,{force:true});
  }
  const blocked=(await portInfo(null)).filter(s=>s.state!=='free');
  if(blocked.length) throw Error(blocked.map(portLabel).join('\n'));
  const node=inspectWebNode(webDir,env,{allowWasmHost:true});
  if(!node.ok) throw Error(diagnoseServiceFailure('web',node.signedHost || node.attempts.some(a=>a.reason==='native_signature')?'Team ID':'MODULE_NOT_FOUND'));
  if(node.executable!==process.execPath) console.log('Bridge 和 Web 切换至独立 Node '+node.executable);
  versionCheck();
  const preload=env.STUDIO_ROLLUP_WASM==='1'?['--require',p('scripts/lib/rollup-wasm-preload.cjs')]:[];
  const engineArgs=lanHost?[p('engine/src/cli.py'),'serve','--host','127.0.0.1']:[p('engine/src/server.py')];
  const webArgs=[p('workbench/web/node_modules/vite/bin/vite.js'),'--host',lanHost || '127.0.0.1','--port',String(ports[2]),'--strictPort'];
  const specs=[
    [venv,engineArgs,p('engine')],
    [node.executable,[...tsFlags(node.version),p('workbench/bridge/src/index.ts')],p('workbench/bridge')],
    [node.executable,[...preload,...webArgs],webDir],
  ];
  const state={status:'starting',ownerPid:process.pid,STUDIO_ROOT:root,ports,lanHost:lanHost||null,processes:[]};
  fs.writeFileSync(runtime,JSON.stringify(state),{flag:'wx',mode:0o600});
  let service='engine',logOffset=0;
  try {
    fs.mkdirSync(p('.studio-logs'),{recursive:true});
    for(const [i,[cmd,a,cwd]] of specs.entries()) {
      service=services[i];
      logOffset=fs.statSync(p('.studio-logs',service+'.log'),{throwIfNoEntry:false})?.size||0;
      const log=fs.openSync(p('.studio-logs',services[i]+'.log'),'a');
      let child;
      try {
        child=spawn(cmd,a,{cwd,detached:true,windowsHide:true,stdio:['ignore',log,log],env:{...env,...(lanHost && {STUDIO_BRIDGE_HOST:"127.0.0.1"}),STUDIO_ROOT:root,H3_ENGINE_PORT:String(ports[0]),H3_ENGINE_URL:urls[0],STUDIO_BRIDGE_PORT:String(ports[1]),WORKBENCH_BRIDGE_PORT:String(ports[1]),WORKBENCH_BRIDGE_URL:urls[1]}});
        await new Promise((ok,bad)=>{child.once('spawn',ok);child.once('error',bad);});
      } finally {fs.closeSync(log);}
      const entry={name:services[i],pid:child.pid,birth:''};
      state.processes.push(entry);
      child.unref();
      saveState(state);
      entry.birth=identity(child.pid);
      if(entry.birth) saveState(state);
      const deadline=Date.now()+45000;
      while(!await studioServiceHealth(ports[i],services[i])) {
        if(child.exitCode!==null || child.signalCode!==null || Date.now()>deadline) throw Error(services[i]+' 启动失败，请查看 .studio-logs');
        await delay(250);
      }
    }
    state.status='running';saveState(state);
    console.log('工作台 '+urls[2]+'\n嵌入式 '+urls[2]+'/embed');
    if(lanHost) {
      for(const addr of Object.values(networkInterfaces()).flat()) {
        if(addr?.family==='IPv4' && !addr.internal && (lanHost==='0.0.0.0' || lanHost===addr.address)) {
          console.log('局域网 http://'+addr.address+':'+ports[2]);
        }
      }
    }
  } catch(e) {
    let log='';
    try {log=logTail(p('.studio-logs',service+'.log'),50,logOffset);}
    catch {console.error(service+' 日志无法读取');}
    console.error(diagnoseServiceFailure(service,log+'\n'+e.message));
    if(log) console.error(redactor(env)(log));
    const started=state.processes.filter(s=>alive(s.pid));
    if(v['keep-partial'] && started.length) saveState({...state,status:'partial',processes:started});
    else {
      await stop(state,{forceRollback:true});
      await waitPortsFree(started.map(s=>ports[services.indexOf(s.name)]));
      if(started.length) console.error('已自动回滚并清理已启动的 '+started.map(s=>s.name).join('、'));
    }
    throw Error(service+' 启动失败'+(v['keep-partial'] && started.length?'，已保留部分运行服务，可用 stop 清理':''));
  }
}
function maskId(id) {return String(id).startsWith('pro-')?'pro-******':'******';}
async function setRemote() {
  const changes=await tokenChanges(v,env);
  if(v.edition!==undefined) {
    const ed=v.edition.trim().toLowerCase();
    if(!['pro','friend'].includes(ed)) throw Error('无效的 --edition（仅支持 pro 或 friend）');
    changes.STUDIO_EDITION=ed;
  }
  if(v['local-gpu']!==undefined) {
    const lg=v['local-gpu'].trim().toLowerCase();
    if(['1','true','yes','on'].includes(lg)) changes.FEATURE_LOCAL_GPU='true';
    else if(['0','false','no','off'].includes(lg)) changes.FEATURE_LOCAL_GPU='false';
    else throw Error('无效的 --local-gpu（仅支持 on 或 off）');
  }
  for(const [envKey,raw] of [['LOCAL_COMFY_VIDEO_URL',v['local-video']],['LOCAL_COMFY_IMAGE_URL',v['local-image']]]) {
    if(raw===undefined) continue;
    const clean=raw.trim();
    if(clean) {
      let u;
      try{u=new URL(clean);}catch{throw Error('无效本机 ComfyUI URL');}
      if(!['https:','http:'].includes(u.protocol)||u.username||u.password||u.search||u.hash||/\s/.test(clean)) throw Error('需要 HTTP(S) 服务根地址');
      changes[envKey]=clean.replace(/\/$/,'');
    } else {
      changes[envKey]='';
    }
  }
  if(v.concurrency!==undefined) {
    const cm=v.concurrency.trim().toLowerCase();
    if(!['failover','parallel'].includes(cm)) throw Error('无效的 --concurrency（仅支持 failover 或 parallel）');
    changes.AUTODL_CONCURRENCY_MODE=cm;
  }
  if(v['preferred-slot']!==undefined) {
    const ps=v['preferred-slot'].trim().toLowerCase();
    if(!/^[a-z0-9_-]{2,32}$/.test(ps)) throw Error('无效的 --preferred-slot（如 primary 或 backup）');
    changes.AUTODL_PREFERRED_SLOT=ps;
  }
  for(const [slot,url] of [['PRIMARY',v.primary],['BACKUP',v.backup]]) {
    if(url===undefined) continue;
    let u;
    try{u=new URL(url);}catch{throw Error('无效 URL');}
    if(!['https:','http:'].includes(u.protocol)||u.username||u.password||u.search||u.hash||/\s/.test(url)) throw Error('需要 HTTP(S) 服务根地址');
    changes['REMOTE_COMFY_'+slot+'_URL']=url.replace(/\/$/,'');
  }
  for(const [slot,uid] of [['PRIMARY',v['autodl-primary']],['BACKUP',v['autodl-backup']]]) {
    if(uid===undefined) continue;
    const clean=uid.trim();
    if(!/^[A-Za-z0-9_-]{4,64}$/.test(clean)) throw Error('无效的 AutoDL 实例 ID');
    changes['AUTODL_'+slot+'_INSTANCE_UUID']=clean;
  }
  if(v['idle-minutes']!==undefined) {
    const raw=v['idle-minutes'].trim();
    if(!/^\d+$/.test(raw) || Number(raw)<0 || Number(raw)>1440) throw Error('无效的空闲关机分钟数（需 0–1440）');
    changes.AUTODL_IDLE_SHUTDOWN_MINUTES=String(Number(raw));
  }
  if(!Object.keys(changes).length) throw Error('需要提供至少一项配置参数');
  upsertEnvFile(local,changes);
  console.log('远端配置已保存，重启工作台后生效');
}
function probeCmd(cmd,args,childEnv=env) {
  const options={env:childEnv,encoding:'utf8',windowsHide:true,timeout:6000,stdio:['ignore','pipe','pipe']};
  const r=win&&['pnpm','npm'].includes(cmd)?spawnSync('cmd.exe',['/d','/c',cmd,...args],options):spawnSync(cmd,args,options);
  return {ok:!r.error&&r.status===0, out:(r.stdout||'').trim()};
}
function nodeToolEnv(bin){
  if(!bin) return env;
  const key=Object.keys(env).find(k=>k.toLowerCase()==='path')||'PATH';
  return {...env,[key]:path.dirname(bin)+path.delimiter+(env[key]||'')};
}
async function doctor() {
  let hasBlockingError=false;
  const scrub=redactor(env);
  const line=(tag,name,detail)=>console.log(tag+' '+name+'：'+scrub(detail));

  try {
    const root=rootPath(),info=checkDirWritable(root,repo);
    if(!info.ok) throw Error(rootAdvice(info));
    line('[通过]','数据目录可写',root);
  } catch(e){hasBlockingError=true;line('[缺失]','数据目录',e.message);}
  // 1. Git
  const gitRes=probeCmd('git',['--version']);
  if(gitRes.ok) line('[通过]','Git',gitRes.out);
  else { hasBlockingError=true; line('[缺失]','Git','未检测到 Git。Windows: winget install -e --id Git.Git | macOS: brew install git'); }

  // 2. Node.js
  const node=inspectWebNode(webDir,env);
  if(node.ok) line('[通过]','Node.js',node.version+' '+node.executable+(node.signedHost?'（当前为 macOS 应用内 Node，启动时切换）':''));
  else {hasBlockingError=true;line('[缺失]','Node.js',node.signedHost?'macOS 应用签名限制。运行 node scripts/studio.mjs setup 安装独立 Node。':'需要能加载前端依赖的 Node >=22.6，请运行 setup 或设置 STUDIO_NODE_BIN');}

  // 3. Python
  const py=inspectPython();
  if(py.ok) line('[通过]','Python','Python '+py.version+'（'+py.source+'）');
  else if(py.isStoreAlias) { hasBlockingError=true; line('[缺失]','Python','检测到 Windows 应用商店占位假命令 WindowsApps\\python.exe，不是可用 Python；请安装 Python 3.12：winget install -e --id Python.Python.3.12，并在系统设置「应用执行别名」中关闭 python.exe'); }
  else { hasBlockingError=true; line('[缺失]','Python',(py.version?'当前为 '+py.version+'，':'未检测到可用版本，')+'需要 Python >= 3.10。Windows: winget install -e --id Python.Python.3.12 | macOS: brew install python@3.12'); }

  if(!py.ok) line('[提示]','Python 自动修复','安装器 '+(Object.entries(py.installers).filter(([,value])=>value).map(([name])=>name).join(' / ')||'未发现')+'。运行 node scripts/studio.mjs setup 自动安装（macOS / Linux），Windows 可用 winget install -e --id Python.Python.3.12');
  // 4. pnpm / npm
  const toolEnv=nodeToolEnv(node.executable);
  const pnpmRes=probeCmd('pnpm',['--version'],toolEnv);
  const npmRes=probeCmd('npm',['--version'],toolEnv);
  if(pnpmRes.ok) line('[通过]','包管理器','pnpm '+pnpmRes.out);
  else if(npmRes.ok) line('[提示]','包管理器','npm '+npmRes.out+'（未装 pnpm，安装依赖时将自动降级用 npm）');
  else { hasBlockingError=true; line('[缺失]','包管理器','未检测到 pnpm 或 npm，请重装 Node.js 22 LTS'); }

  // 5. STUDIO_ROOT & initialized deps
  try {
    const root=userRoot();
    const readyParts=[
      '引擎环境 '+(fs.existsSync(venv)?'已就绪':'未初始化'),
      'Bridge 依赖 '+(fs.existsSync(p('workbench','bridge','node_modules'))?'已就绪':'未初始化'),
      '前端依赖 '+(fs.existsSync(p('workbench','web','node_modules'))?'已就绪':'未初始化'),
    ];
    line('[通过]','数据隔离目录',root+'（'+readyParts.join(' / ')+'）');
  } catch(err) {
    hasBlockingError=true;
    line('[缺失]','数据隔离目录',err instanceof Error?err.message:String(err));
  }

  // 6. Local ports
  const portStates=await portInfo();
  const blockedPorts=portStates.some(s=>['occupied','permission_denied'].includes(s.state));
  if(blockedPorts) hasBlockingError=true;
  line(blockedPorts?'[提示]':'[通过]','本地端口',portStates.map(portLabel).join(' | '));

  // 7. Codex CLI (optional, never blocking)
  const codexDisabled=['false','0','no','off'].includes((env.CODEX_IMAGE_ENABLED||'').trim().toLowerCase());
  if(codexDisabled) {
    line('[提示]','Codex 生图','已关闭（CODEX_IMAGE_ENABLED=false），云端 H3 Image 需另行配置');
  } else {
    const customCodex=(env.CODEX_BIN||'').trim();
    const hasCodex=(customCodex && fs.existsSync(customCodex)) || probeCmd(win?'where.exe':'which',['codex']).ok;
    if(hasCodex) line('[通过]','Codex 生图','已检测到 Codex CLI，生图默认走本机免云端显卡');
    else line('[提示]','Codex 生图','未安装（可选，云端 H3 Image 需另行配置）');
  }

  // 8. Local Tela and optional ComfyUI are available in both editions.
  const edition=resolveEdition();
  line('[通过]','当前模式',edition==='pro'?'超测服 Pro（本机+云端混跑 · 全量工作流 · 可视化工作流管理）':'好友发布版 Friend（本机显卡默认开启，云端可选）');
  showLocalRuntime();
  const localComfy=localComfyEndpoints();
  if(localComfy.video || localComfy.image) {
    const localChecks=await Promise.all([
      localComfy.video ? probe(localComfy.video+'/system_stats').then(ok=>'视频 '+(ok?'在线':'离线')) : Promise.resolve(null),
      localComfy.image ? probe(localComfy.image+'/system_stats').then(ok=>'生图 '+(ok?'在线':'离线')) : Promise.resolve(null),
    ]);
    line('[提示]','本机 ComfyUI（可选）',localChecks.filter(Boolean).join(' | '));
  }

  // 9. Cloud Auto-Wake (AutoDL Pro API) & Static Remote ComfyUI (.env.local)
  const autodlToken=(env.AUTODL_TOKEN||'').trim();
  const autodlPrimary=(env.AUTODL_PRIMARY_INSTANCE_UUID||'').trim();
  const autodlBackup=(env.AUTODL_BACKUP_INSTANCE_UUID||'').trim();
  const hasAutodl=Boolean(autodlToken && (autodlPrimary || autodlBackup));
  if(hasAutodl) {
    const idleMin=(env.AUTODL_IDLE_SHUTDOWN_MINUTES||'20').trim()||'20';
    const concMode=(env.AUTODL_CONCURRENCY_MODE||'failover').trim().toLowerCase()==='parallel'?'双机并发':'主备容灾';
    const prefSlot=(env.AUTODL_PREFERRED_SLOT||'primary').trim();
    const slotsDesc=[autodlPrimary?'主实例 '+maskId(autodlPrimary):'',autodlBackup?'备实例 '+maskId(autodlBackup):''].filter(Boolean).join(' / ');
    line('[通过]','云端自动开机','已配置 AutoDL Pro ('+slotsDesc+'，'+concMode+' · 优先 '+prefSlot+' · 报错保机 · 空闲 '+idleMin+' 分钟自动停表)');
  }
  const remoteSlots=[['PRIMARY','主槽'],['BACKUP','备槽']].map(([slot,name])=>[name,(env['REMOTE_COMFY_'+slot+'_URL']||'').trim()]);
  const configuredSlots=remoteSlots.filter(([,u])=>Boolean(u));
  if(!configuredSlots.length && !hasAutodl) {
    showCloudHint();
  } else if(configuredSlots.length) {
    const key=env.REMOTE_COMFY_AUTH_HEADER||'Authorization';
    const token=env.REMOTE_COMFY_TOKEN;
    const headers=token?{[key]:key.toLowerCase()==='authorization'?'Bearer '+token:token}:{};
    for(const [name,url] of configuredSlots) {
      const mask=maskRemoteHost(url)||'***';
      const ok=await probe(url.replace(/\/$/,'')+'/history?max_items=1',headers);
      line(ok?'[通过]':'[提示]','云端显卡'+name,'已配置 ('+mask+') · '+(ok?'在线':'当前未连通（若云端显卡未开机属正常）'));
    }
  }

  if(hasBlockingError) {
    console.log('\n存在必需依赖缺失，请先按上方提示补齐后再运行 setup。');
    process.exitCode=1;
  } else {
    console.log('\n体检通过，可继续运行 setup 安装依赖或 start 启动工作台。');
  }
}
function checkWorkflow() {
  const pyArgs=[p('engine','src','cloud_preflight.py'),...args];
  const [cmd,...base]=python();
  const r=spawnSync(cmd,[...base,...pyArgs],{cwd:repo,env,stdio:'inherit',windowsHide:true});
  if(r.error) throw r.error;
  process.exitCode=r.status??1;
}
function releaseCheck() {
  let hasIssue=false;
  const branch=currentBranch();
  console.log('=== 好友发布版发版前体检 ===');
  console.log('当前分支：'+branch);
  const trackedEnv=git('ls-files','--','.env.local');
  if(trackedEnv) { hasIssue=true; console.log('[拦截] .env.local 已被 Git 跟踪，严禁推送！'); }
  else console.log('[通过] 敏感配置 .env.local 未被 Git 跟踪');
  const envExample=p('.env.example');
  if(!fs.existsSync(envExample)){
    hasIssue=true;
    console.log('[拦截] 缺少 .env.example 配置模板');
  } else {
    const template=fs.readFileSync(envExample,'utf8');
    const example=parseEnv(template);
    if(example.FEATURE_LOCAL_GPU!=='true'){
      hasIssue=true;
      console.log('[拦截] .env.example 必须设置 FEATURE_LOCAL_GPU=true');
    }
    // A trailing empty assignment can hide a credential in parseEnv's merged result.
    const entries=template.split(/\r?\n/).map(line=>parseEnv(line));
    const unsafe=cloudConfigKeys.filter(key=>example[key]!=='' || entries.some(entry=>entry[key]));
    if(unsafe.length){
      hasIssue=true;
      console.log('[拦截] .env.example 必须包含并留空这些云端配置：'+unsafe.join('、'));
    } else console.log('[通过] .env.example 云端凭据、实例 ID 和地址均为空');
  }

  const profilesDir=p('engine','profiles');
  const manifests=fs.readdirSync(profilesDir).filter(f=>f.endsWith('.profile.json')).sort()
    .map(f=>[f,JSON.parse(fs.readFileSync(path.join(profilesDir,f),'utf8').replace(/^\uFEFF/,''))])
    .sort(([,a],[,b])=>(a.order??999)-(b.order??999));
  const friendList=[];
  const proOnlyList=[];
  const disabledList=[];
  for(const [f,data] of manifests) {
    const id=data.id||f.replace(/\.profile\.json$/,'');
    if(data.enabled!==false) {
      if(![undefined,'remote_http','tela'].includes(data.backend)) {
        hasIssue=true;
        console.log('[拦截] 好友工作流 '+id+' 使用不支持的后端 '+data.backend);
      }
      const targets=[data.default_target,...(Array.isArray(data.target_chain)?data.target_chain:[])];
      const localTarget=targets.find(target=>String(target).startsWith('local:') && target!=='local:tela');
      if(targets.includes('cloud:quality')) {
        hasIssue=true;
        console.log('[拦截] 好友工作流 '+id+' 的默认目标或兜底链包含手动槽 cloud:quality');
      }
      if(localTarget) {
        hasIssue=true;
        console.log('[拦截] 好友工作流 '+id+' 的默认目标或兜底链包含 '+localTarget);
      }
    }
    if(data.backend==='tela') {
      const model=data.mode==='upscale' ? data.tela?.upscaler_models?.[data.tela?.upscaler] : data.tela?.checkpoint;
      if(typeof model!=='string' || !model.trim()) {
        hasIssue=true;
        console.log('[缺失] 工作流 '+id+' 缺少 '+(data.mode==='upscale'?'tela.upscaler_models':'tela.checkpoint'));
        continue;
      }
    } else if(typeof data.template!=='string' || !data.template.trim() || !fs.statSync(path.join(profilesDir,data.template),{throwIfNoEntry:false})?.isFile()) {
      hasIssue=true;
      console.log('[缺失] 工作流 '+id+' 缺少模板文件 '+data.template);
      continue;
    }
    if(data.enabled!==false) friendList.push(id+' ('+(data.label||'')+')');
    else if(data.pro_enabled!==false) proOnlyList.push(id+' ('+(data.label||'')+')');
    else disabledList.push(id);
  }
  console.log('[好友发布版开放 · '+friendList.length+' 套]');
  for(const item of friendList) console.log('  - '+item);
  console.log('[仅超测服自用 · '+proOnlyList.length+' 套]');
  for(const item of proOnlyList) console.log('  - '+item);
  if(disabledList.length) console.log('[已归档停用 · '+disabledList.length+' 套] '+disabledList.join(', '));
  if(hasIssue) {
    console.log('\n发版前体检未通过，请先修复上述问题。');
    process.exitCode=1;
  } else {
    console.log('\n发版前体检通过！合入 main 并推送即可向好友发布。');
  }
}
function setupLocal(){
  return setupLocalRuntime({repo,env,modelsDir:v['models-dir'],hfEndpoint:v['hf-endpoint'],
    skipModels:v['skip-local-models']||v['skip-models']});
}
async function setup(root) {
  env.STUDIO_ROOT=root;
  upsertEnvFile(local,{STUDIO_ROOT:root});
  if(!v['skip-network-check']){
    for(const result of await networkPreflight(env)) console.log((result.ok?'[通过]':'[提示]')+' '+result.host+' '+(result.reason||'可达'));
  }
  console.log('[进行中] 检查 Node 和 Python 运行环境');
  const node=await ensureNode(repo,env);
  if(node.executable!==process.execPath || env.STUDIO_NODE_BIN){
    env.STUDIO_NODE_BIN=node.executable;
    upsertEnvFile(local,{STUDIO_NODE_BIN:node.executable});
    Object.assign(env,nodeToolEnv(node.executable));
  }
  const py=await ensurePython(repo,env);
  if(py.source!=='PATH' && py.source!=='venv'){
    env.STUDIO_PYTHON_BIN=py.executable;
    upsertEnvFile(local,{STUDIO_PYTHON_BIN:py.executable});
  }
  console.log('[已完成] Node '+node.version+'，Python '+py.version+'（'+py.source+'）');
  fs.mkdirSync(path.join(root,'projects'),{recursive:true});
  const cfg=path.join(root,'studio.json');
  if(!fs.existsSync(cfg)) fs.writeFileSync(cfg,JSON.stringify({studio_root:root,active_project:null},null,2),{flag:'wx'});
  const artifacts={
    engine:()=>fs.existsSync(venv) && spawnSync(venv,['-c','import PIL,sys;sys.exit(sys.version_info < (3,10))'],{env,stdio:'ignore',windowsHide:true}).status===0,
    bridge:()=>['zod','@modelcontextprotocol/sdk'].every(pkg=>fs.existsSync(p('workbench/bridge/node_modules',pkg,'package.json'))),
    web:()=>fs.existsSync(p('workbench/web/node_modules/vite/bin/vite.js')) && inspectWebNode(webDir,env).ok,
    demo:()=>fs.existsSync(path.join(root,'projects/zhiqing-demo')),
  };
  const actions={
    engine:()=>dependencies('engine'),bridge:()=>dependencies('bridge'),web:()=>dependencies('web'),
    ...(!v['skip-local'] && {local:setupLocal}),
    demo:()=>demo(root,v['demo-zip']),
  };
  await setupSteps({repo,root,artifacts,actions,force:v.force,skipDemo:v['skip-demo']});
}
async function diagnose(){
  const lines=Number(v.lines??50);
  if(!Number.isSafeInteger(lines) || lines<0) throw Error('--lines 需要非负整数');
  const node=inspectWebNode(webDir,env),py=inspectPython();
  const tools=Object.fromEntries(['pnpm','npm','git'].map(name=>[name,probeCmd(name,['--version'],nodeToolEnv(node.executable)).out||null]));
  for(const name of ['uv','brew']) tools[name]=py.installers[name]?probeCmd(py.installers[name],['--version']).out:null;
  let state;
  try {state=readState();} catch {state={status:'运行记录无法读取',processes:[]};}
  const [portStates,health]=await Promise.all([portInfo(state),Promise.all(ports.map((port,i)=>studioServiceHealth(port,services[i])))]);
  const report=diagnosticReport({env,root:rootPath(),node,python:py,tools,ports:portStates,health:Object.fromEntries(services.map((name,i)=>[name,health[i]])),runtime:state,logsDir:p('.studio-logs'),lines,localRuntime:probeLocalRuntime()});
  const rootInfo=checkDirWritable(rootPath(),repo);
  if(!rootInfo.ok) report.fixes.push(rootAdvice(rootInfo));
  const scrub=redactor(env);
  const formatted=JSON.stringify(report,(_key,value)=>typeof value==='string'?scrub(value):value,2);
  if(v.json) return console.log(formatted);
  for(const [section,value] of Object.entries(JSON.parse(formatted))){
    console.log('\n'+section);
    if(section==='logs'){
      for(const [name,tail] of Object.entries(value)) console.log(name+'.log\n'+tail);
    } else console.log(typeof value==='string'?value:JSON.stringify(value,null,2));
  }
}
async function main(){
  if(!command||command==='--help'||v.help) return console.log(usage);
  if(command==='doctor') return doctor();
  if(command==='check-workflow') return checkWorkflow();
  if(command==='release-check') return releaseCheck();
  if(Number(process.versions.node.split('.')[0])<22) throw Error('需要 Node >=22');
  if(command==='diagnose') return diagnose();
  if(v.proxy) Object.assign(env,proxyEnv(v.proxy));
  switch(command){
    case 'setup':return setup(await setupRoot());
    case 'setup-local':return setupLocal();
    case 'start':return start(userRoot());
    case 'stop':if(fs.existsSync(runtime)) await stop(readState());else console.log('无运行记录');break;
    case 'status':case 'health':return status();
    case 'download-demo':return demo(userRoot(),v.zip);
    case 'set-remote':return setRemote();
    case 'update':{
      const delayMs=Math.min(5000,Math.max(0,Number(v['delay-ms']||0)||0));
      if(delayMs>0) await delay(delayMs);
      const beforeHead=git('rev-parse','HEAD');
      let stoppedForRestart=false;
      let startingPhase=false;
      writeUpdateStatus({state:'updating',phase:'checking',message:'正在检查任务状态并准备更新...',beforeCommit:beforeHead});
      try {
        if(spawnSync('git',['diff','--quiet'],{cwd:repo,windowsHide:true}).status!==0 || spawnSync('git',['diff','--cached','--quiet'],{cwd:repo,windowsHide:true}).status!==0) {
          throw Error('工作区有未提交的代码改动，为避免覆盖已暂停自动更新');
        }
        if(fs.existsSync(runtime)) {
          if(!v['force-stop']) throw Error('请确认生成任务已结束，再 stop 或 update --force-stop');
          const state=readState();
          const engine=state.processes.find(s=>s.name==='engine');
          if(engine && alive(engine.pid)) {
            const reply=await fetch('http://127.0.0.1:'+state.ports[0]+'/api/jobs',{signal:AbortSignal.timeout(3000)});
            if(!reply.ok || (await reply.json()).jobs.some(j=>['queued','running'].includes(j.status))) throw Error('任务尚未结束或无法确认，请稍后更新');
          }
          await stop(state);
          stoppedForRestart=true;
          await waitPortsFree(state.ports||ports,8000);
        }
        writeUpdateStatus({state:'updating',phase:'pulling',message:'正在拉取最新代码并同步界面、后台与技能...',beforeCommit:beforeHead});
        git('fetch');
        if(git('ls-files','--','.env.local')||git('ls-tree','--name-only','@{upstream}','--','.env.local')) throw Error('更新目标跟踪了 .env.local，已中止');
        const pending=p('.studio-logs','dependency-update-base');
        const before=fs.existsSync(pending)?fs.readFileSync(pending,'utf8').trim():git('rev-parse','HEAD');
        const target=git('rev-parse','@{upstream}');
        fs.mkdirSync(path.dirname(pending),{recursive:true});
        if(!fs.existsSync(pending)) fs.writeFileSync(pending,before,{flag:'wx'});
        // Pull exactly the revision checked above, including when the upstream advances concurrently.
        git('pull','--ff-only','.',target);
        writeUpdateStatus({state:'updating',phase:'deps',message:'正在检查并更新依赖...',beforeCommit:beforeHead});
        const changes=git('diff','--name-only',before,'HEAD').split(/\r?\n/);
        if(changes.includes('engine/requirements.txt')) dependencies('engine');
        for(const name of ['bridge','web']) if(changes.some(f=>['package.json','package-lock.json','pnpm-lock.yaml'].includes(path.basename(f)) && path.posix.dirname(f)==='workbench/'+name)) dependencies(name);
        fs.unlinkSync(pending);
        const afterHead=git('rev-parse','HEAD');
        if(v.restart) {
          startingPhase=true;
          writeUpdateStatus({state:'updating',phase:'restarting',message:'更新完成，正在重新启动工作台...',beforeCommit:beforeHead,currentCommit:afterHead});
          run(process.execPath,[p('scripts','studio.mjs'),'start'],{cwd:repo});
          writeUpdateStatus({state:'succeeded',phase:'done',message:'工作台已更新到最新版本并完成重启',beforeCommit:beforeHead,currentCommit:afterHead});
        } else {
          writeUpdateStatus({state:'succeeded',phase:'done',message:'工作台已更新到最新版本',beforeCommit:beforeHead,currentCommit:afterHead});
        }
        console.log('程序更新完成');
        break;
      } catch(err) {
        const errMsg=err instanceof Error?err.message:String(err);
        writeUpdateStatus({state:'failed',phase:'failed',message:errMsg,beforeCommit:beforeHead});
        if(v.restart && stoppedForRestart && !startingPhase && !fs.existsSync(runtime)) {
          spawnSync(process.execPath,[p('scripts','studio.mjs'),'start'],{cwd:repo,stdio:'ignore',windowsHide:true});
        }
        throw err;
      }
    }
    default:throw Error(usage);
  }
}
main().catch(e=>{console.error(redactor(env)(e.message));process.exitCode=1;});

