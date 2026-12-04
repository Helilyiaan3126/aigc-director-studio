# MiniMax H3 官方模式、标签与对白速查

本文件用于核对官方协议里的固定英文头行、字段值与示例，自然语言正文默认写中文。

---

## 1. 基础模式对齐头行（T2VA / I2VA / FL2VA / L2VA）

| 模式 | 适用场景 | 提示词第一行（之后空一行接 `integrated_multimodal_description:`） |
|---|---|---|
| **T2VA** | 纯文生视频（无参考图） | 无头行，直接写 `integrated_multimodal_description:` |
| **I2VA** | 1 张图作为 0.00 秒首帧 | `For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.` |
| **FL2VA** | 2 张图分别为首帧和尾帧 | `How the reference pictures align with the target video — Picture 1 (from Shot 1) aligns with the 0.00-second mark of the target video; Picture 2 (from Shot N) aligns with the S.SS-second mark of the target video.` |
| **L2VA** | 1 张图作为最终尾帧 | `How the reference pictures align with the target video — <Picture 1> (from [Shot N]) aligns with the S.SS-second mark of the target video.` |

说明：`Shot N` 为实际最后一个镜头编号；`S.SS` 为两位小数时长（例如 `15.00-second`、`8.00-second`）。

---

## 2. Ref2VA 固定英文枚举值

### `summary` 开头任务类型（可按需用 ` + ` 组合，不重复）
- `reference generation`：图片/视频/音频作为生成参考（最常用）
- `keyframe completion`：图片承担首帧、关键帧或尾帧构图锚点
- `video editing`：直接编辑源视频（后接 `The target video is an edited version of <Video 1>.`）
- `video continuation`：从源视频末尾续写
- `audio reuse`：直接复制全部或部分原音轨信号
- `audio reference`：仅参考音色、节奏、语调或曲风，不复制原信号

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

## 4. 对白、旁白与画面文字规范

- **在屏对白**：
  `<Subject 1>（S1）回头压低声音说：<d>[Chinese] 别踩水坑，前面有人。</d>`
- **离屏旁白**：
  `<Subject 1>（S1）以离屏旁白平稳说道：<d>[Chinese] 那天夜里，巷口一盏灯都没亮。</d>，画面中人物嘴唇始终闭合。`
- **跨切镜同一句**：
  在切镜前句尾和切镜后句首各加 `<scenetrans>`，并说明声音连续跨过切点。
- **结尾截断**：句末加 `<cutoff>`。
- **画面可见文字**（招牌、屏幕、海报）：用双引号写死精确字样，且说明不添加额外文字或字幕。

---

## 5. 紧凑示范（Ref2VA · 15 秒短剧镜头，约 430 字）

```text
subject_definitions:
<Subject 1> 是 <Picture 1> 中的九岁男孩一一，短黑碎发，灰蓝插肩短袖配卡其短裤，背着旧橄榄绿帆布双肩包，仅提取人物形象与服饰，不复制设定表白底与标注文字。
<Subject 2> 是 <Picture 2> 中的昏暗老巷夜色环境，包含潮湿青石板路、斑驳砖墙与远处暖黄路灯。
<Picture 3> 仅作为高预算二维赛璐璐动画画风的线条、阴影层次与色彩质感参考，不复制原图构图。

summary:
[reference generation] 目标视频采用 <Picture 3> 的二维赛璐璐动画质感，呈现 <Subject 1> 在 <Subject 2> 的狭窄夜巷中匆忙奔跑、回头张望并闪身躲进木箱后的连贯动作。

retention_analysis:
<Subject 1>（出现在 [Shot 1]、[Shot 2]）：fully_preserved - 保持男孩五官、短发、灰蓝短袖与橄榄绿帆布包一致。
<Subject 2>（出现在 [Shot 1]、[Shot 2]）：fully_preserved - 保持潮湿夜巷、砖墙与远处暖黄路灯的空间结构与冷暖光比。
<Picture 3>（画风参考）：weak_reference - 仅保留二维赛璐璐线条与电影级冷暖阴影质感。

detailed_description:
整体为高预算二维赛璐璐动画质感，夜巷冷蓝暗影与远处暖黄路灯形成鲜明侧逆光。
[Shot 1] 中全景低机位 Tracking Shot 紧跟 <Subject 1> 沿 <Subject 2> 的湿润巷道朝镜头左前方快跑，背包随奔跑起伏，衣摆被夜风带起，鞋底踏过积水溅出细小水花。他边跑边偏头向身后巷口急扫一眼，眉头收紧，嘴唇微张急促换气。
[Shot 2] At 00:07.500, 镜头切到近景侧拍，小幅度手持跟随 <Subject 1> 贴近右侧墙角的旧木箱急刹侧身蹲下，双手按住膝盖，背紧贴潮湿砖墙。<Subject 1>（S1）压低喘息声急促说道：<d>[Chinese] 千万别拐过来。</d> 镜头以小幅度慢速 Push In 逼近他从木箱边缘探出的半张脸，远处路灯光斑在潮湿墙面微晃，他目光死死盯向巷口方向，胸口持续起伏。

overall_soundscape:
清晰的胶鞋踩过湿石板路与溅水的脚步声，急刹蹲下时的沉闷落地声，以及男孩压抑而清晰的喘息声；巷道远处隐约有一两声闷响。

non_diegetic_music:
N/A
```
