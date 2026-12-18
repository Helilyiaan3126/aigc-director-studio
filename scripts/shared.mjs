import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {discoverPython} from './lib/runtime-env.mjs';
import {parseEnv} from 'node:util';
export const repo = path.resolve(import.meta.dirname,'..');
export const local = path.join(repo,'.env.local');
export const win = process.platform === 'win32';
export const template = path.join(repo,'.env.example');
const readEnv = file => fs.existsSync(file) ? parseEnv(fs.readFileSync(file,'utf8')) : {};
const localEnv = readEnv(local);
export const env = {...readEnv(template), ...localEnv, ...process.env, STUDIO_ROOT:localEnv.STUDIO_ROOT || process.env.STUDIO_ROOT, PYTHONUTF8:'1', PYTHONIOENCODING:'utf-8'};
export const bridgeUrl = env.WORKBENCH_BRIDGE_URL || 'http://127.0.0.1:'+(env.WORKBENCH_BRIDGE_PORT || 18373);
export function physical(p) {
  if(fs.existsSync(p)) return fs.realpathSync(p);
  if(fs.lstatSync(p,{throwIfNoEntry:false})) throw Error('路径包含无效链接');
  return path.join(physical(path.dirname(p)),path.basename(p));
}
export function rootPath(value=env.STUDIO_ROOT) {
  return path.resolve((value || path.join(os.homedir(),'AIGC-Studio')).replace(/^~(?=[\\/])/,os.homedir()));
}
export function userRoot(value=env.STUDIO_ROOT) {
  const root=physical(rootPath(value));
  const inside = (a,b) => {const r=path.relative(a,b);return !r || (!r.startsWith('..'+path.sep) && r !== '..' && !path.isAbsolute(r));};
  if(inside(root,repo)||inside(repo,root)||!inside(root,physical(path.join(root,'projects')))) throw Error('STUDIO_ROOT 须与程序目录物理分离，projects 须位于用户目录中');
  return root;
}
export function run(cmd,args,opts={}) {
  const r=spawnSync(cmd,args,{cwd:repo,env,stdio:'inherit',windowsHide:true,...opts});
  if(r.error || r.status!==0) throw Error(cmd+' 执行失败');
}
export function inspectPython() { return discoverPython(repo,env); }

export function atomicWrite(file, content) {
  const temp=file+'.'+randomUUID()+'.tmp';
  try {
    fs.writeFileSync(temp,content,{flag:'wx',mode:0o600});
    fs.renameSync(temp,file);
  } finally { fs.rmSync(temp,{force:true}); }
}

export function upsertEnvFile(file, changes, fallbackTemplate=template) {
  let content=fs.readFileSync(fs.existsSync(file)?file:fallbackTemplate,'utf8');
  const newline=content.includes('\r\n')?'\r\n':'\n';
  const remaining=new Map(Object.entries(changes));
  function line(key,value){
    if(!/^\w+$/.test(key)||/[\r\n\0]/.test(value)) throw Error('配置值包含非法字符');
    // parseEnv turns \n in double-quoted Windows paths into a newline.
    const quotes=value.includes('\\')?["'",'"']:['"',"'"];
    const quote=quotes.find(q=>!value.includes(q));
    if(!quote) throw Error('配置值包含不兼容引号');
    return key+'='+quote+value+quote;
  }
  // Match whole dotenv entries, including quoted multiline values and inline comments.
  content=content.replace(/^([ \t]*(?:export[ \t]+)?)([\w]+)[ \t]*=[ \t]*("[^"]*"|'[^']*'|[^#\r\n]*)/gm,(entry,prefix,key,value)=>{
    if(!Object.hasOwn(changes,key)) return entry;
    remaining.delete(key);
    return prefix+line(key,changes[key])+(value.match(/[ \t]+$/)?.[0]||'');
  });
  for(const [key,value] of remaining) content+=(content.endsWith('\n')?'':newline)+line(key,value)+newline;
  atomicWrite(file,content);
}

export function checkDirWritable(targetDir, repoRoot=repo, probe=(dir)=>{
  const file=path.join(dir,'.studio-write-'+randomUUID());
  fs.writeFileSync(file,'',{flag:'wx',mode:0o600});
  fs.unlinkSync(file);
}) {
  function test(dir){
    try {
      while(!fs.statSync(dir,{throwIfNoEntry:false})) {
        const parent=path.dirname(dir);
        if(parent===dir) throw Error('找不到上级目录');
        dir=parent;
      }
      probe(dir);return null;
    } catch(e) { return e.code||'不可写'; }
  }
  const reason=test(targetDir);
  const alternatives=reason?[path.join(path.dirname(repoRoot),'AIGC-Studio'),path.join(os.homedir(),'Documents/AIGC-Studio')].filter(dir=>{
    try {
      const abs=physical(dir),base=physical(repoRoot);
      return dir!==targetDir && abs!==base && !abs.startsWith(base+path.sep) && !base.startsWith(abs+path.sep) && !test(dir);
    } catch {return false;}
  }):[];
  return {ok:!reason,reason,alternatives};
}
export function python() {
  const info = inspectPython();
  if(info.ok) return info.cmd;
  throw Error(info.isStoreAlias ? '需要 Python >=3.10（当前命中了 Windows 应用商店假命令 WindowsApps\\python.exe）' : '需要 Python >=3.10');
}
export function maskRemoteHost(rawUrl) {
  if(!rawUrl) return '';
  try {
    const host = new URL(rawUrl).hostname || '';
    return host ? host.slice(0,1) + '***' : '';
  } catch { return ''; }
}
export function archive(action,src,dest,kind='demo') {
  const [cmd,...args]=python();
  // Tela's pinned ZIP has already passed SHA-256 verification. Keep demo validation separate.
  if(action==='install' && kind==='tela') return run(cmd,[...args,'-m','zipfile','-e',src,dest]);
  run(cmd,[...args,path.join(repo,'scripts/demo_archive.py'),action,src,dest]);
}

