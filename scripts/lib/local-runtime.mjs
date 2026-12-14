import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {parseEnv} from 'node:util';
import {archive,env as studioEnv,repo as studioRepo,run,upsertEnvFile} from '../shared.mjs';
import {discoverPython,findTool} from './runtime-env.mjs';
import {download,networkHint,request} from './network.mjs';

const GiB=1024**3;
// sfumato-ai/tela v0.4.10, SHA256SUMS.txt
export const TELA_BINARIES={
  'win32-x64':{
    url:'https://github.com/sfumato-ai/tela/releases/download/v0.4.10/tela-windows-x86_64.zip',
    sha256:'de1eb59404b3ee59b313daed445dc540ac6d5b653d71f902f881b511cbafffe7',
    entry:'bin/tela.exe',
  },
  'linux-x64':{
    url:'https://github.com/sfumato-ai/tela/releases/download/v0.4.10/tela-linux-x86_64.tar.gz',
    sha256:'5f376da79a7da933414d2941827d11227e3ec7de366342522011a6bdfbaed671',
    entry:'bin/tela',
  },
};

const model=(file,bytes,repo,source=file)=>({file,bytes,repo,source});
export const TELA_MODELS=[
  model('text_encoders/qwen3vl_32b_minimax_h3_int8_convrot.safetensors',27141342152,'Comfy-Org/MiniMax-H3'),
  model('vae/minimax_h3_video_vae_int8_convrot.safetensors',2811065184,'Comfy-Org/MiniMax-H3'),
  model('vae/minimax_h3_audio_vae_fp32.safetensors',605254808,'Comfy-Org/MiniMax-H3'),
  model('diffusion_models/minimax-h3-ref2va-int4.safetensors',11773628456,'sfumato-ai/MiniMax-H3-INT4','dit/minimax-h3-ref2va-int4.safetensors'),
  model('diffusion_models/minimax-h3-fl2va-int4.safetensors',11776375210,'sfumato-ai/MiniMax-H3-INT4','dit/minimax-h3-fl2va-int4.safetensors'),
  model('loras/pika_h3_flex_ref2va_v1_bf16.safetensors',1956172304,'Comfy-Org/MiniMax-H3'),
  model('loras/minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors',1956193000,'lightx2v/Minimax-h3-Turbo','minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors'),
];

const disabled=value=>['0','false','no','off'].includes(String(value??'').trim().toLowerCase());
export const resolveLocalGpuEnabled=(env=studioEnv)=>!disabled(env.FEATURE_LOCAL_GPU);

// Match the nominal memory capacity even when drivers reserve a few MiB.
export function evaluateLocalHardware({platform=process.platform,arch=process.arch,gpuVendor='',gpuName='',
  vramTotalMb=0,vramFreeMb=0,computeCap=null,ramTotalGb=0}){
  const vram=Math.round(vramTotalMb/1024);
  let reason='';
  if(!TELA_BINARIES[platform+'-'+arch]) reason='本机 Tela 仅支持 Windows / Linux x64，当前为 '+platform+' '+arch;
  else if(gpuVendor.toLowerCase()!=='nvidia') reason='未检测到可用的 NVIDIA 显卡，请检查显卡及 nvidia-smi 驱动';
  else if(vram<10) reason='显存不足 10 GB（当前 '+vramTotalMb+' MiB）';
  else if(ramTotalGb<24) reason='系统内存不足 24 GB（当前 '+ramTotalGb+' GB）';
  const supportedResolutions=[];
  if(!reason){
    supportedResolutions.push('480p');
    if(vram>=12 && ramTotalGb>=32) supportedResolutions.push('768p');
    if(vram>=16 && ramTotalGb>=32) supportedResolutions.push('1080p');
  }
  const level=vram>=24 && supportedResolutions.length===3?4:supportedResolutions.length;
  const tier=['unsupported','basic','balanced','high','full'][level];
  const offloadLevel=['unavailable','heavy','moderate','light','none'][level];
  const recommendedVramBudget=platform==='win32' && level>0 && level<4?(level===3?'12gb':'8gb'):'auto';
  const summary=[gpuName||'未检测到 NVIDIA GPU','显存 '+vramTotalMb+' MiB','内存 '+ramTotalGb+' GB',
    supportedResolutions.join(' / ')].filter(Boolean).join(' · ');
  return {probed:true,platform,gpuVendor,gpuName,vramTotalMb,vramFreeMb,computeCap,ramTotalGb,
    tier,localRunnable:!reason,offloadLevel,recommendedVramBudget,maxResolution:supportedResolutions.at(-1)||null,
    supportedResolutions,summary,reason};
}

