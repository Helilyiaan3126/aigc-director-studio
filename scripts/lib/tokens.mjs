import fs from 'node:fs';
import {emitKeypressEvents} from 'node:readline';

export async function hiddenToken(input=process.stdin,output=process.stderr){
  if(!input.isTTY) throw Error('隐藏输入需要终端，也可使用 --autodl-token-stdin');
  output.write('AutoDL Token：');
  const chars=[], wasRaw=input.isRaw;
  emitKeypressEvents(input);
  input.setRawMode(true);
  input.resume();
  try {
    return await new Promise((resolve,reject)=>{
      function key(text,k={}){
        if(k.name==='return'||k.name==='enter'||(k.ctrl&&k.name==='c')){
          input.off('keypress',key);
          if(k.ctrl) reject(Error('输入已取消'));else resolve(chars.join(''));
        }else if(k.name==='backspace'){
          if(chars.length){chars.pop();output.write('\b \b');}
        }else if(text && !k.ctrl && !k.meta && !/[\x00-\x1f\x7f]/.test(text)){
          chars.push(...text);output.write('*'.repeat([...text].length));
        }
      }
      input.on('keypress',key);
    });
  } finally {input.setRawMode(wasRaw);input.pause();output.write('\n');}
}

export async function tokenChanges(v,env,input=process.stdin){
  const changes={};
  function envToken(name){
    if(!/^[A-Za-z_]\w*$/.test(name)||!process.env[name]?.trim()) throw Error('指定的 Token 环境变量为空或无效');
    return process.env[name].trim();
  }
  if(v.token!==undefined && v['token-env']!==undefined) throw Error('请选择一种静态 Token 输入方式');
  if(v['token-env']!==undefined) changes.REMOTE_COMFY_TOKEN=envToken(v['token-env']);
  if(v.token!==undefined) changes.REMOTE_COMFY_TOKEN=v.token;
  const flags=['autodl-token','autodl-token-env','autodl-token-file','autodl-token-stdin','prompt-token'].filter(key=>v[key]!==undefined);
  if(flags.length>1) throw Error('请选择一种 AutoDL Token 输入方式');
  const mode=flags[0]||(!env.AUTODL_TOKEN && input.isTTY && (v['autodl-primary']||v['autodl-backup'])?'prompt-token':null);
  let token;
  switch(mode){
    case 'autodl-token':
      console.error('命令行 Token 可能保存在历史记录中。建议使用 --autodl-token-env 或 --prompt-token，已贴入聊天或历史记录的 Token 请轮换。');
      token=v[mode];break;
    case 'autodl-token-env': token=envToken(v[mode]);break;
    case 'autodl-token-file': token=fs.readFileSync(v[mode],'utf8');break;
    case 'autodl-token-stdin': {
      const chunks=[];
      for await(const chunk of input) chunks.push(chunk);
      token=Buffer.concat(chunks).toString('utf8');break;
    }
    case 'prompt-token': token=await hiddenToken(input);break;
    default:return changes;
  }
  if(!token.trim()) throw Error('AutoDL Token 不能为空');
  changes.AUTODL_TOKEN=token.trim();
  return changes;
}

