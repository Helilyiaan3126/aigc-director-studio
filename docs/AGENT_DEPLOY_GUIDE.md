# AIGC Director Studio · Agent 部署、MCP 接驳与无损更新指南

本指南面向**替用户执行本地安装与运维的 AI Agent**。所有步骤均可直接通过本地终端执行，支持 Windows 10/11 与 macOS。

---

## 0. 运行红线（执行前必读）

1. **零模型权重下载**：用户电脑不装本地 GPU 模型，不配置 SSH，不需要 `AUTODL_TOKEN`，也不需要 GitHub 账号或 Token。
2. **程序与创作数据物理隔离**：
   - 程序目录：本仓库目录（例：`~/aigc-director-studio` 或 `D:\aigc-director-studio`），可随时拉取更新。
   - 用户创作目录：`STUDIO_ROOT`（默认 `~/AIGC-Studio`），存放 `studio.json` 与所有 `projects/`，**任何更新操作严禁覆盖或清空此目录**。
3. **凭据只写 `.env.local`**：用户通过微信收到的云端 ComfyUI 6006 地址（及可选口令）只能写入仓库根目录的 `.env.local`（已被 `.gitignore` 忽略），严禁提交到 Git，严禁打印完整口令。
4. **Windows 中文编码**：所有启动入口已内置 `PYTHONUTF8=1` 与 `PYTHONIOENCODING=utf-8`；如手工调 Python 脚本，也必须先设这两个环境变量，避免 CP936/GBK 乱码。
5. **禁止静默强杀更新**：只在用户明确要求更新且确认无生成中任务时执行更新脚本。

---

## 1. 环境前置体检（`doctor` 起手）与自动补齐

克隆或进入仓库目录后，先运行环境体检命令（或先检查基本工具版本）：

```bash
# 先拉取或进入仓库后再运行：
node scripts/studio.mjs doctor
# 如不确定 Node 是否已装：
# Windows（绕过 PowerShell 执行策略限制）：powershell -ExecutionPolicy Bypass -File .\scripts\doctor.ps1
# macOS / Linux：bash scripts/doctor.sh
```

若检测到缺失必需环境，AI 助手**直接按下面对照表帮用户安装或引导装好**，再继续 `setup`：

| 依赖项 | 最低与推荐版本 | Windows 安装命令（`winget`） | macOS 安装命令（`brew`） | 说明 |
|---|---|---|---|---|
| **Git** | >= 2.30 | `winget install -e --id Git.Git` | `brew install git` | 拉取仓库与无损更新必需 |
| **Node.js** | >= 22.6（推荐 >= 22.18 LTS） | `winget install -e --id OpenJS.NodeJS.LTS` | `brew install node@22` | 22.18+ 支持免标志原生运行 `.ts` |
| **Python** | >= 3.10（推荐 3.12） | `winget install -e --id Python.Python.3.12` | `brew install python@3.12` | 仅用于创建引擎虚拟环境与解压示范包 |
| **pnpm** | 可选（推荐 >= 10） | `npm install -g pnpm` | `npm install -g pnpm` | 未装时 `setup` 自动降级走 `npm` |
| **Codex CLI** | 可选 | `npm install -g @openai/codex` | `npm install -g @openai/codex` | **未装绝不报错**：工作台自动切换为云端 `H3 Image` 生图 |

### 常见裸机与 macOS 沙箱排障 4 条（直接对照处理）

1. **macOS 应用内签名 Node 导致前端启动报 `ERR_DLOPEN_FAILED` / `Team IDs`**：如果当前 AI 客户端内置的 Node 来自 `/Applications/*.app/Contents/...`，macOS 会拦截 Rollup、Tailwind Oxide 与 LightningCSS 的原生 `.node` 模块。`doctor` 会标出签名宿主风险，`setup` 会优先查找本机独立 Node（Homebrew / nvm / fnm / volta / mise / asdf），无独立 Node 时在 macOS 自动通过 Homebrew 或拉取官方校验版 Node 22 LTS 到仓库内 `.studio-tools/node/` 并写入 `.env.local` 的 `STUDIO_NODE_BIN`。`start` 会自动切换至独立 Node 启动 Bridge 与 Web。
2. **默认 `~/AIGC-Studio` 在沙箱内无写入权限（`EPERM`）**：`doctor` 和 `setup` 会前置实测目录写权限并给出仓库外可用候选路径；直接传参指定即可（`setup` 会把实际绝对路径自动写入 `.env.local` 的 `STUDIO_ROOT`）：
   ```bash
   node scripts/studio.mjs setup --studio-root "<可写的独立目录>/AIGC-Studio"
   ```
