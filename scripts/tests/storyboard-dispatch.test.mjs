import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {spawnSync} from 'node:child_process';

const cli = path.resolve(import.meta.dirname, '../storyboard-dispatch.mjs');
const repo = path.resolve(import.meta.dirname, '../..');
function makeFixture(t, {model = 'minimax-h3', optional_constraints = undefined, custom = false} = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'storyboard-dispatch-test-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const p = name => path.join(dir, name);
  for (const [name, content] of [['script.txt', 'A says: Hello, world!'], ['scene.mp4', 'video'], ['scene.png', 'png'], ['character.png', 'png'], ['voice.wav', 'wav'], ['custom-spec.txt', 'custom spec']]) fs.writeFileSync(p(name), content);
  const brief = {schema_version:'aigc-storyboard-brief/v1', project:{name:'Fixture',episode:'E01'}, target:{model}, script:{path:p('script.txt'),expected_dialogues:['Hello, world!']}, assets:[{asset_id:'scene_video',slot_type:'video',engine_file:p('scene.mp4'),inspect_image:p('scene.png'),label:'scene'}, {asset_id:'character_image',slot_type:'image',engine_file:p('character.png'),label:'character'}, {asset_id:'voice_audio',slot_type:'audio',engine_file:p('voice.wav'),label:'voice'}]};
  if (optional_constraints) brief.optional_constraints = optional_constraints;
  if (custom) brief.target.spec_files = [p('custom-spec.txt')];
  const briefPath = p('brief.json');
  fs.writeFileSync(briefPath, JSON.stringify(brief, null, 2));
  function run(...args) {
    const result = spawnSync(process.execPath, [cli, ...args], {cwd:repo, encoding:'utf8', windowsHide:true});
    return {...result, json: (() => { try { return JSON.parse(result.stdout || result.stderr); } catch { return null; } })()};
  }
  return {dir, p, brief, briefPath, run};
}
function validPrompt({refs = true, dialogue = true, music = 'music'} = {}) {
  const lines = refs ? ['subject_definitions:', '<Video 1> and <Picture 1>', 'summary:', 'retention_analysis:', 'detailed_description:', 'overall_soundscape:', `non_diegetic_music: ${music}`] : ['integrated_multimodal_description:', 'overall_soundscape:', `non_diegetic_music: ${music}`];
  if (dialogue) lines.push('<d>[Chinese] Hello, world!</d>');
  return lines.join('\n');
}
function planFor(fixture, changes = {}) {
  const base = {schema_version:'aigc-storyboard-plan/v1',brief_path:fixture.briefPath,target_model:fixture.brief.target.model,episode:'E01',units:[{unit_id:'E01_U01',scene:'1-1',title:'Beat',duration_sec:5,ref_asset_ids:['scene_video','character_image'],prompt_en:validPrompt(),prompt_zh:'你好，世界！',dialogue_lines:[{speaker:'A',text:'Hello, world!'}]}]};
  return structuredClone({...base,...changes});
}
function writePlan(fixture, plan) { const file=fixture.p('plan.json'); fs.writeFileSync(file, JSON.stringify(plan, null, 2)); return file; }
function directorSheetFor(fixture, changes = {}) {
  const base = {
    schema_version:'aigc-director-sheet/v1', brief_path:fixture.briefPath, target_model:fixture.brief.target.model, episode:'E01',
    units:[{unit_id:'E01_U01',scene:'1-1',title:'Beat',duration_sec:5,ref_asset_ids:['scene_video','character_image'],dramatic_turn:'The held letter changes hands.',space_boundaries:['Desk at frame left','Doorway remains behind subject'],state_handoff:{in:'Woman seated, letter closed',out:'Man holds opened letter'},style_env_override:'无雨室内沿用原画风头',shots:[{shot_no:1,start_sec:0,end_sec:5,framing_and_camera:'Locked medium shot',action_and_causality:'She opens the letter and looks up.',dialogue:[{speaker:'A',text:'Hello, world!',bridge:'none'}],sound_sources:'Paper rustle and room tone'}]}]
  };
  return structuredClone({...base,...changes});
}
function writeSheet(fixture, sheet) { const file=fixture.p('director_sheet.json'); fs.writeFileSync(file, JSON.stringify(sheet, null, 2)); return file; }

