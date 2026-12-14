import fs from 'node:fs';
import path from 'node:path';
import {atomicWrite} from '../shared.mjs';

export async function setupSteps({root,repo,artifacts,actions,skipDemo=false,force=false,log=console.log}){
  const file=path.join(repo,'.studio-logs/setup-state.json');
  fs.mkdirSync(path.dirname(file),{recursive:true});
  const previous=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')).steps||{}:{};
  const steps={};
  const save=()=>atomicWrite(file,JSON.stringify({root,steps},null,2));
  for(const name of Object.keys(actions)){
    // Local hardware, disk space and partial downloads are re-checked on each setup.
    const present=artifacts[name]?.();
    const canReuse=present && (name==='demo' || (!force && (!previous[name] || previous[name]==='done')));
    steps[name]=canReuse?'done':name==='demo'&&skipDemo?'skipped':'pending';
    const kept=name==='demo'?'保留现有 zhiqing-demo':'保留已安装依赖';
    log(({done:'[已完成] '+kept,pending:'[待执行]',skipped:'[已跳过]'})[steps[name]]+' '+name);
  }
  save();
  for(const [name,act] of Object.entries(actions)){
    if(steps[name]!=='pending') continue;
    steps[name]='running';save();log('[进行中] '+name);
    try{
      const result=await act();
      if(result?.skipped || result?.deferred){
        steps[name]=result.skipped?'skipped':'deferred';save();
        continue;
      }
      if(artifacts[name] && !artifacts[name]()) throw Error(name+' 安装后缺少所需文件');
      steps[name]='done';save();log('[已完成] '+name);
    }catch(e){steps[name]='failed';save();log('[失败] '+name);throw e;}
  }
}

