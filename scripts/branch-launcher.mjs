import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { parseArgs, parseEnv } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const win = process.platform === 'win32';
const mainSlug = 'main-checkout';
const portKeys = { web: 'WORKBENCH_WEB_PORT', bridge: 'WORKBENCH_BRIDGE_PORT', engine: 'H3_ENGINE_PORT' };
const dependencies = [
  ['engine', '.venv', 'requirements.txt'],
  ['workbench/bridge', 'node_modules', 'package.json'],
  ['workbench/web', 'node_modules', 'package.json'],
];
const help = [
  'node scripts/studio.mjs branch <命令> [--json]',
  '  list',
  '  create <branch> [--base REF] [--edition pro|friend] [--slot N] [--desktop] [--start] [--fresh-deps]',
  '  start <slug> [--open]',
  '  stop <slug> [--force]',
  '  shortcut <slug>',
  '  remove <slug> [--force] [--delete-branch]',
].join('\n');

function git(cwd, args, optional = false) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  if (r.error) throw r.error;
  if (r.status === 0) return r.stdout.trimEnd();
  if (optional && r.status === 1) return null;
  throw Error('Git 操作失败 (' + args[0] + ')');
}

function context() {
  const cwd = path.resolve(process.env.BRANCH_LAUNCHER_REPO || process.cwd());
  const main = path.resolve(cwd, git(cwd, ['rev-parse', '--git-common-dir']), '..');
  const root = path.join(path.dirname(main), '.' + path.basename(main) + '-branches');
  return { main, root, registry: path.join(root, 'registry.json'), launcherDir: path.join(main, '.branch-launchers') };
}

export function slugFor(branch) {
  if (!branch || branch.includes('..') || /^[./-]|[./]$/.test(branch)) throw Error('分支名无效');
  const slug = branch.toLowerCase().replace(/[^a-z0-9._-]+/g, '-');
  if (slug.length > 60 || !/[a-z0-9]/.test(slug) || slug === mainSlug || slug === 'registry.json' ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/.test(slug)) throw Error('分支目录名称无效或保留');
  return slug;
}

export function portsFor(slot) {
  return { web: 19072 + slot * 100, bridge: 19073 + slot * 100, engine: 19099 + slot * 100 };
}

