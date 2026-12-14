# 更新日志 (`CHANGELOG.md`)

本文件按时间倒序记录 `aigc-director-studio` 的核心功能演进与发版记录。

## [1.1.0] - 2026-12-14

### Added
- **原生本机部署与硬件五档准入（零 Token 可直接跑通本机）**：
  - `FEATURE_LOCAL_GPU` 在 `main` 与所有版本默认开启（`true`）；新增 `engine/src/local_hardware.py` 与 `scripts/lib/local-runtime.mjs` 统一完成 NVIDIA GPU / 算力架构 (`sm_86+`) / 显存 / 系统内存分级探测：
    - `unsupported`（`< sm_86`、显存 `< 10 GB`、内存 `< 24 GB` 或非 NVIDIA）：自动跳过 54 GiB 权重下载，并在工作台将本机选项整卡灰置、展示硬件原因；
    - `tier_480p_offload`（放行 480P，Win `8gb` 中度 Offload）、`tier_768p_offload`（放行 480P/768P，中度 Offload）、`tier_16gb_sweetspot`（放行 480P/768P/1080P，Win `12gb` 轻度 Offload）、`tier_24gb_full`（>=24 GB 显存全常驻零 Offload）。
  - `node scripts/studio.mjs setup` 与新增独立命令 `node scripts/studio.mjs setup-local` 会在硬件达标时自动下载并校验 `sfumato-ai/tela` `v0.4.10` SHA-256，断点续传 7 个官方公共 W4A8 模型（约 54 GiB，含 4 GiB 磁盘余量前置校验与已有目录复用）。
- **无 Token 云端资费隔离与前端状态总览**：
  - `.env.example` 与发布包严格保持云端 Token、UUID、6006 地址全空，避免朋友误刷维护者云端余额；`release-check` 新增对 `.env.example` 凭据留空与 `FEATURE_LOCAL_GPU=true` 的自动拦截校验。
  - 工作台首页新增「本机显卡（Tela / 本地算力）」与「云端显卡（按需 Token / 6006）」并列卡片，按硬件分级与模型/Token 就绪态对视频工作流、执行显卡和图生视频「转视频」入口精准灰置，并在客户端和引擎双侧拦截未配置 Token 下的旧云端卡片派发/重抽。
- **小团队协同与画布防丢失重构（合并自 `feat/solo-team-ux-and-perf`）**：
  - 支持 Bridge SSE 在线协作感知（`PresencePill`、`--lan` 局域网安全访问与主机写操作隔离）、画布防旧版本静默覆盖校检、选项卡状态隔离、拖拽框选局部平滑渲染、`Cmd/Ctrl+K` 跳镜定位与拉片 A/B 对比同步，以及 T3 worktree 启动脚本 `--lan` 透传修复。

### Changed
- `engine/src/compiler.py` 与工作台新建视频卡默认在本地 Tela 硬件及模型就绪时优先选用 `tela_w4a8_pika_480p`（否则回退至可用工作流或 `cloud_u32_768p`）；9+3 全量工作流在无本地权重与未给 Token 情况下清晰呈现状态与禁用提示。
- 同步更新无 Token 安装启动词、交互教程网页与 AI 部署指南至 `v1.1.0`。

## [1.0.2] - 2026-12-10

### Changed
- 重构协作者离线手册 [docs/SHORT_DRAMA_PLAYBOOK.html](docs/SHORT_DRAMA_PLAYBOOK.html) 为“左屏 AI 副导演 + 右屏工作台”人机协作主线：
  - 将界面说明大幅精简为 3 张核心速览图（点击放大），把重心全部交给真实的 5 拍人机交互拍片流程（每拍给出你做什么、对 AI 说什么的一键复制话术、AI 自动干什么与验收检查点），突出画布右键圈选批注让 AI 精准局部返工的核心用法；
  - MiniMax 8 大翻车急救卡全部补充“直接发给 AI 的修片口令”，整包体积进一步压至约 810 KB。

## [1.0.1] - 2026-12-10

