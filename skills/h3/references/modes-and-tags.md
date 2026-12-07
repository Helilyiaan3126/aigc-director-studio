# MiniMax H3 特殊模式、标签与运镜字典（按需附页）

> **加载时机**：日常多图参考视频（Ref2VA）直接看主文件 `SKILL.md`（内置完整示范）即可。仅当编写 `I2VA` / `FL2VA` / `L2VA` / `Hybrid` / 静态生图改图，或需核对英文枚举、特殊词元与运镜全表时加载本页。自然语言正文默认写中文。

---

## 1. 基础模式对齐头行（T2VA / I2VA / FL2VA / L2VA）

好友版主力 **「首尾帧生视频 · 768P（尾帧可选）」(`fl2va_8step`)** 会根据你绑定的槽位自动切换模式：**只绑 `first_frame` 时按 `I2VA` 写；同时绑 `first_frame` + `last_frame` 时按 `FL2VA` 写**。

| 模式 | 适用场景 | 提示词第一行（之后空一行接 `integrated_multimodal_description:`） |
|---|---|---|
| **T2VA** | 纯文生视频（无参考图） | 无头行，直接写 `integrated_multimodal_description:` |
| **I2VA** | `fl2va_8step` 仅绑首帧（1 张图锁定 0.00 秒开场） | `For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.` |
| **FL2VA** | `fl2va_8step` 绑首帧 + 尾帧（2 张图锁定起落） | `How the reference pictures align with the target video — Picture 1 (from Shot 1) aligns with the 0.00-second mark of the target video; Picture 2 (from Shot N) aligns with the S.SS-second mark of the target video.` |
| **L2VA** | 仅锁定最终尾帧（1 张图） | `How the reference pictures align with the target video — <Picture 1> (from [Shot N]) aligns with the S.SS-second mark of the target video.` |

说明：`Shot N` 为实际最后一个镜头编号；`S.SS` 为两位小数时长（例如 `15.00-second`、`8.00-second`）。
- **FL2VA 二次点名铁律**：除首行外，在 `integrated_multimodal_description` 建立开场画面时须再次明确点名 `Picture 1`，在最终落地收尾时须再次明确点名 `Picture 2`，不要用“第一张图/最后一张图”代称。
- **首尾帧 1:1 同构禁冲突运镜红线**：当 `fl2va_8step` 或 U32 同时绑定 `first_frame` 与 `last_frame`，且首帧与尾帧的机位、景别与构图完全一致（1:1 同构）时，**严禁在正文里写 `Push In`、`Pull Out`、`Zoom In`、`Arc Shot` 等改变景别或机位的冲突运镜词**（强行写会导致中段镜头畸变或在末帧硬跳回原景别）；改用 `Static Shot` 或极轻微呼吸手持，把视觉变化交给人物肢体微动作、神态反应与进出画调度。

---

## 2. Ref2VA 与 Hybrid 混合模式固定英文枚举值

### `summary` 开头任务类型（可按需用 ` + ` 组合，不重复）
- `reference generation`：图片/视频/音频作为生成参考（最常用）
- `keyframe completion`：图片承担首帧、关键帧或尾帧构图锚点
- `video editing`：直接编辑源视频（后接 `The target video is an edited version of <Video 1>.`）
- `video continuation`：从源视频末尾续写
- `audio reuse`：直接复制全部或部分原音轨信号
- `audio reference`：仅参考音色、节奏、语调或曲风，不复制原信号

> **U32 首尾帧+多参混合模式（`cloud_u32_480p` / `cloud_u32_768p` / `cloud_u32_1080p` 原生支持，与折叠 `hybrid_cobijada_768p` 区分）**：
> - **U32 现役三档（推荐）**：`first_frame` / `last_frame` 通过独立特殊槽位走 `MiniMaxH3AddGuide(frame_idx=0 / -1)` 锁构图与画风，**不占用 `<Picture 1..N>` 编号**；`image1..image9` 专心承担 `<Picture 1..N>`（角色脸与设定）。写词仍按标准 Ref2VA 六段式：只需在 `subject_definitions` 里按 `image1..N` 定义 `<Subject N>`/`<Picture N>`，在 `summary`（或 `detailed_description` 开场）说明延用首帧开场构图与画风、从首帧环境逐步展开动作即可；未绑首尾帧时自动退化为纯多参 `[reference generation]`。
> - **旧折叠 `hybrid_cobijada_768p`**：无独立首尾帧槽位，`image1` 同时充当第 0 帧锚点与 `<Picture 1>`，`summary` 开头写 `[keyframe completion + reference generation]`。

