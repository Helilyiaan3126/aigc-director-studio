# 更新日志 (`CHANGELOG.md`)

本文件按时间倒序记录 `aigc-director-studio` 的核心功能演进与发版记录。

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
