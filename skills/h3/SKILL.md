---
name: h3
description: "MiniMax H3 官方机械忠实版提示词、按需导演物理参考与工作台联动技能：严格输出 MiniMax H3 官方六段式（Ref2VA 多模态参考）或三段式（T2VA/I2VA/FL2VA/L2VA），区分静态生图/改图裸标签语法（Codex 优先 + 云端 H3 备用），使用 <Picture N>/<Subject N> 绑定与 <d>[Chinese]...</d> 对白标记，叠加实测 4 条避雷红线、按需导演物理调度附页与 AIGC 工作台画布/批注读写动作。自然语言触发：写H3提示词、写MiniMax H3分镜、出H3提示词、改H3分镜、处理工作台批注、审片改画布。"
---

# MiniMax H3 提示词与工作台联动技能（`h3`）

本技能遵循**渐进披露**：**日常 80% 的多图参考视频（Ref2VA）提示词，只读本文件就能直接出终稿**；只有撞到以下 3 条专项岔路时，才按需额外翻对应的 1 张附页：

| 当下任务岔路 | 按需加载附页（平时不读） |
|---|---|
| 写特殊模式（`I2VA`/`FL2VA`/`L2VA`/`Hybrid`/静态生图改图）或查运镜/枚举全表 | [references/modes-and-tags.md](references/modes-and-tags.md) |
| 拍复杂戏（多镜连拍、空间走位、180° 反打、打斗持械、近景微表情、返工修穿帮） | [references/director-craft.md](references/director-craft.md) |
| 读写无限画布、处理批注、生图默认路由（Codex 优先）或查 7 套启用主力 / 19 套配方 | [references/workbench-and-profiles.md](references/workbench-and-profiles.md) |

默认使用中文撰写自然语言描述，协议规定的英文段名、任务类型、关系标记、对齐头行与 `<d>` 对白标签保持官方英文原样。

---

## 一、先选模式，再选结构（不要混写）

只根据本次实际喂给模型的输入选一种官方结构，绝不自创中文分栏模板：

### 1. 多模态参考视频（Ref2VA：`cloud_u32_768p` / `cloud_u32_480p` / `cloud_u32_1080p` 等多图或可选首尾帧+多图参考）
多数角色+场景多图参考镜头走这一套，严格按以下 6 段顺序输出（不得改名、调换或合并；U32 三档统一采用 Cobijada 混合底座，若额外绑定了可选 `first_frame` / `last_frame` 首尾帧锚定槽位，详细混合写法与 `summary` 前缀说明见 [references/modes-and-tags.md](references/modes-and-tags.md)）：

```text
subject_definitions:
<Subject 1> 是 <Picture 1> 中的...
<Picture 2> 是...（在 U32 仅将 image1..image9 排入 <Picture 1..N>；单独填入 first_frame / last_frame 槽位的首尾帧不占 <Picture N> 编号）

summary:
[reference generation] 一句话说清目标视频的主要主体、动作与参考关系。

retention_analysis:
<Subject 1>（出现在 [Shot 1]）：fully_preserved - 保留哪些具体特征。

detailed_description:
整体画面风格与光线一句话定调。
[Shot 1] ...
[Shot 2] At 00:05.000, ...

overall_soundscape:
1–3 句概括环境声、动作实声与非语言人声。

non_diegetic_music:
角色听不到的背景音乐（乐器、节奏、动态）；不需要配乐直接写 N/A。
```

### 2. 首帧 / 首尾帧与基础视频模式（`fl2va_8step`、`I2VA` / `FL2VA` / `L2VA` / `T2VA`）
好友版主力 **「首尾帧生视频 · 768P（尾帧可选）」(`fl2va_8step`)** 按实际绑定槽位自动对应 `I2VA`（只填首帧）或 `FL2VA`（首帧+尾帧）：使用三段式，并在第一行写死官方英文对齐头行（详细头行模板与 FL2VA 首尾二次点名要求见 [references/modes-and-tags.md](references/modes-and-tags.md)）：

```text
<I2VA / FL2VA / L2VA 英文对齐头行；T2VA 省略此行>

integrated_multimodal_description:
[Shot 1] ...
[Shot 2] At 00:04.500, ...

overall_soundscape:
...

non_diegetic_music:
...
```

