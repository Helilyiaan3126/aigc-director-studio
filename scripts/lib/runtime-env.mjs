import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {spawnSync} from 'node:child_process';

const dirs = dir => {
  try { return fs.readdirSync(dir).sort((a,b)=>b.localeCompare(a, 'en', {numeric:true})); }
  catch { return []; }
};

export function findTool(name, env, extra = []) {
  const extensions = process.platform === 'win32' ? ['.exe','.cmd','.bat',''] : [''];
  const search = (env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean);
  return [...search.flatMap(d=>extensions.map(ext=>path.join(d,name+ext))), ...extra].find(f=>{
    try { fs.accessSync(f, fs.constants.X_OK); return fs.statSync(f).isFile(); } catch { return false; }
  });
}

export function nativeLoadFailure(message) {
  return /ERR_DLOPEN_FAILED|different Team IDs|Team ID|code signature|library validation/i.test(message);
}

export function tsFlags(version) {
  const [major,minor] = version.replace(/^v/,'').split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 6)) throw Error('需要 Node >=22.6，推荐 >=22.18');
  return major === 22 && minor < 18 ? ['--experimental-strip-types'] : [];
}

const nativeProbe=path.join(import.meta.dirname,'native-probe.cjs');
const wasmPreload=path.join(import.meta.dirname,'rollup-wasm-preload.cjs');

export function inspectWebNode(webDir, env=process.env, {
  platform=process.platform, current=process.execPath, home=os.homedir(), spawn=spawnSync, allowWasmHost=false,
}={}) {
  const bundled = bin => platform === 'darwin' && /\.app[\\/]Contents[\\/]/i.test(bin);
  const repo = path.resolve(webDir,'../..');
  const names = [env.STUDIO_NODE_BIN, path.join(repo,'.studio-tools/node/bin/node'), current];
  if (platform !== 'win32') {
    names.push('/opt/homebrew/opt/node@22/bin/node','/opt/homebrew/bin/node','/usr/local/opt/node@22/bin/node','/usr/local/bin/node');
    for (const [dir,suffix] of [['.nvm/versions/node','bin/node'],['.fnm/node-versions','installation/bin/node'],['.volta/tools/image/node','bin/node'],['.mise/installs/node','bin/node'],['.asdf/installs/nodejs','bin/node']]) {
      const base=path.join(home,dir);
      names.push(...dirs(base).map(v=>path.join(base,v,suffix)));
    }
  }
  const pathDirs=(env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean);
  names.push(...pathDirs.map(d=>path.join(d,platform==='win32'?'node.exe':'node')));
  const attempts=[];
  const first=names.find(n=>n && fs.existsSync(n));
  // Diagnose the host even if an explicit override wins.
  for (const bin of new Set([current,...names.filter(Boolean)])) {
    if (bin!==current && !fs.existsSync(bin)) continue;
    const opts={env,encoding:'utf8',windowsHide:true,timeout:8000};
    const version=spawn(bin,['--version'],opts).stdout?.trim() || '';
    if (!/^v\d+\.\d+\.\d+/.test(version)) continue;
    try { tsFlags(version); } catch { attempts.push({bin,version,reason:'version'}); continue; }
    const flags=env.STUDIO_ROLLUP_WASM==='1'?['--require',wasmPreload]:[];
    const result=spawn(bin,[...flags,nativeProbe,webDir],opts);
    const reason=result.status===0 ? null : nativeLoadFailure(result.stderr) ? 'native_signature' : 'native_load';
    const app=bundled(bin) || bundled(fs.realpathSync.native(bin,{encoding:'utf8'}));
    attempts.push({bin,version,app,reason});
    if (!app && !reason && bin===first && (bin===env.STUDIO_NODE_BIN || !tsFlags(version).length)) break;
  }
  const compatible=names.map(n=>attempts.find(a=>a.bin===n && !a.app && !a.reason)).filter(Boolean);
  const host=attempts.find(a=>a.bin===current);
  const wasmCandidate=allowWasmHost && env.STUDIO_ROLLUP_WASM==='1' && !host?.reason &&
    fs.existsSync(path.join(webDir,'node_modules/@rollup/wasm-node/package.json')) ? host : null;
  const chosen=compatible.find(a=>a.bin===env.STUDIO_NODE_BIN) ?? compatible.find(a=>!tsFlags(a.version).length) ?? compatible[0] ?? wasmCandidate;
  return {ok:Boolean(chosen), executable:chosen?.bin,version:chosen?.version,signedHost:attempts.find(a=>a.bin===current)?.app ?? bundled(current), attempts};
}

