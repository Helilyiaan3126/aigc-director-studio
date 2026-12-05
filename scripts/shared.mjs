import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {spawnSync} from 'node:child_process';
import {parseEnv} from 'node:util';
export const repo = path.resolve(import.meta.dirname,'..');
export const local = path.join(repo,'.env.local');
export const win = process.platform === 'win32';
export const template = path.join(repo,'.env.example');
const readEnv = file => fs.existsSync(file) ? parseEnv(fs.readFileSync(file,'utf8')) : {};
const localEnv = readEnv(local);
export const env = {...readEnv(template), ...localEnv, ...process.env, ...(localEnv.STUDIO_ROOT ? {STUDIO_ROOT: localEnv.STUDIO_ROOT} : {}), PYTHONUTF8:'1', PYTHONIOENCODING:'utf-8'};
export const bridgeUrl = env.WORKBENCH_BRIDGE_URL || 'http://127.0.0.1:'+(env.WORKBENCH_BRIDGE_PORT || 17373);
export function physical(p) {
  if(fs.existsSync(p)) return fs.realpathSync(p);
  if(fs.lstatSync(p,{throwIfNoEntry:false})) throw Error('路径包含无效链接');
  return path.join(physical(path.dirname(p)),path.basename(p));
}
export function userRoot() {
  const root = physical(path.resolve((env.STUDIO_ROOT || path.join(os.homedir(),'AIGC-Studio')).replace(/^~(?=[\\/])/,os.homedir())));
  const inside = (a,b) => {const r=path.relative(a,b);return !r || (!r.startsWith('..'+path.sep) && r !== '..' && !path.isAbsolute(r));};
  if(inside(root,repo)||inside(repo,root)||!inside(root,physical(path.join(root,'projects')))) throw Error('STUDIO_ROOT 须与程序目录物理分离，projects 须位于用户目录中');
  return root;
}
export function run(cmd,args,opts={}) {
  const r=spawnSync(cmd,args,{cwd:repo,env,stdio:'inherit',windowsHide:true,...opts});
  if(r.error || r.status!==0) throw Error(cmd+' 执行失败');
}
export function inspectPython() {
  const candidates = win ? [['py','-3'],['python'],['python3']] : [['python3'],['python']];
  let oldVersion = null;
  let oldExecutable = null;
  for(const args of candidates) {
    const r = spawnSync(args[0],[...args.slice(1),'-c','import sys; print(sys.version.split()[0]); print(sys.executable); sys.exit(sys.version_info < (3,10))'],{encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']});
    const lines = (r.stdout || '').trim().split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
    const version = lines[0] || null;
    const executable = lines[1] || null;
    if(r.status === 0 && version) return {ok:true, cmd:args, version, executable};
    if(version && !oldVersion) { oldVersion = version; oldExecutable = executable; }
  }
  let storePath = null;
  if(win) {
    for(const bin of ['python','python3']) {
      const w = spawnSync('where.exe',[bin],{encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']});
      if(w.status === 0 && w.stdout) {
        const hit = w.stdout.split(/\r?\n/).map(s=>s.trim()).find(line=>/\\Microsoft\\WindowsApps\\python/i.test(line));
        if(hit) { storePath = hit; break; }
      }
    }
  }
  return {ok:false, version:oldVersion, executable:oldExecutable || storePath, isStoreAlias:Boolean(storePath), storePath};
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
export function archive(action,src,dest) {
  const [cmd,...args]=python();
  run(cmd,[...args,path.join(repo,'scripts/demo_archive.py'),action,src,dest]);
}