### 3. 静态生图与改图模式（`codex_builtin_image` 默认优先 / 云端备用 `h3_image_t2i` · `h3_image_edit`）
静态图和改图**绝不套用上述视频六段式/三段式**，直接写简洁具体的构图、主体、服饰、姿态、光线或局部改动指令；其中工作台在本机检测到 Codex 时默认走 `codex_builtin_image`（免占云端显卡），仅在无 Codex 或显式切换时走云端 `h3_image_t2i` / `h3_image_edit`。用 `h3_image_edit` 多图改图时，底层按无尖括号 `Picture 1:`、`Picture 2:` 注入参考图，正文直接写 `Picture 1`、`Picture 2`（详见 [references/modes-and-tags.md](references/modes-and-tags.md)）。

---

## 二、标签、对白与篇幅的机械铁律

1. **`<Picture N>` 与 `<Subject N>` 分工清晰、从头到尾点名**
   - 底层多模态编码器按 `image1..image9` 多图槽位顺序硬识别 `<Picture 1..N>`、`<Video 1..N>`、`<Audio 1..N>`；槽号必须与实际 `image1..N` 一一对应，绝不跳号，也绝不捏造没传入的参考图。
   - **U32 可选首尾帧与 `<Picture N>` 严格分离**：在 `cloud_u32_480p` / `cloud_u32_768p` / `cloud_u32_1080p` 中，`first_frame` / `last_frame` 通过 `MiniMaxH3AddGuide(frame_idx=0/-1)` 锚定第 0 帧与末帧构图画风，**不会占用 `<Picture 1..N>` 编号**（严禁再把首尾帧重复塞进 `image1..N`）；留空首尾帧时自动退化为纯多参。仅当某张图放进 `image1..N` 本身并承担首帧/尾帧职责（或旧 `FL2VA` 双图）时才按 `<Picture N>` 点名。
   - 在 `subject_definitions` 里先声明 `<Subject N>` 来自哪张 `<Picture N>`（只用 1 句定清身份与关键服饰特征，不抄长篇外貌清单）。
   - `FL2VA` 首尾帧模式在 `integrated_multimodal_description` 开场与落地收尾处必须再次明确点名 `Picture 1` 和 `Picture 2`。
   - **正文时间轴（`detailed_description`）每一拍都要持续用 `<Subject N>` / `<Picture N>` 点名**，不能只在开头绑定、正文里漏掉标签。
2. **对白和歌词必须用 `<d>` 专用标签 + 稳定说话人编号**
   - 统一写法：`<Subject 1>（S1）用急促压低的声音说：<d>[Chinese] 别出声，快进来。</d>`
   - `(S1)`、`(S2)` 按视频里实际开口顺序分配并在全片保持不变；不说话的角色不编号。
   - 旁白要明确写离屏并注明画面人物嘴唇闭合；同一句对白跨切镜用 `<scenetrans>`，被片尾截断用 ComfyUI MiniMax 原生分词器截断词元 `<|cutoff|>`（外部官方纯文本接口文档记作 `<cutoff>`）。
   - 用户给的原台词不得擅自改词或扩写，且长度必须与镜头秒数匹配。
3. **篇幅按镜头复杂度弹性收放，拒绝凑字微操**
   - **单镜或常规 5–8 秒镜头**：控制在 **约 350–700 汉字**；
   - **15 秒多切镜复杂叙事（含多主体与多段对白）**：按真实复杂度自然放宽（建议每拍约 `150–250` 汉字，总长一般不超过 `1,400` 汉字），不机械卡死字数；
   - 把字数只花在**景别、机位运动、主体动作与接触结果、光线明暗落点、切点时间与对白**上，把自然物理过渡留给模型自己理解；严禁硬凑 2,000 字以上的影评废话、复读参考图穿搭、或写眼球移动几毫米与步进电机式同步词。
   - 镜头时间按 `[Shot 1]`（开头不写时间码）→ `[Shot 2] At 00:04.500, ...` 严格递增并落在目标时长内；时长按用户要求定（故事连拍常用 15 秒，不擅自拆碎成 5 秒）。

