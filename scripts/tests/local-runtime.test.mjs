import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {parseEnv} from 'node:util';
import {inspectPython,template} from '../shared.mjs';
import {telaCuda,TELA_BINARIES,TELA_MODELS,discoverModelsDir,downloadTelaModels,evaluateLocalHardware,
  installTelaBinary,probeLocalHostHardware,resolveLocalGpuEnabled,setupLocalRuntime} from '../lib/local-runtime.mjs';

const GiB=1024**3;
const quiet=()=>{};
const tiny={file:'diffusion_models/test.safetensors',bytes:6,repo:'example/public',source:'dit/test.safetensors'};
const capable={platform:'win32',arch:'x64',gpuVendor:'NVIDIA',vramTotalMb:16376,ramTotalGb:32};

function sandbox(t){
  const repo=fs.mkdtempSync(path.join(os.tmpdir(),'studio-tela-'));
  t.after(()=>fs.rmSync(repo,{recursive:true,force:true,maxRetries:5}));
  fs.copyFileSync(template,path.join(repo,'.env.example'));
  return repo;
}

test('local GPU defaults on for both editions, including empty values, and honors explicit opt-out',()=>{
  for(const STUDIO_EDITION of ['friend','pro']){
    assert.equal(resolveLocalGpuEnabled({STUDIO_EDITION}),true);
    for(const FEATURE_LOCAL_GPU of ['','  ','1','true','YES','on']){
      assert.equal(resolveLocalGpuEnabled({STUDIO_EDITION,FEATURE_LOCAL_GPU}),true);
    }
    for(const FEATURE_LOCAL_GPU of [' FALSE ','0','no','OFF']){
      assert.equal(resolveLocalGpuEnabled({STUDIO_EDITION,FEATURE_LOCAL_GPU}),false);
    }
  }
});

test('hardware fallback uses total GPU memory, computeCap and RAM for canonical tiers and explains exclusions',()=>{
  for(const [overrides,pattern] of [
    [{platform:'darwin'},/darwin/],[{arch:'arm64'},/arm64/],[{gpuVendor:'AMD'},/NVIDIA/],
    [{computeCap:7.5},/sm_86\+/],[{vramTotalMb:8192},/显存不足 10 GB/],[{ramTotalGb:16},/内存不足 24 GB/],
  ]){
    const result=evaluateLocalHardware({...capable,...overrides});
    assert.equal(result.localRunnable,false);
    assert.equal(result.tier,'unsupported');
    assert.equal(result.maxResolution,'none');
    assert.deepEqual(result.supportedResolutions,[]);
    assert.match(result.reason,pattern);
  }
  for(const [vramTotalMb,ramTotalGb,resolution,tier,offload] of [
    [9800,22,'480p','tier_480p_offload','moderate'],
    [12288,24,'480p','tier_480p_offload','moderate'],
    [12288,29,'768p','tier_768p_offload','moderate'],
    [16376,32,'1080p','tier_16gb_sweetspot','light'],
    [24576,64,'1080p','tier_24gb_full','none'],
  ]){
    const hw=evaluateLocalHardware({...capable,vramTotalMb,ramTotalGb});
    assert.equal(hw.localRunnable,true);
    assert.equal(hw.maxResolution,resolution);
    assert.equal(hw.tier,tier);
    assert.equal(hw.offloadLevel,offload);
  }
  const hw=probeLocalHostHardware({...capable,spawn:(command,args)=>{
    assert.equal(command,'nvidia-smi');
    assert.match(args[0],/memory\.total/);
    return {status:0,stdout:'NVIDIA Small, 8192, 7000, 7.5\r\nNVIDIA Large, 16376, 50, 8.9\r\n'};
  }});
  assert.equal(hw.gpuName,'NVIDIA Large');
  assert.equal(hw.vramFreeMb,50);
  assert.equal(hw.computeCap,8.9);
  assert.equal(hw.recommendedVramBudget,'auto');
  assert.equal(hw.localRunnable,true);
  const missing=probeLocalHostHardware({...capable,spawn:()=>({status:null,error:Error('ENOENT')})});
  assert.match(missing.reason,/nvidia-smi/);
});

