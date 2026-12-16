# AIGC Director Studio · Agent 部署、本机 Tela 装配、MCP 接驳与无损更新指南

本指南面向**替用户执行本地安装与运维的 AI Agent**（`v1.1.0` 起适用于 `main` 与所有发布版本）。所有步骤均可直接在终端执行，支持 Windows 10/11 与 macOS。

---

## 0. 运行红线（执行前必读）

1. **免 Token 本机优先、严防误扣费**：`FEATURE_LOCAL_GPU` 在 `.env.example` 与引擎默认均为 `true`；同时云端凭据、实例 UUID 与 6006 URL 全部留空。只要用户未主动提供自己的云端凭据，**严禁从任何地方写入或推断维护者的 AutoDL Token/网址**，确保云端通道始终锁定在零资费状态。
2. **本机 Tela 按硬件准入，不强塞弱卡**：安装和探测由仓库统一模块 `engine/src/local_hardware.py` 与 `scripts/lib/local-runtime.mjs` 执行。弱配置电脑（非 NVIDIA 独显、`< sm_86`、显存 `< 10 GB` / 9800 MiB、或系统内存 `< 24 GB` / 22 GB）自动判定为 `unsupported`，跳过 ~56.3 GiB 大模型下载并在工作台界面整块灰置。
3. **程序与创作数据物理隔离**：
   - 程序仓：本仓库目录，可随时安全更新；本机自动安装的 `Tela v0.5.22` 二进制保存在 `.studio-tools/tela/`（Git 忽略）。
   - 用户创作目录：`STUDIO_ROOT`（默认 `~/AIGC-Studio`），**任何更新操作严禁覆盖或清空此目录**。
4. **凭据只写 `.env.local`**：所有路径与用户可选传入的凭据仅能写入 `.env.local`（已 `.gitignore`），严禁提交 Git 或在终端/日志回显完整密钥。
5. **Windows 中文编码**：所有启动入口已内置 `PYTHONUTF8=1` 与 `PYTHONIOENCODING=utf-8`；直接调 Python 时也须先设好这两个环境变量，并优先通过 `node scripts/studio.mjs ...` 绕开 PowerShell 执行策略限制。

---

## 1. 环境前置体检（`doctor` 起手）与自动补齐

```bash
node scripts/studio.mjs doctor
# 若尚未确认 Node.js 是否安装：
# Windows: powershell -ExecutionPolicy Bypass -File .\scripts\doctor.ps1
# macOS / Linux: bash scripts/doctor.sh
```

| 依赖项 | 最低与推荐版本 | Windows 安装命令（`winget`） | macOS 安装命令（`brew`） | 说明 |
|---|---|---|---|---|
| **Git** | >= 2.30 | `winget install -e --id Git.Git` | `brew install git` | 拉取仓库与无损更新必需 |
| **Node.js** | >= 22.6（推荐 >= 22.18 LTS） | `winget install -e --id OpenJS.NodeJS.LTS` | `brew install node@22` | 22.18+ 原生支持运行 `.ts` |
| **Python** | >= 3.10（推荐 3.12） | `winget install -e --id Python.Python.3.12` | `brew install python@3.12` | 创建 `engine/.venv`、运行调度器与硬件探针 |
| **ffmpeg** | 任意现代发行版 | `winget install -e --id Gyan.FFmpeg` | `brew install ffmpeg` | 本机 Tela 合成带音轨视频必需（`setup-local` 缺失时给提示） |
| **Codex CLI** | 可选 | `npm install -g @openai/codex` | `npm install -g @openai/codex` | 已装且登录后生图默认走本机免显卡；**未装绝不阻塞** |

### 常见裸机排障要点
1. **macOS 应用内签名 Node**：如客户端自带 Node 在 `/Applications/*.app/Contents/...`，`doctor` 会告警，`setup` 会自动定位或安装独立 Node 22 LTS 至 `.studio-tools/node/` 并写入 `STUDIO_NODE_BIN`。
2. **默认 `~/AIGC-Studio` 沙箱 `EPERM`**：传 `--studio-root "<可写目录>/AIGC-Studio"` 即可持久化进 `.env.local`。
3. **Windows 微软商店占位假 Python**：如命中 `WindowsApps\python.exe`，安装官方 Python 3.12 并在系统「应用执行别名」关闭 `python.exe` / `python3.exe`（或由 `setup` 自动走独立解释器）。

---

## 2. 本机硬件分级标准与 `setup` / `setup-local` 自动部署

