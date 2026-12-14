# 超测服（Pro 自用版）与好友发布版（Friend）双轨运维指南

## 1. 这套架构在软件工程里叫什么？

把你自己的完整研发环境（本机显卡 + 云端多卡 + 全量实验工作流 + 可视化工作流管理）和发给朋友用的精简稳定版放进**同一个 Git 仓库**，通过运行时配置与分支控制展示范围，在软件工程里叫两个互补机制的组合：

1. **单仓多模式 / 特性开关（Single Codebase + Feature Flag）**：
   - 从 `v1.1.0` 起，`main` 与所有发布分支统一默认启用 `FEATURE_LOCAL_GPU=true`（自动兼容本机 Tela v0.4.10 与可选本地 ComfyUI `:8188 / :8189`），同时 `.env.example` 与发布产物彻底保持云端 Token/UUID/网址留空，确保未经授权绝不会触发维护者的云端计费。
   - `.env.local` 中的 `STUDIO_EDITION=pro`（**超测服**）额外解锁分支分身抽屉（Branch Launcher）、`/workflows` 可视化工作流管理与编辑、全量内部实验工作流（含仅 `pro_enabled` 的槽位）；`STUDIO_EDITION=friend`（**默认交付配置**）同样具备本机 Tela 硬件自动检测、分级灰置与可选云端双开能力，只呈现经过稳定验收的 9+3 工作流集合，对弱配置或缺少权重/Token 的工作流自动灰置并给出明确提示。
2. **发版与分支统一原则**：
   - 长期演进与交付全部收敛于 `main` 与 GitHub Releases；临时研发或功能分支完成验收后及时合回 `main`，并通过 `node scripts/studio.mjs release-check` 严查 `.env.local` 未跟踪、`.env.example` 保持 `FEATURE_LOCAL_GPU=true` 且所有云端凭据字段为空、开放工作流无写死 `:8188/:8189` 路由漏网。

---

## 2. 两台 AutoDL 实例能两路并发吗？冷放花多少钱？

- **关机费用**：
  - AutoDL 普通按量容器：关机算力费 **0 元/小时**，默认盘静态费 0 元（连续关机满 15 天前需无卡开机保活一次）。
  - AutoDL.Art 应用实例：关机算力费 **0 元/小时**，基础系统盘约 **0.10 元/天**（连续关机 60 天内保留）。
- **两路并发（已原生支持）**：
  - 在引擎内部，本机 `:8188`、本机 `:8189`、云端主实例（`cloud:primary`）、云端备用实例（`cloud:backup`）各自拥有独立执行通道，**互不阻塞**。
  - 在 `.env.local` 中配置：
    - `AUTODL_CONCURRENCY_MODE=failover`（默认，省钱保守模式）：平时只开一台云端机，主实例没库存才切备用机。
    - `AUTODL_CONCURRENCY_MODE=parallel`（双机并发模式）：当任务选「云端自动」时，若主实例本机有任务在跑、或云端 ComfyUI `/queue` 检测到已有别人正在出片，引擎会自动唤醒备用实例并把第二个任务分流过去，实现真正的**两路云端并发**；两台机各自独立做空闲倒计时与自动关机，互不打断。
  - **两个朋友同时用时的推荐配法**：
    - 方式 A（自动分流）：两人都写入相同主备 UUID，并开启 `AUTODL_CONCURRENCY_MODE=parallel`；谁先发片谁占主实例，第二个人同时发片自动唤醒备用实例。
    - 方式 B（错峰偏好）：朋友 A 设 `AUTODL_PREFERRED_SLOT=primary`，朋友 B 设 `AUTODL_PREFERRED_SLOT=backup`，并保持 `AUTODL_CONCURRENCY_MODE=parallel`（或 `failover`），平时各开各的，缺卡时自动借用另一台。

---

## 3. 需要开两套端口吗？

- **平时自用不需要两套端口**：当你完成从旧版 `E:\AIGC-Workbench` 迁移后，直接停掉旧目录服务，在本仓库 `.env.local` 里用标准端口（`17372 / 17373 / 8199`）+ `STUDIO_EDITION=pro` + `STUDIO_ROOT=E:\AIGC-Studio` 一套跑到底即可。
- **迁移过渡期或并行验好友版时可以用第二套端口**：例如本仓库 `.env.local` 设为 `18372 / 18373 / 18199`，就能在不关停旧工作台的前提下并行验收；以后如果你想同时开一个 `main` worktree 模拟朋友视角验收，给它配 `18372 / 18373 / 18199` + `STUDIO_EDITION=friend` 即可。