### Added
- 新增面向小白协作者与抽卡师的离线单文件交互手册 [docs/SHORT_DRAMA_PLAYBOOK.html](docs/SHORT_DRAMA_PLAYBOOK.html)（含最新 `main` 实机圈注截图、`zhiqing-demo` 真实美术素材拆解、6 个核心术语白话词贴、9+3 档位选型、MiniMax 8 大翻车急救卡与 `diagnose` 脱敏报障 SOP）。
- 新增仓库根目录正式版本演进记录 `CHANGELOG.md`，并在 `README.md` 文档索引中补充入口。

### Fixed
- 串行化同画布并发写入（PR #3），修复切换项目时分镜节点静默丢失的问题。

### Changed
- 同步 `skills/h3` 附页至 **v2.1**：
  - `director-craft.md` 新增多轮改稿投云前四处高频穿帮核对清单（首帧左右手/门轴方向核实、1:1 同构清除冲突运镜词、避免重复塞画风锚、清除无涉水场景残留水声词）。
  - `modes-and-tags.md` 新增首尾帧 1:1 同构禁冲突运镜红线，以及静态首帧合图禁机位死锁规则（防止空景与角色参考合成出现人物贴纸感）。

## [1.0.0] - 2026-12-07

### Added
- **9+3 统一工作流与单口 6006 边车网关**：
  - 主力视频工作流收敛为 3 组 × 3 档共 9 套（U32 多图参考 480P/768P/1080P、Tela W4A8+Pika 极速多图 480P/768P/1080P、Tela W4A8 8-step 极速首尾帧 FL2VA 480P/768P/1080P），配套 3 套辅助件（2K 超分、云端备用文生图/改图）。
  - 新增云端 `6006` 统一边车网关与 INT8 运行时适配，合并 ComfyUI 与 Tela 队列状态并自动互清显存；AutoDL 多槽支持 `manualOnly` 防误唤醒与按档位兜底链路由。
- **Pro / Friend 双版本与唯一本机开关**：
  - 引入 `FEATURE_LOCAL_GPU` 单一特性开关统一收口 `local:video`、`local:image`、`local:tela` 三条本机通道；好友版默认零模型权重、零 SSH 干扰，开启后同一套菜单即可切换本机运行。
  - 新增可视化工作流管理、Git 分支沙盒一键启动器（`scripts/branch-launcher.mjs`）及 T3 Code worktree 项目脚本入口。
- **画布 v2 极简审片界面与实时进度反馈**：
  - 落地 `canary/canvas-v2` 极简节点、右侧检查器、双轨划词批注与展开全览视频审阅卡，合并生成进度条与断线/失败恢复提示。
  - 新增 `workbench/bridge/pnpm-lock.yaml` 固化依赖解析，并加固 Windows / macOS 跨平台安装、脱敏诊断（`diagnose`）与发版体检（`release-check`）。

### Fixed
- 修复 `patch_cloud_assets.sh --sync-gateway` 误自杀进程问题。
- 修复图生视频快捷流转未指向现役 `tela_fl2va_w4a8_768p` 档位的问题，并在 6006 网关诊断中透出 Tela HTTP 错误详情。
- 移除废弃的 Grok 渠道与无效 `ref_image_size: original` 枚举，补全 AutoDL 共享池 0 字节底模校验哈希。

## [0.3.0-dev.1] - 2026-12-05

### Added
- 集成统一生成进度面板与错误恢复机制，覆盖画布节点、图片与视频视图。
- 简化划词批注流程，支持文本选区锚定与右键贴坐标快速批注。
- 同步统一 `h3` v2 提示词技能（含画布拓扑先行红线与按需附页）。

## [0.1.0] - 2026-12-04

### Added
- 首次发布 **AIGC Director Studio（好友版）** 基线：无限画布前端、本地 Bridge（含 Codex 内置生图与 7 工具 stdio MCP）、纯 HTTP 远端 MiniMax H3 引擎与示范工程断点续传安装流程。