3. **Python 版本过低（如 macOS 自带 3.9）或 Windows 微软商店假 Python**：`doctor` 会自动扫描 `uv`、Homebrew、`pyenv`、官方 Framework 与 Conda（无需手动改 `PATH`）；macOS/Linux 缺 Python >= 3.10 时，`setup` 会自动尝试 `uv python install 3.12`（主目录不可写时自动落到仓库内 `.studio-tools/python/`）并持久化 `STUDIO_PYTHON_BIN`。Windows 如命中 `WindowsApps\python.exe`，装完 Python 3.12 后在系统设置「应用执行别名」关闭 `python.exe` / `python3.exe`。
4. **网络受限或示范工程下载中断（约 258MB）**：`setup` 开跑前会探测 `registry.npmjs.org`、`pypi.org`、`github.com`，区分 DNS、超时、代理、权限与包缺失；支持 `--proxy <URL>` 透传代理。示范工程支持 HTTP `Range` 断点续传与预计剩余时间显示，中途断开后直接重跑 `node scripts/studio.mjs setup` 或 `node scripts/studio.mjs download-demo` 即可接着下，不会从 0% 重来；也可用 `--skip-demo` 先启动服务，后续再补 `--demo-zip <本地压缩包路径>`。

---

## 2. 克隆仓库并执行首次初始化（Setup）

```bash
git clone https://github.com/Helilyiaan3126/aigc-director-studio.git
cd aigc-director-studio
node scripts/studio.mjs doctor
```

体检通过（`Codex` 标提示属正常，不阻塞）后，执行一键首次安装（自动写入实际 `STUDIO_ROOT` 到 `.env.local`、补齐 macOS 独立 Node/Python、建立 `engine/.venv`、安装工作台依赖，并带速度与剩余时间提示断点续传拉取示范工程到 `STUDIO_ROOT/projects/zhiqing-demo/`）：

- **通用首选（Win / Mac 均可用，免 PowerShell 执行策略问题）**：
  ```bash
  node scripts/studio.mjs setup
  # 沙箱无法写主目录或需要代理时：
  node scripts/studio.mjs setup --studio-root "<可写独立路径>/AIGC-Studio" --proxy "http://127.0.0.1:7890"
  ```
- **Windows (PowerShell)**：`powershell -ExecutionPolicy Bypass -File .\scripts\setup.ps1`
- **macOS / Linux (Terminal)**：`bash scripts/setup.sh`

`setup` 会把进度记在 `.studio-logs/setup-state.json`，中途失败后直接重跑（默认续跑，也可显式加 `--resume`）会跳过已完成项并保留已有依赖；需要重装依赖可加 `--force`（仍绝不覆盖已有 `zhiqing-demo`）。本地已有离线压缩包时可传 `--demo-zip <路径>`。

---

## 3. 注入云端按需自动开机凭据（AutoDL Pro API / 或静态地址）

### 方式 A（推荐，一次配置永久自动开机与空闲 20 分钟停表）
拿到维护者通过微信私发的 `AUTODL_TOKEN` 与主/备实例 ID（如 `pro-xxxxxxxxxxxx`）后，优先用**交互式隐藏输入**或**环境变量/文件**写入 `.env.local`，尽量不要把完整 Token 留在聊天记录或命令行历史里（如曾粘贴进聊天，请通知维护者尽快轮换 Token）：

```bash
# 推荐 1：终端交互隐藏输入（输入时显示星号，不留 shell 历史）
node scripts/studio.mjs set-remote \
  --autodl-primary "<pro-primary-uuid>" \
  --idle-minutes 20 \
  --prompt-token

# 推荐 2：通过临时环境变量写入（适合自动化终端）
# macOS / Linux: AUTODL_TOKEN="<TOKEN>" node scripts/studio.mjs set-remote --autodl-token-env AUTODL_TOKEN --autodl-primary "<pro-primary-uuid>" --idle-minutes 20
# Windows PowerShell: $env:AUTODL_TOKEN="<TOKEN>"; node scripts/studio.mjs set-remote --autodl-token-env AUTODL_TOKEN --autodl-primary "<pro-primary-uuid>" --idle-minutes 20

# 主 + 备实例（也支持 --autodl-token-file <路径> 或 --autodl-token-stdin；旧的 --autodl-token 仍兼容但会打印安全提醒）
node scripts/studio.mjs set-remote \
  --autodl-token-env AUTODL_TOKEN \
  --autodl-primary "<pro-primary-uuid>" \
  --autodl-backup "<pro-backup-uuid>" \
  --idle-minutes 20
```