export function probeLocalHostHardware({env=studioEnv,platform=process.platform,arch=process.arch,
  spawn=spawnSync,ramTotalGb=Math.round(os.totalmem()/GiB)}={}){
  const host={platform,arch,ramTotalGb};
  if(!TELA_BINARIES[platform+'-'+arch]) return evaluateLocalHardware(host);
  const query=fields=>spawn('nvidia-smi',['--query-gpu='+fields,'--format=csv,noheader,nounits'],
    {env,encoding:'utf8',windowsHide:true,timeout:5000});
  let result=query('name,memory.total,memory.free,compute_cap');
  if(result.status!==0 && !result.error) result=query('name,memory.total,memory.free');
  if(result.status===0){
    const [gpuName,total,free,cap]=result.stdout.trim().split(/\r?\n/).map(row=>row.split(/\s*,\s*/))
      .sort((a,b)=>Number(b[1])-Number(a[1]))[0];
    Object.assign(host,{gpuName,gpuVendor:gpuName?'nvidia':'',vramTotalMb:Number(total)||0,
      vramFreeMb:Number(free)||0,computeCap:Number(cap)||null});
  }
  return evaluateLocalHardware(host);
}

const resolveDir=(dir,home)=>path.resolve(dir.replace(/^~(?=[\\/])/,home));
function fileSize(file){
  const stat=fs.statSync(file,{throwIfNoEntry:false});
  return stat?.isFile()?stat.size:0;
}

export function discoverModelsDir({repo=studioRepo,env=studioEnv,home=os.homedir(),modelsDir,models=TELA_MODELS}={}){
  if(modelsDir) return resolveDir(modelsDir,home);
  const candidates=[env.TELA_MODELS?.trim(),path.join(home,'.tela/models'),path.join(home,'ComfyUI/models'),
    path.join(repo,'.studio-tools/tela-models')].filter(Boolean).map(dir=>resolveDir(dir,home));
  let best=candidates[0],saved=0;
  for(const dir of new Set(candidates)){
    let bytes=0;
    for(const {file,bytes:expected} of models){
      const target=path.join(dir,file);
      if(fileSize(target)===expected) bytes+=expected;
      else bytes+=Math.min(fileSize(target+'.part'),expected);
    }
    if(bytes>saved){best=dir;saved=bytes;}
  }
  return best;
}

function findTelaBinary(repo,env){
  const entry=TELA_BINARIES[process.platform+'-'+process.arch]?.entry;
  const paths=[env.TELA_BIN?.trim(),entry && path.join(repo,'.studio-tools/tela',entry),
    entry && path.join(os.homedir(),'.tela',entry)].filter(Boolean);
  return findTool('tela',{PATH:''},paths) || findTool('tela',env) || null;
}

export function probeLocalRuntime({repo=studioRepo,env=studioEnv}={}){
  const script=path.join(repo,'engine/src/local_hardware.py');
  if(fs.existsSync(script)){
    const py=discoverPython(repo,env);
    if(py.ok){
      const result=spawnSync(py.cmd[0],[...py.cmd.slice(1),script,'--json'],
        {cwd:repo,env:{...env,PYTHONDONTWRITEBYTECODE:'1'},encoding:'utf8',windowsHide:true,timeout:10000});
      if(result.status===0){
        try {
          const report=JSON.parse(result.stdout);
          if(typeof report.hardware?.localRunnable==='boolean' && report.tela) return report;
        } catch {} // Older checkouts may not yet implement the JSON contract.
      }
    }
  }
  const hardware=probeLocalHostHardware({env});
  const binaryPath=findTelaBinary(repo,env);
  const modelsDir=discoverModelsDir({repo,env});
  const presentModels=[],missingModels=[];
  for(const {file,bytes} of TELA_MODELS){
    (fileSize(path.join(modelsDir,file))===bytes?presentModels:missingModels).push(file);
  }
  return {hardware,tela:{binaryReady:Boolean(binaryPath),binaryPath,modelsDir,
    modelsReady:!missingModels.length,missingModels,presentModels}};
}

