import net from 'node:net';
import {spawnSync} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';

const win=process.platform==='win32';
function output(cmd,args) {
  return spawnSync(cmd,args,{encoding:'utf8',windowsHide:true,timeout:4000}).stdout?.trim()||'';
}

export function identity(pid) {
  if(!Number.isSafeInteger(pid)||pid<2) return '';
  return win ? output('powershell.exe',['-NoProfile','-Command','(Get-Process -Id '+pid+' -ErrorAction SilentlyContinue).StartTime.ToUniversalTime().Ticks']) :
    output('ps',['-o','lstart=','-p',String(pid)]);
}

export function alive(pid) {
  if(!Number.isSafeInteger(pid)||pid<2) return false;
  try {process.kill(pid,0);return true;} catch(e){return e.code==='EPERM';}
}

export function free(port) {
  return new Promise((resolve,reject)=>{
    const s=net.createServer();
    s.once('error',reject);
    s.listen({port,host:'127.0.0.1',exclusive:true},()=>s.close(resolve));
  });
}

export async function serviceHealth(port,name){
  try {
    const url='http://127.0.0.1:'+port+(name==='web'?'/':'/api/health');
    const res=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(2500)});
    if(!res.ok) {await res.body?.cancel();return false;}
    if(name==='web') return /<title>\s*AIGC Director Studio\s*<\/title>/i.test(await res.text());
    const json=await res.json();
    return json.ok===true && (name==='bridge'?json.service==='aigc-studio-bridge':json.engine==='h3-engine');
  } catch {return false;}
}

function listener(port) {
  if(!Number.isInteger(port)||port<=0||port>65535) return {};
  if(win){
    const script='$c=Get-NetTCPConnection -State Listen -LocalPort '+port+' -ErrorAction SilentlyContinue | Select-Object -First 1; if($c){Get-CimInstance Win32_Process -Filter ("ProcessId="+$c.OwningProcess) | Select-Object ProcessId,Name | ConvertTo-Json -Compress}';
    try {const r=JSON.parse(output('powershell.exe',['-NoProfile','-Command',script]));return {pid:r.ProcessId,command:r.Name};} catch {return {};}
  }
  const rows=output('lsof',['-nP','-iTCP:'+port,'-sTCP:LISTEN','-Fpc']);
  const pid=Number(/^p(\d+)/m.exec(rows)?.[1]);
  return pid?{pid,command:/^c(.+)$/m.exec(rows)?.[1]}:{};
}

export async function probePort(port,name,tracked,{bind=free,health=serviceHealth,owner=listener}={}) {
  if(tracked?.birth && alive(tracked.pid) && identity(tracked.pid)===tracked.birth) return {port,state:'running_ours',pid:tracked.pid};
  try {await bind(port);return {port,state:'free'};} catch(e) {
    const denied=e.code==='EPERM' || e.code==='EACCES';
    if(!denied && e.code!=='EADDRINUSE') throw e;
    if(await health(port,name)) return {port,state:'running_ours'};
    if(denied) return {port,state:'permission_denied'};
  }
  return {port,state:'occupied',...owner(port)};
}

export function portLabel(info) {
  const label={running_ours:'运行中（当前工作台服务）',free:'空闲可用',permission_denied:'无法探测（权限受限），请在允许本地监听的终端运行',occupied:'被占用'}[info.state];
  return info.port+' '+label+(info.pid?' · PID '+info.pid:'')+(info.command?' '+info.command:'');
}

export async function waitPortsFree(portList, timeoutMs=8000) {
  const deadline=Date.now()+timeoutMs;
  while(true) {
    try {await Promise.all(portList.map(free));return;} catch(e){
      if(Date.now()>=deadline || e.code!=='EADDRINUSE') throw e;
      await delay(150);
    }
  }
}

function send(pid,signal) {
  if(win) {
    const args=['/PID',String(pid),...(pid===process.ppid?[]:['/T']),'/F'];
    spawnSync('taskkill.exe',args,{windowsHide:true,stdio:'ignore'});
  } else {
    try {process.kill(-pid,signal);} catch {try{process.kill(pid,signal);}catch{}}
  }
}

export async function stopTracked(state,{forceRollback=false}={}) {
  const remaining=[];
  for(const entry of [...state.processes].reverse()){
    if(!alive(entry.pid)) continue;
    const birth=identity(entry.pid);
    if(birth && entry.birth && birth!==entry.birth) continue; // Reused PID.
    if(!forceRollback && (!birth || !entry.birth)){
      const i=['engine','bridge','web'].indexOf(entry.name);
      const port=state.ports?.[i];
      if(listener(port).pid!==entry.pid || !await serviceHealth(port,entry.name)) {remaining.unshift(entry);continue;}
    }
    let survives=true;
    for(const signal of ['SIGTERM','SIGKILL']){
      send(entry.pid,signal);
      for(let i=0;i<20 && alive(entry.pid);i++) await delay(100);
      if(!alive(entry.pid)) {survives=false;break;}
      const current=identity(entry.pid);
      if(current && entry.birth && current!==entry.birth) {survives=false;break;}
    }
    if(survives) remaining.unshift(entry);
  }
  return remaining;
}