function portFree(port) {
  return new Promise(resolve => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

export async function chooseSlot(entries, requested, reservedPorts = []) {
  const explicit = requested !== undefined;
  if (explicit && !/^([1-9]|[12][0-9]|3[0-9])$/.test(String(requested))) throw Error('--slot 应为 1 到 39 的整数');
  for (let slot = explicit ? Number(requested) : 1; slot <= (explicit ? Number(requested) : 39); slot++) {
    const ports = Object.values(portsFor(slot));
    if (entries.some(e => e.slot === slot) || ports.some(p => reservedPorts.includes(p))) continue;
    if ((await Promise.all(ports.map(portFree))).every(Boolean)) return slot;
  }
  throw Error('槽位或端口已占用，无可用槽位');
}

function atomic(file, body) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(tmp, body, { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function readRegistry(ctx) {
  if (!fs.existsSync(ctx.registry)) return { entries: [], mainDesktop: null };
  const registry = JSON.parse(fs.readFileSync(ctx.registry, 'utf8'));
  if (!Array.isArray(registry?.entries) || registry.entries.some(row =>
    !['pro', 'friend'].includes(row?.edition) || !Number.isInteger(row.slot) || row.slot < 1 || row.slot > 39)) {
    throw Error('分支登记文件无效');
  }
  return registry;
}

function save(ctx, registry) {
  atomic(ctx.registry, JSON.stringify(registry, null, 2) + '\n');
}

async function locked(ctx, action) {
  if (fs.lstatSync(ctx.root, { throwIfNoEntry: false })?.isSymbolicLink()) throw Error('沙箱根目录不能是链接');
  fs.mkdirSync(ctx.root, { recursive: true });
  const lock = path.join(ctx.root, '.lock');
  try { fs.mkdirSync(lock); }
  catch (e) {
    if (e.code === 'EEXIST') throw Error('分支操作进行中；若上次操作异常中断，请确认后移除 ' + lock);
    throw e;
  }
  try { return await action(readRegistry(ctx)); }
  finally { fs.rmdirSync(lock); }
}

function treePath(ctx, row) {
  if (slugFor(row.branch) !== row.slug) throw Error('登记的分支路径无效');
  const tree = path.join(ctx.root, row.slug);
  for (const dir of [ctx.root, tree]) {
    if (fs.lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) throw Error('沙箱目录不能是链接：' + dir);
  }
  return tree;
}

function prune(ctx, registry) {
  const existing = registry.entries.filter(row => fs.existsSync(treePath(ctx, row)));
  if (existing.length === registry.entries.length) return false;
  registry.entries = existing;
  return true;
}

function envText(main) {
  for (const name of ['.env.local', '.env.example']) {
    const file = path.join(main, name);
    if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8');
  }
  return '';
}

function editionFor(branch) {
  return branch === 'main' || branch.startsWith('release/') ? 'friend' : 'pro';
}

function settings(ports, edition) {
  return { ...Object.fromEntries(Object.entries(portKeys).map(([service, key]) => [key, String(ports[service])])), STUDIO_EDITION: edition };
}

export function patchEnv(content, ports, edition) {
  // Match whole dotenv assignments so lines inside quoted multiline secrets remain literal.
  const changes = settings(ports, edition);
  const seen = new Set();
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const assignment = /^([ \t]*(?:export[ \t]+)?)([\w.-]+)[ \t]*=[ \t]*("[^"]*"|'[^']*'|\x60[^\x60]*\x60|[^#\r\n]*)([ \t]*(?:#[^\r\n]*)?)/gm;
  let result = content.replace(assignment, (line, prefix, key, value, comment) => {
    if (!Object.hasOwn(changes, key)) return line;
    seen.add(key);
    return prefix + key + '=' + changes[key] + (comment.trim() ? ' ' + comment.trimStart() : '');
  });
  for (const [key, val] of Object.entries(changes)) {
    if (seen.has(key)) continue;
    if (result && !result.endsWith('\n')) result += eol;
    result += key + '=' + val + eol;
  }
  return result;
}

function entryInfo(ctx, registry, row) {
  const isMain = !row;
  const worktreePath = isMain ? ctx.main : treePath(ctx, row);
  const branch = isMain ? git(ctx.main, ['branch', '--show-current']) : row.branch;
  const slug = row?.slug ?? mainSlug;
  const env = isMain ? parseEnv(envText(ctx.main)) : {};
  const ports = isMain ? { web: Number(env.WORKBENCH_WEB_PORT || 18372), bridge: Number(env.WORKBENCH_BRIDGE_PORT || 18373), engine: Number(env.H3_ENGINE_PORT || 18199) } : portsFor(row.slot);
  if (!Object.values(ports).every(p => Number.isInteger(p) && p > 0 && p <= 65535)) throw Error('服务端口配置无效');
  const edition = isMain ? (env.STUDIO_EDITION === 'pro' ? 'pro' : 'friend') : row.edition;
  const hasScripts = !isMain || registry.mainDesktop;
  return {
    slug, branch, commit: git(worktreePath, ['rev-parse', 'HEAD']), edition, slot: row?.slot ?? 0, isMain,
    ports, url: 'http://127.0.0.1:' + ports.web, worktreePath,
    startScript: hasScripts ? path.join(ctx.launcherDir, '启动-' + slug + '-' + edition + '-' + ports.web + '.bat') : null,
    stopScript: hasScripts ? path.join(ctx.launcherDir, '停止-' + slug + '.bat') : null,
    desktopShortcut: (isMain ? registry.mainDesktop : row.desktopShortcut) ?? null,
    ...(row && { createdAt: row.createdAt }),
  };
}

async function probe(entry) {
  const services = Object.fromEntries(await Promise.all(Object.entries(entry.ports).map(async ([name, port]) => {
    const endpoint = name === 'web' ? '/' : '/api/health';
    try {
      const res = await fetch('http://127.0.0.1:' + port + endpoint, { redirect: 'error', signal: AbortSignal.timeout(1200) });
      await res.body?.cancel();
      return [name, res.ok];
    } catch { return [name, false]; }
  })));
  return { ...entry, running: Object.values(services).every(Boolean), services };
}

function studio(entry, ...args) {
  const r = spawnSync(process.execPath, [path.join(entry.worktreePath, 'scripts/studio.mjs'), ...args], {
    cwd: entry.worktreePath, windowsHide: true, stdio: 'ignore',
    env: { ...process.env, ...settings(entry.ports, entry.edition) },
  });
  if (r.status !== 0) throw Error('工作台 ' + args[0] + ' 失败，请检查 ' + entry.worktreePath);
}

function depParent(tree, dir) {
  const parent = path.join(tree, dir);
  if (path.relative(fs.realpathSync(tree), fs.realpathSync(parent)) !== path.normalize(dir)) throw Error('依赖上级目录指向工作树外部');
  return parent;
}

function installDeps(ctx, entry, fresh) {
  const tree = entry.worktreePath;
  const shared = [];
  for (const [dir, dep, manifest] of dependencies) {
    const source = path.join(ctx.main, dir);
    if (!fs.existsSync(path.join(tree, dir))) continue;
    const target = depParent(tree, dir);
    const dst = path.join(target, dep);
    if (fs.lstatSync(dst, { throwIfNoEntry: false })) throw Error('依赖目录已存在：' + dst);
    if (!fresh && fs.statSync(path.join(source, dep), { throwIfNoEntry: false })?.isDirectory()
      && [source, target].every(d => fs.existsSync(path.join(d, manifest)))
      && fs.readFileSync(path.join(source, manifest)).equals(fs.readFileSync(path.join(target, manifest)))) {
      shared.push({ dir, dep, src: path.join(source, dep) });
    }
  }
  // setup always installs all three. Install privately before linking any matching directories.
  if (shared.length !== dependencies.length) studio(entry, 'setup', '--skip-demo');
  for (const { dir, dep, src } of shared) {
    const dst = path.join(depParent(tree, dir), dep);
    const installed = fs.lstatSync(dst, { throwIfNoEntry: false });
    if (installed?.isSymbolicLink()) fs.unlinkSync(dst);
    else if (installed) fs.rmSync(dst, { recursive: true });
    fs.symlinkSync(src, dst, win ? 'junction' : 'dir');
  }
}

export function unlinkDeps(tree) {
  for (const [dir, dep] of dependencies) {
    if (!fs.existsSync(path.join(tree, dir))) continue;
    const item = path.join(depParent(tree, dir), dep);
    if (fs.lstatSync(item, { throwIfNoEntry: false })?.isSymbolicLink()) fs.unlinkSync(item);
  }
}

function writeScripts(ctx, entry) {
  if (fs.lstatSync(ctx.launcherDir, { throwIfNoEntry: false })?.isSymbolicLink()) throw Error('启动器目录不能是链接');
  fs.mkdirSync(ctx.launcherDir, { recursive: true });
  for (const [file, action] of [[entry.startScript, 'start'], [entry.stopScript, 'stop']]) {
    const lines = ['@echo off', 'setlocal DisableDelayedExpansion', 'chcp 65001 >nul', 'pushd "%~dp0.." || exit /b 1',
      'node "%~dp0..\\scripts\\branch-launcher.mjs" ' + action + ' "' + entry.slug + '"' + (action === 'start' ? ' --open' : ''),
      'set "rc=%errorlevel%"', 'popd', 'if not "%rc%"=="0" pause', 'exit /b %rc%', ''];
    atomic(file, lines.join('\r\n'));
  }
}

function desktopPath(entry) {
  return path.join(process.env.USERPROFILE || os.homedir(), 'Desktop', 'AIGC-' + entry.slug + '-' + entry.edition + ' (' + entry.ports.web + ').lnk');
}

function createDesktopShortcut(ctx, entry) {
  if (!win || process.env.BRANCH_LAUNCHER_NO_DESKTOP === '1') return null;
  const dest = desktopPath(entry);
  const script = "$ErrorActionPreference='Stop'; $s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:LINK_PATH); $s.TargetPath=$env:LINK_TARGET; $s.WorkingDirectory=$env:LINK_CWD; $s.Save()";
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    env: { ...process.env, LINK_PATH: dest, LINK_TARGET: entry.startScript, LINK_CWD: ctx.main }, stdio: 'ignore', windowsHide: true,
  });
  if (r.status !== 0) throw Error('桌面快捷方式创建失败');
  return dest;
}

function removeScripts(entry) {
  if (fs.lstatSync(path.dirname(entry.startScript), { throwIfNoEntry: false })?.isSymbolicLink()) throw Error('启动器目录不能是链接');
  for (const file of [entry.startScript, entry.stopScript]) fs.rmSync(file, { force: true });
  if (entry.desktopShortcut === desktopPath(entry)) fs.rmSync(entry.desktopShortcut, { force: true });
}

function checkedOut(ctx, branch) {
  const records = git(ctx.main, ['worktree', 'list', '--porcelain', '-z']).split('\0\0');
  const record = records.map(s => s.split('\0')).find(fields => fields.includes('branch refs/heads/' + branch));
  return record?.[0].slice('worktree '.length);
}

async function removeWorktreeSafely(ctx, tree) {
  unlinkDeps(tree);
  let lastErr;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      git(ctx.main, ['worktree', 'remove', '--force', '--', tree]);
      lastErr = null;
      break;
    } catch (err) {
      lastErr = err;
      // On Windows, newly killed Vite/esbuild processes can hold brief file locks.
      if (!fs.existsSync(path.join(tree, '.git'))) {
        lastErr = null;
        break;
      }
      await delay(350);
    }
  }
  if (lastErr) throw lastErr;
  if (fs.existsSync(tree)) {
    unlinkDeps(tree);
    fs.rmSync(tree, { recursive: true, force: true, maxRetries: 6, retryDelay: 250 });
  }
  git(ctx.main, ['worktree', 'prune'], true);
}

