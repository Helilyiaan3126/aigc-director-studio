import fs from 'node:fs';
import path from 'node:path';
import dns from 'node:dns/promises';
import {spawn} from 'node:child_process';
import {Readable, Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';

export function classifyError(error) {
  const msg=[error?.code,error?.message,error?.cause?.code,error?.cause?.message,String(error)].join(' ');
  if (/ENOTFOUND|EAI_AGAIN|NameResolutionError|could not resolve|failed to resolve|name resolution|nodename nor servname|getaddrinfo/i.test(msg)) return 'dns';
  if (/ETIMEDOUT|timeout|timed? out|TimeoutError/i.test(msg)) return 'timeout';
  if (/proxy|tunnel|407/i.test(msg)) return 'proxy';
  if (/EACCES|EPERM|permission denied|operation not permitted|403 Forbidden/i.test(msg)) return 'permission';
  if (/ENOENT|404|no matching distribution|could not find a version|ERR_PNPM_NO_MATCHING_VERSION/i.test(msg)) return 'not_found';
  return 'unknown';
}

export function networkHint(error, service) {
  const labels={dns:'DNS / '+service+' 网络连接失败', timeout:service+' 网络超时', proxy:'代理连接失败',permission:'权限不足',not_found:'未找到文件或版本',unknown:service+' 请求或安装失败'};
  return labels[classifyError(error)]+'。可用 --proxy <URL> 或 HTTP_PROXY 重试，pip 可设置 PIP_INDEX_URL。';
}

export function proxyEnv(url) {
  if (!url) return {};
  let parsed;
  try { parsed=new URL(url); } catch { throw Error('--proxy 需要有效代理 URL'); }
  if(!['http:','https:','socks5:','socks5h:'].includes(parsed.protocol)) throw Error('不支持的代理协议');
  return Object.fromEntries(['HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','http_proxy','https_proxy','all_proxy','NODE_USE_ENV_PROXY'].map(k=>[k,k==='NODE_USE_ENV_PROXY'?'1':url]));
}

// Node 22.6 fetch lacks environment proxy support. curl inherits the proxy and NO_PROXY
// settings without putting proxy credentials in argv. Follow redirects one hop at a time.
async function proxyRequest(url, options, env, redirects=0) {
  if(redirects>8) throw Error('重定向次数过多');
  const args=['--disable','--silent','--show-error','--include','--suppress-connect-headers','--connect-timeout','8','--speed-time','30','--speed-limit','1'];
  if(options.method==='HEAD') args.push('--head');
  for(const [key,v] of Object.entries(options.headers||{})) args.push('--header',key+': '+v);
  const child=spawn('curl', [...args,'--',url], {env,windowsHide:true,signal:options.signal,stdio:['ignore','pipe','pipe']});
  const completed=new Promise(resolve=>{
    child.once('error',resolve);
    child.once('close',code=>resolve(code===0?null:Error('curl '+code+' '+stderr)));
  });
  let stderr='';
  child.stderr.on('data',c=>{stderr=(stderr+c).slice(-2048);});
  const stream=child.stdout[Symbol.asyncIterator]();
  let header=Buffer.alloc(0), end;
  try {
    while((end=header.indexOf('\r\n\r\n'))<0) {
      const next=await stream.next();
      if(next.done) throw (await completed) ?? Error('缺少 HTTP 响应');
      header=Buffer.concat([header,next.value]);
      if(header.length>131072 && header.indexOf('\r\n\r\n')<0) throw Error('HTTP 响应头过大');
    }
    const [statusLine,...rows]=header.subarray(0,end).toString('latin1').split('\r\n');
    const status=Number(statusLine.split(' ')[1]);
    const headers=new Headers(rows.map(line=>{const i=line.indexOf(':');return [line.slice(0,i),line.slice(i+1).trim()];}));
    if(status>=300 && status<400 && headers.has('location')){
      const location=new URL(headers.get('location'),url);
      if(!['https:','http:'].includes(location.protocol)) throw Error('无效的重定向地址');
      child.kill();
      return proxyRequest(location.href,options,env,redirects+1);
    }
    if(options.method==='HEAD'){child.kill();return {status,ok:status>=200&&status<300,headers};}
    const body=Readable.from((async function*(){
      try {
        yield header.subarray(end+4);
        for(let n=await stream.next();!n.done;n=await stream.next()) yield n.value;
        const err=await completed;
        if(err) throw err;
      } finally { child.kill(); }
    })());
    return {status,ok:status>=200&&status<300,headers,body:Readable.toWeb(body),close:()=>child.kill()};
  } catch(e) {child.kill();throw e;}
}

export function request(url,options={},env=process.env) {
  return env.HTTPS_PROXY || env.HTTP_PROXY || env.ALL_PROXY || env.https_proxy || env.http_proxy || env.all_proxy ?
    proxyRequest(url,options,env) : fetch(url,options);
}

export async function networkPreflight(env) {
  return Promise.all(['registry.npmjs.org','pypi.org','github.com'].map(async host=>{
    const signal=AbortSignal.timeout(3500);
    // A proxy may resolve the origin remotely even when local DNS is blocked.
    const lookup=dns.lookup(host).catch(e=>e);
    const boundedDns=new Promise(resolve=>signal.addEventListener('abort',()=>resolve(signal.reason),{once:true}));
    const [resolved,reply]=await Promise.all([Promise.race([lookup,boundedDns]),request('https://'+host,{method:'HEAD',signal},env).catch(e=>e)]);
    return {host,ok:reply.ok===true,reason:reply.ok?null:classifyError(resolved instanceof Error?resolved:reply.status?'HTTP '+reply.status:reply)};
  }));
}

export async function download(url,file,{env=process.env,log=console.log,fetcher=(u,o)=>request(u,o,env)}={}) {
  fs.mkdirSync(path.dirname(file),{recursive:true});
  let offset=fs.statSync(file,{throwIfNoEntry:false})?.size||0;
  while(true){
    const res=await fetcher(url,{headers:offset?{Range:'bytes='+offset+'-','Accept-Encoding':'identity'}:{'Accept-Encoding':'identity'},signal:AbortSignal.timeout(3600000)});
    const range=res.headers.get('content-range')||'';
    const discard=async()=>{res.close?.();await res.body?.cancel().catch(()=>{});};
    if(res.status===416){
      await discard();
      if(!offset) throw Error('下载分段不可用');
      if(range==='bytes */'+offset) return file;
      offset=0;continue;
    }
    if(!res.ok){await discard();throw Error('HTTP '+res.status);}
    const partial=res.status===206;
    const match=/^bytes (\d+)-(\d+)\/(\d+)$/.exec(range);
    if(partial && (!match || Number(match[1])!==offset || Number(match[2])<offset || Number(match[2])>=Number(match[3]))){
      await discard();throw Error('下载分段范围不匹配');
    }
    if(!partial) offset=0;
    const total=partial?Number(match[3]):Number(res.headers.get('content-length'))||0;
    let size=offset,last=0;
    const start=Date.now();
    const progress=()=>{
      const rate=(size-offset)/Math.max(.001,(Date.now()-start)/1000);
      log('下载 '+(size/1048576).toFixed(1)+' MB · '+(rate/1048576).toFixed(1)+' MB/s · 预计剩余时间 '+(total&&rate?Math.max(0,Math.ceil((total-size)/rate))+' 秒':'估算中'));
      last=Date.now();
    };
    const expected=partial?Number(match[2])+1:total;
    const tracker=new Transform({transform(chunk,enc,cb){size+=chunk.length;if(Date.now()-last>=1500) progress();cb(null,chunk);}});
    await pipeline(Readable.fromWeb(res.body),tracker,fs.createWriteStream(file,{flags:partial && offset?'a':'w'}));
    if(expected && expected!==size) throw Error('下载中断');
    progress();
    if(!partial || size===total) return file;
    offset=size;
  }
}

