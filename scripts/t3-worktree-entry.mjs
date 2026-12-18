/**
 * T3 Code project-script entry point for running any Git branch or worktree independently.
 * Always targets process.cwd() (the active T3 checkout or worktree), even when invoked
 * by absolute path from an older branch (e.g. `main`) that predates this script.
 */
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { parseArgs, parseEnv } from 'node:util';
import { patchEnv, portsFor } from './branch-launcher.mjs';

const win = process.platform === 'win32';
const DEPS = [
  ['engine', '.venv', 'requirements.txt'],
  ['workbench/bridge', 'node_modules', 'package.json'],
  ['workbench/web', 'node_modules', 'package.json'],
];

function git(cwd, args, optional = false) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  if (r.error) throw r.error;
  if (r.status === 0) return r.stdout.trimEnd();
  if (optional) return null;
  throw Error(`Git 命令失败: git ${args[0]}`);
}

function resolveCheckout(cwd = process.cwd()) {
  const checkout = fs.realpathSync(path.resolve(cwd));
  const commonDir = git(checkout, ['rev-parse', '--git-common-dir']);
  const mainRepo = fs.realpathSync(path.resolve(checkout, commonDir, '..'));
  const branch = git(checkout, ['branch', '--show-current'], true) || git(checkout, ['rev-parse', '--short', 'HEAD']);
  return { checkout, mainRepo, isWorktree: checkout !== mainRepo, branch };
}

function readEnvFile(dir) {
  for (const name of ['.env.local', '.env.example']) {
    const file = path.join(dir, name);
    if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8');
  }
  return '';
}

function readPortsAndEdition(dir, fallbackBranch = '') {
  const parsed = parseEnv(readEnvFile(dir));
  const ports = {
    web: Number(parsed.WORKBENCH_WEB_PORT || 18372),
    bridge: Number(parsed.WORKBENCH_BRIDGE_PORT || 18373),
    engine: Number(parsed.H3_ENGINE_PORT || 18199),
  };
  const rawEd = (parsed.STUDIO_EDITION || '').trim().toLowerCase();
  const edition = rawEd === 'pro' || rawEd === 'friend'
    ? rawEd
    : (fallbackBranch === 'main' || fallbackBranch.startsWith('release/') ? 'friend' : 'pro');
  return { ports, edition };
}

function atomicWrite(file, text) {
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, text, { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function portFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.listen(port, '127.0.0.1', () => srv.close(() => resolve(true)));
  });
}

function collectReservedPorts(mainRepo, excludeCheckout) {
  const reserved = new Set();
  const raw = git(mainRepo, ['worktree', 'list', '--porcelain'], true) || '';
  const trees = raw.split(/\r?\n/).filter((l) => l.startsWith('worktree ')).map((l) => l.slice('worktree '.length).trim());
  for (const tree of [mainRepo, ...trees]) {
    let real;
    try { real = fs.realpathSync(tree); } catch { continue; }
    if (real === excludeCheckout) continue;
    const envPath = path.join(real, '.env.local');
    if (!fs.existsSync(envPath)) continue;
    const parsed = parseEnv(fs.readFileSync(envPath, 'utf8'));
    for (const k of ['WORKBENCH_WEB_PORT', 'WORKBENCH_BRIDGE_PORT', 'H3_ENGINE_PORT']) {
      const n = Number(parsed[k]);
      if (Number.isInteger(n) && n > 0) reserved.add(n);
    }
  }
  return reserved;
}

async function pickFreePorts(mainRepo, checkout) {
  const reserved = collectReservedPorts(mainRepo, checkout);
  for (let slot = 1; slot <= 39; slot += 1) {
    const candidate = portsFor(slot);
    const nums = Object.values(candidate);
    if (nums.some((p) => reserved.has(p))) continue;
    if ((await Promise.all(nums.map(portFree))).every(Boolean)) return { slot, ports: candidate };
  }
  throw Error('未找到空闲端口槽位（19172-22972 均被占用）');
}

function ensureWorktreeDeps(info, fresh = false) {
  if (!info.isWorktree) return;
  let needsSetup = false;
  for (const [subDir, depName, manifest] of DEPS) {
    const srcParent = path.join(info.mainRepo, subDir);
    const dstParent = path.join(info.checkout, subDir);
    if (!fs.existsSync(dstParent)) continue;
    const srcDep = path.join(srcParent, depName);
    const dstDep = path.join(dstParent, depName);
    if (fs.lstatSync(dstDep, { throwIfNoEntry: false })) continue;
    const sameManifest = !fresh
      && fs.statSync(srcDep, { throwIfNoEntry: false })?.isDirectory()
      && fs.existsSync(path.join(srcParent, manifest))
      && fs.existsSync(path.join(dstParent, manifest))
      && fs.readFileSync(path.join(srcParent, manifest)).equals(fs.readFileSync(path.join(dstParent, manifest)));
    if (sameManifest) {
      fs.symlinkSync(srcDep, dstDep, win ? 'junction' : 'dir');
      console.log(`[复依赖] ${subDir}/${depName} -> 已联接主仓`);
    } else {
      needsSetup = true;
    }
  }
  if (needsSetup) {
    console.log('[装依赖] 检测到依赖清单与主仓不同，正在为当前分支独立安装依赖...');
    const r = spawnSync(process.execPath, [path.join(info.checkout, 'scripts/studio.mjs'), 'setup', '--skip-demo'], {
      cwd: info.checkout, stdio: 'inherit', windowsHide: true,
    });
    if (r.status !== 0) throw Error('分支依赖安装失败');
  }
}