async function create(ctx, registry, branch, v) {
  const slug = slugFor(branch);
  if (git(ctx.main, ['check-ref-format', '--branch', branch]) !== branch) throw Error('分支名称无效');
  const mounted = checkedOut(ctx, branch);
  if (mounted) throw Error('分支 ' + branch + ' 已在 ' + mounted + ' 检出，不能重复挂载；请直接启动该目录，或起一个新测试分支名');
  if (registry.entries.some(e => e.slug === slug)) throw Error('分支目录名重复：' + slug);
  const edition = v.edition ?? editionFor(branch);
  if (!['friend', 'pro'].includes(edition)) throw Error('版本应为 pro 或 friend');
  const main = entryInfo(ctx, registry);
  if (slug === main.branch) throw Error('分支目录名与主工作区分支重复');
  const slot = await chooseSlot(registry.entries, v.slot, Object.values(main.ports));
  const row = { branch, slug, slot, edition, createdAt: new Date().toISOString(), desktopShortcut: null };
  const tree = treePath(ctx, row);
  const has = ref => git(ctx.main, ['show-ref', '--verify', '--quiet', ref], true) !== null;
  if (has('refs/heads/' + branch)) git(ctx.main, ['worktree', 'add', '--', tree, branch]);
  else {
    const remote = 'refs/remotes/origin/' + branch;
    const base = has(remote) ? remote : git(ctx.main, ['rev-parse', '--verify', '--end-of-options', (v.base ?? 'HEAD') + '^{commit}']);
    git(ctx.main, ['worktree', 'add', '-b', branch, '--', tree, base]);
  }
  let entry;
  try {
    entry = entryInfo(ctx, registry, row);
    if (git(tree, ['ls-files', '--', '.env.local'])) throw Error('当前分支跟踪了 .env.local，无法写入私有配置');
    atomic(path.join(tree, '.env.local'), patchEnv(envText(ctx.main), entry.ports, edition));
    installDeps(ctx, entry, v['fresh-deps']);
    writeScripts(ctx, entry);
    if (v.desktop) entry.desktopShortcut = row.desktopShortcut = createDesktopShortcut(ctx, entry);
    registry.entries.push(row);
    save(ctx, registry);
  } catch (e) {
    unlinkDeps(tree);
    git(ctx.main, ['worktree', 'remove', '--force', '--', tree]);
    if (entry) removeScripts(entry);
    throw e;
  }
  if (v.start) await start(entry, false);
  return { ok: true, sandbox: await probe(entry) };
}