`doctor`、`setup` 与 `setup-local` 都会调用同一套分级判断逻辑（`engine/src/local_hardware.py` 与 `scripts/lib/local-runtime.mjs`）：

| 档位（`tier`） | 准入条件 | 开放本地分辨率 | Offload 级别 | Win 显存预算 |
|---|---|---|---|---|
| `unsupported` | 非 Windows/Linux x64、非 NVIDIA GPU、computeCap `< 8.6`、显存 `< 9800 MiB` 或内存 `< 22 GB` | `none`（全部灰置） | `unsupported` | 跳过本地下载 |
| `tier_480p_offload` | RTX 30xx+，`9800..11499 MiB` + `>=22 GB` RAM，或 `11500..13499 MiB` + `22..28.9 GB` RAM | `480p` | `moderate`（中度） | `8gb` |
| `tier_768p_offload` | `11500..13499 MiB` + `>=29 GB` RAM，或 `>=13500 MiB` + `22..28.9 GB` RAM | `480p`, `768p` | `moderate`（中度） | 低于 13500 MiB 用 8gb，其余 auto |
| `tier_16gb_sweetspot` | `13500..21999 MiB`（约 16GB）+ `>=29 GB` RAM | `480p`, `768p`, `1080p`（1080P 宜短镜） | `light`（轻度） | `auto` |
| `tier_24gb_full` | `>=22000 MiB`（24GB+）+ `>=29 GB` RAM | `480p`, `768p`, `1080p` | `none`（常驻） | `auto` |

### 执行初始化（含本机 Tela 自动装配 + 示范工程）
```bash
git clone https://github.com/Helilyiaan3126/aigc-director-studio.git
cd aigc-director-studio
node scripts/studio.mjs doctor
node scripts/studio.mjs setup
```

`setup` 会按序自动完成：`engine` venv -> `bridge` 依赖 -> `web` 依赖 -> **`local`（本机 Tela 探测与安装）** -> **`demo`（`zhiqing-demo` 断点续传）**：
- 若硬件判定为 `unsupported`：`local` 记为 `skipped` 并输出中文硬件说明，不占用任何模型磁盘。
- Tela v0.5.22 根据 NVIDIA 驱动自动选择安装包，580 及以上使用 cu134，其他版本或探测失败时使用 cu128。可用 TELA_CUDA=cu134 或 cu128 指定。已有 FP16 视频 VAE 时自动使用，TELA_VIDEO_VAE_DEC=int8 可关闭此行为。首次安装不下载额外的 VAE 或超分模型。
- 若硬件达标：`setup` 自动下载 `sfumato-ai/tela` **`v0.5.22`** 并做 **SHA-256 严格校验**，存入 `.studio-tools/tela/` 与 `.env.local` 的 `TELA_BIN`；自动探测已有 `~/.tela/models`、`~/ComfyUI/models` 或 `.studio-tools/tela-models` 中已下载的模型避免重复拉取；前置校验可用空间（`缺失权重总字节 + 融合产物 + 4 GiB 余量`，完整 7 个权重共 60,416,774,426 字节 ≈ 56.27 GiB，480P 融合产物另占约 11 GiB）；依次从 `hf-mirror.com` / `huggingface.co` 断点续传并校验精确字节大小。
- 本机安装后从 INT4 FL2VA 和 Ref2VA 离线融合默认 480P 底模。已有两份 INT8 源权重时会同时生成 768P / 1080P 共用底模，另占约 19.5 GiB。手动融合可运行 `python scripts/autodl/merge_tela_hybrid.py "<模型目录>/diffusion_models"`，单档可加 `--variant int4` 或 `--variant int8`。AutoDL 装机和补丁需将该脚本与 Shell 脚本放在同一目录，生成文件保存在数据盘。
- **常见参数组合**：
  - 换到空间大的硬盘放模型：`node scripts/studio.mjs setup --models-dir "D:\TelaModels"`
  - 先拉好界面与示范工程，模型稍后再下：`node scripts/studio.mjs setup --skip-local-models`（或 `--skip-local`）
  - 事后随时断点补齐或续传 Tela 与 7 模型：`node scripts/studio.mjs setup-local [--models-dir "D:\TelaModels"] [--hf-endpoint URL] [--proxy URL] [--skip-models]`
  - 国内网络代理：`--proxy "http://127.0.0.1:7890"`；自定义 HF 镜像：`--hf-endpoint "https://hf-mirror.com"`

> 若本机 Tela 二进制或模型下载因网络/磁盘暂时中断，`setup` 会将其记为 `deferred` 保留进度并在 `.studio-models/.part` 留存断点，不会影响 `zhiqing-demo` 安装；用户后续直接重跑 `setup-local` 即可续传。

