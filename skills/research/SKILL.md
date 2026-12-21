---
name: research
description: AIGC Director Studio 研究院官修全史与 MiniMax H3 生产知识顾问（v2.2）。提供经实测与冲突裁决的 H3 引擎、Tela v0.5.22 新基线、R22 Hybrid 空间消融铁律、五层上下文卫生、剧本唯一母本与可拍性分离体系、360° 4K 超分、AddGuide 禁 Pika、32kHz 音频硬门槛、死硬派发契约与精品短剧拍法，并强制隔离过期旧史料。自然语言触发：研究院、官修史书、查H3全史、查避坑史、共识裁决、短剧怎么拍、受控结晶、上下文卫生、剧本规矩、可拍性、修史入典、AIGC全史、research。
---

# AIGC Director Studio 研究院（`research` · v2.2）

本技能是 `aigc-director-studio` 仓内唯一权威的 **MiniMax H3 生产知识、剧本可拍性前制规范、基线参数与避坑裁决入口**。凡涉及剧本定稿与可拍性治理、引擎选型、量化/VAE/LoRA 调参、360° 环视、AddGuide/电音排障、硬件耗时评估、上下文卫生或短剧架构规划时，先按本技能路由查官修全史，严禁凭模型自带先验或零散旧记忆瞎猜。

---

## 一、两条最高铁律（违者立刻污染上下文）

1. **严禁读取安全隔离区**：
   - `research/_quarantine_archive/` 封存已过期、已推翻的原始旧调研（旧 `00`–`07`、旧 `HANDOFF-*`、旧 12-06 图表母版与原始抓包）。
   - **任何常规 Agent 严禁扫描、搜索或读取 `research/_quarantine_archive/` 内的任何文件**；仅用户当轮明确点名溯源或新一轮修史时方可临时只读开封。
2. **单向真源裁决顺序**：
   - **现役实跑代码、死硬契约 Schema、已验证 Profile 与实机跑分（`engine/` + `scripts/autodl/` + `contracts/storyboard/`） > 研究院官修全史与曲线图谱（`research/00`–`04` + `H3-workflows-3-big-charts.html`） > 纯血官方 `skills/h3-prompt-writing` 与 nmem 领域总纲（D3/D4） > nmem 零散记忆与外部攻略**。

---

## 二、官修全史与曲线图谱按需路由（只打开对应卷，严禁整库灌爆上下文）

| 当前诉求 | 打开哪一卷 | 核心内容 |
| :--- | :--- | :--- |
| 查架构地图、真源顺序、当前待拍板/待修台账 | [00-FRAMEWORK-AND-INDEX.md](../../research/00-FRAMEWORK-AND-INDEX.md) | 框架导航、修史规程、对抗审查待修复台账 |
| 查端口、现役 6+2 菜单、技能退役与工具边界 | [01-CHRONICLE-AND-ARCHITECTURE.md](../../research/01-CHRONICLE-AND-ARCHITECTURE.md) | 六阶段演进史、2026-12-21 现役实装、全工具链边界 |
| **遇到新旧做法打架、怀疑 nmem 或直觉判错** | [02-CONSENSUS-RULINGS.md](../../research/02-CONSENSUS-RULINGS.md) | **29 项共识抵触终审裁决书（R01–R29），一锤定音** |
| 调参、排空间崩坏/电音/OOM/`heap_spill`、查跑分与 360° 技法 | [03-MINIMAX-H3-PRODUCTION-CANON.md](../../research/03-MINIMAX-H3-PRODUCTION-CANON.md) | 12 组硬件深测 + 5 组巴黎实测 + R22 10 组消融 + `SeedVR2-7B` 4K 实测、源码机理与翻车速查表 |
| 写/改剧本、定中间层与红黑榜、筹备多集短剧与精剪 | [04-PHILOSOPHY-AND-SHORT-DRAMA-PLAYBOOK.md](../../research/04-PHILOSOPHY-AND-SHORT-DRAMA-PLAYBOOK.md) | 《受控结晶论》× 可拍性 5 定律 × 五层上下文卫生 × H3 精品短剧 6 拍全流程 |
| **查全部实验与算力实测原数据、核算跨卡成本** | [05-EXPERIMENT-AND-COMPUTE-LEDGER.md](../../research/05-EXPERIMENT-AND-COMPUTE-LEDGER.md) + [experiment_compute_db.json](../../research/experiment_compute_db.json) | **实验与算力实测数据总库（16 批次 / 94 条记录）**：含 12-21 768P W4A8 vs INT8 八宫格、10 组消融、云端 5090 11 镜全集、12 组硬件摸底与 `SeedVR2-7B` 原数 |
| 直观看 5s–15s 耗时/效率/成本曲线与显存吃水 | [H3-workflows-3-big-charts.html](../../research/H3-workflows-3-big-charts.html) | 单文件交互式三大全景图表（含 Tela v0.5.22 新基线实测实线） |
| 派发写剧本 / 写分镜提示词的 Codex 子代理 | [codex-storyboard-dispatch.md](templates/codex-storyboard-dispatch.md)、[contracts/storyboard](../../contracts/storyboard)、[scripts/storyboard-dispatch.mjs](../../scripts/storyboard-dispatch.mjs) | `storyboard_brief.json` / `storyboard_plan.json` 死硬 Schema、确定性 `render-dispatch` / `verify-plan`、可选纯血编导心法 `cinematic-drama-director.md`（配 `codex/gpt-6.3-astra @ultra`） |

