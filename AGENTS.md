# AIGC Director Studio · 仓内 Agent 协作约定

本文件约束在本仓库内协助用户部署、创作、审片和更新的 AI Agent。

## 1. 目录与数据边界
- **本仓库目录**只放程序代码、脚本、工作流定义和技能文档；**不要**把用户创作项目放进本仓库。
- **用户创作数据**存放在独立的 `STUDIO_ROOT`（默认 `~/AIGC-Studio`，可由 `.env.local` 覆盖）。执行安装、启动或更新时，严禁清空、覆盖或删除用户已有项目及 `zhiqing-demo`。
- **云端地址、实例 ID 与口令**只能保存在根目录 `.env.local`（已被 `.gitignore` 忽略）。严禁把真实 AutoDL Token、实例 UUID、6006 域名、API Key 或个人邮箱写入任何被 Git 跟踪的文件，也不要在终端回显完整口令或 Token。

## 2. 写 MiniMax H3 分镜提示词
- 唯一准绳：[skills/h3-prompt-writing/SKILL.md](skills/h3-prompt-writing/SKILL.md)（内含 MiniMax H3 原厂官方指南原文：[references/base-en.txt](skills/h3-prompt-writing/references/base-en.txt) 与 [references/ref-en.txt](skills/h3-prompt-writing/references/ref-en.txt)；旧二改 `h3` / `h4` 技能已退役归档）。
- 视频提示词严格按官方指南输出六段式（Ref2VA / Hybrid）或三段式 + 对齐头行（T2VA/I2VA/FL2VA/L2VA），保持 `<Picture N>` / `<Subject N>` / `<Video N>` / `<Audio N>` 与实际槽位一对一对应以及 `<d>[Chinese]...</d>` 对白标记；**不设机械字数上限**，以具体可视的画面、动作因果、空间方位与同步实音为准，不复读参考图穿搭、不臆造连续环境白噪。静态生图/改图直接写自然语言，绝不套用视频六段式。

## 3. 工作台画布与批注联动
- 优先使用已注册的 `aigc-workbench` stdio MCP 7 工具；若当前宿主无 MCP，改用 `node scripts/workbench-cli.mjs ...`。
- 每轮先调 `workbench_get_digest` 拉取摘要，不倾倒整张画布 JSON；遇到局部框选批注先调 `workbench_get_annotation` 看图定位；修改完毕回写状态 `awaiting_review` 交用户确认。

## 4. 部署与更新
- 首次部署、微信凭据注入、MCP 接驳和无损更新一律按 [docs/AGENT_DEPLOY_GUIDE.md](docs/AGENT_DEPLOY_GUIDE.md) 执行；给朋友发的完整装机启动提示词模板见 [docs/FRIEND_START_PROMPT.txt](docs/FRIEND_START_PROMPT.txt)。
- 更新前须确认本机内置引擎 `http://127.0.0.1:18199/api/jobs` 无运行中任务，绝不中途强杀出片进程；网页顶栏点击「一键更新并重启」或运行 `node scripts/studio.mjs update --force-stop --restart` 会自动完成任务检查、同步拉取界面/后台/技能并安全重启。

