# AIGC 工作台联动与 16 套 Profile 选型速查

## 1. 工作台两套接入方式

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

浏览器工作台地址（左侧聊 Agent，右侧内置浏览器打开）：
- 嵌入直达模式（自动进入上次项目与画布，收起多余边栏）：`http://127.0.0.1:17372/embed`
- 完整总控台：`http://127.0.0.1:17372`

---

## 2. 生图路由与引擎 Profile 选型参考

- **生图优先策略（Codex 默认优先）**：只要本机可用 Codex（Bridge 返回 `codex_builtin_image`），画布节点与生图工作台默认选中 **Codex 内置生图（免占云端显卡）**；仅在无 Codex 或显式切换时回退云端 `h3_image_t2i` / `h3_image_edit`。
- **云端首期默认启用（6 套主力，其余默认折叠，`H3_SHOW_ALL_PROFILES=1` 可展开全部 17 套）**：
  - 视频主力：`cobijada_480p`（480P 极速试片）、`local_cobijada_768p`（768P 主力）、`fl2va_8step`（首/首尾帧锁定）
  - 2K 超分：`relayvsr_2k`（16:9 横屏视频超分）
  - 云端备用生图：`h3_image_t2i`（H3 Image INT8 文生图）、`h3_image_edit`（H3 Image INT8 编辑）

以下为仓库完整 Profile 目录参考（`remote_http` 纯 HTTP 远程固化模式）：

### 视频工作流（7 套）
| Profile ID | 模式 | 适用场景 | 注意事项 |
|---|---|---|---|
| `local_cobijada_768p` | `ref2va` | 日常主力 768P 多图参考生视频（8 步） | 禁写慢动作词；时间轴勿堆高频摩擦噪词 |
| `hybrid_cobijada_768p` | `ref2va` | 768P 混合首帧锁死 + 多图参考（8 步） | 适合首帧构图要焊死同时带多主体参考 |
| `cloud_u32_1080p` | `ref2va` | 1080P 高画质成片（10 步，无加速 LoRA） | 耗时更长；跑 9:16 竖屏勿套横屏 2K 超分 |
| `local_u32_1080p` | `ref2va` | 1080P 高画质成片（本地/远程同图） | 同上 |
| `local_h3_2d_combat_768p` | `ref2va` | 768P 2D 高动态/暗景动作戏 | 禁用“黑白冲击帧”防黑屏 |
| `fl2va_8step` | `i2va` | 首帧 / 首尾帧强锁定（8 步） | 必须带官方 `I2VA` / `FL2VA` 英文首行 |
| `fl2va_anime2d_768p` | `i2va` | 2D 动画向首帧 / 首尾帧（768P） | 必须带官方 `I2VA` / `FL2VA` 英文首行 |

### 生图工作流（8 套）
| Profile ID | 模式 | 说明 | 云端镜像装包情况 |
|---|---|---|---|
| `h3_image_t2i` | `t2i` | H3 Image 文生图（静态分镜/空景） | 默认预装 |
| `h3_image_edit` | `image_edit` | H3 Image 局部改图 / 换装 / 补道具 | 默认预装 |
| `krea2_t2i` | `t2i` | Krea 2 文生图 | 需云端加装 `--with-krea2` |
| `krea2_styleref` | `styleref` | Krea 2 风格迁移生图 | 需云端加装 `--with-krea2` |
| `krea2_relay_i2i` | `i2i` | Krea 2 图生图接力重绘 | 需云端加装 `--with-krea2` |
| `krea2_character_fourview` | `t2i` | Krea 2 角色四视图/设定表 | 需云端加装 `--with-krea2` |
| `moss_image_t2i` | `t2i` | MOSS Image 写实文生图 | 需云端加装 `--with-moss` |
| `moss_image_anime_t2i` | `t2i` | MOSS Image 2D 动画文生图 | 需云端加装 `--with-moss` |

### 超分工作流（1 套）
| Profile ID | 模式 | 说明 | 注意事项 |
|---|---|---|---|
| `relayvsr_2k` | `upscale` | 1080P → 2K 视频超分 | 仅用于 16:9 横屏 1080P，9:16 竖屏不要启用 |
