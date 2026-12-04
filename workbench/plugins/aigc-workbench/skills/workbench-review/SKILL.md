---
name: workbench-review
description: 使用标准 aigc-workbench MCP 读取工作台批注、局部裁图与画布摘要，实时修改画布节点/连线或 Video Card，并回写待验收结果。用户说“打开 AIGC 工作台”“按工作台批注修改”“处理批注 #A01”或“审片改画布”时使用。
---

# AIGC Workbench 审片与批注联动指南

## 1. 在右侧内置浏览器打开工作台

优先打开自适应嵌入直达页（自动跳到上次打开的项目和画布并收起冗余侧栏）：

```text
http://127.0.0.1:17372/embed
```

如果本地工作台尚未启动，在仓库根目录执行（任选其一）：

```bash
npm run workbench
```


## 2. 每次开干先拉取高密度简报（禁倾倒整份画布 JSON）

每轮先调用：

- `workbench_get_digest`

该接口只返回当前画布摘要、`pending / awaiting_review / rejected` 批注、焦点节点（含 1 跳相邻节点）和关联 Video Card，把上下文控制在极低 Token。

## 3. 处理图像局部框选批注

凡批注锚点为 `image_region` 或带参考图路径，先调用：

- `workbench_get_annotation({ annotationId: "A01" })`

它会同时返回批注详情、原图与目标节点/卡数据，以及两张 PNG 图像块（红框总览图 + 局部高清放大图）。直接看图定位修改点，不要猜测坐标方位。

## 4. 修改画布与 Video Card

- 改画布节点、连线或分阶段摆盘：调用 `workbench_apply_canvas_ops`，带上当前 `canvas.revision`（`expectedRevision`）与一句简短中文 `summary`，右侧浏览器会实时收到 SSE 推送并高亮变更节点，支持一键撤回。
- 改视频卡双栏提示词、参考槽或参数：调用 `workbench_update_video_card`。
- 只有需要查看未出现在摘要中的远端节点时，才按 `nodeIds` 过滤调用 `workbench_get_canvas`。

## 5. 回写验收状态（重要）

修改完成后，不要直接把批注标成 `resolved`，应调用：

- `workbench_resolve_annotation({ annotationId: "A01", status: "awaiting_review", agentSummary: "已调整提示词并补充手部约束", agentBatchId: "...", agentTouchedNodeIds: ["..."] })`

由用户在右侧浏览器看高亮后点「通过」或「打回追评」。
如果用户开启了高频直发审片并让你持续待命，可调用 `workbench_wait_for_annotation` 等待下一条直发批注。
