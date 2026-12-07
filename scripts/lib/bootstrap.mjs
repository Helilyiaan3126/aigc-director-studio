import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {discoverPython,inspectWebNode,findTool} from './runtime-env.mjs';
import {download,request,networkHint,classifyError} from './network.mjs';
import {redactor} from './diagnose.mjs';
import {checkDirWritable} from '../shared.mjs';

export function installCommand(cmd,args,{env,cwd,service='安装器'}){
  const r=spawnSync(cmd,args,{env,cwd,encoding:'utf8',windowsHide:true,maxBuffer:16*1024*1024,stdio:['ignore','pipe','pipe']});
  if(r.error || r.status!==0){
    const output=[r.stderr,r.stdout,r.error?.message].join('\n');
    const kind=classifyError(output);
    const error=Error(service+' 安装未完成。'+networkHint(output,service));
    error.kind=kind;
    if(kind==='unknown') error.message+='\n'+redactor(env)(output.trim().split(/\r?\n/).slice(-5).join('\n'));
    throw error;
  }
}

async function metadata(url,env){
  const res=await request(url,{headers:{'User-Agent':'aigc-director-studio'},signal:AbortSignal.timeout(20000)},env);
  if(!res.ok){res.close?.();await res.body?.cancel();throw Error('HTTP '+res.status);}
  return new Response(res.body).text();
}

async function extractTool(repo,env,name,url,sha,entry){
  const base=path.join(repo,'.studio-tools');
  fs.mkdirSync(base,{recursive:true});
  const part=path.join(base,path.basename(new URL(url).pathname)+'.part');
  if(!/^[0-9a-f]{64}$/i.test(sha||'')) throw Error('官方工具包缺少 SHA-256');
  await download(url,part,{env});
  const hash=createHash('sha256');
  for await(const chunk of fs.createReadStream(part)) hash.update(chunk);
  if(hash.digest('hex')!==sha){fs.unlinkSync(part);throw Error('工具包 SHA-256 校验失败，请重试 setup');}
  const temp=fs.mkdtempSync(path.join(base,name+'-'));
  try {
    installCommand('tar',['-xzf',part,'-C',temp,'--strip-components','1'],{env,cwd:repo,service:'tar'});
    if(!fs.existsSync(path.join(temp,entry))) throw Error('工具包缺少可执行文件');
    const dest=path.join(base,name);
    if(fs.existsSync(dest)) throw Error(dest+' 已存在且无法使用，请检查该工具目录');
    fs.renameSync(temp,dest);
    fs.unlinkSync(part);
    return path.join(dest,entry);
  }finally{fs.rmSync(temp,{recursive:true,force:true});}
}

export async function ensureNode(repo,env){
  const web=path.join(repo,'workbench/web');
  const inspect=()=>inspectWebNode(web,env);
  let node=inspect();
  if(!node.ok && node.signedHost){
    const brew=findTool('brew',env,['/opt/homebrew/bin/brew','/usr/local/bin/brew']);
    if(brew){
      console.log('[进行中] brew install node@22');
      try{installCommand(brew,['install','node@22'],{env,cwd:repo});node=inspect();}
      catch(e){console.log(e.message);}
    }
    if(!node.ok){
      const base='https://nodejs.org/dist/latest-v22.x/';
      const sums=await metadata(base+'SHASUMS256.txt',env);
      const entry=sums.match(new RegExp('^([a-f0-9]{64})\\s+(node-v22\\.[\\d.]+-darwin-'+process.arch+'\\.tar\\.gz)$','m'));
      if(!entry) throw Error('未找到当前架构的官方 Node 22 包');
      env.STUDIO_NODE_BIN=await extractTool(repo,env,'node',base+entry[2],entry[1],'bin/node');
      node=inspect();
    }
  }
  // A partially installed node_modules can make every runtime fail the same package load.
  // Use a standalone runtime for repair, then re-probe after the web install.
  if(!node.ok){
    const repair=node.attempts.find(a=>!a.app && a.reason==='native_load');
    if(repair) return {...node,executable:repair.bin,version:repair.version};
  }
  if(!node.ok) throw Error('未找到能加载前端原生扩展的 Node >=22.6。请安装独立 Node 并设置 STUDIO_NODE_BIN。');
  return node;
}

export async function ensurePython(repo,env){
  let py=discoverPython(repo,env);
  if(py.ok) return py;
  let {uv,brew}=py.installers;
  if(!uv && !(process.platform==='darwin' && brew) && process.platform!=='win32'){
    const cpu={arm64:'aarch64',x64:'x86_64'}[process.arch];
    const triple=process.platform==='darwin'?'apple-darwin':'unknown-linux-gnu';
    const archive='uv-'+cpu+'-'+triple+'.tar.gz';
    const release=JSON.parse(await metadata('https://api.github.com/repos/astral-sh/uv/releases/latest',env));
    const asset=release.assets.find(a=>a.name===archive);
    if(!asset) throw Error('未找到当前架构的 uv 安装包');
    uv=await extractTool(repo,env,'uv',asset.browser_download_url,asset.digest?.replace(/^sha256:/,''),'uv');
  }
  if(uv){
    console.log('[进行中] uv python install 3.12');
    const install=(local=false)=>{
      const args=['python','install','3.12'];
      if(local){
        env.UV_PYTHON_INSTALL_DIR=path.join(repo,'.studio-tools/python');
        env.UV_CACHE_DIR=path.join(repo,'.studio-tools/uv-cache');
        args.push('--no-bin');
      }
      installCommand(uv,args,{env,cwd:repo,service:'Python'});
    };
    const local=!checkDirWritable(os.homedir(),repo).ok;
    try {install(local);}
    catch(e){if(local || e.kind!=='permission') throw e;install(true);}
  } else if(process.platform==='darwin' && brew){
    console.log('[进行中] brew install python@3.12');
    installCommand(brew,['install','python@3.12'],{env,cwd:repo,service:'Homebrew'});
  } else throw Error('需要 Python >=3.10。Windows 可运行 winget install -e --id Python.Python.3.12');
  py=discoverPython(repo,env);
  if(!py.ok) throw Error('Python 安装后仍未找到可用解释器，请设置 STUDIO_PYTHON_BIN');
  return py;
}