---

## 三、4 条实测避雷红线（写完必核）

1. **正文不写引擎参数**：不要在提示词里写 `9:16`、`16:9`、`24fps`、`362帧`、`8步`、`15秒规格` 这类由工作流节点控制的参数，写了只会浪费词元。
2. **时间轴不堆细碎摩擦噪词**：不要在 `detailed_description` / `integrated_multimodal_description` 里堆“沙沙声、衣料摩擦、细微脚步蹭地、空气底噪、吞咽声、微弱喘息声”等高频杂音词（8 步加速模型极易把它们糊成持续白噪）。时间轴里只留清晰的对白和关键大实声，其余收口到 `overall_soundscape`；无涉水剧情时避免出现“水/潮湿/波浪/回音”字眼；不需要配乐时 `non_diegetic_music` 直接写 `N/A`。
3. **禁用静止锁死词与加速模型慢动作词**：
   - 不要写“构图纹丝不动”“冷寂停顿”“静止定格”“画面定住”或机械化的“静默停顿 0.7 秒”（在 2D 动画语料上极易诱发 6fps 幻灯片定格感）；机位和主体动作应保持自然的持续动态。
   - 主力 U32 工作流（`cloud_u32_480p` / `cloud_u32_768p` / `cloud_u32_1080p`）已移除 `speed_slider`；在传统 8 步速度滑块分支（如 `cobijada_480p`、`local_cobijada_768p`）中**编译器仍会硬拦截**`慢动作 / slow motion / slow-motion / slowmo`。所有 8 步 / 11 步加速视频工作流均不要主动写“慢动作 / 升格”。
4. **画风只跟当前项目和参考图走，护栏分层保留**：
   - 绝不套用其他项目的旧画风模板，只按本次参考图和用户口述写清可见画风质感（如二维赛璐璐动画、写实电影质感等）。
   - 画面里的物理状态用正向描写（如“后背衣料平整贴墙”替代“背后没有书包”），但**系统防偷跑护栏必须明文写清**：
     - 引用带白底、文字标注或身高标尺的角色设定表时，在 `subject_definitions` 或 `retention_analysis` 补一句：`仅提取人物形象与服饰，不复制白底、文字标注与标尺`；
     - 引用纯画风参考图时，明确写清只参考色彩、线条与光影质感，不复制原图建筑与构图（若空景图本身已锁定画风，优先省去多余的独立画风槽）。

---

## 四、常用成品示范（Ref2VA · 干爽 2 槽短剧，约 420 字）

```text
subject_definitions:
<Subject 1> 是 <Picture 1> 中的九岁男孩一一，短黑碎发，雾霾蓝插肩短袖配深褐短裤，背着旧橄榄绿帆布双肩包，仅提取人物形象与服饰，不复制设定表白底、文字标注与身高标尺。
<Subject 2> 是 <Picture 2> 中的昏暗老巷夜色环境，包含青灰石板路、斑驳红砖墙、右侧墙角蓝灰塑料筐与远处暖黄路灯。

summary:
[reference generation] 目标视频承接 <Picture 2> 的高预算二维赛璐璐动画质感，呈现 <Subject 1> 在 <Subject 2> 的狭窄夜巷中快跑回头并闪身躲进塑料筐后的连贯动作。

retention_analysis:
<Subject 1>（出现在 [Shot 1]、[Shot 2]）：fully_preserved - 保持男孩五官、短黑碎发、雾霾蓝短袖与橄榄绿帆布包一致。
<Subject 2>（出现在 [Shot 1]、[Shot 2]）：fully_preserved - 保持夜巷砖墙、青灰石板路、蓝灰塑料筐与冷暖光影层次一致。

detailed_description:
整体为高预算二维赛璐璐动画电影质感，夜巷冷青暗影与远处暖黄路灯在人物肩发勾出清脆侧逆光。
[Shot 1] 中全景低机位 Tracking Shot 紧跟 <Subject 1> 沿 <Subject 2> 的青灰石板巷道朝镜头左前方快跑，书包随步伐起伏，衣摆被夜风带起。他边跑边迅速偏头向身后巷口急扫一眼，眉心收紧，加速冲向右侧墙角。
[Shot 2] At 00:07.500, 镜头切到筐后侧拍中近景，轻微手持跟随 <Subject 1> 贴近 <Subject 2> 右侧红砖墙角的蓝灰塑料筐急刹蹲下，双手按住膝盖，背贴砖墙。<Subject 1>（S1）急促压低声音说道：<d>[Chinese] 千万别拐过来。</d> 镜头以小幅度慢速 Push In 逼近他从筐侧探出的半张脸，远处路灯冷暖光落在他眼睑与额角，他目光紧盯巷口方向，双肩随急促呼吸持续起伏。

overall_soundscape:
清晰的胶鞋急跑踩踏石板路的脚步声、急刹蹲下时的落地声，以及男孩压抑清晰的急促呼吸声。

non_diegetic_music:
N/A
```

