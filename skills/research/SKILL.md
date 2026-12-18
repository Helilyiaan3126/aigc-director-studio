---
name: research
description: AIGC Director Studio 研究院官修全史与 MiniMax H3 生产知识顾问（v2.0）。提供经实测与冲突裁决的 H3 引擎、Tela v0.5.22 新基线、五层上下文卫生、360° 环视、AddGuide 禁 Pika、32kHz 音频硬门槛、动态曲线图谱与精品短剧拍法，并强制隔离过期旧史料。自然语言触发：研究院、官修史书、查H3全史、查避坑史、共识裁决、短剧怎么拍、受控结晶、上下文卫生、修史入典、AIGC全史、research。
---

# AIGC Director Studio 研究院（`research` · v2.0）

本技能是 `aigc-director-studio` 仓内唯一权威的 **MiniMax H3 生产知识、基线参数与避坑裁决入口**。凡涉及引擎选型、量化/VAE/LoRA 调参、360° 环视、AddGuide/电音排障、硬件耗时评估、上下文卫生或短剧架构规划时，先按本技能路由查官修全史，严禁凭模型自带先验或零散旧记忆瞎猜。

---

## 一、两条最高铁律（违者立刻污染上下文）

1. **严禁读取安全隔离区**：
   - `research/_quarantine_archive/` 封存已过期、已推翻的原始旧调研（旧 `00`–`07`、旧 `HANDOFF-*`、旧 12-06 图表母版与原始抓包）。
   - **任何常规 Agent 严禁扫描、搜索或读取 `research/_quarantine_archive/` 内的任何文件**；仅用户当轮明确点名溯源或新一轮修史时方可临时只读开封。
2. **单向真源裁决顺序**：
   - **现役实跑代码、已验证 Profile 与实机跑分（`engine/` + `scripts/autodl/`） > 研究院官修全史与曲线图谱（`research/00`–`04` + `H3-workflows-3-big-charts.html`） > 纯血官方 `skills/h3-prompt-writing` 与 nmem 领域总纲（D3/D4） > nmem 零散记忆与外部攻略**。

---

## 二、官修全史与曲线图谱按需路由（只打开对应卷，严禁整库灌爆上下文）

| 当前诉求 | 打开哪一卷 | 核心内容 |
| :--- | :--- | :--- |
| 查架构地图、真源顺序、仓内待修旧文档 | [00-FRAMEWORK-AND-INDEX.md](../../research/00-FRAMEWORK-AND-INDEX.md) | 框架导航、修史规程、待同步文档台账 |
| 查端口、现役 6+2 菜单、技能退役与工具边界 | [01-CHRONICLE-AND-ARCHITECTURE.md](../../research/01-CHRONICLE-AND-ARCHITECTURE.md) | 五阶段演进史、2026-12-17 现役实装、全工具链边界 |
| **遇到新旧做法打架、怀疑 nmem 或直觉判错** | [02-CONSENSUS-RULINGS.md](../../research/02-CONSENSUS-RULINGS.md) | **19 项共识抵触终审裁决书（R01–R19），一锤定音** |
| 调参、排电音/OOM/`heap_spill`、查跑分与 360° 技法 | [03-MINIMAX-H3-PRODUCTION-CANON.md](../../research/03-MINIMAX-H3-PRODUCTION-CANON.md) | 12 组硬件深测 + 5 组巴黎实验硬数据、底层源码机理、5 项音频硬门槛与翻车速查表 |
| 筹备精品短剧、定上下文卫生与人机分工 | [04-PHILOSOPHY-AND-SHORT-DRAMA-PLAYBOOK.md](../../research/04-PHILOSOPHY-AND-SHORT-DRAMA-PLAYBOOK.md) | 《受控结晶论》× 五层上下文卫生 SOP × H3 精品短剧 6 拍作战方案 |
| 直观看 5s–15s 耗时/效率/成本曲线与显存吃水 | [H3-workflows-3-big-charts.html](../../research/H3-workflows-3-big-charts.html) | 2026-12-17 单文件交互式三大全景图表（含 12-17 Tela v0.5.22 新基线实测实线） |
| 派发写剧本 / 写分镜提示词的 Codex 子代理 | [codex-storyboard-dispatch.md](templates/codex-storyboard-dispatch.md) | 零继承白名单 + 先看图再写词 + 反传话失真一页纯净模板（配 `codex/gpt-6.3-astra @ultra`） |

---

## 三、12 条高频防判错硬红线（开口前必核）