test('weak hardware skips all downloads and persists the default without overriding an opt-out',async t=>{
  const repo=sandbox(t),logs=[],local=path.join(repo,'.env.local');
  const hardware=evaluateLocalHardware({...capable,ramTotalGb:16});
  let requests=0;
  const options={repo,env:{},log:s=>logs.push(s),probe:()=>({hardware,tela:{}}),fetcher:()=>{requests++;}};
  fs.writeFileSync(local,'FEATURE_LOCAL_GPU=\nUSER_SETTING=preserve\n');
  assert.deepEqual(await setupLocalRuntime(options),{skipped:true,reason:hardware.reason});
  assert.equal(parseEnv(fs.readFileSync(local,'utf8')).FEATURE_LOCAL_GPU,'true');
  assert.equal(parseEnv(fs.readFileSync(local,'utf8')).USER_SETTING,'preserve');
  assert.ok(logs.some(s=>s.includes(hardware.reason)));
  fs.writeFileSync(local,'FEATURE_LOCAL_GPU=0\n');
  const disabled=await setupLocalRuntime({...options,probe:()=>assert.fail('explicit opt-out')});
  assert.equal(disabled.skipped,true);
  assert.equal(parseEnv(fs.readFileSync(local,'utf8')).FEATURE_LOCAL_GPU,'0');
  assert.equal(requests,0);
  assert.equal(fs.existsSync(path.join(repo,'.studio-tools')),false);
});

test('Tela CUDA driver boundaries, fallback and override',()=>{
  for(const [driver,expected] of [['579.99','cu128'],['580.0','cu134'],['590','cu134'],['unknown','cu128']]){
    assert.equal(telaCuda({},()=>({status:0,stdout:driver})),expected);
  }
  assert.equal(telaCuda({},()=>({status:null})),'cu128');
  for(const cuda of ['cu128','cu134']){
    assert.equal(telaCuda({TELA_CUDA:cuda},()=>assert.fail()),cuda);
    for(const builds of Object.values(TELA_BINARIES)) assert.ok(builds[cuda].url.includes('-'+cuda+'.'));
  }
  assert.throws(()=>telaCuda({TELA_CUDA:'bad'}));
});

test('AutoDL uses the same Linux SHA-256 for each build and FP16 is required',()=>{
  const script=fs.readFileSync(new URL('../autodl/bake_autodl_base_image.sh',import.meta.url),'utf8');
  for(const [cuda,release] of Object.entries(TELA_BINARIES['linux-x64'])){
    assert.ok(script.includes(cuda+') digest='+release.sha256));
  }
  assert.equal(new Set(Object.values(TELA_BINARIES).flatMap(Object.values).map(x=>x.sha256)).size,4);
  assert.ok(TELA_MODELS.some(m=>m.file.endsWith('minimax_h3_video_vae_fp16.safetensors')));
});