function runtimePath(entry) { return path.join(entry.worktreePath, '.studio-runtime.json'); }

function clearDeadRuntime(entry) {
  const file = runtimePath(entry);
  if (!fs.existsSync(file)) return;
  const { processes } = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (processes.every(({ pid }) => {
    if (!Number.isSafeInteger(pid) || pid < 2) return false;
    try { process.kill(pid, 0); return false; }
    catch (e) { return e.code === 'ESRCH'; }
  })) fs.unlinkSync(file);
}

async function openBrowser(url) {
  const [bin, ...args] = win ? ['cmd.exe', '/d', '/c', 'start', '""', url]
    : process.platform === 'darwin' ? ['open', url] : ['xdg-open', url];
  const child = spawn(bin, args, { detached: true, windowsHide: true, stdio: 'ignore', windowsVerbatimArguments: win });
  await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
  child.unref();
}

async function start(entry, open) {
  let sandbox = await probe(entry);
  const alreadyRunning = sandbox.running;
  if (!alreadyRunning) {
    clearDeadRuntime(entry);
    studio(entry, 'start');
    sandbox = await probe(entry);
  }
  if (open) await openBrowser(entry.url);
  return { ok: true, ...(alreadyRunning && { alreadyRunning }), sandbox };
}

async function stop(entry, force) {
  const sandbox = await probe(entry);
  if (!force) {
    let jobs;
    try {
      const res = await fetch('http://127.0.0.1:' + entry.ports.engine + '/api/jobs', { signal: AbortSignal.timeout(1200), redirect: 'error' });
      if (!res.ok) throw Error();
      const data = await res.json();
      jobs = Array.isArray(data) ? data : data.jobs;
      if (!Array.isArray(jobs)) throw Error();
    } catch (e) {
      if (sandbox.services.engine || e.cause?.code !== 'ECONNREFUSED') throw Error('无法确认任务状态，需要 --force 才能停止');
    }
    if (jobs?.some(j => ['queued', 'running'].includes(j.status))) throw Error('有排队或运行中的任务，需要 --force 才能停止');
  }
  if (fs.existsSync(runtimePath(entry))) studio(entry, 'stop');
  return { ok: true, sandbox: await probe(entry) };
}