运行机制与接口（Engine `:8199` 与 Bridge `:17373` 已全链路接入）：
1. **按需自动开机**：引擎执行 `run_job` 发现已配置 `AUTODL_TOKEN` 与实例 ID 时，自动调 AutoDL Pro API `power_on`、轮询 `snapshot` 取得本次动态 `service_6006_domain` 并等到 ComfyUI 6006 `/history` 就绪后直接提交（前提：云端实例须已设好开机自启命令 `/root/start_comfyui_6006.sh`）。
2. **报错绝不关机 + 空闲 20 分钟自动停表**：任务成功且本机无排队任务、同时探测云端 ComfyUI `/queue` 也无他人任务并连续空闲满 `AUTODL_IDLE_SHUTDOWN_MINUTES`（默认 20 分钟）后，后台看门狗自动调 `power_off` 停表；若任务报错或 `submission_uncertain`，立即置 `errorHold=true` 保持开机方便排查。
3. **手动控制口子**：网页首页「云端显卡」卡片及 Bridge/Engine 接口 `GET /api/cloud/status`、`POST /api/cloud/wake`、`POST /api/cloud/sleep`（本地或远端 `/queue` 有任务时返回 HTTP 409 防误关）。

### 方式 B（备用：仅使用临时静态 ComfyUI 6006 地址）
```bash
node scripts/studio.mjs set-remote --primary "https://<primary-host>:8443" --backup "https://<backup-host>:8443"
```
如果维护者额外给了可选访问口令，可追加 `--token "<token>"`（默认直连 AutoDL 6006 留空即可）。

---

## 4. 接驳工作台 MCP 与加载唯一技能 `skills/h3`

### 4.1 注册标准 stdio MCP（推荐）
工作台 Bridge 通过 `workbench/bridge/src/mcp.ts` 提供 7 个标准 stdio MCP 工具（`workbench_get_digest`、`workbench_get_annotation`、`workbench_get_canvas`、`workbench_apply_canvas_ops`、`workbench_update_video_card`、`workbench_resolve_annotation`、`workbench_wait_for_annotation`）。

运行一键脚本生成或写入客户端配置（可先加 `--dry-run` 预览）：

```bash
# 查看标准 JSON 配置片段（通用）
node scripts/install-mcp.mjs --client print

# 按当前宿主选择其一写入（支持 codex / t3 / cursor / trae / workbuddy）
node scripts/install-mcp.mjs --client codex
node scripts/install-mcp.mjs --client t3
node scripts/install-mcp.mjs --client cursor
node scripts/install-mcp.mjs --client trae
node scripts/install-mcp.mjs --client workbuddy   # 写入 ~/.workbuddy/mcp.json
```

> **权限不足自动降级**：若沙箱拦截写入 `~/.codex/config.toml` 或客户端配置文件，脚本会明确提示「权限不足，无法写入配置」，并自动打印脱敏后的完整 JSON（Codex/T3 同时给出可直接粘贴的 TOML 片段），手动复制进客户端设置即可。
> **实测状态说明**：Codex 与 T3 Code 的 stdio MCP 路径已在维护者环境验证通过；Cursor、TRAE、腾讯 WorkBuddy 按公开标准 MCP 配置文件位置提供自动生成，暂未在全部客户端上做冷机实测。若客户端版本更新导致路径变化，使用 `--client print` 复制 JSON 到客户端设置里即可。
> **普通聊天版豆包**（网页/App 纯对话版）无法连接本地 `127.0.0.1` 与 stdio MCP，不支持本工作台联动。

### 4.2 无 MCP 的纯终端 Agent 替代方案
如果你的运行环境不支持 MCP，但能执行本地终端命令，直接使用仓内内置 CLI（与 7 个 MCP 工具等价，直连 `http://127.0.0.1:17373`）：