test('Tela v0.5.22 archives must pass the pinned SHA-256 before any extraction',async t=>{
  const repo=sandbox(t);
  for(const release of Object.values(TELA_BINARIES).flatMap(Object.values)){
    assert.match(release.url,/sfumato-ai\/tela\/releases\/download\/v0\.5\.22\//);
    assert.match(release.sha256,/^[a-f0-9]{64}$/);
    await assert.rejects(installTelaBinary({repo,release,log:quiet,fetcher:async()=>new Response('bad archive')}),/SHA-256 校验失败/);
    assert.deepEqual(fs.readdirSync(path.join(repo,'.studio-tools')),[]);
  }
});

test('verified Windows ZIP and Linux tar.gz retain the bin entry and runtime libraries',async t=>{
  const py=inspectPython();
  assert.ok(py.ok);
  for(const [platform,{cu128:manifest}] of Object.entries(TELA_BINARIES)){
    const repo=sandbox(t),bin=path.join(repo,'bin'),opts={cwd:repo,windowsHide:true};
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(repo,manifest.entry),'tela test binary');
    fs.writeFileSync(path.join(bin,'library'),'test library');
    const file=path.basename(manifest.url);
    if(platform==='win32-x64') execFileSync(py.cmd[0],[...py.cmd.slice(1),'-m','zipfile','-c',file,'bin'],opts);
    else execFileSync('tar',['-czf',file,'bin'],opts);
    const bytes=fs.readFileSync(path.join(repo,file));
    const release={...manifest,sha256:createHash('sha256').update(bytes).digest('hex')};
    const entry=await installTelaBinary({repo,release,log:quiet,fetcher:async()=>new Response(bytes)});
    assert.equal(entry,path.join(repo,'.studio-tools/tela',manifest.entry));
    assert.equal(fs.readFileSync(entry,'utf8'),'tela test binary');
    assert.equal(fs.readFileSync(path.join(path.dirname(entry),'library'),'utf8'),'test library');
    assert.deepEqual(fs.readdirSync(path.join(repo,'.studio-tools')),['tela']);
  }
});

test('seven public model paths and sizes are distinct; discovery reuses existing files and honors --models-dir',t=>{
  assert.equal(new Set(TELA_MODELS.map(m=>m.file)).size,7);
  assert.equal(TELA_MODELS.reduce((sum,m)=>sum+m.bytes,0),60416774426);
  const repo=sandbox(t),home=path.join(repo,'home'),opts={repo,home,env:{},models:[tiny]};
  assert.equal(discoverModelsDir(opts),path.join(home,'.tela/models'));
  const comfy=path.join(home,'ComfyUI/models'),configured=path.join(repo,'configured');
  fs.mkdirSync(path.dirname(path.join(comfy,tiny.file)),{recursive:true});
  fs.writeFileSync(path.join(comfy,tiny.file),'abcdef');
  assert.equal(discoverModelsDir(opts),comfy);
  assert.equal(discoverModelsDir({...opts,modelsDir:configured}),configured);
  fs.mkdirSync(path.dirname(path.join(configured,tiny.file)),{recursive:true});
  fs.writeFileSync(path.join(configured,tiny.file),'abcdef');
  assert.equal(discoverModelsDir({...opts,env:{TELA_MODELS:configured}}),configured);
});

test('model install retries the public origin, resumes .part, checks length and skips verified files',async t=>{
  const modelsDir=sandbox(t),target=path.join(modelsDir,tiny.file),requests=[];
  t.mock.method(fs,'statfsSync',()=>({bavail:10,bsize:GiB}));
  const fetcher=async(url,opts)=>{
    requests.push([url,opts.method||'GET',opts.headers?.Range]);
    if(opts.method==='HEAD') return new Response(null,{status:url.includes('hf-mirror.com')?503:200});
    if(!opts.headers.Range) return new Response('abc');
    return new Response('def',{status:206,headers:{'content-range':'bytes 3-5/6'}});
  };
  const opts={env:{},modelsDir,models:[tiny],log:quiet,fetcher};
  const short=await downloadTelaModels(opts);
  assert.equal(short.deferred,true);
  assert.match(short.reason,/大小不符/);
  assert.equal(fs.existsSync(target),false);
  assert.equal(fs.readFileSync(target+'.part','utf8'),'abc');
  const suffix='/example/public/resolve/main/dit/test.safetensors';
  assert.deepEqual(requests,[
    ['https://hf-mirror.com'+suffix,'HEAD',undefined],
    ['https://huggingface.co'+suffix,'HEAD',undefined],
    ['https://huggingface.co'+suffix,'GET',undefined],
  ]);
  const explicit={...opts,env:{HF_ENDPOINT:'https://other.invalid'},hfEndpoint:'https://selected.invalid/'};
  assert.equal((await downloadTelaModels(explicit)).modelsReady,true);
  assert.deepEqual(requests.at(-1),['https://selected.invalid'+suffix,'GET','bytes=3-']);
  assert.equal(fs.existsSync(target+'.part'),false);
  assert.equal(fs.readFileSync(target,'utf8'),'abcdef');
  await downloadTelaModels(opts);
  assert.equal(requests.length,4);
});

