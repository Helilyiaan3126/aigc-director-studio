# AIGC Director Studio

轻量本地无限画布工作台 + MiniMax H3 本机/云端混合调度引擎 + 官方机械忠实版 H3 提示词技能。

从 `v1.1.0` 起，仓库 `main` 与发布版已统一：**默认开启本机 GPU 开关（`FEATURE_LOCAL_GPU=true`），零云端 Token 默认即可安全上手**——绝不会擅自消耗维护者的云端算力或产生未授权资费：
- **静态生图**：本机装有 **Codex** 时默认走 **Codex 内置生图（免占显卡）**；未装 Codex 且未配置云端时，如本机运行了 ComfyUI `:8189` 可走本机出图。
- **视频主力 3 组 × 3 档共 9 套 + 3 套辅助件**：U32 多图参考（480P/768P/1080P）、Tela W4A8+Pika 极速多图（480P/768P/1080P）、Tela W4A8 8 步首尾帧 FL2VA（480P/768P/1080P），外加 2K 清晰度超分与云端备用 H3 生图/改图。
- **本机自动部署与硬件门槛**：`setup` 会先检测 NVIDIA 显卡与系统内存。**满足门槛（RTX 30 系 `sm_86+`、>=10 GB 显存、>=24 GB 内存）自动安装 `Tela v0.4.10` 与 7 个公共 W4A8 权重（支持轻/中度 Offload 与断点续传）；配置不足则跳过 ~54 GiB 下载并在工作台将本机选项整卡灰置、说明原因**。
- **云端严格按 Token 隔离**：`.env.example` 与安装包不包含任何 AutoDL Token、实例 UUID 或 6006 网址。未写入自有 Token 时，工作台会将所有云端槽位灰置拦截（0 云端计费）；后续用 `set-remote` 写入后，即刻解锁「本机优先 + 云端多卡自动兜底与空闲 20 分钟停表」。支持 Windows 10/11 与 macOS。

---

## 给朋友看：无需 Token，3 步上手

不需要自己敲命令，直接把本仓库地址与 [docs/FRIEND_START_PROMPT.txt](docs/FRIEND_START_PROMPT.txt) 交给你的桌面 AI 助手（T3 Code / Codex / Cursor / TRAE / WorkBuddy 等）：

1. **硬件自检与一键安装**：AI 助手运行 `doctor` 体检并执行 `node scripts/studio.mjs setup`。若本机满足 NVIDIA `>=10 GB` 显存与 `>=24 GB` 内存，自动安装 Tela 引擎与 W4A8 权重并按能力放行 480P / 768P / 1080P；弱配置会自动跳过大模型下载、只装轻量化画布与示范工程 `zhiqing-demo`。
2. **可选写入云端 Token（不填绝不扣费）**：如果你拿到了自己的 AutoDL Token 与实例 ID（或静态 6006 地址），用隐藏输入 `node scripts/studio.mjs set-remote --autodl-primary "<UUID>" --prompt-token` 写入 `.env.local`（不会进 Git），点生成自动开机，空闲 20 分钟自动停表。
3. **启动创作与一键无损升级**：打开 `http://127.0.0.1:17372/embed`（或 `http://127.0.0.1:17372`）在无限画布与审片台协同创作；排障运行 `node scripts/studio.mjs diagnose` 输出脱敏诊断报告；后续新版在网页顶栏点「一键更新并重启」即可无损同步界面、后台与技能。

新手朋友可直接双击打开离线交互教程：[docs/FRIEND_TUTORIAL.html](docs/FRIEND_TUTORIAL.html)（图文示例、硬件分级标准、9+3 选型与一键复制话术）；纯文字简版见 [docs/HUMAN_QUICKSTART.md](docs/HUMAN_QUICKSTART.md)。

---

## 本机硬件分级与 Offload 准入标准

| 硬件级别（引擎标识） | 显存 & 内存要求 | 开放分辨率 | Offload 与推荐预算 | 体验定位 |
|---|---|---|---|---|
| **配置不足（`unsupported`）** | 非 RTX 30xx+ (`< sm_86`)、显存 `< 10 GB`（约 `< 9800 MiB`）或内存 `< 24 GB`（约 `< 22 GB`） | 全部灰置禁用 | `unsupported` | **直接跳过 54 GiB 模型下载**；防止每步退化成 18 分钟页交换卡死 |
| **480P 试片档（`tier_480p_offload`）** | RTX 30xx+，`10–12 GB` 显存 + `24+ GB` 内存（或 `12 GB` 显存 + `24–31 GB` 内存） | `480P`（768P/1080P 灰置） | 中度 Offload（Win `8gb`） | 动作走位与镜头节奏低成本试片 |
| **768P 轻中负载档（`tier_768p_offload`）** | `12 GB` 显存 + `32+ GB` 内存（或 `16 GB` 显存 + `24–31 GB` 内存） | `480P` / `768P`（1080P 灰置） | 中度 Offload（Win `8gb`） | 主力抽卡分辨率，接受轻中度系统内存搬运 |
| **16G 甜点全能档（`tier_16gb_sweetspot`）** | `16 GB` 显存（如 4070 Ti SUPER / 4080S）+ `32+ GB` 内存 | `480P` / `768P` / `1080P` | 轻度 Offload（Win `12gb`） | 480P/768P 高速出片，1080P 建议 ≤5 秒短镜 |
| **24G+ 满血常驻档（`tier_24gb_full`）** | `24+ GB` 显存（如 3090 / 4090）+ `32+ GB` 内存 | `480P` / `768P` / `1080P` | 无 Offload（`auto`） | 全分辨率常驻显存，无需 CPU 内存卸载 |