export function discoverPython(repo, env, {home=os.homedir(), platform=process.platform, spawn=spawnSync}={}) {
  const windows=platform==='win32';
  const tools=path.join(repo,'.studio-tools');
  const installers={
    brew:findTool('brew',env,['/opt/homebrew/bin/brew','/usr/local/bin/brew']) || null,
    uv:findTool('uv',env,[path.join(home,'.local/bin/uv'),path.join(home,'.cargo/bin/uv'),path.join(tools,'uv/uv')]) || null,
    pyenv:findTool('pyenv',env,[path.join(home,'.pyenv/bin/pyenv')]) || null,
  };
  const candidates=[];
  const add=(source,bin,...args)=>{ if(bin) candidates.push({source,cmd:[bin,...args]}); };
  add('STUDIO_PYTHON_BIN',env.STUDIO_PYTHON_BIN);
  add('venv',path.join(repo,'engine/.venv',windows?'Scripts/python.exe':'bin/python'));
  const scan=(source,base,pattern,bin)=>{
    for(const dir of dirs(base).filter(n=>pattern.test(n))) add(source,path.join(base,dir,bin));
  };
  const localPy=path.join(tools,'python');
  for(const dir of dirs(localPy)){
    const bin=path.join(localPy,dir,'bin');
    for(const file of dirs(bin).filter(n=>/^python3(?:\.\d+)?$/.test(n))) add('studio-tools',path.join(bin,file));
    if(windows) add('studio-tools',path.join(localPy,dir,'python.exe'));
  }
  if(windows) add('PATH',findTool('py',env),'-3');
  for(const name of ['python3','python']) add('PATH',findTool(name,env));
  const opts={env,encoding:'utf8',windowsHide:true,timeout:8000};
  if(installers.uv) candidates.push({source:'uv',resolve:()=>spawn(installers.uv,['python','find','>=3.10'],opts).stdout?.trim()});
  scan('uv',path.join(home,'.local/share/uv/python'),/^cpython-3\./,'bin/python3');
  for(const prefix of ['/opt/homebrew','/usr/local']){
    for(const v of ['3.12','3.13','3.11']) add('Homebrew',path.join(prefix,'opt','python@'+v,'bin','python'+v));
    add('Homebrew',path.join(prefix,'bin/python3'));
  }
  scan('pyenv',env.PYENV_ROOT ? path.join(env.PYENV_ROOT,'versions') : path.join(home,'.pyenv/versions'),/^3\./,'bin/python3');
  scan('Python.framework','/Library/Frameworks/Python.framework/Versions',/^3\./,'bin/python3');
  for(const prefix of [env.CONDA_PREFIX,'/opt/miniconda3','/opt/anaconda3','/opt/homebrew/Caskroom/miniforge/base',...['miniforge3','miniconda3','anaconda3','mambaforge'].map(d=>path.join(home,d))].filter(Boolean)) add('Conda',path.join(prefix,windows?'python.exe':'bin/python3'));
  let old={},storePath=null;
  for(const candidate of candidates){
    const cmd=candidate.cmd ?? [candidate.resolve()];
    if(!cmd[0] || !fs.existsSync(cmd[0])) continue;
    if(/\\Microsoft\\WindowsApps\\python(?:3)?\.exe$/i.test(cmd[0])) {storePath=cmd[0];continue;}
    const r=spawn(cmd[0],[...cmd.slice(1),'-c','import sys; print(sys.version.split()[0]); print(sys.executable); sys.exit(sys.version_info < (3,10))'],opts);
    const [version,executable]=r.stdout?.trim().split(/\r?\n/) ?? [];
    if(!version || !executable) continue;
    const result={cmd,version,executable,source:candidate.source};
    if(r.status===0) return {ok:true,...result,isStoreAlias:false,storePath,installers};
    old=result;
  }
  return {ok:false,cmd:null,version:null,executable:storePath,source:null,...old,isStoreAlias:Boolean(storePath),storePath,installers};
}

