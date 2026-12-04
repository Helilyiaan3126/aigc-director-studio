# AIGC 工作台联动、主力模式与完整 Profile 选型速查

## 1. 工作台接入、快捷出片路线与网页一键更新

### 方式 A：标准 stdio MCP（推荐，Codex / T3 Code / Cursor / TRAE / WorkBuddy）
通过 `workbench/bridge/src/mcp.ts` 提供 7 个工具，底层均访问本地 Bridge（默认 `http://127.0.0.1:17373`）：

| MCP 工具 | 用途 | 常见时机 |
|---|---|---|
| `workbench_get_digest` | 拉取当前画布摘要、未结批注、焦点节点与关联卡片 | 每轮开干第一步（避免倾倒整份画布 JSON） |
| `workbench_get_annotation` | 读取单条批注详情 + 红框总览图 + 局部高清放大图 | 处理 `image_region` 框选批注必调 |
| `workbench_get_canvas` | 按 `nodeIds` 精准拉取摘要之外的远端节点 | 只在摘要里缺节点时按需调用 |
| `workbench_apply_canvas_ops` | 批量增删改画布节点/连线并实时推送 SSE 到浏览器 | 必须传当前 `expectedRevision` 与简短中文 `summary` |
| `workbench_update_video_card` | 修改镜头卡提示词、参考图槽位、Profile 或参数 | 写完/改完提示词后回写镜头卡 |
| `workbench_resolve_annotation` | 回写批注处理结果 | 改完后设为 `awaiting_review`，等用户审片点通过/打回 |
| `workbench_wait_for_annotation` | 挂起等待用户在浏览器发出的下一条实时批注 | 高频协同审片时使用 |

### 方式 B：无 MCP 客户端的本地 CLI（纯终端 Agent）
仓库自带 `scripts/workbench-cli.mjs`，功能与上述 7 个工具完全对齐：

```bash
node scripts/workbench-cli.mjs health
node scripts/workbench-cli.mjs projects
node scripts/workbench-cli.mjs digest <projectId>
node scripts/workbench-cli.mjs annotation <projectId> <annotationId>
node scripts/workbench-cli.mjs canvas <projectId> <canvasId>
node scripts/workbench-cli.mjs apply-ops <projectId> <canvasId> ops.json
node scripts/workbench-cli.mjs update-card <projectId> <cardId> patch.json
node scripts/workbench-cli.mjs resolve <projectId> <annotationId> "已按批注修改提示词"
```

### 浏览器工作台、快捷路线与自动更新入口
- **嵌入窄窗模式**（推荐摆在 AI 客户端右侧内置浏览器，自动还原上次项目与画布）：`http://127.0.0.1:17372/embed`
- **完整总控台**：`http://127.0.0.1:17372`
- **顶栏结构**：`项目 | 画布 | 生图 | 视频 | 资产` + `更多`（`镜头平铺 / 提示词库 / 配置`）；在 **「生图」** 页生成满意定妆照或首尾帧后，可直接点 **「转视频」** 一键新建 `fl2va_8step` 首帧卡或填入已有卡的 `first_frame` / `last_frame` 槽位。
- **统一自动更新**：Bridge 提供 `GET /api/system/update-status`（10 分钟检查缓存）与 `POST /api/system/update`（自动确认引擎无运行中任务且程序区干净后，由独立进程安全更新代码依赖并重启全部服务）；网页顶栏检测到新版本会显示「一键更新并重启」，界面、后台与 `skills/h3` 一并升级，不碰 `STUDIO_ROOT` 与 `.env.local`。

---

## 2. 好友版生图优先策略与首期 6 套主力配置（默认启用）

本仓采用 **`remote_http` 纯 HTTP 远程固化模式**：本地只跑轻量界面与调度引擎（`:8199`），由好友把微信私发的云端主/备 ComfyUI 公网地址写入 `.env.local`（零模型权重、零 SSH）。

- **静态生图默认路由（Codex 优先，免占云端显卡）**：
  - 本机检测到可用的 `codex` CLI 时，Bridge 会把 **`codex_builtin_image`（Codex 内置生图（默认 · 免云端显卡））** 动态置顶到 `/api/engine/profiles` 首位，生图页与画布默认直接选中它；若你在外部 Codex 对话直接调内置 `image_generation` 生图，将图片存到 `STUDIO_ROOT/projects/<projectId>/assets/generated/<filename>.png`，再用 `workbench_apply_canvas_ops`（带 `metadata.studioAssetRelPath`）贴回画布。
  - 本机未装 Codex CLI 或用户显式切换时，自动走云端 **H3 Image INT8（`h3_image_t2i` / `h3_image_edit`）**。
- **云端主力（默认启用以下 6 套；预计耗时按约 2 元/小时 AutoDL vGPU-32GB 4080S 实例估算）**：