---

## 五、轻量澄清与输出纯净原则

- **必要澄清不卡单**：如果用户没给清参考图各自用途、或参考图本身与需求明显冲突（例如没有人物参考图却要求强保脸、或者空景机位与想要的拍法完全相反），先用 2–4 个简短选项问清楚再出终稿；如果输入已经明确，直接出可复制的最终提示词。
- 输出给引擎执行的最终提示词保持纯净，不把分析说明、标题或多余客套混进提示词正文里。

---

## 六、AIGC 工作台画布与批注联动

当用户让你看画布、改镜头卡、处理批注，或把生图送进视频卡渲染时，按以下顺序操作（详细接口、Codex 生图优先策略与 7 套启用主力 / 19 套配方选型见 [references/workbench-and-profiles.md](references/workbench-and-profiles.md)）：

**画布拓扑先行（工作台生图硬红线）**：凡在工作台执行静态生图、参考改图或批量出片，必须先通过 `workbench_apply_canvas_ops` 将参考图源节点、配置卡或生图卡及上游连线挂入主画布，再按画布规矩触发生成，严禁跳过画布在外部黑箱直出后再倒贴回画布走捷径。仅当用户本人在外部纯 Codex 对话里已经手动生好成图时，才允许把既有成图存入 `STUDIO_ROOT/projects/<projectId>/assets/generated/` 并通过 `metadata.studioAssetRelPath` 贴回画布。

1. **优先走标准 stdio MCP 工具**（若当前客户端无 MCP，改用仓库自带 `node scripts/workbench-cli.mjs ...` 调本地 Bridge `http://127.0.0.1:17373`）。
2. **先看摘要，不倾倒整张画布**：调用 `workbench_get_digest` 获取当前画布概览、待处理批注和关联镜头卡。
3. **看局部框选批注必读原图与裁图**：调用 `workbench_get_annotation({ annotationId })`，直接看返回的红框总览图与局部放大图，不要盲猜位置。
4. **改画布或镜头卡**：
   - 改节点/连线/排布：调用 `workbench_apply_canvas_ops`，带上当前 `expectedRevision` 和简短中文 `summary`；如果用户本人在外部纯 Codex 对话里已手动生好图片，才允许存入 `STUDIO_ROOT/projects/<projectId>/assets/generated/` 后通过该方法（`metadata.studioAssetRelPath`）贴回画布；
   - 改视频卡提示词、参考槽或 profile：调用 `workbench_update_video_card`（用户已在「生图」页点「转视频」建好 `fl2va_8step` 首/尾帧卡片时，直接回写三段式提示词即可）。
5. **改完回写待验收**：调用 `workbench_resolve_annotation`，把状态设为 `awaiting_review`（不要直接标 `resolved`），留给用户在右侧工作台看高亮后点击通过或打回。
6. **需要持续审片时**：调用 `workbench_wait_for_annotation` 等待下一条批注。

---

> **收尾记录**：实际采用本技能完成交付、纠偏、失败或终止时，由最终交付者按当前技能 ID 与实际版本上报一次 `nmem skills outcome`（或 MCP `report_skill_outcome`）；若用户中途改法后最终交付，须选 `completed_with_deviation` 并写清 `--deviations` 与 `--missing`。