async function setupCheckout(info, { edition: explicitEdition, fresh = false } = {}) {
  const envFile = path.join(info.checkout, '.env.local');
  if (info.isWorktree) {
    if (!fs.existsSync(envFile)) {
      if (git(info.checkout, ['ls-files', '--', '.env.local'], true)) {
        throw Error('当前分支跟踪了 .env.local，已中止写入私有配置');
      }
      const { slot, ports } = await pickFreePorts(info.mainRepo, info.checkout);
      const edition = explicitEdition || (info.branch === 'main' || info.branch.startsWith('release/') ? 'friend' : 'pro');
      atomicWrite(envFile, patchEnv(readEnvFile(info.mainRepo), ports, edition));
      console.log(`[配置] 已为分支 ${info.branch} 分配独立槽位 #${slot}（Web :${ports.web} / Bridge :${ports.bridge} / Engine :${ports.engine} · ${edition}）`);
    }
    ensureWorktreeDeps(info, fresh);
  }
  if (explicitEdition) {
    const baseText = fs.existsSync(envFile) ? fs.readFileSync(envFile, 'utf8') : readEnvFile(info.mainRepo);
    const { ports } = readPortsAndEdition(info.checkout, info.branch);
    atomicWrite(envFile, patchEnv(baseText, ports, explicitEdition));
  }
  return readPortsAndEdition(info.checkout, info.branch);
}

async function probeCheckout(ports) {
  const probeOne = async (port, route) => {
    try {
      const res = await fetch(`http://127.0.0.1:${port}${route}`, { redirect: 'error', signal: AbortSignal.timeout(1200) });
      if (route === '/api/health' && res.ok) {
        return { ok: true, data: await res.json().catch(() => null) };
      }
      await res.body?.cancel();
      return { ok: res.ok, data: null };
    } catch {
      return { ok: false, data: null };
    }
  };
  const [engine, bridge, web] = await Promise.all([
    probeOne(ports.engine, '/api/health'),
    probeOne(ports.bridge, '/api/health'),
    probeOne(ports.web, '/'),
  ]);
  return {
    running: engine.ok && bridge.ok && web.ok,
    services: { engine: engine.ok, bridge: bridge.ok, web: web.ok },
    liveEdition: bridge.data?.edition || engine.data?.edition || null,
  };
}

function clearDeadRuntime(checkout) {
  const runtimeFile = path.join(checkout, '.studio-runtime.json');
  if (!fs.existsSync(runtimeFile)) return;
  try {
    const { processes = [] } = JSON.parse(fs.readFileSync(runtimeFile, 'utf8'));
    const allDead = processes.every(({ pid }) => {
      if (!Number.isSafeInteger(pid) || pid < 2) return true;
      try { process.kill(pid, 0); return false; }
      catch (e) { return e.code === 'ESRCH'; }
    });
    if (allDead) fs.unlinkSync(runtimeFile);
  } catch {
    fs.rmSync(runtimeFile, { force: true });
  }
}

async function assertNoActiveJobs(ports) {
  try {
    const res = await fetch(`http://127.0.0.1:${ports.engine}/api/jobs`, { signal: AbortSignal.timeout(1500) });
    if (!res.ok) return;
    const data = await res.json();
    const jobs = Array.isArray(data) ? data : data.jobs;
    if (Array.isArray(jobs) && jobs.some((j) => j.status === 'queued' || j.status === 'running')) {
      throw Error('当前分支引擎仍有排队或运行中的生成任务，为防打断出片已暂停停止（强制停止请加 --force）');
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('生成任务')) throw err;
  }
}

function openBrowser(url) {
  const [bin, ...args] = win
    ? ['cmd.exe', '/d', '/c', 'start', '""', url]
    : process.platform === 'darwin' ? ['open', url] : ['xdg-open', url];
  const child = spawn(bin, args, { detached: true, windowsHide: true, stdio: 'ignore', windowsVerbatimArguments: win });
  child.unref();
}

function readRuntimeLanHost(checkout) {
  const runtimeFile = path.join(checkout, '.studio-runtime.json');
  if (!fs.existsSync(runtimeFile)) return null;
  try {
    const data = JSON.parse(fs.readFileSync(runtimeFile, 'utf8'));
    return typeof data?.lanHost === 'string' && data.lanHost.trim() ? data.lanHost.trim() : null;
  } catch {
    return null;
  }
}