---

## 3. （可选）写入自有云端按需开机或静态 6006 配置

**无 Token 时严格不执行这一步**。只有当用户自己提供了 AutoDL Token + 实例 UUID 或 6006 地址时，才使用 `set-remote` 写入 `.env.local`（优先推荐 `--prompt-token` 终端隐藏输入或临时环境变量）：

```bash
# 方式 A：AutoDL Pro API 按需开机 + 空闲 20 分钟自动停表（错误自动保机）
node scripts/studio.mjs set-remote \
  --autodl-primary "<pro-primary-uuid>" \
  [--autodl-backup "<pro-backup-uuid>"] \
  --idle-minutes 20 \
  --prompt-token

# 方式 B：静态 6006 ComfyUI 网址
node scripts/studio.mjs set-remote --primary "https://<primary-host>:8443" [--backup "https://<backup-host>:8443"] [--token "<token>"]
```

---

## 4. 接驳工作台 MCP 与加载唯一技能 `skills/h3`

### 4.1 注册 7 工具 stdio MCP
```bash
node scripts/install-mcp.mjs --client print              # 查看通用 JSON 配置
node scripts/install-mcp.mjs --client t3                 # 写入 T3 Code
node scripts/install-mcp.mjs --client codex              # 写入 Codex CLI
node scripts/install-mcp.mjs --client cursor|trae|workbuddy
```
无 MCP 环境时改用等效终端 CLI：`node scripts/workbench-cli.mjs <health|projects|digest|annotation|resolve> ...`。

### 4.2 加载唯一提示词技能 `skills/h3`
- 入口：[skills/h3/SKILL.md](skills/h3/SKILL.md)
- 按需附页：[skills/h3/references/modes-and-tags.md](skills/h3/references/modes-and-tags.md)、[skills/h3/references/director-craft.md](skills/h3/references/director-craft.md)、[skills/h3/references/workbench-and-profiles.md](skills/h3/references/workbench-and-profiles.md)

### 4.3 Codex 内置生图确认
如果用户本机已安装并登录 `codex`，`Bridge` 会自动将 `codex_builtin_image` 设在生图清单首位，静态生图与改图一律走 Codex（绝不误占云端/本地视频显卡）；如未安装且未配云端，需有本地 ComfyUI `:8189` 或显式另配云端后才会走 `h3_image_t2i` / `h3_image_edit`。

---

## 5. 启动、验收、协同局域网模式与无损更新

```bash
node scripts/studio.mjs start            # 启动 Engine (:8199) + Bridge (:17373) + Web (:17372)
node scripts/studio.mjs start --lan      # 可选：局域网多人协同模式（写管理接口仍强制仅限主机本机访问）
node scripts/studio.mjs health           # 验收 3 服务、Codex 生图、本机硬件/Tela 与云端状态
node scripts/studio.mjs status           # 查看当前详细配置、硬件分级与 Missing Models
node scripts/studio.mjs diagnose         # 生成完全脱敏的一键故障诊断包
node scripts/studio.mjs stop             # 安全停止全部服务
```

验收应核对以下要点：
1. `engine`、`bridge`、`web` 均在线；`status` 清晰显示 `FEATURE_LOCAL_GPU=true`、`localHardware.tier` 与 `TELA_BIN` / `TELA_MODELS`（7/7 已就绪，或弱配置提示原因，或给出 `setup-local` 续传指令）；
2. 未填云端凭据时，`status` / `doctor` 明确提示「未配置（无 Token 不产生云端资费）」，前端首页并列显示本机显卡卡片与「未配置（无 Token 不扣费）」云端卡片，`GET /api/targets` 返回 `features.cloudConfigured: false` 且 `GET /api/profiles` 返回全部 8 套开放工作流的 `localReady` / `localSupported` / `localReason` / `runnable`；
3. 如使用自建或现有 ComfyUI（默认 `:8188` 视频 / `:8189` 生图），引擎会在未配云端时自动放行连通的 `8188/8189`，未运行则提示改选本机 Tela 工作流或配置云端 Token（可用 `LOCAL_COMFY_VIDEO_URL=off` 关闭某端探测）。

### 无损更新
- 确认 `http://127.0.0.1:8199/api/jobs` 无 `queued`/`running` 任务后，在网页顶栏点「一键更新并重启」，或执行：
  `node scripts/studio.mjs update --force-stop --restart`
- 严格保留 `.env.local`、`STUDIO_ROOT` 内作品及 `.studio-tools` / `TELA_MODELS` 本机大模型。