export async function installTelaBinary({repo=studioRepo,env=studioEnv,log=console.log,fetcher,
  release=TELA_BINARIES[process.platform+'-'+process.arch]}={}){
  if(!release) throw Error('当前平台没有可用的 Tela 安装包');
  const base=path.join(repo,'.studio-tools'),dest=path.join(base,'tela');
  const part=path.join(base,path.basename(release.url)+'.part');
  log('[进行中] 下载 Tela v0.4.10 并校验 SHA-256');
  try {await download(release.url,part,{env,log,fetcher});}
  catch(e){throw Error(networkHint(e,'GitHub')+' 运行 node scripts/studio.mjs setup-local 续传 Tela。');}
  const hash=createHash('sha256');
  for await(const chunk of fs.createReadStream(part)) hash.update(chunk);
  if(hash.digest('hex')!==release.sha256){
    fs.unlinkSync(part);
    throw Error('Tela 安装包 SHA-256 校验失败，已丢弃损坏的下载。请重新运行 setup-local。');
  }
  const stage=fs.mkdtempSync(path.join(base,'tela-'));
  try {
    if(release.url.endsWith('.zip')) archive('install',part,stage,'tela');
    else run('tar',['-xzf',part,'-C',stage],{cwd:repo,env});
    const roots=[stage,...fs.readdirSync(stage,{withFileTypes:true}).filter(d=>d.isDirectory()).map(d=>path.join(stage,d.name))];
    const payload=roots.find(dir=>fileSize(path.join(dir,release.entry)));
    if(!payload) throw Error('Tela 安装包缺少 '+release.entry);
    if(!release.url.endsWith('.zip')) fs.chmodSync(path.join(payload,release.entry),0o755);
    if(fs.existsSync(dest)) fs.cpSync(payload,dest,{recursive:true});
    else fs.renameSync(payload,dest);
    fs.unlinkSync(part);
    return path.join(dest,release.entry);
  } finally {fs.rmSync(stage,{recursive:true,force:true});}
}