function runStudio(checkout, subcmd, extraArgs = []) {
  const r = spawnSync(process.execPath, [path.join(checkout, 'scripts/studio.mjs'), subcmd, ...extraArgs], {
    cwd: checkout, stdio: 'inherit', windowsHide: true,
  });
  if (r.status !== 0) throw Error(`studio.mjs ${subcmd} 执行失败`);
}

async function main() {
  const [command = 'status', ...rest] = process.argv.slice(2);
  const { values: v } = parseArgs({
    args: rest,
    options: {
      edition: { type: 'string' },
      open: { type: 'boolean' },
      lan: { type: 'boolean' },
      force: { type: 'boolean' },
      'fresh-deps': { type: 'boolean' },
    },
  });
  const explicitEdition = v.edition ? v.edition.trim().toLowerCase() : undefined;
  if (explicitEdition && !['pro', 'friend'].includes(explicitEdition)) {
    throw Error('--edition 仅支持 pro 或 friend');
  }

  const info = resolveCheckout();
  if (command === 'setup') {
    const { ports, edition } = await setupCheckout(info, { edition: explicitEdition, fresh: Boolean(v['fresh-deps']) });
    console.log(`[就绪] 分支 ${info.branch} (${info.isWorktree ? 'Worktree 分身' : '主工作区'}) · 模式 ${edition} · http://127.0.0.1:${ports.web}`);
    return;
  }

  if (command === 'status' || command === 'check') {
    const { ports, edition } = readPortsAndEdition(info.checkout, info.branch);
    const live = await probeCheckout(ports);
    console.log(`分支: ${info.branch} (${info.isWorktree ? 'Worktree 分身' : '主工作区'})`);
    console.log(`目录: ${info.checkout}`);
    console.log(`配置模式: ${edition}${live.liveEdition ? ` | 运行中模式: ${live.liveEdition}` : ''}`);
    console.log(`端口: Web :${ports.web} (${live.services.web ? '在线' : '离线'}) | Bridge :${ports.bridge} (${live.services.bridge ? '在线' : '离线'}) | Engine :${ports.engine} (${live.services.engine ? '在线' : '离线'})`);
    console.log(`访问地址: http://127.0.0.1:${ports.web}`);
    if (command === 'check') {
      const studioPath = path.join(info.mainRepo, 'scripts/studio.mjs');
      const r = spawnSync(process.execPath, [studioPath, 'release-check'], { cwd: info.checkout, stdio: 'inherit', windowsHide: true });
      if (r.status !== 0) process.exitCode = r.status ?? 1;
    }
    return;
  }

  if (command === 'stop') {
    const { ports } = readPortsAndEdition(info.checkout, info.branch);
    if (!v.force) await assertNoActiveJobs(ports);
    if (fs.existsSync(path.join(info.checkout, '.studio-runtime.json'))) {
      runStudio(info.checkout, 'stop');
      console.log(`[已停止] 分支 ${info.branch} (:${ports.web})`);
    } else {
      console.log(`[无需停止] 分支 ${info.branch} 当前未通过启动器运行`);
    }
    return;
  }

  if (command === 'start') {
    const { ports, edition } = await setupCheckout(info, { edition: explicitEdition, fresh: Boolean(v['fresh-deps']) });
    const live = await probeCheckout(ports);
    const url = `http://127.0.0.1:${ports.web}`;
    const runtimeFile = path.join(info.checkout, '.studio-runtime.json');
    const wantLan = Boolean(v.lan);
    const liveLan = Boolean(readRuntimeLanHost(info.checkout));
    if (live.running) {
      const editionChanged = Boolean(explicitEdition && live.liveEdition && live.liveEdition !== explicitEdition);
      const lanChanged = wantLan !== liveLan;
      if (editionChanged || lanChanged) {
        console.log(`[切换配置] 正在安全重启（模式 ${edition} · ${wantLan ? '局域网共享' : '仅本机'}）...`);
        if (!v.force) await assertNoActiveJobs(ports);
        if (fs.existsSync(runtimeFile)) runStudio(info.checkout, 'stop');
      } else {
        console.log(`[已在运行] 分支 ${info.branch} (${live.liveEdition || edition}${liveLan ? ' · LAN' : ''}) -> ${url}`);
        if (v.open) openBrowser(url);
        return;
      }
    } else if (fs.existsSync(runtimeFile)) {
      clearDeadRuntime(info.checkout);
      if (fs.existsSync(runtimeFile)) {
        console.log(`[清理残余] 检测到部分服务未完整运行，正在安全重启...`);
        if (!v.force) await assertNoActiveJobs(ports);
        runStudio(info.checkout, 'stop');
      }
    }
    clearDeadRuntime(info.checkout);
    runStudio(info.checkout, 'start', wantLan ? ['--lan'] : []);
    console.log(`[已启动] 分支 ${info.branch} (${edition}${wantLan ? ' · LAN 团队协作' : ''}) -> ${url}`);
    if (v.open) openBrowser(url);
    return;
  }

  throw Error('用法: node scripts/t3-worktree-entry.mjs <setup|start|stop|status|check> [--edition pro|friend] [--lan] [--open] [--force]');
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