---

## 4. 日常工作流升级与向好友发版的标准闭环

1. **在 `dev` 超测服调优与升级**：
   - 打开工作台顶栏「工作流管理（`/workflows`）」。
   - 克隆现有工作流做实验变体，或点「编辑 / 升级」直接导入新版 ComfyUI `.api.json`。
   - 切到「多显卡预检」页签，分别针对 **本机 `:8188`**、**本机 `:8189`** 或 **云端主/备实例** 点一键 `/object_info` 预检，确认 0 缺节点、0 缺模型。
   - 在画布/视频卡的「执行显卡」下拉里选本机或云端实片验效。
2. **决定哪些工作流下放给朋友**：
   - 只有实测稳定、云端镜像也已补齐权重的工作流，才打开列表上的 **「好友版开放」** 开关（对应 `.profile.json` 的 `enabled: true`）；纯自用或本机实验流只开「自用启用」。
3. **发版前体检并合入 `main`**：
   ```bash
   node scripts/studio.mjs release-check
   git status -sb
   git checkout main
   git merge --ff-only <feature-branch>
   git push origin main
   ```
   推送后，朋友打开工作台即可在顶部看到新版提示，一键无损升级（作品与 `.env.local` 均不受影响）。

---

## 5. 从旧版 `E:\AIGC-Workbench` 切换到超级好友端

1. 确认旧版当前没有正在生成的视频任务。
2. 停止旧版 `E:\AIGC-Workbench` 与 `E:\MiniMaxH3\h3-engine`（本地 ComfyUI `:8188` 和 `:8189` **保持开着即可**，新版通过 HTTP 直接连它们，不再硬依赖 `E:\MiniMaxH3\input` 磁盘路径）。
3. 在本仓库运行一键配置（示例，按需补充你的 AutoDL 参数）：
   ```bash
   node scripts/studio.mjs set-remote --edition pro --concurrency parallel --local-video http://127.0.0.1:8188 --local-image http://127.0.0.1:8189
   ```
4. 将 `.env.local` 端口改为标准端口（`17372 / 17373 / 8199`）并确认 `STUDIO_ROOT=E:\AIGC-Studio`，执行：
   ```bash
   node scripts/studio.mjs doctor
   node scripts/studio.mjs start
   ```
   你的所有既有项目（如 `zhiqing-clean`、`zhiqing-demo`）会原样出现在工作台中。

---

## 6. 分支版本快捷入口（按 Branch 独立开分身测试）

每次切出新分支（或想在自己电脑上并行验证 `main` 好友发布版效果），都不需要重新装依赖或手动改端口，直接用**分支版本快捷入口**：

- **网页端一键管理（Pro 超测服顶栏）**：点击顶栏「分支入口」打开抽屉，支持新建分支分身、选择运行版本（`超测服 Pro` / `好友发布版 Friend`）、一键启停、新标签直达、生成桌面快捷方式或清理移除。
- **命令行一键操作**：
  ```bash
  # 给已有分支（如 main 好友版）建独立分身并生成桌面快捷方式
  node scripts/studio.mjs branch create main --edition friend --desktop

  # 从当前分支拉一条全新实验分支，创建分身并立刻启动
  node scripts/studio.mjs branch create exp-u32-v2 --edition pro --desktop --start

  # 查看所有分支分身、分配端口与运行状态
  node scripts/studio.mjs branch list

  # 单独启停或移除分身（移除会自动先解绑目录联接，绝不影响主仓依赖与用户作品）
  node scripts/studio.mjs branch start main --open
  node scripts/studio.mjs branch stop main
  node scripts/studio.mjs branch remove exp-u32-v2
  ```
- **双击快捷脚本**：每个分身都会在 `.branch-launchers/` 目录自动生成 `启动-<分支>-<版本>-<端口>.bat` 和 `停止-<分支>.bat`（勾选桌面快捷方式还会同步放到 Windows 桌面），双击即可自动拉起并打开浏览器。
- **隔离机制**：分身工作树存放在仓外同级目录 `../.aigc-director-studio-branches/<slug>`，端口按槽位自动顺延分配（槽位 1 为 `19172 / 19173 / 19199`，槽位 2 为 `19272 / 19273 / 19299`），依赖未变时通过目录联接秒级复用（Vite 缓存按分身独立落在 `.vite-cache/` 互不干扰），`.env.local` 继承你的配置但隔离端口与版别。