---

## 三、15 条高频防判错硬红线（开口前必核）

1. **纯血官方提示词，退役旧 `h3`/`h4`**：唯一 H3 视频提示词协议为 [skills/h3-prompt-writing/SKILL.md](../h3-prompt-writing/SKILL.md)（原厂 `base-en.txt`/`ref-en.txt`）；**彻底废除机械字数上限**，也不替编剧在任务书里硬卡具体秒数（只给 `≤15s` 硬件上限）；与 `seedance-prompt-writing` 绝对隔离。
2. **剧本唯一母本、保底微创与正文“四类毒晶种”清零（R24/R25）**：全剧收拢为唯一权威 MD 剧本（台词在正文，废止独立台词表，旧稿物理移入墓园）；已有骨架走保底微创禁推倒重写、禁台词翻倍；正文清零否定词、越权秒数/工程词、制片剧透词、AI 腔微表情与可读长文字（长文字走后期平面叠字/贴图）。
3. **剧本与工程物理分离 + 四级前制顺序（R25/R26）**：严格拆为**纯净剧本基线（`script.path`）+ 外挂制片护航单（禁喂分镜模型）+ 纯客观资产索引（禁夹带拍法指令）**；按**地图 → 360° 复用主景 → 中间层可拍性审计与难拍红黑榜裁决 → 写台词 → 并行补洞 → 分镜**推进，跨集双身体/龙套独立建卡防串脸；机械载具戏眼走 Blender 缩略白模视频参考。
4. **死硬派发契约与五层上下文卫生（R18/R21/R23）**：创建并校验 `storyboard_brief.json`（可选挂载 `cinematic-drama-director.md`），用 `node scripts/storyboard-dispatch.mjs render-dispatch` 生成固定口令，统一派 `codex/gpt-6.3-astra @ultra`；零继承、禁调 NM、先逐张亲眼看图再写词、原台词 100% 保留，经 `verify-plan` 通过才进画布；主代理禁手改提示词正文。
5. **360° 空间控场严禁裸跑纯 `Ref2VA`（R22 铁律）**：10 组单变量消融实锤（9/9 Hybrid PASS vs 2/2 纯 Ref2VA FAIL），全线 360° 必用 **`Hybrid b25-49`**（本机 `int4-local` / 云端 `int8-local`，新租云端跑 `patch_cloud_assets.sh --preset tela-int8` 就地融合）。
6. **主力引擎与端口**：Tela `v0.5.22` 六套流为主力、ComfyUI/U32 为隐藏备选；现役总台端口 `:18372` / `:18373` / `:18199`；Tela 拒载 ComfyUI 版 `Cobijada...int8`，须用 `*-local.safetensors`。
7. **分级新基线与 768P 全线统一 INT8（R06/R29）**：480P 零 `pins` 极速粗剪用 **Hybrid W4A8 + Pika 6 步**（14.4s 约 2.5m）；**凡上到 768P，本机 16GB 与云端一律统一 `Hybrid INT8`**（12-21 八宫格实锤 4:0 快过 W4A8 5.5%–9.5% 且画质更好：本机 8s Pika6 `:fold` `3.46m` / 无 LoRA 20 步 `8.63m` / 14.4s Pika6 `:fold` `7.40m`）；十多秒 768P 无 LoRA 长镜上云 RTX 5090（11 镜全集 78m 实付 ¥4.62）；1080P 基线待实测。
8. **用 `AddGuide / --pins` 必须禁用 Pika 6 步（R15/R16）**：实锤叠加 Pika 6 步会从第 0 秒起毁掉立体声（L/R `0.203` 满屏电音），改无 LoRA 20 步彻底治愈（现役编译器传非空 `pins` 已自动摘 Pika 并告警）；`--pins` 只计图片槽不计视频槽、帧号须纯整数。
9. **360° 环视四步标准流程（R20，严禁 Blender 带材质硬渲）**：① Blender 仅出中灰平光 `2:1` 藏人裸白模 → ② Codex `--ephemeral high` 携带项目画风头（禁传人物图），**以白模为空间骨架按剧本丰满真实生活道具与时代细节** → ③ 本机免费 **`SeedVR2-7B`**（实测 `8.30s / 10.95 GiB`，Wavelet 保色 + 羽化）将 `1536×768` 或 `2048×1024` 底图超分至真 4K（`3840×1920`）→ ④ `ffmpeg v360` 数学解析成 22 帧（对齐 `17k+5`）`608×352` 环视 `<Video 1>`。
10. **停止骨架引导线首帧 + Windows `codex exec` 沙盒红线（R27）**：不再走骨架/红框引导线去线生首帧，补首帧回归直接文生图/常规生图；Windows 嵌套调用 `codex exec` 必传 `--dangerously-bypass-approvals-and-sandbox`，禁传 `-s workspace-write`。
11. **原始 32 kHz 音频 5 项硬门槛（R17）**：`L/R ≥ 0.95`、`Mid-Side ≥ 15 dB`、同词同 Seed RMS 降幅 `≤ 3 dB`、静默区 `≤ -60 dBFS`、人声周期性 `≥ 0.55`（禁仅凭 ASR `WER=0` 放行）。
12. **Video VAE 锁死 `FP16` + 空闲 RAM ≥12 GB（R02）**：源码三处强锁 FP16 禁 INT8；本机跑片前须留 ≥12 GB 空闲物理 RAM 防 `heap_spill` 把解码拖慢至 90s。
13. **CFG 锁死 `1.0` + 禁 `speed_slider`（R03）**：无论有无 LoRA 锁 `CFG=1.0`（`cfg=3.5` 实测精确 `×2.03` 惩罚）；一次最多 1 个加速 LoRA，彻底封杀 `H3_speed_slider_1.1`。
14. **`ref_image_size`、WDDM `auto` & 96G `manualOnly`（R04/R05/R09）**：无 `"original"` 枚举；16GB 本机多图坚持 `match` + 互斥大头裁图，小道具图封顶 `512×512`；Win11 16GB 用 WDDM `auto`；96G `quality` 永久 `manualOnly: true`，≥10s 长镜 2K 分段超分防容器 RAM OOM。
15. **静态生图 Codex `--ephemeral` 优先 + 竖屏精剪选片铁律（R12/R28）**：静态图画布拓扑先行、翻车回退净源一步重出严禁叠修；竖屏精剪**动作流畅、动线零穿帮与快节奏绝对优先于分辨率**（宁用 480P 正确版不用 768P 穿帮/慢节奏版），字幕仅发声出现、最多两行、避开抖音安全区。

---

## 四、后续“增补修史（入典）”标准动作

1. **轻量并行蒸馏**：派 `antigravity/gemini-4-hydrogen @medium` 只读提取新实验 JSON、日志与线程中的硬数字、用户拍板规矩与反例（不落盘）。
2. **总编裁决与覆盖修订**：由主控（4N）交叉核对现役代码与 `01`–`04`；推翻旧结论则在 `02-CONSENSUS-RULINGS.md` 追加新编号并**原地修订**受影响卷目。
3. **图表、技能与 NM 同步**：如有新跑分档位，派 `codex/gpt-6.3-astra @ultra` 补进 `H3-workflows-3-big-charts.html`；同步更新本 `SKILL.md`、仓内 `AGENTS.md`（仅当红线变更）与 Nowledge Mem 普通记忆（官修总纲、裁决书、D3/D4，禁改 NM Rules）。
4. **原始料移入安全区**：过程草稿与旧版本无损移入隔离区或墓园，保持外层溶液洁净。