### `retention_analysis` 关系标记
可见内容（`<Subject N>` / `<Picture N>` / `<Video N>`）：
- `fully_preserved`：定义里承诺保留的特征完整保留
- `partially_preserved`：保留一部分，其余按剧情变化
- `attribute_transfer`：把参考特征迁移到另一目标主体
- `weak_reference`：仅借用风格、氛围或镜头节奏

音频（`<Audio N>`）：
- `fully_copy`：整条原音轨作为最终音轨复用
- `partially_copy`：截取/复用部分时间线或音层
- `reference`：参考音色、语速或曲风，不复制原信号
- `weak_reference`：仅参考大致氛围类别

---

## 3. 镜头运动常用写法（放进自然动作句子，不堆在句尾）

- `Push In` / `Pull Out`：机位前推 / 后拉
- `Zoom In` / `Zoom Out`：变焦推近 / 拉远
- `Pan Left` / `Pan Right`：机位不动，水平左右摇镜
- `Truck Left` / `Truck Right`：整机水平左右横移
- `Tilt Up` / `Tilt Down`：上下俯仰摇镜
- `Pedestal Up` / `Pedestal Down`：整机垂直升降
- `Arc Shot`：围绕主体弧形环绕
- `Tracking Shot`：跟拍移动中的主体
- `Static Shot`：固定机位（注意画面内仍要有自然持续动作，避免写成定格僵死）
- `Shake Slightly` / `Shake Strongly`：轻微 / 明显手持抖动
- `POV`：主观视角

幅度和速度只在必要时补充：`with small amplitude` / `with large amplitude`、`at slow speed` / `at fast speed`。

---

## 4. 对白、旁白、画面文字与静态生图规范

- **在屏对白**：
  `<Subject 1>（S1）回头压低声音说：<d>[Chinese] 别出声，前面有人。</d>`
- **离屏旁白**：
  `<Subject 1>（S1）以离屏旁白平稳说道：<d>[Chinese] 那天夜里，巷口一盏灯都没亮。</d>，画面中人物嘴唇始终闭合。`
- **跨切镜同一句**：
  在切镜前句尾和切镜后句首各加 `<scenetrans>`，并说明声音连续跨过切点。
- **片尾截断**：句末加 `<|cutoff|>`（ComfyUI MiniMax 本地分词器原生注册词元；若调用外部官方纯文本接口文档记为 `<cutoff>`）。
- **画面可见文字**（招牌、屏幕、海报）：用双引号写死精确字样，且说明不添加额外文字或字幕。
- **静态生图 / 改图提示词（`codex_builtin_image` 默认优先，云端备用 `h3_image_t2i` / `h3_image_edit`；可选折叠 `krea2_*` / `moss_*`）**：
  - 不使用视频六段式或三段式，直接用自然语言写清构图、机位、主体姿态、材质与光线；
  - 默认优先走本机 Codex 内置生图（`codex_builtin_image`，免占云端显卡）；无 Codex 时回退云端 `h3_image_t2i` / `h3_image_edit`；
  - `h3_image_edit` 多图编辑在底层按**无尖括号**标签 `Picture 1:`、`Picture 2:` 注入，正文直接以 `Picture 1`、`Picture 2` 指代要保留与修改的区域（例如“保留 Picture 1 的巷道建筑透视与夜色光线，将右侧木门替换为蓝色塑料筐”）。
  - **静态首帧合图禁机位死锁（严防“人物贴纸感”）**：用空景图（`Picture 1`）与角色参考图（`Picture 2`）合成短剧首帧时，**严禁在开头写死 `STRICTLY preserve 100% of Picture 1's exact framing`**（锁死原空景机位与透视会把人物硬贴成比例失调的平面贴纸）；必须明确写出**等效焦段、机位高度、景深虚化、角色与环境建筑的物理比例锚、共同方向主光及脚底接触投影**，允许模型按新机位自然重构背景透视与虚实层次；引用带白底、文字标注或身高标尺的角色设定表时，明文注明仅提取人物形象与服饰，不复制白底、文字与标尺。