## 5. 生图优先策略与画布拓扑铁律（Codex 优先，严禁绕开画布黑箱偷跑）
- 只要当前运行环境为 Codex 或本机检测到 Codex CLI（`codex_image` / `codex_builtin_image` 可用），**所有静态生图、参考改图与局部重绘一律默认走 Codex 内置生图，绝不占用云端 AutoDL 显卡**；本机及云端 GPU 默认仅承接视频生成（现役 6 套 Tela 主力流：`tela_hybrid_{w4a8_480p,int8_768p,int8_1080p}`、`tela_dub_w4a8`、`tela_extend_w4a8`、`tela_upscale_relayvsr_2x`；ComfyUI U32 与独立 `relayvsr_2k` 仅作隐藏备选）。
- **本机 16GB 与云端视频基线（R22 / R29 实测定调）**：360° 空间控场全线强制 **Hybrid `b25-49`**，严禁裸跑纯 `Ref2VA`；480P 极速粗剪走 `tela_hybrid_w4a8_480p`（Pika 6 步，14.4s 约 2.5m）；**768P 本机 16GB 与云端均默认主选 `tela_hybrid_int8_768p`（Hybrid INT8，四组同参实测全快过 W4A8 5.5%–9.5%）**——普通对白/中景可用零 `pins` Pika 6 步 `:fold`（本机 8s 3.5m / 14.4s 7.4m），情绪近景/握拳特写/落笔签字或带 `pins` 走无 LoRA 20 步（本机 8s 8.6m，14–15s 长镜上云 RTX 5090）。
- 仅在以下两种情况回退到云端 `h3_image_t2i` / `h3_image_edit`：（1）本机未安装或未登录 Codex CLI / 内置生图不可用；（2）用户在当前轮次显式指定改用云端 `H3 Image`。
- **画布拓扑先行，严禁黑箱绕行**：凡在工作台项目中推进的静态生图与参考改图，**严禁绕开画布私下脚本黑箱出图后再往画布贴孤立图片节点**。必须严格遵循以下顺序：
  1. 先通过 `workbench_apply_canvas_ops` 在主画布挂入视觉母标/参考资产（`nodeType: "image"`，带 `studioProjectId` 与 `studioAssetRelPath`）、统一画风头或提示词源头（`nodeType: "text"`）以及对应的生图配置卡（`nodeType: "config"`，`generationMode: "image"`，`model: "engine:codex_builtin_image"`，`engineParams` 写明画幅与质量），并用 `connect_nodes` 建好完整上游连线；
  2. 再严格按画布该 `config` 节点的上游连线、编排词与参数，经 Bridge `POST /api/engine/image-dispatch`（或由用户在画布卡片直接点击生成）执行出片；
  3. 出片完成后，在对应 `config` 卡正右侧挂入成片 `image` 节点（带 `studioProjectId`、`studioAssetRelPath`）并用 `connect_nodes(config -> image)` 建立下游连线，同步更新 `config` 节点状态，完整保留血缘链路与单卡重抽能力。
- 画布侧预设 `studio-image-default-preset` (`codex-first-v1`) 与 Bridge 接口 `/api/engine/profiles` 会自动把 `Codex 内置生图（默认 · 免云端显卡）` 设为首位；若由外部 Codex 对话直接调内置 `image_generation` 临时产图，同样须归档至项目目录并按上述连线关系挂入主画布。

## 6. 研究院官修全史与安全隔离区禁读红线
- **唯一知识真源**：涉及 MiniMax H3 引擎选型、量化与硬件边界、Tela v0.5.22 / ComfyUI 路由、LoRA 与采样参数、历史翻车避坑、以及精品短剧工业化拍法时，一律先查仓内研究院技能 [skills/research/SKILL.md](skills/research/SKILL.md) 及本地官修全史 `research/00-FRAMEWORK-AND-INDEX.md` 至 `research/04-PHILOSOPHY-AND-SHORT-DRAMA-PLAYBOOK.md`（本地 `.gitignore` 忽略，不入 Git）。
- **严禁读取安全隔离区**：`research/_quarantine_archive/` 为历史原始旧稿、过期交接单与未裁决实验素材的物理隔离区。**所有常规 Agent 一律禁止扫描、搜索或读取 `research/_quarantine_archive/` 内的任何文件**，防止过期参数与已推翻结论污染当前上下文。仅在用户当轮显式要求“溯源原始史料”或“增补官修全史”时才允许按点名路径临时只读查阅。
- **单向真源裁决顺序**：当旧记忆（nmem 碎片）、外部社区经验与现役代码发生抵触时，权威裁决顺序为：**现役实跑代码与已验证 Profile（`engine/` + `scripts/autodl/`） > 研究院官修全史与裁决书（`research/00`–`04`） > nmem 领域总纲（D3/D4） > 历史零散记忆（只作参考，不可越级推翻前两者）**。

