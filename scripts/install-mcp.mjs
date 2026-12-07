import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {spawnSync} from 'node:child_process';
import {inspectWebNode,tsFlags} from './lib/runtime-env.mjs';
import {classifyError} from './lib/network.mjs';
import {repo,bridgeUrl,win,env,atomicWrite} from './shared.mjs';

const {values}=parseArgs({options:{client:{type:'string',default:'print'},'dry-run':{type:'boolean'},help:{type:'boolean'}}});
const usage='install-mcp.mjs --client codex|t3|cursor|trae|workbuddy|print [--dry-run]';
function install(){
  if(values.help) return console.log(usage);
  const client=values.client;
  const name='aigc-workbench';
  const file=path.join(repo,'workbench/bridge/src/mcp.ts');
  const selected=process.platform==='darwin'?inspectWebNode(path.join(repo,'workbench/web'),env):null;
  const flags=tsFlags(selected?.version||process.version);
  const server={command:selected?.executable||process.execPath,args:[...flags,file],env:{WORKBENCH_BRIDGE_URL:bridgeUrl}};
  let printable='http://127.0.0.1:17373';
  try {
    const url=new URL(bridgeUrl);
    if(['http:','https:'].includes(url.protocol)){
      printable=['127.0.0.1','localhost','[::1]'].includes(url.hostname)?url.origin:url.protocol+'//bridge.invalid'+(url.port?':'+url.port:'');
    }
  } catch {}
  const safe={...server,env:{WORKBENCH_BRIDGE_URL:printable}};
  const fragment={mcpServers:{[name]:safe}};
  if(!['codex','t3','cursor','trae','workbuddy','print'].includes(client)) throw Error(usage);
  if(client==='print') return console.log(JSON.stringify(fragment,null,2));
  const home=os.homedir();
  const appData=win?process.env.APPDATA:path.join(home,'Library/Application Support');
  const targets={cursor:path.join(home,'.cursor/mcp.json'),workbuddy:path.join(home,'.workbuddy/mcp.json'),trae:path.join(appData || home,'Trae/User/mcp.json')};
  const codex=client==='codex'||client==='t3';
  const target=codex?path.join(process.env.CODEX_HOME||path.join(home,'.codex'),'config.toml'):targets[client];
  if(values['dry-run']) return console.log(JSON.stringify(fragment,null,2));
  try {
    if(codex){
      console.log(client==='t3'?'T3 Code 的 Codex provider 使用 Codex MCP 配置':'Codex MCP 配置');
      const args=['mcp','add',name,'--env','WORKBENCH_BRIDGE_URL='+bridgeUrl,'--',server.command,...server.args];
      const opts={encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']};
      let result;
      if(win){
        const vars={...process.env};
        const quoted=args.map((arg,i)=>{vars['STUDIO_ARG_'+i]=arg;return '"%STUDIO_ARG_'+i+'%"';});
        result=spawnSync('cmd.exe',['/d','/v:off','/s','/c','"codex '+quoted.join(' ')+'"'],{...opts,env:vars,windowsVerbatimArguments:true});
      } else result=spawnSync('codex',args,opts);
      if(result.status!==0) throw Error([result.error?.code,result.stderr,result.stdout].join(' '));
      return;
    }
    const data=fs.existsSync(target)?JSON.parse(fs.readFileSync(target,'utf8').replace(/^\uFEFF/,'')):{};
    const isObject=value=>value && typeof value==='object' && !Array.isArray(value);
    if(!isObject(data) || (data.mcpServers!==undefined && !isObject(data.mcpServers))) throw Error('原配置格式无法合并');
    data.mcpServers={...data.mcpServers,[name]:server};
    fs.mkdirSync(path.dirname(target),{recursive:true});
    atomicWrite(target,JSON.stringify(data,null,2)+'\n');
    console.log(target);
  } catch(e) {
    console.error((classifyError(e)==='permission'?'权限不足，无法写入配置':'MCP 注册失败')+' '+target);
    if(printable.includes('//bridge.invalid')) console.error('请将 bridge.invalid 替换为实际 Bridge 地址。');
    console.error('请复制到客户端 MCP 设置：\n'+JSON.stringify(fragment,null,2));
    if(codex) console.error('也可复制到 '+target+'：\n[mcp_servers.aigc-workbench]\ncommand = '+JSON.stringify(safe.command)+'\nargs = '+JSON.stringify(safe.args)+'\n[mcp_servers.aigc-workbench.env]\nWORKBENCH_BRIDGE_URL = '+JSON.stringify(printable));
    process.exitCode=1;
  }
}
try{install();}catch{console.error('MCP 注册失败，请检查配置文件格式、客户端 CLI 和写入权限');process.exitCode=1;}

