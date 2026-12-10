import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { chooseSlot, patchEnv, portsFor, slugFor, unlinkDeps } from '../branch-launcher.mjs';

const exec = promisify(execFile);
const launcher = path.resolve(import.meta.dirname, '../branch-launcher.mjs');
const secret = 'fixture-only-private-value';
const manifests = [['engine', '.venv', 'requirements.txt'], ['workbench/bridge', 'node_modules', 'package.json'], ['workbench/web', 'node_modules', 'package.json']];

test('slug normalization, path restrictions and reserved names', () => {
  assert.equal(slugFor('Feat/u32-v2'), 'feat-u32-v2');
  for (const name of ['', '.bad', 'bad.', '/a', 'a/', 'a..b', '-x', 'a'.repeat(61), 'main-checkout', 'CON.txt']) {
    assert.throws(() => slugFor(name), undefined, name);
  }
});

test('dotenv patch preserves secret lines, quoted multiline data, comments and CRLF', () => {
  const unchanged = '# 配置\r\nSTUDIO_ROOT="D:/shared path"\r\nTOKEN="abc\r\nH3_ENGINE_PORT=inside"\r\n';
  const before = unchanged + 'export H3_ENGINE_PORT=7 # keep\r\nH3_ENGINE_PORT=8\r\n';
  const after = patchEnv(before, portsFor(1), 'pro');
  assert.equal(after, unchanged + 'export H3_ENGINE_PORT=19199 # keep\r\nH3_ENGINE_PORT=19199\r\nWORKBENCH_WEB_PORT=19172\r\nWORKBENCH_BRIDGE_PORT=19173\r\nSTUDIO_EDITION=pro\r\n');
  assert.equal(patchEnv(after, portsFor(1), 'pro'), after);
});

async function httpAt(t, port, fn) {
  const server = http.createServer(fn);
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  const close = () => new Promise(resolve => {
    if (!server.listening) return resolve();
    server.close(resolve);
    server.closeAllConnections();
  });
  t.after(close);
  return close;
}

test('lowest slot skips registry reservations and listening ports, explicit slots are validated', async t => {
  assert.deepEqual(portsFor(1), { web: 19172, bridge: 19173, engine: 19199 });
  const slot = await chooseSlot([]);
  const reserved = [{ slot }];
  const next = await chooseSlot(reserved);
  await httpAt(t, portsFor(next).bridge, (_, res) => res.end());
  const available = await chooseSlot(reserved);
  assert.ok(available > next);
  assert.equal(await chooseSlot(reserved, String(available)), available);
  for (const value of [slot, next, 0, 40, '1a', '']) await assert.rejects(chooseSlot(reserved, value));
});