test('init 生成可直接通过 check-brief 的合法骨架', t => {
  const f = makeFixture(t); const out=f.p('init.json');
  const init=f.run('init','--out',out,'--json'); assert.equal(init.status,0,init.stderr); assert.equal(init.json.ok,true);
  const checked=f.run('check-brief',out,'--json'); assert.equal(checked.status,0,checked.stderr); assert.equal(checked.json.ok,true);
});

test('Brief 严格拒绝额外字段、video 缺 inspect_image、隔离区和旧提示词资产', t => {
  const f=makeFixture(t); let bad=structuredClone(f.brief); bad.extra='private'; fs.writeFileSync(f.briefPath,JSON.stringify(bad)); let result=f.run('check-brief',f.briefPath,'--json'); assert.notEqual(result.status,0); assert.match(result.stderr,/未声明/);
  bad=structuredClone(f.brief); delete bad.extra; delete bad.assets[0].inspect_image; fs.writeFileSync(f.briefPath,JSON.stringify(bad)); result=f.run('check-brief',f.briefPath); assert.notEqual(result.status,0); assert.match(result.stderr,/inspect_image/);
  bad=structuredClone(f.brief); bad.script.path=path.join(f.dir,'research','script.txt'); fs.writeFileSync(f.briefPath,JSON.stringify(bad)); result=f.run('check-brief',f.briefPath); assert.notEqual(result.status,0); assert.match(result.stderr,/research/);
  bad=structuredClone(f.brief); bad.script.path=f.p('script.txt'); bad.assets[0].engine_file=f.p('old_prompts.json'); fs.writeFileSync(f.briefPath,JSON.stringify(bad)); result=f.run('check-brief',f.briefPath); assert.notEqual(result.status,0); assert.match(result.stderr,/旧提示词/);
});

test('render-dispatch 只输出固定模板，--json 和 --out 均可用', t => {
  const f=makeFixture(t); const out=f.p('dispatch.txt'); const result=f.run('render-dispatch',f.briefPath,'--plan-out',f.p('plan.json'),'--out',out,'--json'); assert.equal(result.status,0,result.stderr); assert.equal(result.json.ok,true); const prompt=fs.readFileSync(out,'utf8'); assert.match(prompt,/MiniMax H3/); assert.doesNotMatch(prompt,/no subtitles|345 frames|旧提示词/i); assert.match(prompt,/storyboard-plan\.schema\.json/); assert.doesNotMatch(prompt,/{{[A-Z_]+}}/);
});

test('合法 H3 6 段式（含重复引用标签）verify-plan 通过并解析槽位血缘', t => {
  const f=makeFixture(t); const planObj=planFor(f); planObj.units[0].prompt_en=validPrompt().replace('retention_analysis:','retention_analysis:\n<Video 1> fully_preserved; <Picture 1> fully_preserved'); const plan=writePlan(f,planObj); const resolved=f.p('resolved.json'); const result=f.run('verify-plan',f.briefPath,plan,'--resolve-out',resolved,'--json'); assert.equal(result.status,0,result.stderr); const output=JSON.parse(fs.readFileSync(resolved,'utf8')); assert.deepEqual(output.units[0].resolved_refs.map(ref=>[ref.asset_id,ref.engine_file,ref.slot_tag]),[['scene_video',f.p('scene.mp4'),'<Video 1>'],['character_image',f.p('character.png'),'<Picture 1>']]);
});

test('未填写的音乐、总时长和最小切镜约束不强行报错', t => {
  const f=makeFixture(t); const plan=planFor(f); plan.units[0].prompt_en=validPrompt({music:'diegetic room tone'}); assert.equal(f.run('verify-plan',f.briefPath,writePlan(f,plan)).status,0);
});

