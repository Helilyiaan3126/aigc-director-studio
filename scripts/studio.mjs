import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import {spawn,spawnSync,execFile} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {parseArgs} from 'node:util';
import {repo,local,template,env,win,userRoot,run,python,inspectPython,maskRemoteHost,archive} from './shared.mjs';

const [command,...args]=process.argv.slice(2);
if(command==='branch') {
  const {runCli}=await import('./branch-launcher.mjs');
  process.exit(await runCli(args));
}
const options=Object.fromEntries(['demo-zip','zip','primary','backup','token','autodl-token','autodl-primary','autodl-backup','idle-minutes','concurrency','preferred-slot','edition','local-gpu','local-video','local-image','delay-ms','url','target'].map(k=>[k,{type:'string'}]));
for(const k of ['skip-demo','force-stop','restart','help','all','json']) options[k]={type:'boolean'};
const {values:v}=parseArgs({args,options,allowPositionals:command==='check-workflow'});
const usage='studio.mjs branch <list|create|start|stop|shortcut|remove> | doctor | setup [--demo-zip PATH | --skip-demo] | start | stop | status | health | check-workflow [profile|api.json ...] [--target local:video|local:image|cloud:primary|cloud:backup] [--all] [--json] | release-check | update [--force-stop] [--restart] [--delay-ms MS] | download-demo [--zip PATH] | set-remote [--edition pro|friend] [--local-gpu on|off] [--local-video URL] [--local-image URL] [--autodl-token TOK --autodl-primary UUID] [--autodl-backup UUID] [--concurrency failover|parallel] [--preferred-slot primary|backup] [--idle-minutes N] [--primary URL] [--backup URL] [--token TOKEN]';
const p=(...a)=>path.join(repo,...a);
const runtime=p('.studio-runtime.json');
const updateStatusPath=p('.studio-logs','update-status.json');
const venv=p('engine','.venv',win?'Scripts':'bin',win?'python.exe':'python');
const ports=[env.H3_ENGINE_PORT||8199,env.WORKBENCH_BRIDGE_PORT||17373,env.WORKBENCH_WEB_PORT||17372].map(Number);
const urls=ports.map(n=>'http://127.0.0.1:'+n);
const endpoints=[urls[0]+'/api/health',urls[1]+'/api/health',urls[2]+'/'];
const services=['engine','bridge','web'];
function copyLocal() {
  if(!fs.existsSync(local)) fs.copyFileSync(template,local,fs.constants.COPYFILE_EXCL);
}
function dependencies(name) {
  if(name==='engine') {
    if(!fs.existsSync(venv)) {
      const [cmd,...a]=python();
      run(cmd,[...a,'-m','venv',p('engine','.venv')]);
    }
    run(venv,['-m','pip','install','-r',p('engine','requirements.txt')]);
  } else {
    const cwd=p('workbench',name);
    const check=win?['where.exe',['pnpm']]:['pnpm',['--version']];
    const install=(manager,...args)=>win?run('cmd.exe',['/d','/c',manager,...args],{cwd}):run(manager,args,{cwd});
    if(spawnSync(...check,{stdio:'ignore'}).status===0){
      try {
        const flags=fs.existsSync(path.join(cwd,'pnpm-lock.yaml'))?['--frozen-lockfile']:[];
        install('pnpm','install',...flags);
        return;
      } catch {console.log('pnpm 安装未完成，改用 npm');}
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
  let temp;
  try {
    if(!supplied && !fs.existsSync(file)) {
      temp=fs.mkdtempSync(path.join(os.tmpdir(),'studio-demo-'));
      file=path.join(temp,name);
      const url='https://github.com/'+env.STUDIO_GITHUB_REPO+'/releases/download/'+encodeURIComponent(env.STUDIO_DEMO_RELEASE_TAG)+'/'+name;
      console.log('开始下载示范工程 '+name+' ...');
      try {
        const res=await fetch(url,{signal:AbortSignal.timeout(300000)});
        if(!res.ok) throw Error('HTTP '+res.status);
        const totalBytes=Number(res.headers.get('content-length')||0);
        let downloaded=0;
        let lastPct=-1;
        let lastLogAt=Date.now();
        const tracker=new Transform({
          transform(chunk,enc,cb){
            downloaded+=chunk.length;
            const now=Date.now();
            if(totalBytes>0){
              const pct=Math.min(100,Math.floor((downloaded/totalBytes)*100));
              if((pct>=lastPct+5 || now-lastLogAt>=1500) && (pct!==lastPct || now-lastLogAt>=1500)){
                lastPct=pct;
                lastLogAt=now;
                console.log('下载示范工程：'+pct+'% ('+(downloaded/1048576).toFixed(1)+' / '+(totalBytes/1048576).toFixed(1)+' MB)');
              }
            } else if(now-lastLogAt>=1500){
              lastLogAt=now;
              console.log('下载示范工程：已下载 '+(downloaded/1048576).toFixed(1)+' MB');
            }
            cb(null,chunk);
          }
        });
        await pipeline(res.body,tracker,fs.createWriteStream(file));
        if(totalBytes>0 && lastPct<100) console.log('下载示范工程：100% ('+(downloaded/1048576).toFixed(1)+' / '+(totalBytes/1048576).toFixed(1)+' MB)');
      } catch(err) {
        const detail=err instanceof Error?err.message:String(err);
        throw Error('示范工程下载失败（'+detail+'）。国内网络如连接 GitHub 较慢，可先设置代理并附带 NODE_USE_ENV_PROXY=1 重试，或手动下载 '+name+' 后运行：node scripts/studio.mjs setup --demo-zip <文件路径>');
      }
    }
    archive('install',file,projects);
    const cfg=path.join(root,'studio.json');
    if(fs.existsSync(cfg)) {
      const parsed=JSON.parse(fs.readFileSync(cfg,'utf8'));
      if(parsed && (parsed.active_project===null || parsed.active_project===undefined || parsed.active_project==='')) {
        parsed.active_project='zhiqing-demo';
        fs.writeFileSync(cfg,JSON.stringify(parsed,null,2));
      }
    }
    console.log(path.join(projects,'zhiqing-demo'));
  } finally { if(temp) fs.rmSync(temp,{recursive:true,force:true}); }
}
async function probe(url,headers={}) {
  try {return (await fetch(url,{headers,redirect:'error',signal:AbortSignal.timeout(2500)})).ok;}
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
function resolveLocalGpuEnabled() {
  const raw=(env.FEATURE_LOCAL_GPU||'').trim().toLowerCase();
  if(['1','true','yes','on'].includes(raw)) return true;
  if(['0','false','no','off'].includes(raw)) return false;
  return resolveEdition()==='pro';
}
function localComfyEndpoints() {
  const on=resolveLocalGpuEnabled();
  if(!on) return {video:'',image:''};
  const video=(env.LOCAL_COMFY_VIDEO_URL||'http://127.0.0.1:8188').trim().replace(/\/$/,'');
  const image=(env.LOCAL_COMFY_IMAGE_URL||'http://127.0.0.1:8189').trim().replace(/\/$/,'');
  return {video,image};
}
async function status() {
  const edition=resolveEdition();
  console.log('edition', edition==='pro'?'超测服 (pro · 本机+云端全量工作流)':'好友发布版 (friend)');
  const checks=endpoints.map((url,i)=>[services[i],url,{}]);
  const localComfy=localComfyEndpoints();
  if(localComfy.video) checks.push(['LOCAL_VIDEO', localComfy.video+'/system_stats', {}]);
  if(localComfy.image) checks.push(['LOCAL_IMAGE', localComfy.image+'/system_stats', {}]);
  for(const slot of ['PRIMARY','BACKUP']) {
    const url=env['REMOTE_COMFY_'+slot+'_URL'];
    const key=env.REMOTE_COMFY_AUTH_HEADER||'Authorization';
    const token=env.REMOTE_COMFY_TOKEN;
    checks.push([slot,url && url.replace(/\/$/,'')+'/history?max_items=1',token?{[key]:key.toLowerCase()==='authorization'?'Bearer '+token:token}:{}]);
  }
  const results=await Promise.all(checks.map(async ([label,url,headers])=>{
    if(!url) return [label,null,null];
    if(label==='bridge') {const r=await probeJson(url,headers);return [label,r.ok,r.data];}
    return [label,await probe(url,headers),null];
  }));
  for(const [label,ok] of results) console.log(label, ok===null?'未配置':ok?'在线':'无响应');
  const bridgeHealth=results[1]?.[2];
  if(bridgeHealth && typeof bridgeHealth.codexImageAvailable==='boolean') {
    console.log('codex_image', bridgeHealth.codexImageAvailable?'可用（默认优先 · 免云端显卡）':'未检测到（回退云端 H3 Image）');
  }
  const hasAutodlEnv=Boolean((env.AUTODL_TOKEN||'').trim() && ((env.AUTODL_PRIMARY_INSTANCE_UUID||'').trim() || (env.AUTODL_BACKUP_INSTANCE_UUID||'').trim()));
  const cloudPower=bridgeHealth?.cloudPower;
  const hasAutodl=hasAutodlEnv || Boolean(cloudPower?.configured);
  if(hasAutodl) {
    const phase=cloudPower?.phase;
    const mode=(cloudPower?.concurrencyMode||env.AUTODL_CONCURRENCY_MODE||'failover').toLowerCase()==='parallel'?'双机并发':'主备容灾';
    const label=phase==='ready'?'已开机就绪':(phase==='waking'||phase==='waiting_comfy')?'开机中':phase==='error'?'开机异常':'待机中（发片自动开机 · 空闲自动停表）';
    console.log('autodl_power', label+' · '+mode);
    if(Array.isArray(cloudPower?.slots) && cloudPower.slots.length) {
      for(const s of cloudPower.slots) {
        console.log('  slot:'+s.slot, (s.phase||'idle')+(s.maskedInstance?' ('+s.maskedInstance+')':''));
      }
    }
  }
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
async function waitPortsFree(portList, timeoutMs=8000) {
  const deadline=Date.now()+timeoutMs;
  while(true) {
    try {
      await Promise.all(portList.map(free));
      return;
    } catch(err) {
      if(Date.now()>=deadline) throw err;
      await delay(200);
    }
  }
}
function identity(pid) {
  if(!Number.isSafeInteger(pid)||pid<2) return '';
  const r=win?spawnSync('powershell.exe',['-NoProfile','-Command','(Get-Process -Id '+pid+' -ErrorAction SilentlyContinue).StartTime.ToUniversalTime().Ticks'],{encoding:'utf8',windowsHide:true}):spawnSync('ps',['-o','lstart=','-p',String(pid)],{encoding:'utf8'});
  return r.status===0?r.stdout.trim():'';
}
async function stop(state) {
  for(const {pid,birth} of [...state.processes].reverse()) {
    if(!birth || identity(pid)!==birth) continue;
    if(win) {
      // Omit /T when killing our own parent (Bridge) so the detached updater survives to pull and restart.
      const killArgs=pid===process.ppid?['/PID',String(pid),'/F']:['/PID',String(pid),'/T','/F'];
      spawnSync('taskkill.exe',killArgs,{stdio:'ignore',windowsHide:true});
    } else {
      try{process.kill(-pid,'SIGTERM');}catch{}
      for(let i=0;i<20 && identity(pid)===birth;i++) await delay(100);
      if(identity(pid)===birth) {try{process.kill(-pid,'SIGKILL');}catch{}}
    }
  }
  fs.rmSync(runtime,{force:true});
}
function free(port) {
  return new Promise((resolve,reject)=>{
    const s=net.createServer();
    s.once('error',()=>reject(Error('端口已占用 '+port)));
    s.listen(port,'127.0.0.1',()=>s.close(resolve));
  });
}
async function start(root) {
  if(fs.existsSync(runtime)) throw Error('已有运行记录，请先执行 status 或 stop');
  await Promise.all(ports.map(free));
  versionCheck();
  const specs=[[venv,[p('engine/src/server.py')],p('engine')],[process.execPath,[...tsFlags(),p('workbench/bridge/src/index.ts')],p('workbench/bridge')],[process.execPath,[p('workbench/web/node_modules/vite/bin/vite.js'),'--host','127.0.0.1','--port',String(ports[2]),'--strictPort'],p('workbench/web')]];
  const state={STUDIO_ROOT:root,ports,processes:[]};
  fs.writeFileSync(runtime,JSON.stringify(state),{flag:'wx'});
  try {
    fs.mkdirSync(p('.studio-logs'),{recursive:true});
    for(const [i,[cmd,a,cwd]] of specs.entries()) {
      const log=fs.openSync(p('.studio-logs',services[i]+'.log'),'a');
      let child;
      try {
        child=spawn(cmd,a,{cwd,detached:true,windowsHide:true,stdio:['ignore',log,log],env:{...env,STUDIO_ROOT:root,H3_ENGINE_PORT:String(ports[0]),H3_ENGINE_URL:urls[0],STUDIO_BRIDGE_PORT:String(ports[1]),WORKBENCH_BRIDGE_PORT:String(ports[1]),WORKBENCH_BRIDGE_URL:urls[1]}});
        await new Promise((ok,bad)=>{child.once('spawn',ok);child.once('error',bad);});
      } finally {fs.closeSync(log);}
      const birth=identity(child.pid);
      if(!birth) {child.kill();throw Error(services[i]+' 启动失败');}
      state.processes.push({name:services[i],pid:child.pid,birth});
      fs.writeFileSync(runtime,JSON.stringify(state,null,2));
      child.unref();
      const deadline=Date.now()+45000;
      while(!await probe(endpoints[i])) {
        if(child.exitCode!==null || Date.now()>deadline) throw Error(services[i]+' 启动失败，请查看 .studio-logs');
        await delay(250);
      }
    }
    console.log('工作台 '+urls[2]+'\n嵌入式 '+urls[2]+'/embed');
  } catch(e) {await stop(state);throw e;}
}
function tsFlags(){
  const [major,minor]=process.versions.node.split('.').map(Number);
  if(major===22 && minor<6) throw Error('原生 TypeScript 服务需要 Node 22.6 或更高版本');
  return major===22&&minor<18?['--experimental-strip-types']:[];
}
function maskId(id) {
  const raw=String(id||'').trim();
  if(!raw) return '';
  return raw.length>8?raw.slice(0,8)+'***':'***';
}
function setRemote() {
  if(!v.primary && !v['autodl-token'] && !v['autodl-primary'] && !v['autodl-backup'] && !v.edition && !v['local-gpu'] && !v['local-video'] && !v['local-image'] && !v.concurrency && !v['preferred-slot'] && !v['idle-minutes']) {
    throw Error('需要提供至少一项配置参数（如 --edition pro、--local-gpu on|off、--concurrency parallel、--autodl-token/--autodl-primary 或 --primary URL）');
  }
  const changes={};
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
  if(v.token!==undefined) changes.REMOTE_COMFY_TOKEN=v.token;
  if(v['autodl-token']!==undefined) {
    const tok=v['autodl-token'].trim();
    if(!tok) throw Error('AutoDL Token 不能为空');
    changes.AUTODL_TOKEN=tok;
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
  let content=fs.readFileSync(fs.existsSync(local)?local:template,'utf8');
  for(const [key,value] of Object.entries(changes)) {
    if(/[\r\n\0]/.test(value)) throw Error('配置值包含非法字符');
    const quote=['"',"'"].find(q=>!value.includes(q));
    if(!quote) throw Error('配置值包含不兼容引号');
    const line=key+'='+quote+value+quote;
    const re=new RegExp('^\\s*'+key+'\\s*=.*$','gm');
    content=re.test(content)?content.replace(re,()=>line):content+'\n'+line+'\n';
  }
  const temp=local+'.'+process.pid;
  fs.writeFileSync(temp,content,{flag:'wx',mode:0o600});
  fs.renameSync(temp,local);
  console.log('远端配置已保存，重启工作台后生效');
}
function probeCmd(cmd,args) {
  const r=win&&['pnpm','npm'].includes(cmd)?spawnSync('cmd.exe',['/d','/c',cmd,...args],{encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']}):spawnSync(cmd,args,{encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']});
  return {ok:!r.error&&r.status===0, out:(r.stdout||'').trim()};
}
async function doctor() {
  let hasBlockingError=false;
  const line=(tag,name,detail)=>console.log(tag+' '+name+'：'+detail);

  // 1. Git
  const gitRes=probeCmd('git',['--version']);
  if(gitRes.ok) line('[通过]','Git',gitRes.out);
  else { hasBlockingError=true; line('[缺失]','Git','未检测到 Git。Windows: winget install -e --id Git.Git | macOS: brew install git'); }

  // 2. Node.js
  const [nMajor,nMinor]=process.versions.node.split('.').map(Number);
  if(nMajor>22 || (nMajor===22 && nMinor>=18)) line('[通过]','Node.js',process.version+'（满足 >=22.18 推荐要求）');
  else if(nMajor===22 && nMinor>=6) line('[提示]','Node.js',process.version+'（可用，但建议升级到 Node 22.18 LTS 以上）');
  else { hasBlockingError=true; line('[缺失]','Node.js',process.version+' 版本过低，需要 >=22.6（推荐 22.18 LTS 以上）。Windows: winget install -e --id OpenJS.NodeJS.LTS | macOS: brew install node@22'); }

  // 3. Python
  const py=inspectPython();
  if(py.ok) line('[通过]','Python','Python '+py.version);
  else if(py.isStoreAlias) { hasBlockingError=true; line('[缺失]','Python','检测到 Windows 应用商店占位假命令 WindowsApps\\python.exe，不是可用 Python；请安装 Python 3.12：winget install -e --id Python.Python.3.12，并在系统设置「应用执行别名」中关闭 python.exe'); }
  else { hasBlockingError=true; line('[缺失]','Python',(py.version?'当前为 '+py.version+'，':'未检测到可用版本，')+'需要 Python >= 3.10。Windows: winget install -e --id Python.Python.3.12 | macOS: brew install python@3.12'); }

  // 4. pnpm / npm
  const pnpmRes=probeCmd('pnpm',['--version']);
  const npmRes=probeCmd('npm',['--version']);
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
  const running=fs.existsSync(runtime);
  const portStates=await Promise.all(ports.map(async (port,i)=>{
    if(running && await probe(endpoints[i])) return port+' 运行中（当前工作台）';
    try { await free(port); return port+' 空闲可用'; }
    catch { return port+' 被占用（可在 .env.local 调整端口）'; }
  }));
  line('[通过]','本地端口',portStates.join(' | '));

  // 7. Codex CLI (optional, never blocking)
  const codexDisabled=['false','0','no','off'].includes((env.CODEX_IMAGE_ENABLED||'').trim().toLowerCase());
  if(codexDisabled) {
    line('[提示]','Codex 生图','已在 .env.local 关闭（CODEX_IMAGE_ENABLED=false），生图将改走云端 H3 Image');
  } else {
    const customCodex=(env.CODEX_BIN||'').trim();
    const hasCodex=(customCodex && fs.existsSync(customCodex)) || probeCmd(win?'where.exe':'which',['codex']).ok;
    if(hasCodex) line('[通过]','Codex 生图','已检测到 Codex CLI，生图默认走本机免云端显卡');
    else line('[提示]','Codex 生图','未安装（完全可选，不影响使用；生图将自动改走云端 H3 Image）');
  }

  // 8. Edition & Local ComfyUI (Pro mode)
  const edition=resolveEdition();
  line('[通过]','当前模式',edition==='pro'?'超测服 Pro（本机+云端混跑 · 全量工作流 · 可视化工作流管理）':'好友发布版 Friend（精简云端工作流）');
  const localComfy=localComfyEndpoints();
  if(localComfy.video || localComfy.image) {
    const localChecks=await Promise.all([
      localComfy.video ? probe(localComfy.video+'/system_stats').then(ok=>'视频('+localComfy.video+') '+(ok?'在线':'离线')) : Promise.resolve(null),
      localComfy.image ? probe(localComfy.image+'/system_stats').then(ok=>'生图('+localComfy.image+') '+(ok?'在线':'离线')) : Promise.resolve(null),
    ]);
    line('[通过]','本机 ComfyUI',localChecks.filter(Boolean).join(' | '));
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
    line('[提示]','云端显卡配置','尚未配置（拿到 AutoDL Token 与实例 ID 后运行 node scripts/studio.mjs set-remote --autodl-token "..." --autodl-primary "..." 写入；或用 --primary URL）');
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
  const r=fs.existsSync(venv)
    ? spawnSync(venv,pyArgs,{cwd:repo,env,stdio:'inherit',windowsHide:true})
    : (()=>{const [cmd,...base]=python();return spawnSync(cmd,[...base,...pyArgs],{cwd:repo,env,stdio:'inherit',windowsHide:true});})();
  if(r.error) throw r.error;
  process.exitCode=r.status??1;
}
function releaseCheck() {
  let hasIssue=false;
  const branch=currentBranch();
  console.log('=== 好友发布版发版前体检 ===');
  console.log('当前分支：'+branch);
  const trackedEnv=spawnSync('git',['ls-files','--','.env.local'],{cwd:repo,encoding:'utf8',windowsHide:true}).stdout?.trim();
  if(trackedEnv) { hasIssue=true; console.log('[拦截] .env.local 已被 Git 跟踪，严禁推送！'); }
  else console.log('[通过] 敏感配置 .env.local 未被 Git 跟踪');

  const profilesDir=p('engine','profiles');
  const files=fs.readdirSync(profilesDir).filter(f=>f.endsWith('.profile.json')).sort();
  const friendList=[];
  const proOnlyList=[];
  const disabledList=[];
  for(const f of files) {
    const data=JSON.parse(fs.readFileSync(path.join(profilesDir,f),'utf8').replace(/^\uFEFF/,''));
    const id=data.id||f.replace(/\.profile\.json$/,'');
    if(data.enabled!==false && String(data.default_target || '').startsWith('local:')) {
      hasIssue=true;
      console.log('[拦截] 好友工作流 '+id+' 默认使用 '+data.default_target);
    }
    const tpl=data.template;
    if(!tpl || !fs.existsSync(path.join(profilesDir,tpl))) {
      hasIssue=true;
      console.log('[缺失] 工作流 '+id+' 缺少模板文件 '+tpl);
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
async function main(){
  if(!command||command==='--help'||v.help) return console.log(usage);
  if(command==='doctor') return doctor();
  if(command==='check-workflow') return checkWorkflow();
  if(command==='release-check') return releaseCheck();
  if(Number(process.versions.node.split('.')[0])<22) throw Error('需要 Node >=22');
  const root=userRoot();
  const readState=()=>JSON.parse(fs.readFileSync(runtime,'utf8'));
  switch(command){
    case 'setup': {
      tsFlags();python();copyLocal();
      fs.mkdirSync(path.join(root,'projects'),{recursive:true});
      const cfg=path.join(root,'studio.json');
      if(!fs.existsSync(cfg)) fs.writeFileSync(cfg,JSON.stringify({studio_root:root,active_project:null},null,2),{flag:'wx'});
      for(const name of services) dependencies(name);
      if(!v['skip-demo']) await demo(root,v['demo-zip']);
      break;
    }
    case 'start':return start(root);
    case 'stop':if(fs.existsSync(runtime)) await stop(readState());else console.log('无运行记录');break;
    case 'status':case 'health':return status();
    case 'download-demo':return demo(root,v.zip);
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
          if(engine && identity(engine.pid)===engine.birth) {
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
main().catch(e=>{console.error(e.message);process.exitCode=1;});

