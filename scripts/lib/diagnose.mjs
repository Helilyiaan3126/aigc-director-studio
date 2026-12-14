import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {resolveLocalGpuEnabled} from './local-runtime.mjs';

export const cloudConfigKeys=['AUTODL_TOKEN','AUTODL_PRIMARY_INSTANCE_UUID','AUTODL_BACKUP_INSTANCE_UUID',
  'REMOTE_COMFY_PRIMARY_URL','REMOTE_COMFY_BACKUP_URL','REMOTE_COMFY_TOKEN'];

export function redactor(env={}) {
  const literals=new Set();
  for(const [key,value] of Object.entries(env)){
    if(!value || !String(value).trim()) continue;
    if(/TOKEN|PASSWORD|PASSWD|SECRET|API_KEY|INSTANCE_UUID/i.test(key)) literals.add(value);
    if(/URL|HOST|PROXY/i.test(key)){
      try {
        const url=new URL(value.includes('://')?value:'https://'+value);
        if(!['localhost','127.0.0.1','[::1]'].includes(url.hostname)) literals.add(url.hostname);
        if(url.password) literals.add(decodeURIComponent(url.password));
      } catch {}
    }
  }
  const headerName=env.REMOTE_COMFY_AUTH_HEADER;
  const header=headerName && /^[\w-]+$/.test(headerName) ?
    new RegExp('(["\']?'+headerName+'["\']?\\s*[:=]\\s*)[^\\r\\n]+','gi') : null;
  const secrets=[...literals].sort((a,b)=>b.length-a.length);
  return message=>{
    let s=String(message);
    for(const value of secrets) s=s.split(value).join('******');
    if(header) s=s.replace(header,'$1******');
    return s.replace(/(["']?(?:[\w.-]*(?:token|password|passwd|secret|api[_-]?key|instance_uuid)|authorization|proxy-authorization|cookie|set-cookie)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\r\n,}]+)/gi,'$1******')
      .replace(/(--(?:autodl-token|token|password|api-key)\s+)(?:"[^"]*"|'[^']*'|\S+)/gi,'$1******')
      .replace(/\b(Bearer|Basic)\s+[^\s"',}]+/gi,'$1 ******')
      .replace(/\b(host(?:name)?\s*[=:]\s*)["']?[\w.:[\]-]+["']?/gi,'$1[主机已隐藏]')
      .replace(/\b(?:[a-z0-9-]+\.)+(?:com|cn|org|net|io|ai|cloud|art|tech|dev|xyz|invalid)\b/gi,'[主机已隐藏]')
      .replace(/\bpro-[\w-]+/gi,'pro-******')
      .replace(/\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gi,'******')
      .replace(/\b(?:https?|wss?|socks5h?):\/\/[^\s"'<>]+/gi,match=>{
        try {
          const u=new URL(match);
          if(['127.0.0.1','localhost','[::1]'].includes(u.hostname) && !u.username && !u.password && !u.search) return match;
        } catch {}
        return '[地址已隐藏]';
      })
      .replace(/\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:autodl\.[a-z]+|autodl[a-z]*\.[a-z]+)\b/gi,'[主机已隐藏]');
  };
}

export function logTail(file,lines=50,minOffset=0){
  if(!lines || !fs.existsSync(file)) return '';
  const fd=fs.openSync(file,'r');
  try {
    let pos=fs.fstatSync(fd).size, parts=[], count=0;
    while(pos>minOffset && count<=lines){
      const n=Math.min(pos-minOffset,8192);
      pos-=n;
      const buf=Buffer.alloc(n);
      fs.readSync(fd,buf,0,n,pos);
      parts.unshift(buf);
      for(const byte of buf) if(byte===10) count++;
    }
    return Buffer.concat(parts).toString('utf8').trimEnd().split(/\r?\n/).slice(-lines).join('\n');
  } finally {fs.closeSync(fd);}
}

export function diagnoseServiceFailure(name,log){
  if(/Team IDs?|code signature|ERR_DLOPEN_FAILED|library validation/i.test(log)) return 'macOS Node 原生扩展加载失败（签名 / Team ID）。运行 node scripts/studio.mjs setup 或 brew install node@22，再设置 STUDIO_NODE_BIN。Rollup WASM 仅覆盖 Rollup，Tailwind oxide 和 lightningcss 仍需独立 Node。';
  if(/EADDRINUSE|address already in use/i.test(log)) return '端口被占用。运行 node scripts/studio.mjs doctor 查看监听进程。';
  if(/EPERM|EACCES|permission denied/i.test(log)) return '权限不足。运行 node scripts/studio.mjs doctor 检查目录与监听权限。';
  if(/ENOENT|MODULE_NOT_FOUND|ModuleNotFoundError|Cannot find module|No module named/i.test(log)) return '缺少运行环境或依赖。运行 node scripts/studio.mjs setup --force。';
  return name+' 启动失败。运行 node scripts/studio.mjs diagnose 查看启动日志。';
}

export function diagnosticReport({env,root,node,python,tools,ports,health,runtime,logsDir,lines,localRuntime}){
  const scrub=redactor(env);
  const logs={},fixes=new Set();
  for(const name of ['engine','bridge','web']){
    try {logs[name]=scrub(logTail(path.join(logsDir,name+'.log'),lines));}
    catch(e){logs[name]='日志无法读取（'+(e.code||'I/O')+'）';}
    if(/error|failed|traceback|异常/i.test(logs[name])) fixes.add(diagnoseServiceFailure(name,logs[name]));
  }
  if(runtime?.status==='partial') fixes.add('运行 node scripts/studio.mjs stop 清理部分运行服务，再重新启动。');
  if(!node.ok || !python.ok) fixes.add('node scripts/studio.mjs setup');
  if(ports.some(p=>p.state==='occupied')) fixes.add('根据监听 PID 调整 .env.local 端口，然后重启。');
  if(ports.some(p=>p.state==='permission_denied')) fixes.add('在允许本地监听的终端启动工作台。');
  return {
    os:[os.platform(),os.arch(),os.release()].join(' '),
    node:{current:process.execPath,version:process.version,signedHost:node.signedHost,standalone:node.executable||null},
    python:{version:python.version,source:python.source,executable:python.executable},
    tools,ports,health,localRuntime,
    runtime:runtime?{status:runtime.status||'running',processes:runtime.processes.map(({name,pid})=>({name,pid}))}:null,
    configuration:{STUDIO_ROOT:root,STUDIO_EDITION:env.STUDIO_EDITION==='pro'?'pro':'friend',
      FEATURE_LOCAL_GPU:resolveLocalGpuEnabled(env),
      ...Object.fromEntries(cloudConfigKeys.map(key=>[key,env[key]?.trim()?'已配置':'未配置']))},
    logs,fixes:[...fixes],
  };
}