test('verify-plan 精准拦截时长、未知资产、排序、槽位越界、跨条 scenetrans、引擎参数、对白和中文缺失', t => {
  const f=makeFixture(t);
  const cases=[
    [p=>{p.units[0].duration_sec=16},/超过/],
    [p=>{p.units[0].ref_asset_ids=['missing']},/未知 asset_id/],
    [p=>{p.units[0].ref_asset_ids=['character_image','scene_video']; p.units[0].prompt_en=validPrompt()},/排序/],
    [p=>{p.units[0].prompt_en=validPrompt().replace('<Picture 1>','<Picture 2>')},/<Picture N>/],
    [p=>{p.units[0].prompt_en=validPrompt().replace('<d>[Chinese]','<d>[Chinese] <scenetrans>')},/scenetrans/],
    [p=>{p.units[0].prompt_en=validPrompt().replace('</d>','<scenetrans></d>')},/scenetrans/],
    [p=>{p.units[0].prompt_en=validPrompt()+' 345 frames no subtitles'},/禁止/],
    [p=>{p.units[0].dialogue_lines=[{speaker:'A',text:'Missing line'}]},/脱节/],
    [p=>{p.units[0].prompt_zh=''},/中文逐句/]
  ];
  for (const [mutate, expected] of cases) { const plan=planFor(f); mutate(plan); const result=f.run('verify-plan',f.briefPath,writePlan(f,plan)); assert.notEqual(result.status,0,expected); assert.match(result.stderr,expected); }
  const missing=planFor(f); missing.units[0].prompt_en=validPrompt({dialogue:false}); missing.units[0].dialogue_lines=[]; const result=f.run('verify-plan',f.briefPath,writePlan(f,missing)); assert.notEqual(result.status,0); assert.match(result.stderr,/剧本对白/);
});

test('显式约束只在声明后生效', t => {
  const f=makeFixture(t,{optional_constraints:{music_policy:'none',target_total_sec:{min:6,max:6},min_shot_sec:1}}); const plan=planFor(f); plan.units[0].duration_sec=6; plan.units[0].prompt_en=validPrompt({music:'N/A'})+'\n[Shot 1] At 00:00.000, wide.\n[Shot 2] At 00:01.000, close.'; assert.equal(f.run('verify-plan',f.briefPath,writePlan(f,plan)).status,0);
});

test('自定义非 H3 模型可用 spec_files 完整走通', t => {
  const f=makeFixture(t,{model:'seedance',custom:true}); const check=f.run('check-brief',f.briefPath,'--check-files','--json'); assert.equal(check.status,0,check.stderr); const render=f.run('render-dispatch',f.briefPath,'--plan-out',f.p('plan.json'),'--check-files','--json'); assert.equal(render.status,0,render.stderr); const plan=planFor(f); plan.target_model='seedance'; plan.units[0].duration_sec=16; plan.units[0].prompt_en='Seedance prompt\n<d>Hello, world!</d>'; plan.units[0].prompt_zh='中文对照'; plan.units[0].ref_asset_ids=[]; fs.writeFileSync(f.briefPath,JSON.stringify(f.brief)); const result=f.run('verify-plan',f.briefPath,writePlan(f,plan),'--json'); assert.equal(result.status,0,result.stderr);
});

test('可选 directing_guide 可插拔生效，且拒绝隔离区或不存在路径', t => {
  const f=makeFixture(t);
  const plain=f.run('render-dispatch',f.briefPath,'--plan-out',f.p('plan.json'),'--json');
  assert.equal(plain.status,0,plain.stderr);
  assert.doesNotMatch(plain.json.prompt,/Read the directing guide at/);

  const withGuide=structuredClone(f.brief);
  withGuide.directing_guide='contracts/storyboard/directing-guides/cinematic-drama-director.md';
  fs.writeFileSync(f.briefPath,JSON.stringify(withGuide));
  const ok=f.run('render-dispatch',f.briefPath,'--plan-out',f.p('plan.json'),'--check-files','--json');
  assert.equal(ok.status,0,ok.stderr);
  assert.match(ok.json.prompt,/Read the directing guide at .*cinematic-drama-director\.md\./);

  const badArchive=structuredClone(f.brief);
  badArchive.directing_guide='research/_quarantine_archive/00-EXECUTIVE-SUMMARY.md';
  fs.writeFileSync(f.briefPath,JSON.stringify(badArchive));
  const rej1=f.run('check-brief',f.briefPath);
  assert.notEqual(rej1.status,0);
  assert.match(rej1.stderr,/directing_guide/);

  const missing=structuredClone(f.brief);
  missing.directing_guide='contracts/storyboard/directing-guides/not-exists.md';
  fs.writeFileSync(f.briefPath,JSON.stringify(missing));
  const rej2=f.run('check-brief',f.briefPath,'--check-files');
  assert.notEqual(rej2.status,0);
  assert.match(rej2.stderr,/不存在/);
});