```bash
node scripts/workbench-cli.mjs health
node scripts/workbench-cli.mjs projects
node scripts/workbench-cli.mjs digest zhiqing-demo
node scripts/workbench-cli.mjs annotation zhiqing-demo A01
node scripts/workbench-cli.mjs resolve zhiqing-demo A01 "已按批注修改提示词"
```

### 4.3 加载唯一提示词技能
本仓只外发一套已适配好友版的最新 V4 官方机械忠实版 MiniMax H3 技能（含 Codex 优先路由、7 套启用主力 / 19 套配方选型与按需导演物理手册）：
- 入口文件：`skills/h3/SKILL.md`
- 按需附页：`skills/h3/references/modes-and-tags.md`、`skills/h3/references/director-craft.md`、`skills/h3/references/workbench-and-profiles.md`

将 `skills/h3` 链接或复制到当前客户端的技能目录（或每次写/改 H3 分镜前直接读取 `skills/h3/SKILL.md`）；给朋友直接粘贴转发的一站式装机启动词见 `docs/FRIEND_START_PROMPT.txt`。

### 4.4 Codex 宿主专属：确认内置生图口子与默认路由（必检）
只要朋友电脑上安装的是 **Codex**（或能在本机执行 `codex` CLI），工作台已预留「无限画布 / 生图台 → Bridge `codex_builtin_image` → 本机 Codex 内置 `image_generation`」直连通道。**安装时务必核对并遵守以下规则**：

1. **检查本机 Codex 与生图特性是否就绪**：
   ```bash
   codex --version
   codex features list | grep image_generation
   ```
   正常应看到 `image_generation` 为启用状态（`true`）；若用户尚未登录 Codex，请引导先完成一次 `codex login`。
2. **确认工作台默认把生图路由到 Codex（绝不误烧云端显卡）**：
   - Bridge 在 `codex` 可用时，会自动把 `codex_builtin_image`（**Codex 内置生图（默认 · 免云端显卡）**）排在 `/api/engine/profiles` 首位，并令前端无限画布 / 生图工作台初次加载时自动默认选中它。
   - **操作铁律**：只要能调用 Codex 内置生图，静态生图、改图、角色/场景定妆图**一律走 Codex，不要发往云端 AutoDL 显卡**；只有当本机未装/未登录 Codex，或用户明确要求用 H3 Image 时，才切换云端 `h3_image_t2i` / `h3_image_edit`。
   - 若外部 Codex 对话直接用内置 `image_generation` 生出图片，请落盘到 `STUDIO_ROOT/projects/<projectId>/assets/generated/` 后通过 `workbench_apply_canvas_ops`（附带 `studioAssetRelPath`）贴回无限画布。
3. **可选微调项（`.env.local`）**：
   - `CODEX_IMAGE_ENABLED=auto`（默认自动检测本机 `codex`；写 `false` 可强制关闭）
   - `CODEX_BIN=`（当 `codex` 不在系统默认 `PATH` 时填入绝对路径）
   - `CODEX_IMAGE_MODEL=`（留空沿用用户 `~/.codex/config.toml` 默认模型）

---

## 5. 启动、健康验收与停止

### 启动全部本地服务（Engine `:8199` + Bridge `:17373` + Web `:17372`）
- Windows：`.\scripts\start.ps1`
- macOS / Linux：`bash scripts/start.sh`
- 通用：`node scripts/studio.mjs start`

启动脚本会自动：
1. 注入 `PYTHONUTF8=1` 与 `PYTHONIOENCODING=utf-8`；
2. 做一次超时 3 秒内的远端版本轻检查（仅提示，不中断、不覆盖）；
3. 依次启动并检查 Engine、Bridge、Web 健康状态，写入 `.studio-runtime.json`；
4. 输出本地访问地址：
   - 嵌入直达模式（建议放在客户端右侧浏览器面板）：`http://127.0.0.1:17372/embed`
   - 完整总控台：`http://127.0.0.1:17372`