> 即使硬件达到某档，如果缺失 Tela 二进制或 7 个模型之一，工作台也会将本机选项灰置并提示执行 `node scripts/studio.mjs setup-local` 断点补齐。

---

## 系统结构与物理隔离

```text
用户电脑（Win / Mac，默认 FEATURE_LOCAL_GPU=true；无 Token 时零云端计费）
├── 程序仓（本仓库，可随时无损 git pull 更新）
│   ├── workbench/     无限画布 v2 前端 (:17372) + Bridge (:17373，含小团队协同与 Codex 生图) + 7 工具 MCP
│   ├── engine/        H3 调度引擎 (:8199) + 本机硬件探针/Tela 运行器 + AutoDL 开关机与兜底链路由
│   ├── skills/h3/     唯一外发技能（官方机械忠实版 + 按需导演物理调度附页 + 工作台联动）
│   ├── scripts/       Win+Mac 启停/硬件分级与 Tela 断点安装/脱敏诊断/发版体检/无损更新、云端 6006 网关
│   ├── .studio-tools/ 本机托管运行件（Tela v0.4.10 等，Git 忽略；模型默认 ~/.tela/models 或复用意图目录）
│   └── .env.local     本地私密配置（只存用户自有 Token/实例 ID 或本机目录，Git 严格忽略）
│
└── 独立创作目录（默认 ~/AIGC-Studio，可用 --studio-root 指定，更新程序绝不覆盖）
    ├── studio.json
    └── projects/
        ├── zhiqing-demo/   首次安装从 GitHub Release 断点续传拉取的示范工程
        └── <你的新项目>/
                                │
                                ▼ （可选，仅在写入自有 Token/网址后生效：经 :6006 边车网关发往云端槽位）
云端算力（同构 AutoDL 实例：便宜主/备池 + 可选高显存 1080P 槽）
```

---

## 文档索引

| 面向谁 | 文档路径 | 说明 |
|---|---|---|
| 协作者 / 抽卡师（实战网页） | [docs/SHORT_DRAMA_PLAYBOOK.html](docs/SHORT_DRAMA_PLAYBOOK.html) | 双击离线看：开源赛道短剧首尾帧全流程、9+3 选型、实机圈注界面、翻车急救与报错反馈 |
| 发给朋友一键转 AI | [docs/FRIEND_START_PROMPT.txt](docs/FRIEND_START_PROMPT.txt) | 零 Token 本机优先装机启动词（可直接转发给桌面 AI 助手；含可选云端扩容步骤） |
| 朋友（交互网页） | [docs/FRIEND_TUTORIAL.html](docs/FRIEND_TUTORIAL.html) | 双击即看，含硬件分级标准、9+3 工作流对照与一键复制话术 |
| 朋友（Markdown） | [docs/HUMAN_QUICKSTART.md](docs/HUMAN_QUICKSTART.md) | 极简 3 步部署与日常使用指南 |
| 朋友的 AI Agent | [docs/AGENT_DEPLOY_GUIDE.md](docs/AGENT_DEPLOY_GUIDE.md) | 机器可执行部署、`setup-local`、MCP 接驳、按需云端配置与无损更新 |
| 写提示词与改画布 | [skills/h3/SKILL.md](skills/h3/SKILL.md) | 唯一外发 V4 MiniMax H3 技能（含 `director-craft.md` 等 3 张按需附页） |
| 维护者（双轨发版 & 运维） | [docs/PRO_AND_RELEASE_GUIDE.md](docs/PRO_AND_RELEASE_GUIDE.md) | Pro 超测开关、分支分身、云端并发展开与发版检查规范 |
| 维护者（云端镜像） | [docs/AUTODL_IMAGE_CHECKLIST.md](docs/AUTODL_IMAGE_CHECKLIST.md) | AutoDL 基础镜像 10 分钟一键固化与双实例验收单 |
| 版本更新记录 | [CHANGELOG.md](CHANGELOG.md) | 按时间倒序记录各版本功能演进、工作流调整与修复项 |
