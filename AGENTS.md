# AIGC Director Studio · 仓内 Agent 协作约定

本文件约束在本仓库内协助用户部署、创作、审片和更新的 AI Agent。

## 1. 目录与数据边界
- **本仓库目录**只放程序代码、脚本、工作流定义和技能文档；**不要**把用户创作项目放进本仓库。
- **用户创作数据**存放在独立的 `STUDIO_ROOT`（默认 `~/AIGC-Studio`，可由 `.env.local` 覆盖）。执行安装、启动或更新时，严禁清空、覆盖或删除用户已有项目及 `zhiqing-demo`。
- **云端地址、实例 ID 与口令**只能保存在根目录 `.env.local`（已被 `.gitignore` 忽略）。严禁把真实 AutoDL Token、实例 UUID、6006 域名、API Key 或个人邮箱写入任何被 Git 跟踪的文件，也不要在终端回显完整口令或 Token。

## 2. 写 MiniMax H3 分镜提示词
- 唯一准绳：[skills/h3/SKILL.md](skills/h3/SKILL.md)（按需附页见 `skills/h3/references/`，含 `modes-and-tags.md`、`director-craft.md`、`workbench-and-profiles.md`）。
- 视频提示词必须严格使用官方六段式（Ref2VA）或官方三段式 + 对齐头行（T2VA/I2VA/FL2VA/L2VA）、`<Picture N>` / `<Subject N>` 持续点名、以及 `<d>[Chinese]...</d>` 对白标记；U32 三档多图参考均采用 Cobijada 混合底座，支持可选 `first_frame` / `last_frame` 首尾帧像素锚定且不占用 `<Picture 1..N>` 编号（留空退化为纯多参）；常规 5–8 秒单镜约 350–700 汉字，15 秒多切镜复杂叙事按复杂度弹性放宽（一般不超过 1,400 汉字），不机械卡死字数；严禁夹带画幅/帧率等引擎参数、细碎摩擦噪词或静止锁死词。静态生图/改图直接写简洁自然语言（`h3_image_edit` 多图正文写无尖括号 `Picture 1`、`Picture 2`），绝不套用视频六段式。

## 3. 工作台画布与批注联动
- 优先使用已注册的 `aigc-workbench` stdio MCP 7 工具；若当前宿主无 MCP，改用 `node scripts/workbench-cli.mjs ...`。
- 每轮先调 `workbench_get_digest` 拉取摘要，不倾倒整张画布 JSON；遇到局部框选批注先调 `workbench_get_annotation` 看图定位；修改完毕回写状态 `awaiting_review` 交用户确认。

## 4. 部署与更新
- 首次部署、微信凭据注入、MCP 接驳和无损更新一律按 [docs/AGENT_DEPLOY_GUIDE.md](docs/AGENT_DEPLOY_GUIDE.md) 执行；给朋友发的完整装机启动提示词模板见 [docs/FRIEND_START_PROMPT.txt](docs/FRIEND_START_PROMPT.txt)。
- 更新前须确认 `http://127.0.0.1:8199/api/jobs` 无运行中任务，绝不中途强杀出片进程；网页顶栏点击「一键更新并重启」或运行 `node scripts/studio.mjs update --force-stop --restart` 会自动完成任务检查、同步拉取界面/后台/技能并安全重启。

## 5. 生图优先策略（Codex 优先，绝不空占云端显卡）
- 只要当前运行环境为 Codex 或本机检测到 Codex CLI（`codex_image` / `codex_builtin_image` 可用），**所有静态生图、参考改图与局部重绘一律默认走 Codex 内置生图，绝不占用云端 AutoDL 显卡**；云端 GPU 默认仅承接视频生成（`cloud_u32_768p` / `cloud_u32_480p` / `cloud_u32_1080p` / `fl2va_8step`）与 2K 超分（`relayvsr_2k`）。
- 仅在以下两种情况回退到云端 `h3_image_t2i` / `h3_image_edit`：（1）本机未安装或未登录 Codex CLI / 内置生图不可用；（2）用户在当前轮次显式指定改用云端 `H3 Image`。
- 画布侧预设 `studio-image-default-preset` (`codex-first-v1`) 与 Bridge 接口 `/api/engine/profiles` 会自动把 `Codex 内置生图（默认 · 免云端显卡）` 设为首位；若由外部 Codex 对话直接调内置 `image_generation` 生图，须将成片存入 `STUDIO_ROOT/projects/<projectId>/assets/generated/<filename>.png`，并通过 `workbench_apply_canvas_ops` (`nodeType: "image"`, `metadata.studioAssetRelPath`) 回写无限画布。