const modelUrl=(endpoint,item)=>endpoint+'/'+item.repo+'/resolve/main/'+item.source;
async function modelEndpoint(configured,item,fetcher){
  if(configured){
    const endpoint=configured.trim().replace(/\/+$/,'');
    if(!/^https?:\/\//i.test(endpoint) || !URL.canParse(endpoint)) throw Error('--hf-endpoint 需要有效的 HTTP 或 HTTPS 地址');
    return endpoint;
  }
  for(const endpoint of ['https://hf-mirror.com','https://huggingface.co']){
    try {
      const res=await fetcher(modelUrl(endpoint,item),{method:'HEAD',signal:AbortSignal.timeout(6000)});
      const length=Number(res.headers.get('content-length'));
      if(res.ok && (!length || length===item.bytes)) return endpoint;
    } catch {} // Try the second public host when the first is unreachable.
  }
  return null;
}

export async function downloadTelaModels({modelsDir,env=studioEnv,hfEndpoint,models=TELA_MODELS,
  fetcher=(url,options)=>request(url,options,env),log=console.log}){
  const missing=[];
  let missingBytes=0;
  for(const item of models){
    const target=path.join(modelsDir,item.file);
    if(fileSize(target)===item.bytes) continue;
    const part=target+'.part',offset=fileSize(part);
    if(offset===item.bytes){fs.renameSync(part,target);continue;}
    missing.push(item);
    missingBytes+=item.bytes-(offset<item.bytes?offset:0);
  }
  if(!missing.length) return {modelsReady:true};

  const gib=bytes=>(bytes/GiB).toFixed(1)+' GiB';
  let volume=path.resolve(modelsDir);
  while(!fs.existsSync(volume) && path.dirname(volume)!==volume) volume=path.dirname(volume);
  const {bavail,bsize}=fs.statfsSync(volume);
  const free=bavail*bsize,required=missingBytes+4*GiB;
  if(free<required) return {deferred:true,reason:'模型目录空间不足，可用 '+gib(free)+'，还需下载 '+gib(missingBytes)+
    '，含 4 GiB 余量共需 '+gib(required)+'。请腾出空间或用 --models-dir <盘符路径> 换盘。'};

  const endpoint=await modelEndpoint(hfEndpoint||env.HF_ENDPOINT?.trim(),missing[0],fetcher);
  if(!endpoint) return {deferred:true,reason:'Hugging Face 及镜像均不可达，请检查网络或指定 --hf-endpoint URL / --proxy URL。'};
  for(const item of missing){
    const target=path.join(modelsDir,item.file),part=target+'.part';
    log('[进行中] '+item.file+'（'+gib(item.bytes)+'）');
    try {await download(modelUrl(endpoint,item),part,{env,log,fetcher});}
    catch(e){
      const hint=e.code==='ENOSPC'?'磁盘已满，请清理空间或用 --models-dir <盘符路径> 换盘。':networkHint(e,'Hugging Face');
      return {deferred:true,reason:item.file+' 下载中断。'+hint};
    }
    const size=fileSize(part);
    if(size!==item.bytes) return {deferred:true,reason:item.file+' 大小不符，收到 '+size+' 字节，预期 '+item.bytes+' 字节。'};
    fs.renameSync(part,target);
  }
  return {modelsReady:true};
}

export async function setupLocalRuntime({repo=studioRepo,env=studioEnv,modelsDir,skipModels=false,hfEndpoint,
  log=console.log,probe=probeLocalRuntime,fetcher}={}){
  const local=path.join(repo,'.env.local');
  const saved=fs.existsSync(local)?parseEnv(fs.readFileSync(local,'utf8')):{};
  env={...saved,...env};
  function persist(changes){
    if(Object.keys(changes).some(k=>saved[k]!==changes[k])) upsertEnvFile(local,changes,path.join(repo,'.env.example'));
    Object.assign(env,changes);
  }
  if(!saved.FEATURE_LOCAL_GPU?.trim()) persist({FEATURE_LOCAL_GPU:resolveLocalGpuEnabled(env)?'true':'false'});
  const skip=reason=>{log('[已跳过] 本机 Tela：'+reason);return {skipped:true,reason};};
  if(!resolveLocalGpuEnabled(env)) return skip('FEATURE_LOCAL_GPU 已关闭');
  if(disabled(env.LOCAL_TELA_ENABLED)) return skip('LOCAL_TELA_ENABLED 已关闭');
  const {hardware,tela}=probe({repo,env});
  log('[检测] 本机硬件 '+hardware.tier+' · '+hardware.summary);
  if(!hardware.localRunnable) return skip(hardware.reason||hardware.summary);

  const binaryPath=(tela.binaryReady && tela.binaryPath) || findTelaBinary(repo,env) ||
    await installTelaBinary({repo,env,log,fetcher});
  persist({TELA_BIN:binaryPath});
  log('[已就绪] TELA_BIN '+binaryPath);
  if(!findTool('ffmpeg',env)){
    log('[提示] 未找到 ffmpeg，请运行 '+(process.platform==='win32'?'winget install -e --id Gyan.FFmpeg':'sudo apt install ffmpeg'));
  }
  const dir=discoverModelsDir({repo,env,modelsDir});
  persist({TELA_MODELS:dir});
  log('[配置] TELA_MODELS '+dir);
  if(skipModels) return skip('已按参数跳过模型下载，运行 node scripts/studio.mjs setup-local 可补齐');
  let result;
  try {result=await downloadTelaModels({modelsDir:dir,env,hfEndpoint,log,fetcher});}
  catch(e){
    if(!['ENOSPC','EDQUOT','EACCES','EPERM','ENOENT','ENOTDIR'].includes(e.code)) throw e;
    result={deferred:true,reason:'无法写入模型目录（'+e.code+'），请检查磁盘空间和权限或用 --models-dir <盘符路径> 换盘。'};
  }
  if(result.deferred) log('[提示] '+result.reason+' 已保留安装进度，运行 node scripts/studio.mjs setup-local 续传。');
  else log('[已就绪] Tela W4A8 的 '+TELA_MODELS.length+' 个模型');
  return result;
}
