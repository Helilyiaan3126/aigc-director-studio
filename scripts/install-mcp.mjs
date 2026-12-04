import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {repo,bridgeUrl,win,run} from './shared.mjs';

const {values}=parseArgs({options:{client:{type:'string',default:'print'},'dry-run':{type:'boolean'},help:{type:'boolean'}}});
const usage='install-mcp.mjs --client codex|t3|cursor|trae|workbuddy|print [--dry-run]';
function install(){
  if(values.help) return console.log(usage);
  const client=values.client;
  const name='aigc-workbench';
  const file=path.join(repo,'workbench/bridge/src/mcp.ts');
  const [major,minor]=process.versions.node.split('.').map(Number);
  const flags=major===22&&minor<18?['--experimental-strip-types']:[];
  const server={command:process.execPath,args:[...flags,file],env:{WORKBENCH_BRIDGE_URL:bridgeUrl}};
  const fragment={mcpServers:{[name]:server}};
  if(!['codex','t3','cursor','trae','workbuddy','print'].includes(client)) throw Error(usage);
  if(client==='print') return console.log(JSON.stringify(fragment,null,2));
  const home=os.homedir();
  const appData=win?process.env.APPDATA:path.join(home,'Library/Application Support');
  const targets={cursor:path.join(home,'.cursor/mcp.json'),workbuddy:path.join(home,'.workbuddy/mcp.json'),trae:path.join(appData || home,'Trae/User/mcp.json')};
  if(client==='codex'||client==='t3'){
    console.log(client==='t3'?'T3 Code 的 Codex provider 使用 Codex MCP 配置':'Codex MCP 配置');
    if(values['dry-run']) return console.log(JSON.stringify(fragment,null,2));
    const args=['mcp','add',name,'--env','WORKBENCH_BRIDGE_URL='+bridgeUrl,'--',server.command,...server.args];
    if(win){
      // Use environment variables as quoted arguments to the npm command shim.
      const vars={...process.env};
      const cmd=args.map((a,i)=>{vars['STUDIO_ARG_'+i]=a;return '"%STUDIO_ARG_'+i+'%"';}).join(' ');
      run('cmd.exe',['/d','/v:off','/s','/c','"codex '+cmd+'"'],{env:vars,windowsVerbatimArguments:true});
    }else run('codex',args);
    return;
  }
  const target=targets[client];
  const data=fs.existsSync(target)?JSON.parse(fs.readFileSync(target,'utf8').replace(/^\uFEFF/,'')):{};
  if(!data || Array.isArray(data)||typeof data!=='object'||(data.mcpServers!==undefined && (!data.mcpServers || typeof data.mcpServers!=='object'||Array.isArray(data.mcpServers)))) throw Error('原配置格式无法合并');
  data.mcpServers={...data.mcpServers,[name]:server};
  console.log(target);
  if(values['dry-run']) return console.log(JSON.stringify(fragment,null,2));
  fs.mkdirSync(path.dirname(target),{recursive:true});
  const temp=target+'.'+process.pid+'.tmp';
  fs.writeFileSync(temp,JSON.stringify(data,null,2)+'\n',{flag:'wx',mode:0o600});
  fs.renameSync(temp,target);
}
try{install();}catch{console.error('MCP 注册失败，请检查配置文件格式、客户端 CLI 和写入权限');process.exitCode=1;}