function fixture(t) {
  const temp = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'branch-test-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const main = path.join(temp, 'studio 仓库');
  fs.mkdirSync(main);
  function git(args, input) {
    const r = spawnSync('git', args, { cwd: main, encoding: 'utf8', input, windowsHide: true });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  }
  git(['init', '-q', '-b', 'main']);
  const files = [
    ['.env.example', 'STUDIO_EDITION=friend\n'],
    ['scripts/studio.mjs', [
      "import fs from 'node:fs';",
      "const [command, ...args] = process.argv.slice(2);",
      "if (command === 'setup') fs.writeFileSync('setup-args', args.join(' '));",
      "if (command === 'setup') for (const p of ['engine/.venv','workbench/bridge/node_modules','workbench/web/node_modules']) {",
      "  fs.mkdirSync(p, {recursive:true}); fs.writeFileSync(p + '/private', 'private');",
      "}",
      "if (command === 'start' && fs.existsSync('.studio-runtime.json')) process.exit(2);",
      "if (command === 'start') fs.writeFileSync('start-port', process.env.H3_ENGINE_PORT);",
      "if (command === 'stop') fs.rmSync('.studio-runtime.json', {force:true});",
      "console.log('fixture-only-private-value');",
    ].join('\n')],
    ...manifests.map(([dir,, manifest]) => [dir + '/' + manifest, '{}\n']),
  ];
  let stream = 'commit refs/heads/main\ncommitter Fixture <fixture@example.invalid> 100 +0000\ndata 4\nseed\n';
  for (const [name, data] of files) stream += 'M 100644 inline ' + name + '\ndata ' + Buffer.byteLength(data) + '\n' + data + '\n';
  git(['fast-import', '--quiet'], stream + '\ndone\n');
  git(['reset', '--hard', 'HEAD']);
  for (const [dir, dep] of manifests) {
    const folder = path.join(main, dir, dep);
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, 'sentinel'), 'keep');
  }
  fs.writeFileSync(path.join(main, '.env.local'), 'STUDIO_ROOT=shared\nAUTODL_TOKEN=' + secret + '\n');
  async function cli(args, options = {}) {
    let stdout, stderr, status = 0;
    try {
      ({ stdout, stderr } = await exec(process.execPath, [launcher, ...args, '--json'], {
        cwd: options.cwd || main, windowsHide: true, env: { ...process.env, BRANCH_LAUNCHER_REPO: options.cwd ? '' : main, BRANCH_LAUNCHER_NO_DESKTOP: '1' },
      }));
    } catch (e) { ({ stdout, stderr, code: status } = e); }
    assert.ok(!(stdout + stderr).includes(secret), 'CLI disclosed private configuration or child output');
    assert.equal(status, options.fail ? 1 : 0, stderr || stdout);
    return JSON.parse(options.fail ? stderr : stdout);
  }
  return { main, cli, git };
}

test('real worktree lifecycle, collision handling, secret-safe settings and junction removal', async t => {
  const { main, cli, git } = fixture(t);
  const duplicate = await cli(['create', 'main'], { fail: true });
  assert.match(duplicate.error, /分支 main 已在 .* 检出，不能重复挂载/);
  const { sandbox } = await cli(['create', 'release/v2', '--desktop']);
  const { worktreePath: tree, slug } = sandbox;
  assert.equal(slug, 'release-v2');
  assert.equal(sandbox.edition, 'friend');
  assert.equal(sandbox.desktopShortcut, null);
  assert.equal(git(['rev-parse', 'release/v2']), sandbox.commit);
  assert.ok(fs.readFileSync(path.join(tree, '.env.local'), 'utf8').includes('AUTODL_TOKEN=' + secret));
  assert.equal(fs.existsSync(path.join(tree, 'setup-args')), false);
  for (const [dir, dep] of manifests) {
    const p = path.join(tree, dir, dep);
    assert.ok(fs.lstatSync(p).isSymbolicLink());
    assert.equal(fs.realpathSync(p), fs.realpathSync(path.join(main, dir, dep)));
  }
  assert.match(fs.readFileSync(sandbox.startScript, 'utf8'), /start "release-v2" --open/);
  assert.match(fs.readFileSync(sandbox.stopScript, 'utf8'), /stop "release-v2"/);
  const listed = await cli(['list'], { cwd: tree });
  assert.deepEqual(Object.keys(listed).sort(), ['availableBranches','currentBranch','launcherDir','ok','sandboxes'].sort());
  assert.equal(listed.currentBranch, 'main');
  assert.deepEqual(listed.availableBranches, ['main','release/v2']);
  assert.equal(listed.sandboxes[0].worktreePath, main);
  assert.deepEqual(listed.sandboxes[1], sandbox);
  assert.match((await cli(['create', 'release-v2'], { fail: true })).error, /重复/);
  assert.equal((await cli(['shortcut', 'release/v2'])).desktopShortcut, null);
  assert.equal((await cli(['stop', slug])).ok, true);
  fs.writeFileSync(path.join(tree, '.studio-runtime.json'), JSON.stringify({ processes: [{ pid: 2000000000 }] }));
  await cli(['start', slug]);
  assert.equal(fs.readFileSync(path.join(tree, 'start-port'), 'utf8'), String(sandbox.ports.engine));
  assert.deepEqual(await cli(['remove', slug]), { ok: true, slug });
  for (const p of [tree, sandbox.startScript, sandbox.stopScript]) assert.ok(!fs.existsSync(p));
  for (const [dir, dep] of manifests) assert.equal(fs.readFileSync(path.join(main, dir, dep, 'sentinel'), 'utf8'), 'keep');
  assert.equal(git(['rev-parse', 'release/v2']), sandbox.commit);
  const again = await cli(['create', 'release/v2', '--fresh-deps', '--edition', 'pro']);
  assert.equal(fs.readFileSync(path.join(again.sandbox.worktreePath, 'setup-args'), 'utf8'), '--skip-demo');
  await cli(['remove', slug, '--delete-branch']);
  assert.deepEqual((await cli(['list'])).availableBranches, ['main']);
  assert.match((await cli(['remove', 'main-checkout'], { fail: true })).error, /主工作区/);
});