## 7. 360° 环视场景参考唯一标准流程（严禁 Blender 直接带材质硬渲）
- **严禁**直接在 Blender 里给场景赋写实材质/布光硬渲出最终 360° 全景图或视频。
- 必须严格按以下四步产出 `*_360_ref_22f.mp4`：
  1. **Blender 裸中灰白模**：仅出中灰平光 `2:1` 空屋白模全景（隐藏全部人物占位并目检零方块人、零彩色材质），且白模建筑尺度与街景立面不得敷衍成重复火柴盒；
  2. **Codex 带画风头按剧本丰满写实**：用 Codex 内置生图（`--ephemeral` + `quality: high` + 携带本项目画风头，**严禁传人物图防长出僵死路人**；凡脚本嵌套调用 `codex exec` 必须传 `--dangerously-bypass-approvals-and-sandbox`，严禁传 `-s workspace-write` 触发 Windows 沙盒提权弹窗）；**绝不是给方块贴一层游戏水泥皮**，而是以裸白模为空间骨架，**严格按剧本与时代氛围增补真实陈设、桌面物品、生活杂物、磨损与空气层次**；
  3. **本机免费 4K 超分（消除 `1536×768` 糊图拉伸）**：将 Codex 产出的 2:1 实景底图经本机现成的 **`SeedVR2-7B`**（`E:\MiniMaxH3\models\diffusion_models\seedvr2_7b_int8_convrot.safetensors` + `seedvr2_ema_vae_fp16.safetensors`，逐像素高频重建 + 小波保色不改构图；备选本机 `RelayVSR x2` 或 `4xNomos8kSC`）超分至真 4K（`3840×1920` / `4096×2048`）；
  4. **数学重投影 360°**：用 `ffmpeg v360=e:flat` 将 4K 2:1 全景图解析为 `608×352`、**22 帧（对齐 `17k+5` 防截尾）**、24fps 环视 MP4。

## 8. 派发写剧本 / 写分镜提示词的 Codex 子代理铁律
- 统一显式使用 `codex/gpt-6.3-astra`，`target.options.reasoningEffort: "ultra"`。
- 每次派发必须先创建并校验 `storyboard_brief.json`，使用 [contracts/storyboard/storyboard-brief.schema.json](contracts/storyboard/storyboard-brief.schema.json) 声明唯一剧本、资产槽位、官方规范文件、可选编导心法（`directing_guide`，默认挂载 [contracts/storyboard/directing-guides/director-seed.md](contracts/storyboard/directing-guides/director-seed.md)，可选深度参考 [contracts/storyboard/directing-guides/cinematic-drama-director.md](contracts/storyboard/directing-guides/cinematic-drama-director.md)）和导演正向意图。资产必须以稳定 `asset_id` 登记，禁止口头改名、手写文件名或把旧提示词文件塞入资产表。
- 现役标准支持推荐两步链路：Pass 1 `render-director` → `verify-director` → Pass 2 `render-compile` → `verify-plan --sheet --resolve-out`，默认挂载 `director-seed.md`。极简单场仍支持单步 `render-dispatch` → `verify-plan`，两者都必须由固定模板派发，主代理严禁手拼自由发挥长文任务书或夹带 Brief 未声明的限制。
- 子代理只能读取 Brief 声明的官方规范、`script.path`、`assets[].inspect_image` 与 Plan Schema，必须逐张看完全部 `inspect_image` 后再写词。剧本对白原字 100% 保留，单条时长只受目标模型 Profile 的硬上限约束，电影分镜与节奏由子代理自主决定。
- 结果必须严格写成 [contracts/storyboard/storyboard-plan.schema.json](contracts/storyboard/storyboard-plan.schema.json) 的 `storyboard_plan.json`，并运行 `node scripts/storyboard-dispatch.mjs verify-plan <brief.json> <storyboard_plan.json> --resolve-out <resolved.json>`。校验不通过不得进入画布或视频生成，禁止主代理事后手改提示词正文。