async function list(ctx) {
  let registry = readRegistry(ctx);
  if (prune(ctx, registry)) registry = await locked(ctx, latest => {
    if (prune(ctx, latest)) save(ctx, latest);
    return latest;
  });
  const main = entryInfo(ctx, registry);
  const branches = git(ctx.main, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']);
  return { ok: true, currentBranch: main.branch, availableBranches: branches.split(/\r?\n/).filter(Boolean), launcherDir: ctx.launcherDir,
    sandboxes: await Promise.all([main, ...registry.entries.map(row => entryInfo(ctx, registry, row))].map(probe)) };
}

const flags = { list: [], create: ['base', 'edition', 'slot', 'desktop', 'start', 'fresh-deps'], start: ['open'], stop: ['force'], shortcut: [], remove: ['force', 'delete-branch'] };

async function execute(command, args) {
  if (!Object.hasOwn(flags, command)) throw Error(help);
  const options = Object.fromEntries(['json', ...flags[command]].map(key => [key, { type: ['base', 'edition', 'slot'].includes(key) ? 'string' : 'boolean' }]));
  const { values: v, positionals } = parseArgs({ args, options, allowPositionals: true });
  if (positionals.length !== (command === 'list' ? 0 : 1)) throw Error(help);
  const ctx = context();
  if (command === 'list') return list(ctx);
  const [name] = positionals;
  return locked(ctx, async registry => {
    if (prune(ctx, registry)) save(ctx, registry);
    if (command === 'create') return create(ctx, registry, name, v);
    const main = entryInfo(ctx, registry);
    const row = registry.entries.find(e => e.slug === name || e.branch === name);
    const entry = name === mainSlug || name === main.branch ? main : row && entryInfo(ctx, registry, row);
    if (!entry) throw Error('未找到分支沙箱：' + name);
    if (command === 'start') return start(entry, v.open);
    if (command === 'stop') return stop(entry, v.force);
    if (command === 'shortcut') {
      if (entry.isMain && win && process.env.BRANCH_LAUNCHER_NO_DESKTOP !== '1') {
        Object.assign(entry, entryInfo(ctx, { ...registry, mainDesktop: desktopPath(entry) }));
        writeScripts(ctx, entry);
      }
      const desktopShortcut = createDesktopShortcut(ctx, entry);
      if (desktopShortcut) {
        entry.desktopShortcut = desktopShortcut;
        if (entry.isMain) registry.mainDesktop = desktopShortcut;
        else row.desktopShortcut = desktopShortcut;
        save(ctx, registry);
      }
      return { ok: true, sandbox: await probe(entry), desktopShortcut };
    }
    if (entry.isMain) throw Error('主工作区不能移除');
    if (path.relative(entry.worktreePath, checkedOut(ctx, entry.branch) || ctx.main) !== '') throw Error('工作树与登记的分支不符');
    const stopped = await stop(entry, v.force);
    if (Object.values(stopped.sandbox.services).some(Boolean)) throw Error('服务仍在运行，无法移除工作树');
    await removeWorktreeSafely(ctx, entry.worktreePath);
    removeScripts(entry);
    registry.entries = registry.entries.filter(e => e !== row);
    save(ctx, registry);
    if (v['delete-branch'] && !['main', 'dev'].includes(entry.branch)) git(ctx.main, ['branch', '-D', '--', entry.branch]);
    return { ok: true, slug: entry.slug };
  });
}

export async function runCli(argv) {
  try {
    if (!argv.length || argv.includes('--help')) { console.log(help); return 0; }
    const result = await execute(argv[0], argv.slice(1));
    let message = JSON.stringify(result);
    if (!argv.includes('--json')) {
      const entries = result.sandboxes || (result.sandbox ? [result.sandbox] : []);
      message = entries.length ? entries.map(e => [e.slug, e.branch, e.edition, e.running ? '在线' : '离线', e.url, e.worktreePath].join('\t')).join('\n') : '已移除 ' + result.slug;
    }
    await new Promise(resolve => process.stdout.write(message + '\n', resolve));
    return 0;
  } catch (e) {
    // JSON parse errors can contain excerpts. Never echo configuration or child output.
    const error = e instanceof SyntaxError ? '配置或登记文件格式无效' : e.message;
    const msg = argv.includes('--json') ? JSON.stringify({ ok: false, error }) : error;
    await new Promise(resolve => process.stderr.write(msg + '\n', resolve));
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await runCli(process.argv.slice(2));