| 界面显示名称（Profile ID） | 适用场景与槽位 | 提示词写法要求 | 云端 4080S 预计耗时 | 注意事项 |
|---|---|---|---|---|
| **首尾帧生视频 · 768P（尾帧可选）** (`fl2va_8step`) | 新手首选；`first_frame` 必填，`last_frame` 可选 | 单首帧按 **I2VA** 英文首行+三段式；首+尾帧按 **FL2VA** 英文首行+开尾二次点名 `Picture 1`/`Picture 2` | **15 秒实测约 25–30 分钟**；8 秒估算约 12–16 分钟 | 首尾姿势跨度太大时，仅锁 `first_frame` 不填 `last_frame` 往往更自然 |
| **多图参考 · 480P 快速试片** (`cobijada_480p`) | 参考 1–9 张角色/场景/画风图，低成本先看动作与运镜节奏 | Ref2VA 六段式 + `<Subject N>` / `<Picture N>` 持续点名 | **15 秒估算约 3–5 分钟**；8 秒估算约 2–3 分钟 | **只验动作与调度，别用来挑五官**；引擎硬拦截 `慢动作 / slow motion` |
| **多图参考 · 768P 正式出片** (`local_cobijada_768p`) | 参考 1–9 张图，8 步直接出 768P 正片 | Ref2VA 六段式 + `<Subject N>` / `<Picture N>` 持续点名 | **15 秒实测约 30–32 分钟**；8 秒估算约 14–18 分钟 | 保证人物脸部占足够画幅比例；引擎硬拦截 `慢动作 / slow motion` |
| **2K 清晰度超分（保留原声）** (`relayvsr_2k`) | 抽到满意成片后放大到 2K（**支持 `16:9` `2560×1440` 与 `9:16` `1440×2560`**） | 无需视频描述词，绑 `input_video` 即可 | **约 1–2 分钟** | 自动保留原片对白与环境音；不满意的废片别浪费超分 |
| **云端 H3 文生图（备用）** (`h3_image_t2i`) | 本机无 Codex 或需直接用 H3 静态出图 | 简洁英文自然语言，绝不套视频六段式 | 约 1 分钟内 | 有本机 Codex 时默认不用它，省下云端显卡只出视频 |
| **云端 H3 参考改图（备用）** (`h3_image_edit`) | 参考 1–5 张图局部修改 / 换装 / 补道具 | 英文自然语言；底层注入无尖括号 `Picture 1:`、`Picture 2:`，正文写 `Picture 1`/`Picture 2` | 约 1 分钟内 | 保持未修改区域视角、背景与光线一致 |

> **Ref2VA `ref_image_size` 参数注意**：ComfyUI 原生节点仅支持 `match`（默认）和 `max`（**没有 `original`**，选错会直接报错）。其中 `max` 会把参考图按高分辨率短边编码，单张参考图编码 token 放大约 **7 倍**、出片耗时成倍增加——**默认一律保持 `match`**（想看清五官优先靠大头/半身特写裁图提高人脸占比），仅在云端大显存且参考图 `≤3` 张近景特写时才考虑开 `max`。

---

## 3. 默认折叠的 11 套扩展配方（仓库共 17 套 JSON）

仓库 `engine/profiles/` 共包含 **17 套**配方文件；除上面 6 套默认启用（`enabled: true`）外，其余 **11 套**默认折叠，仅当维护者在云端镜像装齐对应节点/权重且引擎环境变量设置 `H3_SHOW_ALL_PROFILES=1` 时才会展示：

| Profile ID | 类型 / 步数 | 适用场景 | 启用前提与注意事项 |
|---|---|---|---|
| `hybrid_cobijada_768p` | 视频 `ref2va` · 8 步 | **[实验待验]** 768P 首帧像素锁死叠加多图参考 | `[keyframe completion + reference generation]` 六段式写法；尚未完成全量实片验收 |
| `local_h3_2d_combat_768p` | 视频 `ref2va` · 8 步 | 768P 2D 高动态动作/暗景镜头 | 禁用“黑白冲击帧”描述，防第 1 帧后出现黑屏 |
| `fl2va_anime2d_768p` | 视频 `i2va` · 8 步 | 2D 动画向首帧 / 首尾帧 | 同 `fl2va_8step`，须带 `I2VA`/`FL2VA` 对齐头行 |
| `cloud_u32_1080p` | 视频 `ref2va` · 11 步 | 1080P 无加速 LoRA 高画质基线（可选顺手 2K） | 耗时更长；如仅需成片再超分，优先用 768P + `relayvsr_2k` |
| `local_u32_1080p` | 视频 `ref2va` · 11 步 | 1080P 防 OOM 分块版（16GB 显存适配） | 同上 |
| `krea2_t2i` / `krea2_styleref` / `krea2_relay_i2i` / `krea2_character_fourview` | 静态生图 · 8 步 | Krea 2 文生图 / 风格迁移 / 接力重绘 / 四视图 | 需云端额外安装 Krea 2 模型与节点包（`--with-krea2`） |
| `moss_image_t2i` / `moss_image_anime_t2i` | 静态生图 · 6 步 | MOSS Image 写实 / 2D 动画文生图 | 需云端额外安装 MOSS Image 模型与节点包（`--with-moss`） |