test('disk budget deducts resumable bytes and leaves 4 GiB free before contacting Hugging Face',async t=>{
  const modelsDir=sandbox(t),target=path.join(modelsDir,tiny.file);
  fs.mkdirSync(path.dirname(target),{recursive:true});
  fs.writeFileSync(target+'.part','abc');
  let free=4*GiB+2;
  t.mock.method(fs,'statfsSync',()=>({bavail:free,bsize:1}));
  const requests=[];
  const opts={modelsDir,env:{HF_ENDPOINT:'https://custom.invalid'},models:[tiny],log:quiet,
    fetcher:async url=>{requests.push(url);return new Response('abcdef');}};
  const result=await downloadTelaModels(opts);
  assert.equal(result.deferred,true);
  assert.match(result.reason,/4 GiB.*--models-dir/);
  assert.deepEqual(requests,[]);
  free++;
  assert.equal((await downloadTelaModels(opts)).modelsReady,true);
  assert.deepEqual(requests,['https://custom.invalid/example/public/resolve/main/dit/test.safetensors']);
});

test('offline setup retains binary and model settings, warns about ffmpeg and offers setup-local',async t=>{
  const repo=sandbox(t),modelsDir=path.join(repo,'weights'),logs=[];
  const hardware=evaluateLocalHardware(capable);
  t.mock.method(fs,'statfsSync',()=>({bavail:100,bsize:GiB}));
  const opts={repo,env:{PATH:''},modelsDir,log:s=>logs.push(s),
    probe:()=>({hardware,tela:{binaryReady:true,binaryPath:process.execPath}}),
    fetcher:async()=>{throw Error('offline');}};
  const result=await setupLocalRuntime(opts);
  assert.equal(result.deferred,true);
  assert.ok(logs.some(s=>s.includes('Hugging Face') && s.includes('setup-local')));
  assert.ok(logs.some(s=>s.includes(process.platform==='win32'?'winget install -e --id Gyan.FFmpeg':'sudo apt install ffmpeg')));
  const local=path.join(repo,'.env.local'),before=fs.readFileSync(local,'utf8');
  assert.equal(parseEnv(before).TELA_BIN,process.execPath);
  assert.equal(parseEnv(before).TELA_MODELS,modelsDir);
  await setupLocalRuntime(opts);
  assert.equal(fs.readFileSync(local,'utf8'),before);
});

test('setup defers an unavailable model volume without losing the binary or attempting a download',async t=>{
  const repo=sandbox(t),modelsDir=path.join(repo,'full drive'),logs=[];
  t.mock.method(fs,'statfsSync',()=>{throw Object.assign(Error(),{code:'ENOSPC'});});
  const result=await setupLocalRuntime({repo,env:{},modelsDir,log:s=>logs.push(s),
    probe:()=>({hardware:evaluateLocalHardware(capable),tela:{binaryReady:true,binaryPath:process.execPath}}),
    fetcher:()=>assert.fail('disk check must come first')});
  assert.equal(result.deferred,true);
  assert.ok(logs.some(s=>s.includes('ENOSPC') && s.includes('--models-dir') && s.includes('setup-local')));
  assert.equal(parseEnv(fs.readFileSync(path.join(repo,'.env.local'),'utf8')).TELA_BIN,process.execPath);
  assert.equal(fs.existsSync(modelsDir),false);
});
