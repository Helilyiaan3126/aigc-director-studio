#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const repo = path.resolve(import.meta.dirname, '..');
const contracts = path.join(repo, 'contracts', 'storyboard');
const briefSchema = path.join(contracts, 'storyboard-brief.schema.json');
const planSchema = path.join(contracts, 'storyboard-plan.schema.json');
const directorSheetSchema = path.join(contracts, 'director-sheet.schema.json');
const profilesFile = path.join(contracts, 'model-profiles.json');
const templateFile = path.join(contracts, 'dispatch-prompt.template.txt');
const directorTemplateFile = path.join(contracts, 'dispatch-director.template.txt');
const compileTemplateFile = path.join(contracts, 'dispatch-compile.template.txt');

class CliError extends Error {
  constructor(message, details = []) { super(message); this.name = 'CliError'; this.details = Array.isArray(details) ? details : [String(details)]; }
}

function readText(file) {
  try { return fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''); }
  catch (error) { throw new CliError(`无法读取文件 ${file}: ${error.message}`); }
}
function readJson(file) {
  try { return JSON.parse(readText(file)); }
  catch (error) { if (error instanceof CliError) throw error; throw new CliError(`JSON 无法解析 ${file}: ${error.message}`); }
}
function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', 'utf8');
}
function absolute(file, base = repo) { return path.resolve(base, file); }
function isObject(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function typeMatches(value, type) {
  if (type === 'object') return isObject(value);
  if (type === 'array') return Array.isArray(value);
  if (type === 'string') return typeof value === 'string';
  if (type === 'boolean') return typeof value === 'boolean';
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value);
  if (type === 'integer') return Number.isInteger(value);
  if (type === 'null') return value === null;
  return true;
}
function schemaTypeName(schema) { return schema.type || 'value'; }
function resolveSchemaRef(root, ref) {
  if (!ref || !ref.startsWith('#/')) return null;
  return ref.slice(2).split('/').reduce((current, key) => current?.[key.replaceAll('~1', '/').replaceAll('~0', '~')], root);
}
function validateSchema(value, schema, at = '$', errors = [], rootSchema = schema) {
  if (schema.$ref) {
    const target = resolveSchemaRef(rootSchema, schema.$ref);
    if (!target) errors.push(`${at} 引用无法解析：${schema.$ref}`);
    else validateSchema(value, target, at, errors, rootSchema);
    return errors;
  }
  if (Object.hasOwn(schema, 'const') && value !== schema.const) errors.push(`${at} 必须等于 ${JSON.stringify(schema.const)}`);
  if (schema.enum && !schema.enum.includes(value)) errors.push(`${at} 必须是 ${schema.enum.join('、')} 之一`);
  if (schema.type && !typeMatches(value, schema.type)) return errors.push(`${at} 类型必须是 ${schemaTypeName(schema)}`), errors;
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) errors.push(`${at} 不能为空`);
    if (schema.pattern && !(new RegExp(schema.pattern).test(value))) errors.push(`${at} 格式不符合要求`);
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${at} 必须不小于 ${schema.minimum}`);
    if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) errors.push(`${at} 必须大于 ${schema.exclusiveMinimum}`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) errors.push(`${at} 至少需要 ${schema.minItems} 项`);
    if (schema.uniqueItems) {
      const seen = new Set();
      for (const item of value) { const key = JSON.stringify(item); if (seen.has(key)) errors.push(`${at} 不允许重复项`); seen.add(key); }
    }
    if (schema.items) value.forEach((item, index) => validateSchema(item, schema.items, `${at}[${index}]`, errors, rootSchema));
  }
  if (isObject(value)) {
    const properties = schema.properties || {};
    if (schema.required) for (const key of schema.required) if (!Object.hasOwn(value, key)) errors.push(`${at}.${key} 为必填字段`);
    if (schema.additionalProperties === false) for (const key of Object.keys(value)) if (!Object.hasOwn(properties, key)) errors.push(`${at}.${key} 未声明，禁止添加私货字段`);
    for (const [key, child] of Object.entries(properties)) if (Object.hasOwn(value, key)) validateSchema(value[key], child, `${at}.${key}`, errors, rootSchema);
  }
  if (schema.anyOf && !schema.anyOf.some(child => validateSchema(value, child, at, [], rootSchema).length === 0)) errors.push(`${at} 不符合任何允许的结构`);
  if (schema.oneOf && schema.oneOf.filter(child => validateSchema(value, child, at, [], rootSchema).length === 0).length !== 1) errors.push(`${at} 不符合唯一允许的结构`);
  return errors;
}
function assertSchema(value, schemaFile, label) {
  const errors = validateSchema(value, readJson(schemaFile));
  if (errors.length) throw new CliError(`${label} Schema 校验失败`, errors);
}
function parseArgs(argv) {
  const positional = [];
  const options = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) { positional.push(arg); continue; }
    const key = arg.slice(2).replaceAll('-', '_');
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) { options[key] = next; i++; }
    else options[key] = true;
  }
  return {positional, options};
}
function requireOption(options, name) {
  if (!options[name] || options[name] === true) throw new CliError(`缺少 --${name.replaceAll('_', '-')}`);
  return String(options[name]);
}
function pathSegments(value) { return String(value).replaceAll('\\', '/').toLowerCase().split('/').filter(Boolean); }
function isForbiddenPath(value) {
  const normalized = String(value).replaceAll('\\', '/').toLowerCase();
  return normalized.includes('_quarantine_archive') || /(^|\/)research(\/|$)/.test(normalized);
}
function isLegacyPromptAsset(value) {
  const name = path.basename(String(value)).toLowerCase();
  return /prompt.*\.txt$/i.test(name) || /_prompts?\.json$/i.test(name);
}
function profileFor(model) { return readJson(profilesFile)[model]; }
function effectiveSpecFiles(brief, briefFile) {
  const profile = profileFor(brief.target.model);
  const explicit = Object.hasOwn(brief.target, 'spec_files');
  const files = explicit ? brief.target.spec_files : profile?.spec_files;
  if (!Array.isArray(files) || files.length === 0) throw new CliError(`模型 ${brief.target.model} 未声明 spec_files，无法确定官方规范白名单`);
  return files.map(value => {
    if (path.isAbsolute(value)) return path.normalize(value);
    const fromBrief = absolute(value, explicit ? path.dirname(briefFile) : repo);
    if (!explicit || fs.existsSync(fromBrief)) return fromBrief;
    return absolute(value, repo);
  });
}
function resolveOptionalFile(value, briefFile) {
  if (!value) return null;
  if (path.isAbsolute(value)) return path.normalize(value);
  const fromBrief = absolute(value, path.dirname(briefFile));
  if (fs.existsSync(fromBrief)) return fromBrief;
  return absolute(value, repo);
}
function checkPathHygiene(brief) {
  const errors = [];
  if (isForbiddenPath(brief.script.path)) errors.push('script.path 禁止指向 research/ 或 _quarantine_archive/');
  if (brief.directing_guide && isForbiddenPath(brief.directing_guide)) errors.push('directing_guide 禁止指向 research/ 或 _quarantine_archive/');
  for (const [index, asset] of brief.assets.entries()) {
    for (const field of ['engine_file', 'inspect_image']) {
      if (asset[field] === undefined) continue;
      if (isForbiddenPath(asset[field])) errors.push(`assets[${index}].${field} 禁止指向 research/ 或 _quarantine_archive/`);
      if (isLegacyPromptAsset(asset[field])) errors.push(`assets[${index}].${field} 禁止塞入旧提示词文件`);
      if (field === 'engine_file' && !path.isAbsolute(asset[field])) errors.push(`assets[${index}].engine_file 必须是绝对路径`);
    }
  }
  return errors;
}
function normalizeBrief(brief) {
  const normalized = structuredClone(brief);
  for (const asset of normalized.assets) if (asset.slot_type === 'image' && !asset.inspect_image) asset.inspect_image = asset.engine_file;
  return normalized;
}
function checkBrief(briefFile, checkFiles = false) {
  const file = absolute(briefFile, process.cwd());
  const brief = readJson(file);
  assertSchema(brief, briefSchema, 'Brief');
  const errors = checkPathHygiene(brief);
  const ids = new Set();
  for (const [index, asset] of brief.assets.entries()) {
    if (ids.has(asset.asset_id)) errors.push(`assets[${index}].asset_id 重复：${asset.asset_id}`);
    ids.add(asset.asset_id);
    if (asset.slot_type === 'video' && !asset.inspect_image) errors.push(`assets[${index}] 为 video 时必须提供 inspect_image`);
  }
  const normalized = normalizeBrief(brief);
  const directingGuide = resolveOptionalFile(brief.directing_guide, file);
  let specFiles = [];
  try { specFiles = effectiveSpecFiles(brief, file); } catch (error) { errors.push(error.message); }
  if (checkFiles) {
    const checkExisting = (value, label) => { const resolved = absolute(value, path.dirname(file)); if (!fs.existsSync(resolved)) errors.push(`${label} 不存在：${resolved}`); };
    checkExisting(brief.script.path, 'script.path');
    if (directingGuide && !fs.existsSync(directingGuide)) errors.push(`directing_guide 不存在：${directingGuide}`);
    for (const [index, asset] of normalized.assets.entries()) {
      checkExisting(asset.engine_file, `assets[${index}].engine_file`);
      if (asset.inspect_image) {
        checkExisting(asset.inspect_image, `assets[${index}].inspect_image`);
        if (!/\.(png|jpe?g|webp)$/i.test(asset.inspect_image)) errors.push(`assets[${index}].inspect_image 必须是 .png/.jpg/.jpeg/.webp`);
      }
    }
    for (const spec of specFiles) if (!fs.existsSync(spec)) errors.push(`spec_files 不存在：${spec}`);
  }
  if (errors.length) throw new CliError('Brief 校验失败', errors);
  return {file, brief: normalized, specFiles, directingGuide, profile: profileFor(brief.target.model)};
}
function promptTags(prompt, tagName) { return [...new Set([...prompt.matchAll(new RegExp(`<${tagName}\\s+(\\d+)>`, 'g'))].map(match => Number(match[1])))].sort((a, b) => a - b); }
function assertSequential(numbers, count, label, errors) {
  const expected = Array.from({length: count}, (_, index) => index + 1);
  if (JSON.stringify(numbers) !== JSON.stringify(expected)) errors.push(`${label} 必须严格为 ${expected.join(',')}，实际为 ${numbers.join(',') || '空'}`);
}
function dBodies(prompt) { return [...prompt.matchAll(/<d\b[^>]*>([\s\S]*?)<\/d>/gi)].map(match => match[1]); }
function normalizedDialogue(value) { return String(value).replace(/\[[^\]]+\]|<[^>]+>/g, '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, ''); }
function hasDialogue(haystack, needle) { const a = normalizedDialogue(haystack); const b = normalizedDialogue(needle); return Boolean(b) && a.includes(b); }
function checkH3Unit(unit, refs, errors, checks = {}, styleEnvOverride = '') {
  const prompt = unit.prompt_en;
  const withRefs = refs.length > 0;
  const sections = withRefs
    ? ['subject_definitions:', 'summary:', 'retention_analysis:', 'detailed_description:', 'overall_soundscape:', 'non_diegetic_music:']
    : ['integrated_multimodal_description:', 'overall_soundscape:', 'non_diegetic_music:'];
  if (checks.h3_sections !== false) {
    for (const section of sections) if (!prompt.includes(section)) errors.push(`${unit.unit_id} 缺少 H3 段落 ${section}`);
    checkSpeakerSequence(prompt, unit.unit_id, errors);
    checkInternalSceneTrans(prompt, unit.unit_id, errors);
    checkSoundscape(prompt, unit.unit_id, errors);
    checkEnvironmentConflict(prompt, styleEnvOverride, unit.unit_id, errors);
    checkPromptTimestamps(prompt, unit.duration_sec, unit.unit_id, errors);
  }
  if (checks.h3_slot_tags !== false) {
    const counts = {video: refs.filter(ref => ref.slot_type === 'video').length, image: refs.filter(ref => ref.slot_type === 'image').length, audio: refs.filter(ref => ref.slot_type === 'audio').length};
    assertSequential(promptTags(prompt, 'Video'), counts.video, `${unit.unit_id} <Video N>`, errors);
    assertSequential(promptTags(prompt, 'Picture'), counts.image, `${unit.unit_id} <Picture N>`, errors);
    assertSequential(promptTags(prompt, 'Audio'), counts.audio, `${unit.unit_id} <Audio N>`, errors);
  }
  const ds = dBodies(prompt);
  if (checks.forbid_cross_unit_scenetrans !== false && ds.length) {
    const first = ds[0].trimStart().replace(/^\[[^\]]+\]\s*/, '').toLowerCase();
    const last = ds.at(-1).trimEnd().toLowerCase();
    if (first.startsWith('<scenetrans>')) errors.push(`${unit.unit_id} 首个 <d> 禁止以 <scenetrans> 开头`);
    if (last.endsWith('<scenetrans>') || last.endsWith('</scenetrans>')) errors.push(`${unit.unit_id} 最后一个 <d> 禁止以 <scenetrans> 结尾`);
  }
  if (checks.forbid_engine_params !== false) {
    const match = prompt.match(/\b\d+\s*frames\b|\b\d+\s*fps\b|\bPlay all\b/i);
    if (match) errors.push(`${unit.unit_id} 含禁止引擎参数：${match[0]}`);
  }
  if (checks.forbid_cfg1_negatives !== false) {
    const match = prompt.match(/\bno\s+(?:subtitles|captions|slow motion|overlays|watermark|text overlay|further cuts)\b|\bwithout\s+(?:subtitles|captions|slow motion|overlays|watermark)\b/i);
    if (match) errors.push(`${unit.unit_id} 含画面负向禁令：${match[0]}`);
  }
}
function sectionBody(prompt, name, nextNames = []) {
  const next = nextNames.length ? `(?=\\n(?:${nextNames.join('|')})\\s*)` : '$';
  return prompt.match(new RegExp(`${name}\\s*([\\s\\S]*?)${next}`, 'i'))?.[1] || '';
}
function checkSpeakerSequence(prompt, label, errors) {
  const body = sectionBody(prompt, '(?:detailed_description|integrated_multimodal_description):', ['overall_soundscape:', 'non_diegetic_music:']);
  const numbers = [...body.matchAll(/(?:\(|,)\s*S(\d+)/g)].map(match => Number(match[1]));
  const unique = [...new Set(numbers)];
  if (unique.length && JSON.stringify(unique) !== JSON.stringify(Array.from({length: Math.max(...unique)}, (_, i) => i + 1))) {
    errors.push(`${label} (Sx) 必须按首次出现从 (S1) 连续编号，实际为 ${unique.map(n => `(S${n})`).join('、')}`);
  }
}
function checkInternalSceneTrans(prompt, label, errors) {
  const ds = dBodies(prompt);
  for (let index = 0; index < ds.length - 1; index++) {
    const outTail = ds[index].trim().match(/(?:<scenetrans>\s*(?:<\/scenetrans>)?\s*)+$/i)?.[0] || '';
    const out = (outTail.match(/<scenetrans>/gi) || []).length;
    const incomingText = ds[index + 1].trim().replace(/^\[[^\]]+\]\s*/, '');
    const incomingHead = incomingText.match(/^(?:<scenetrans>\s*(?:<\/scenetrans>)?\s*)+/i)?.[0] || '';
    const incoming = (incomingHead.match(/<scenetrans>/gi) || []).length;
    if (out !== incoming) errors.push(`${label} 内部 <scenetrans> 未成对：第 ${index + 1} 与第 ${index + 2} 个 <d>`);
  }
}
function checkSoundscape(prompt, label, errors) {
  const body = sectionBody(prompt, 'overall_soundscape:', ['non_diegetic_music:']);
  const match = body.match(/\b(tiles?\s+shine|glow(?:s|ing)?\s+under|reflected\s+in\s+the\s+water|bright\s+blue\s+sky|camera\s+(?:cuts|pans|tilts|tracks))\b/i);
  if (match) errors.push(`${label} overall_soundscape 含纯视觉描写：${match[0]}`);
}
function checkEnvironmentConflict(prompt, styleEnvOverride, label, errors) {
  const wet = /\b(heavy rain|downpour|pouring rain|rainstorm|underwater|submerged)\b|暴雨|雨夜|水下|淹没/i.test(`${prompt} ${styleEnvOverride}`);
  if (!wet) return;
  const body = sectionBody(prompt, 'detailed_description:', ['overall_soundscape:', 'non_diegetic_music:']);
  const opening = body.trim().slice(0, 500);
  const match = opening.match(/\bplain\s+dry\b|\bdry\s+diffusely\s+reflecting\b|\bclear\s+air\b/i);
  if (match) errors.push(`${label} 暴雨/水下语境残留冲突画风词：${match[0]}`);
}
function parsePromptTimestamps(prompt) {
  return [...prompt.matchAll(/\[Shot\s+\d+\]\s+At\s+(\d+):(\d{2})(?:\.(\d{1,3}))?,/g)].map(match => Number(match[1]) * 60 + Number(match[2]) + Number((match[3] || '').padEnd(3, '0')) / 1000);
}
function checkPromptTimestamps(prompt, duration, label, errors) {
  const times = parsePromptTimestamps(prompt);
  for (let i = 1; i < times.length; i++) if (!(times[i] > times[i - 1])) errors.push(`${label} 时间戳必须严格递增：${times[i - 1]} -> ${times[i]}`);
  for (const time of times) if (time > duration + 1e-9) errors.push(`${label} 时间戳 ${time}s 超过 unit.duration_sec=${duration}s`);
}
function checkMinShot(prompt, minShot, label, errors) {
  const times = [...prompt.matchAll(/\[Shot\s+\d+\]\s+At\s+(\d+):(\d{2})(?:\.(\d{1,3}))?,/g)].map(match => Number(match[1]) * 60 + Number(match[2]) + Number((match[3] || '').padEnd(3, '0')) / 1000);
  for (let i = 1; i < times.length; i++) if (times[i] - times[i - 1] < minShot) errors.push(`${label} 第 ${i} 个切镜间隔 ${times[i] - times[i - 1]}s 小于 min_shot_sec=${minShot}`);
}
function samePath(a, b) { return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b; }
function checkBriefIdentity(value, checked, errors, label = 'Brief') {
  if (!path.isAbsolute(value.brief_path)) errors.push(`${label} brief_path 必须是绝对路径`);
  else if (!samePath(absolute(value.brief_path, process.cwd()), checked.file)) errors.push(`${label} brief_path 不一致，应为 ${checked.file}`);
  if (value.target_model !== checked.brief.target.model) errors.push(`${label} target_model 不一致，应为 ${checked.brief.target.model}`);
  if (value.episode !== checked.brief.project.episode) errors.push(`${label} episode 不一致，应为 ${checked.brief.project.episode}`);
}
function checkRefIds(unit, assets, slotOrder, errors) {
  const refs = [];
  const slots = [];
  for (const id of unit.ref_asset_ids) {
    const asset = assets.get(id);
    if (!asset) errors.push(`${unit.unit_id} 引用未知 asset_id：${id}`);
    else { refs.push(asset); slots.push(asset.slot_type); }
  }
  const orderIndex = new Map(slotOrder.map((slot, index) => [slot, index]));
  if (slots.some((slot, index) => index && orderIndex.get(slot) < orderIndex.get(slots[index - 1]))) errors.push(`${unit.unit_id} ref_asset_ids 必须按 ${slotOrder.join(' -> ')} 排序`);
  return refs;
}
function checkUnitAlignment(planUnits, sheetUnits, errors) {
  if (planUnits.length !== sheetUnits.length) errors.push(`Plan 与导演决策单 unit 数量不一致：${planUnits.length} != ${sheetUnits.length}`);
  const count = Math.max(planUnits.length, sheetUnits.length);
  for (let index = 0; index < count; index++) {
    const planUnit = planUnits[index];
    const sheetUnit = sheetUnits[index];
    if (!planUnit || !sheetUnit) continue;
    if (planUnit.unit_id !== sheetUnit.unit_id) errors.push(`第 ${index + 1} 个 unit_id 未对齐：${planUnit.unit_id} != ${sheetUnit.unit_id}`);
    if (planUnit.duration_sec !== sheetUnit.duration_sec) errors.push(`${planUnit.unit_id} duration_sec 未对齐`);
    if (JSON.stringify(planUnit.ref_asset_ids) !== JSON.stringify(sheetUnit.ref_asset_ids)) errors.push(`${planUnit.unit_id} ref_asset_ids 未对齐`);
  }
}
function verifyPlan(briefFile, planFile, resolveOut, sheetFile = null) {
  const checked = checkBrief(briefFile, false);
  const planPath = absolute(planFile, process.cwd());
  const plan = readJson(planPath);
  assertSchema(plan, planSchema, 'Plan');
  const errors = [];
  checkBriefIdentity(plan, checked, errors, 'Plan');
  let sheet = null;
  if (sheetFile) {
    const sheetPath = absolute(sheetFile, process.cwd());
    sheet = readJson(sheetPath);
    try { assertSchema(sheet, directorSheetSchema, 'Director sheet'); } catch (error) { errors.push(error.message, ...(error.details || [])); }
    if (sheet && validateSchema(sheet, readJson(directorSheetSchema)).length === 0) {
      checkBriefIdentity(sheet, checked, errors, 'Director sheet');
      if (sheet.units) checkUnitAlignment(plan.units, sheet.units, errors);
    }
  }
  const unitIds = new Set();
  const assets = new Map(checked.brief.assets.map(asset => [asset.asset_id, asset]));
  const profile = checked.profile;
  const checks = profile?.checks || {};
  const maxUnitSec = profile?.max_unit_sec;
  const slotOrder = profile?.slot_order || ['video', 'image', 'audio'];
  const optional = checked.brief.optional_constraints || {};
  for (const unit of plan.units) {
    if (unitIds.has(unit.unit_id)) errors.push(`unit_id 重复：${unit.unit_id}`);
    unitIds.add(unit.unit_id);
    if (maxUnitSec !== undefined && unit.duration_sec > maxUnitSec) errors.push(`${unit.unit_id} 时长 ${unit.duration_sec}s 超过 ${maxUnitSec}s 上限`);
    const refs = checkRefIds(unit, assets, slotOrder, errors);
    const sheetUnit = sheet?.units?.find(item => item.unit_id === unit.unit_id);
    if (checked.brief.target.model === 'minimax-h3') checkH3Unit(unit, refs, errors, checks, sheetUnit?.style_env_override || '');
    if (optional.require_zh_translation !== false && !unit.prompt_zh.trim()) errors.push(`${unit.unit_id} 缺少中文逐句对照 prompt_zh`);
    if (optional.music_policy === 'none' && !/non_diegetic_music:\s*N\/A\b/i.test(unit.prompt_en)) errors.push(`${unit.unit_id} music_policy=none 时 non_diegetic_music 必须为 N/A`);
    if (optional.min_shot_sec !== undefined) checkMinShot(unit.prompt_en, optional.min_shot_sec, unit.unit_id, errors);
    unit._resolvedRefs = refs.map((asset, index) => ({slot_tag: `<${asset.slot_type === 'video' ? 'Video' : asset.slot_type === 'image' ? 'Picture' : 'Audio'} ${refs.slice(0, index + 1).filter(item => item.slot_type === asset.slot_type).length}>`, asset_id: asset.asset_id, slot_type: asset.slot_type, engine_file: asset.engine_file, inspect_image: asset.inspect_image, label: asset.label}));
  }
  const total = plan.units.reduce((sum, unit) => sum + unit.duration_sec, 0);
  if (optional.target_total_sec?.min !== undefined && total < optional.target_total_sec.min) errors.push(`总时长 ${total}s 小于 target_total_sec.min=${optional.target_total_sec.min}`);
  if (optional.target_total_sec?.max !== undefined && total > optional.target_total_sec.max) errors.push(`总时长 ${total}s 大于 target_total_sec.max=${optional.target_total_sec.max}`);
  const expected = checked.brief.script.expected_dialogues || [];
  if (expected.length) {
    const allD = plan.units.flatMap(unit => dBodies(unit.prompt_en)).join('\n');
    const allLines = plan.units.flatMap(unit => unit.dialogue_lines.map(line => line.text)).join('\n');
    for (const dialogue of expected) {
      if (!hasDialogue(allD, dialogue)) errors.push(`剧本对白未出现在 prompt_en 的 <d> 中：${dialogue}`);
      if (!hasDialogue(allLines, dialogue)) errors.push(`剧本对白未出现在 dialogue_lines 中：${dialogue}`);
    }
  }
  for (const unit of plan.units) {
    const allD = dBodies(unit.prompt_en).join('\n');
    for (const line of unit.dialogue_lines) if (!hasDialogue(allD, line.text)) errors.push(`${unit.unit_id} dialogue_lines 与 prompt_en <d> 脱节：${line.text}`);
  }
  if (errors.length) throw new CliError('Plan 校验失败', errors);
  if (resolveOut) {
    const resolved = structuredClone(plan);
    resolved.units = resolved.units.map(unit => { const copy = {...unit}; delete copy._resolvedRefs; copy.resolved_refs = plan.units.find(item => item.unit_id === unit.unit_id)._resolvedRefs; return copy; });
    writeJson(absolute(resolveOut, process.cwd()), resolved);
  }
  return {file: planPath, plan, total_duration_sec: total, sheet_path: sheetFile ? absolute(sheetFile, process.cwd()) : null};
}
function verifyDirector(briefFile, sheetFile) {
  const checked = checkBrief(briefFile, false);
  const sheetPath = absolute(sheetFile, process.cwd());
  const sheet = readJson(sheetPath);
  assertSchema(sheet, directorSheetSchema, 'Director sheet');
  const errors = [];
  checkBriefIdentity(sheet, checked, errors, 'Director sheet');
  const profile = checked.profile;
  const maxUnitSec = profile?.max_unit_sec;
  const slotOrder = profile?.slot_order || ['video', 'image', 'audio'];
  const assets = new Map(checked.brief.assets.map(asset => [asset.asset_id, asset]));
  const unitIds = new Set();
  for (const unit of sheet.units) {
    if (unitIds.has(unit.unit_id)) errors.push(`unit_id 重复：${unit.unit_id}`);
    unitIds.add(unit.unit_id);
    if (maxUnitSec !== undefined && unit.duration_sec > maxUnitSec) errors.push(`${unit.unit_id} 时长 ${unit.duration_sec}s 超过 ${maxUnitSec}s 上限`);
    checkRefIds(unit, assets, slotOrder, errors);
    let previousStart = -Infinity;
    for (let index = 0; index < unit.shots.length; index++) {
      const shot = unit.shots[index];
      if (shot.shot_no !== index + 1) errors.push(`${unit.unit_id} shot_no 必须从 1 连续递增，发现 ${shot.shot_no}`);
      if (!(shot.start_sec >= 0 && shot.start_sec < shot.end_sec && shot.end_sec <= unit.duration_sec + 0.05)) errors.push(`${unit.unit_id} Shot ${shot.shot_no} 时间范围越界或倒置`);
      if (shot.start_sec < previousStart) errors.push(`${unit.unit_id} Shot ${shot.shot_no} 时间单调倒退`);
      previousStart = shot.start_sec;
    }
    const dialogues = unit.shots.flatMap(shot => shot.dialogue);
    if (dialogues.length) {
      const first = dialogues[0].bridge;
      const last = dialogues.at(-1).bridge;
      if (first === 'in' || first === 'both') errors.push(`${unit.unit_id} 首个对白 bridge 不能为 ${first}`);
      if (last === 'out' || last === 'both') errors.push(`${unit.unit_id} 最后对白 bridge 不能为 ${last}`);
    }
  }
  const expected = checked.brief.script.expected_dialogues || [];
  if (expected.length) {
    const actual = sheet.units.flatMap(unit => unit.shots.flatMap(shot => shot.dialogue.map(line => line.text))).join('\n');
    for (const dialogue of expected) if (!hasDialogue(actual, dialogue)) errors.push(`剧本对白未覆盖在导演决策单 shots.dialogue 中：${dialogue}`);
  }
  if (errors.length) throw new CliError('Director sheet 校验失败', errors);
  return {file: sheetPath, sheet, unit_count: sheet.units.length};
}
function renderTemplate(templatePath, values, outputFile) {
  let prompt = readText(templatePath);
  for (const [key, value] of Object.entries(values)) prompt = prompt.replaceAll(`{{${key}}}`, value);
  if (outputFile) {
    const out = absolute(outputFile, process.cwd());
    fs.mkdirSync(path.dirname(out), {recursive:true});
    fs.writeFileSync(out, prompt, 'utf8');
    return {file: out, prompt};
  }
  return {file: null, prompt};
}
function maxUnitText(profile) { return profile?.max_unit_sec !== undefined ? `at most ${profile.max_unit_sec} seconds` : 'follow the brief and official model specification'; }
function maxUnitValue(profile) { return profile?.max_unit_sec !== undefined ? String(profile.max_unit_sec) : 'the brief and official model specification'; }
function renderDirector(briefFile, sheetOut, checkFiles, outputFile) {
  const checked = checkBrief(briefFile, checkFiles);
  return renderTemplate(directorTemplateFile, {
    TARGET_MODEL_NAME: checked.profile?.display_name || checked.brief.target.model,
    DIRECTING_GUIDE_LINE: checked.directingGuide || 'not declared',
    BRIEF_PATH: checked.file,
    SHEET_SCHEMA_PATH: directorSheetSchema,
    SHEET_OUT_PATH: absolute(sheetOut, process.cwd()),
    MAX_UNIT_SEC: maxUnitValue(checked.profile)
  }, outputFile);
}
function renderCompile(briefFile, sheetFile, planOut, checkFiles, outputFile) {
  const checked = checkBrief(briefFile, checkFiles);
  verifyDirector(briefFile, sheetFile);
  return renderTemplate(compileTemplateFile, {
    TARGET_MODEL_NAME: checked.profile?.display_name || checked.brief.target.model,
    SPEC_FILES_LIST: checked.specFiles.join('\n'),
    BRIEF_PATH: checked.file,
    SHEET_PATH: absolute(sheetFile, process.cwd()),
    PLAN_SCHEMA_PATH: planSchema,
    PLAN_OUT_PATH: absolute(planOut, process.cwd()),
    MAX_UNIT_SEC: maxUnitValue(checked.profile)
  }, outputFile);
}
function renderDispatch(briefFile, planOut, checkFiles, outputFile) {
  const checked = checkBrief(briefFile, checkFiles);
  const profile = checked.profile;
  const template = readText(templateFile);
  const displayName = profile?.display_name || checked.brief.target.model;
  const maxUnitSec = profile?.max_unit_sec !== undefined ? `at most ${profile.max_unit_sec} seconds` : 'follow the brief and official model specification';
  const values = {
    TARGET_MODEL_NAME: displayName,
    SPEC_FILES_LIST: checked.specFiles.join('\n'),
    DIRECTING_GUIDE_LINE: checked.directingGuide ? `Read the directing guide at ${checked.directingGuide}.\n` : '',
    BRIEF_PATH: checked.file,
    PLAN_SCHEMA_PATH: planSchema,
    PLAN_OUT_PATH: absolute(planOut, process.cwd()),
    MAX_UNIT_SEC: String(maxUnitSec)
  };
  let prompt = template;
  for (const [key, value] of Object.entries(values)) prompt = prompt.replaceAll(`{{${key}}}`, value);
  if (outputFile) { const out = absolute(outputFile, process.cwd()); fs.mkdirSync(path.dirname(out), {recursive:true}); fs.writeFileSync(out, prompt, 'utf8'); return {file: out, prompt}; }
  return {file: null, prompt};
}
function initBrief(outFile, model = 'minimax-h3') {
  const file = absolute(outFile, process.cwd());
  const defaultGuide = path.relative(process.cwd(), path.join(contracts, 'directing-guides', 'director-seed.md')).replaceAll(path.sep, '/');
  const brief = {schema_version:'aigc-storyboard-brief/v1', project:{name:'Untitled Project',episode:'E01'}, target:{model}, script:{path:'SCRIPT_PATH.txt'}, assets:[], directing_guide:defaultGuide};
  writeJson(file, brief);
  return {file};
}
function outputResult(result, json) { if (json) process.stdout.write(JSON.stringify({ok:true, ...result}) + '\n'); else if (result.prompt !== undefined) process.stdout.write(result.prompt); else process.stdout.write(`完成：${result.file || ''}\n`); }
function outputError(error, json) {
  const payload = {ok:false, error:error.message, details:error.details || []};
  if (json) process.stderr.write(JSON.stringify(payload) + '\n');
  else { process.stderr.write(`错误：${error.message}\n`); for (const detail of payload.details) process.stderr.write(`- ${detail}\n`); }
  process.exitCode = 1;
}
async function main(argv = process.argv.slice(2)) {
  const command = argv.shift();
  const {positional, options} = parseArgs(argv);
  const json = Boolean(options.json);
  try {
    if (command === 'init') outputResult(initBrief(requireOption(options, 'out'), options.model || 'minimax-h3'), json);
    else if (command === 'check-brief') outputResult({...checkBrief(positional[0], Boolean(options.check_files)), brief_path:absolute(positional[0], process.cwd())}, json);
    else if (command === 'render-dispatch') outputResult(renderDispatch(positional[0], requireOption(options, 'plan_out'), Boolean(options.check_files), options.out), json);
    else if (command === 'render-director') outputResult(renderDirector(positional[0], requireOption(options, 'sheet_out'), Boolean(options.check_files), options.out), json);
    else if (command === 'verify-director') outputResult({...verifyDirector(positional[0], positional[1]), brief_path:absolute(positional[0], process.cwd())}, json);
    else if (command === 'render-compile') outputResult(renderCompile(positional[0], positional[1], requireOption(options, 'plan_out'), Boolean(options.check_files), options.out), json);
    else if (command === 'verify-plan') outputResult({...verifyPlan(positional[0], positional[1], options.resolve_out, options.sheet), brief_path:absolute(positional[0], process.cwd())}, json);
    else throw new CliError('用法：init | check-brief | render-dispatch | render-director | verify-director | render-compile | verify-plan');
  } catch (error) { outputError(error instanceof CliError ? error : new CliError(error.message), json); }
}
if (import.meta.url === pathToFileURL(process.argv[1] || '').href) main();
export {checkBrief, verifyPlan, verifyDirector, renderDispatch, renderDirector, renderCompile, initBrief, validateSchema};