test('导演晶种与两步派发、决策单校验、净室编译和 sheet 对齐全链路可用', t => {
  const f=makeFixture(t);
  const seed=fs.readFileSync(path.join(repo,'contracts/storyboard/directing-guides/director-seed.md'),'utf8');
  assert.match(seed,/戏眼与四拍推进/); assert.match(seed,/先定决策，再译协议/); assert.match(seed,/单条内多切镜/);
  const directorPrompt=f.run('render-director',f.briefPath,'--sheet-out',f.p('director_sheet.json'),'--out',f.p('director.txt'),'--json');
  assert.equal(directorPrompt.status,0,directorPrompt.stderr); assert.match(fs.readFileSync(f.p('director.txt'),'utf8'),/冷硬结构化决策单/);
  const sheet=directorSheetFor(f); const sheetPath=writeSheet(f,sheet);
  const verified=f.run('verify-director',f.briefPath,sheetPath,'--json'); assert.equal(verified.status,0,verified.stderr); assert.equal(verified.json.unit_count,1);
  const compiled=f.run('render-compile',f.briefPath,sheetPath,'--plan-out',f.p('plan.json'),'--out',f.p('compile.txt'),'--json');
  assert.equal(compiled.status,0,compiled.stderr); assert.match(fs.readFileSync(f.p('compile.txt'),'utf8'),/净室编译器/);
  const plan=planFor(f); const planPath=writePlan(f,plan); const resolved=f.p('resolved.json');
  const checked=f.run('verify-plan',f.briefPath,planPath,'--sheet',sheetPath,'--resolve-out',resolved,'--json');
  assert.equal(checked.status,0,checked.stderr); assert.equal(JSON.parse(fs.readFileSync(resolved,'utf8')).units[0].unit_id,'E01_U01');
  const badSheet=structuredClone(sheet); badSheet.units[0].shots[0].dialogue[0].bridge='in';
  const bad=f.run('verify-director',f.briefPath,writeSheet(f,badSheet)); assert.notEqual(bad.status,0); assert.match(bad.stderr,/首个对白 bridge/);
  const extra=structuredClone(sheet); extra.units[0].shots[0].unexpected='x';
  const nested=f.run('verify-director',f.briefPath,writeSheet(f,extra)); assert.notEqual(nested.status,0); assert.match(nested.stderr,/未声明/);
});

test('H3 新增五项硬校验生效，长镜头、单条七切与自然对白节奏通过', t => {
  const f=makeFixture(t);
  const cases=[
    [p=>{p.units[0].prompt_en=validPrompt().replace('detailed_description:','detailed_description:\n(S3) speaker enters');},/Sx/],
    [p=>{p.units[0].prompt_en=validPrompt().replace('<d>[Chinese] Hello, world!</d>','<d>[Chinese] Hello, world!<scenetrans></d>\n<d>[Chinese] Next.</d>');},/内部 <scenetrans>/],
    [p=>{p.units[0].prompt_en=validPrompt().replace('overall_soundscape:','overall_soundscape: tiles shine under the light');},/overall_soundscape/],
    [p=>{p.units[0].prompt_en=validPrompt().replace('detailed_description:','detailed_description: plain dry and clear air; heavy rain fills the room');},/暴雨\/水下/],
    [p=>{p.units[0].prompt_en=validPrompt()+'\n[Shot 2] At 00:06.000, the camera cuts to a detail.';},/时间戳/],
    [p=>{p.units[0].prompt_en=validPrompt()+'\n[Shot 2] At 00:02.000, the camera cuts to a detail.\n[Shot 3] At 00:01.000, the camera cuts back.';},/时间戳/]
  ];
  for (const [mutate, expected] of cases) { const plan=planFor(f); mutate(plan); const result=f.run('verify-plan',f.briefPath,writePlan(f,plan)); assert.notEqual(result.status,0,expected); assert.match(result.stderr,expected); }
  const cuts=Array.from({length:7},(_,i)=>i===0?'[Shot 1] A continuous long take establishes the room and lets a natural, unhurried dialogue breathe.':`[Shot ${i+1}] At 00:00.${String(i*500).padStart(3,'0')}, the camera cuts to a new information-bearing angle.`).join(' ');
  const positive=planFor(f); positive.units[0].duration_sec=10; positive.units[0].prompt_en=validPrompt().replace('detailed_description:',`detailed_description:\n${cuts}`);
  const pass=f.run('verify-plan',f.briefPath,writePlan(f,positive)); assert.equal(pass.status,0,pass.stderr);
});