1. **纯血官方提示词，退役旧 `h3`/`h4`**：唯一视频提示词协议为 [skills/h3-prompt-writing/SKILL.md](../h3-prompt-writing/SKILL.md)（原厂 `base-en.txt`/`ref-en.txt`）；**彻底废除机械字数上限**，也不替编剧在任务书里硬卡具体秒数（只给 `≤15s` 硬件上限）。
2. **五层上下文卫生与 Codex 写词派活铁律**：正式目录隔离、重日志落盘；写剧本/分镜提示词统一派 `codex/gpt-6.3-astra @ultra` 并套用 [codex-storyboard-dispatch.md](templates/codex-storyboard-dispatch.md)（零继承白名单、禁调 NM、先逐张亲眼看图再写词、原台词 100% 保留、正向意图禁负向毒化、独立视频禁跨条 `<scenetrans>`）；Codex 生图强开 `--ephemeral` 且全景禁传人物；Tela 按镜最小化挂载；极简上下文独立审片。
3. **主力引擎与端口**：Tela `v0.5.22` 六套流为主力、ComfyUI/U32 为隐藏备选；现役总台端口 `:18372` / `:18373` / `:18199`；Tela 拒载 ComfyUI 版 `Cobijada...int8`，须用 `*-local.safetensors`。
4. **2026-12-17 分级新基线**：480P 零 `pins` 极速粗剪用 **W4A8 + Pika 6 步**（14.4s 约 2.5m）；768P 正片认可 **无 LoRA 原生 20 步**（`res_multistep`, `shift=9/3`, `ref_cache=dna`，自动清 6 步 `knots`，省 **1.86 GiB** 显存多驻 ~14 层，本机 8s `517.5s`）与零 `pins` Pika 6 步；1080P 基线暂留待定；十多秒 768P/1080P 长镜上云。
5. **用 `AddGuide / --pins` 必须禁用 Pika 6 步**：实锤叠加 Pika 6 步会从第 0 秒起毁掉立体声（L/R `0.203` 满屏电音），改无 LoRA 20 步彻底治愈；`--pins` 只计图片槽不计视频槽、帧号须纯整数（禁 `f` 前缀）。
6. **360° 环视四步标准流程（严禁 Blender 带材质硬渲）**：① Blender 仅出中灰平光 `2:1` 藏人裸白模 → ② Codex `--ephemeral high` 携带项目画风头（禁传人物图），**以白模为空间骨架按剧本丰满真实生活道具与时代细节**（严禁只给方块贴游戏水泥皮）→ ③ 本机免费 **`SeedVR2-7B`**（`seedvr2_7b_int8_convrot.safetensors` + `seedvr2_ema_vae_fp16.safetensors`；备选 `RelayVSR x2`/`4xNomos8kSC`）将 `1536×768` 底图超分至真 4K（杜绝糊图拉伸）→ ④ `ffmpeg v360` 数学解析成 22 帧（对齐 `17k+5`）`608×352` 环视 `<Video 1>`。V3 方块人白模仍禁裸喂求写实定妆且禁喂 720P。
7. **原始 32 kHz 音频 5 项硬门槛**：`L/R ≥ 0.95`、`Mid-Side ≥ 15 dB`、同词同 Seed RMS 降幅 `≤ 3 dB`、静默区 `≤ -60 dBFS`、人声周期性 `≥ 0.55`（防上采样镜像误判，禁仅凭 ASR `WER=0` 放行）。
8. **Video VAE 锁死 `FP16` + 空闲 RAM ≥12 GB**：源码三处强锁 FP16 禁 INT8；本机跑片前须留 ≥12 GB 空闲物理 RAM 防 `heap_spill` 把解码拖慢至 90s。
9. **CFG 锁死 `1.0` + 禁 `speed_slider`**：无论有无 LoRA 锁 `CFG=1.0`（`cfg=3.5` 实测精确 `×2.03` 惩罚）；一次最多 1 个加速 LoRA，彻底封杀 `H3_speed_slider_1.1`。
10. **`ref_image_size` 与道具裁幅**：无 `"original"` 枚举；16GB 本机多图坚持 `match` + 互斥大头裁图，禁盲开 `max`（7.2× Token 膨胀）；小道具图封顶 `512×512`。
11. **Windows 16GB WDDM `auto` & 96G `manualOnly`**：v0.5.22 下 4070 TiS 16GB 用 `auto` 防换页卡死（32G RAM 自动 `preload_codecs=off`）；96G `quality` 永久 `manualOnly: true`，≥10s 长镜 2K 分段超分防容器 CPU RAM OOM。
12. **静态生图 Codex `--ephemeral` 优先 + 禁叠修**：画布拓扑先行，精准文字引导帧用 Codex `high`，纯表演多机位用 H3 4 秒 PPT 抽帧；翻车回退净源一步重出，严禁多轮图生图叠修。

---

## 四、后续“增补修史（入典）”标准动作

1. **轻量并行蒸馏**：派 `antigravity/gemini-4-hydrogen @medium` 只读提取新实验 JSON、日志与线程中的硬数字和反例（不落盘）。
2. **总编裁决与覆盖修订**：由主控（4N）交叉核对现役代码与 `01`–`04`；推翻旧结论则在 `02-CONSENSUS-RULINGS.md` 追加新编号并**原地修订**受影响卷目。
3. **图表、技能与 NM 同步**：派工程小弟把新实测点补进 `H3-workflows-3-big-charts.html`；同步更新本 `SKILL.md`、`AGENTS.md` 与 Nowledge Mem（官修总纲、D3/D4 及替代旧条目）。
4. **原始料移入安全区**：过程草稿与旧快照无损移入 `research/_quarantine_archive/`，保持外层溶液洁净。