test('health checks, idempotent start, active-job guard, and stale registry pruning', async t => {
  const { main, git, cli } = fixture(t);
  git(['update-ref', 'refs/remotes/origin/remote-test', 'HEAD']);
  const { sandbox: s } = await cli(['create', 'remote-test', '--base', 'nonexistent']);
  const close = [];
  for (const port of Object.values(s.ports)) close.push(await httpAt(t, port, (req, res) => {
    res.end(req.url === '/api/jobs' ? '{"jobs":[{"status":"queued"}]}' : '{}');
  }));
  assert.equal((await cli(['start', s.slug])).alreadyRunning, true);
  assert.ok(!fs.existsSync(path.join(s.worktreePath, 'start-port')));
  fs.writeFileSync(path.join(s.worktreePath, '.studio-runtime.json'), '{"processes":[]}');
  for (const cmd of ['stop', 'remove']) assert.match((await cli([cmd, s.slug], { fail: true })).error, /排队或运行/);
  assert.ok(fs.existsSync(path.join(s.worktreePath, '.studio-runtime.json')));
  await cli(['stop', s.slug, '--force']);
  assert.ok(!fs.existsSync(path.join(s.worktreePath, '.studio-runtime.json')));
  await Promise.all(close.map(f => f()));
  // Simulate external Git removal; detach junctions before asking Git to delete the tree.
  for (const [dir, dep] of manifests) fs.unlinkSync(path.join(s.worktreePath, dir, dep));
  git(['worktree', 'remove', '--force', s.worktreePath]);
  assert.equal((await cli(['list'])).sandboxes.length, 1);
  const registry = path.join(path.dirname(main), '.' + path.basename(main) + '-branches', 'registry.json');
  assert.deepEqual(JSON.parse(fs.readFileSync(registry)).entries, []);
});

test('mixed manifests install privately before sharing only matching dependencies', async t => {
  const { main, cli } = fixture(t);
  fs.writeFileSync(path.join(main, 'engine/requirements.txt'), 'different');
  const { sandbox } = await cli(['create', 'mixed']);
  const tree = sandbox.worktreePath;
  assert.equal(fs.readFileSync(path.join(tree, 'setup-args'), 'utf8'), '--skip-demo');
  assert.ok(fs.lstatSync(path.join(tree, 'engine/.venv')).isDirectory());
  for (const [dir, dep] of manifests.slice(1)) assert.ok(fs.lstatSync(path.join(tree, dir, dep)).isSymbolicLink());
  unlinkDeps(tree);
  assert.equal(fs.readFileSync(path.join(tree, 'engine/.venv/private'), 'utf8'), 'private');
  for (const [dir, dep] of manifests.slice(1)) {
    assert.equal(fs.lstatSync(path.join(tree, dir, dep), { throwIfNoEntry: false }), undefined);
    assert.equal(fs.readFileSync(path.join(main, dir, dep, 'sentinel'), 'utf8'), 'keep');
    assert.ok(!fs.existsSync(path.join(main, dir, dep, 'private')));
  }
  await cli(['remove', sandbox.slug]);
});