### 验收连通性（必跑一步）
```bash
node scripts/studio.mjs health
```
确认以下五项均正常：
1. `engine (:8199)` 返回健康状态，且列出当前默认启用的云端主力 profiles（默认 7 套：480P / 768P / 1080P(默认2K) 多图参考 U32、首尾帧生视频（尾帧可选）、独立 2K 清晰度超分、云端 H3 文生图/改图）；
2. `bridge (:17373)` 返回健康状态，且 `projects` 列表包含 `zhiqing-demo`；
3. `web (:17372)` 可正常访问且 `/studio-api/health` 代理通畅；
4. `remote_comfy` 主地址（及可选备地址）连通性状态清晰（只打印脱敏摘要，不回显口令）；
5. 若宿主为 Codex 或已装 `codex` CLI，终端需打印 `codex_image 可用（默认优先 · 免云端显卡）`，且确认 `/api/engine/profiles` 返回 `defaultImageProfileId: "codex_builtin_image"`。

### 停止服务
- Windows：`.\scripts\stop.ps1`
- macOS / Linux：`bash scripts/stop.sh`
- 通用：`node scripts/studio.mjs stop`

---

## 6. 无损更新流程（网页自动一键更新 + 终端命令）

### 方式 A：网页端内置自动检测与「一键更新并重启」（推荐）
1. Bridge 提供 `GET /api/system/update-status`（默认 10 分钟检查缓存，`?force=1` 强制检查）与 `POST /api/system/update`。
2. 工作台顶栏检测到远端更新时会提示「发现工作台新版本」，首页「本地服务」卡片右上角也提供「检查更新」触发按钮。
3. 点击「一键更新并重启」后，Bridge 会先校验当前由 `studio.mjs start` 拉起、Engine `GET /api/jobs` 无 `queued`/`running` 任务且 Git 跟踪区干净，再脱离启动独立进程执行 `node scripts/studio.mjs update --force-stop --restart --delay-ms 500`；界面、后台引擎/Bridge 与 `skills/h3` 一并升级并自动重启刷新，**严格不碰 `.env.local` 与 `STUDIO_ROOT`**。

### 方式 B：AI 助手或终端手动更新
1. 先询问用户或检查 `http://127.0.0.1:8199/api/jobs` 确认**没有正在运行中的生成任务**；
2. 执行无损更新与自动重启命令（Windows 下由 `studio.mjs` 统一执行同样有效）：
   - 通用（一步完成安全停止、拉取、依赖增量更新与重启）：`node scripts/studio.mjs update --force-stop --restart`
   - 或先停止服务后再运行平台脚本：`.\scripts\update.ps1`（Windows）/ `bash scripts/update.sh`（macOS / Linux），完成后再运行启动脚本。
3. 更新只对本程序仓执行 `git pull --ff-only` 并在依赖变动时增量安装，**严格不碰 `.env.local`、不碰 `STUDIO_ROOT`、不覆盖任何已有项目或 `zhiqing-demo`**。

---

## 7. 常见故障定位

- **一键收集脱敏诊断信息（排障首选）**：
  ```bash
  node scripts/studio.mjs diagnose
  ```
  一次性输出系统版本、Node/Python/工具链、端口占用进程、服务健康状态、脱敏配置摘要、三份日志最后 50 行（自动过滤 Token、实例 ID 与远端地址）以及修复建议，可直接复制发给维护者。
- **Web 启动失败或部分启动**：`start` 遇到任意服务（如 Web）启动失败时，会直接打印日志根因诊断并自动回滚清理已启动的 Engine 与 Bridge，不留残留占用端口；若刻意要保留后台服务排查，可传 `node scripts/studio.mjs start --keep-partial`，事后用 `node scripts/studio.mjs stop` 清理。
- **端口冲突（17372 / 17373 / 8199 被占用或无权探测）**：`doctor` 会区分「当前工作台运行中」「外部进程占用（含 PID 与进程名）」和「沙箱无权监听本地端口」。若确实被其他软件占用，在 `.env.local` 修改 `WORKBENCH_WEB_PORT`、`WORKBENCH_BRIDGE_PORT`、`H3_ENGINE_PORT` 后重启即可。
- **提交任务提示 `submission_uncertain`**：说明请求已发往云端但在等回执时网络断开；为防重复计费，引擎不会自动重提，请先联系维护者或在云端确认是否已在排队，再决定是否重新提交。
- **云端地址不可达**：AutoDL 实例关机重开后 6006 公网地址可能变化；若使用静态地址模式，向维护者确认最新地址并用 `set-remote` 更新 `.env.local` 后重启引擎即可。
