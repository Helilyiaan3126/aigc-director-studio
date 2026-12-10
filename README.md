# AIGC Director Studio

轻量本地无限画布工作台 + MiniMax H3 缩容到零算力调度引擎 + 官方机械忠实版 H3 提示词技能。

本地默认只跑界面与轻量调度（零模型权重、零 SSH、零云平台账号）：本机装有 **Codex** 时静态生图默认走 **Codex 内置生图（免占云端显卡）**，视频生成统一收敛为 **3 组 × 3 档共 9 套主力工作流**（U32 多图参考 480P/768P/1080P、Tela 极速多图 480P/768P/1080P、Tela 极速首尾帧 FL2VA 480P/768P/1080P）与 3 套辅助件（2K 超分、云端备用生图），通过统一 6006 边车网关发往云端主/备/高配实例；本机配齐显卡与引擎时，打开唯一特性开关 `FEATURE_LOCAL_GPU` 即可在同一套菜单里直接切本机运行。支持 Windows 10/11 与 macOS。

---

## 给朋友看：3 步上手

不需要自己敲命令，直接把本仓库与维护者微信私发的云端凭据交给你的 AI 助手（T3 Code / Codex / Cursor / TRAE / WorkBuddy 等）：

1. **首次体检与安装**：把 [docs/FRIEND_START_PROMPT.txt](docs/FRIEND_START_PROMPT.txt) 或 [docs/AGENT_DEPLOY_GUIDE.md](docs/AGENT_DEPLOY_GUIDE.md) 交给 AI 助手，自动完成 `doctor` 体检、macOS 签名 Node/Python 兼容补齐、权限前置检测与 258 MB 示范工程断点续传。
2. **安全配置按需自动开机**：通过终端隐藏输入（`--prompt-token`）或环境变量把 `AUTODL_TOKEN` 与主/备实例 ID 写入本地 `.env.local`（不会进 Git），平时显卡关机 0 元显卡费，点生成会自动唤醒对应云机，空闲 20 分钟自动关机停表；也兼容静态 6006 地址模式。
3. **启动创作与一键升级**：打开 `http://127.0.0.1:17372/embed`（或 `http://127.0.0.1:17372`），在无限画布与拉片审片台开始拍片；排障直接跑 `node scripts/studio.mjs diagnose` 输出脱敏诊断报告，后续升级在网页顶栏点「一键更新并重启」即可无损同步界面、后台与技能。

新手朋友可直接双击打开离线交互教程：[docs/FRIEND_TUTORIAL.html](docs/FRIEND_TUTORIAL.html)（图文+一键复制话术）；纯文字简版见 [docs/HUMAN_QUICKSTART.md](docs/HUMAN_QUICKSTART.md)。

---

## 系统结构与物理隔离

```text
用户电脑（Win / Mac，默认零权重、零 SSH；开启 FEATURE_LOCAL_GPU 可切本机显卡）
├── 程序仓（本仓库，几 MB，可随时无损 git pull 更新）
│   ├── workbench/     无限画布 v2 前端 (:17372) + Bridge (:17373，含 Codex 内置生图) + 7 工具 stdio MCP
│   ├── engine/        H3 调度引擎 (:8199) + 9 套视频主力/3 套辅助件 + AutoDL 自动开关机与兜底链路由
│   ├── skills/h3/     唯一外发技能（官方机械忠实版 + 按需导演物理调度附页 + 工作台联动）
│   ├── scripts/       Win+Mac 跨平台启停/安装/断点续传/脱敏诊断/一键无损更新、云端 6006 网关与补件
│   └── .env.local     本地私密配置（仅存 AutoDL 密钥/实例 ID 或本机路径，Git 忽略）
│
└── 独立创作目录（默认 ~/AIGC-Studio，可用 --studio-root 指定，更新程序绝不覆盖）
    ├── studio.json
    └── projects/
        ├── zhiqing-demo/   首次安装从 GitHub Release 断点续传拉取的示范工程
        └── <你的新项目>/
                                │
                                ▼ （统一经云端 :6006 边车网关：ComfyUI /upload,/prompt,/history,/view + /tela/* 异步接口）
云端算力（跨可用区同构 AutoDL 实例：便宜主/备池 + 可选高显存 1080P 槽）
```

### 核心防坑机制
- **按档位精准唤机与无卡兜底链**：480P / 768P 仅唤醒便宜主备池绝不误开高价卡，1080P 优先唤醒高显存槽并在未配置或无卡时自动顺延兜底；提交云端 Tela 前先过 `/tela/health` 能力探针，缺失或无卡不触发保机锁；异常保机带 60 分钟硬上限防通宵计费。
- **单口边车网关与运行时变体适配**：云端 6006 网关统一代理 ComfyUI 与 Tela、切换前自动互清显存并合并 `/queue` 队列防误关机；机内无 INT4 时自动匹配 AutoDL 共享池 0 字节 INT8 底模，本机 16G 跑 U32 1080P 自动切换分块 VAE 解码，并在成片回执中记录真实落地槽位与量化变体。
- **唯一本机特性开关**：`FEATURE_LOCAL_GPU` 统一收口 `local:video`、`local:image`、`local:tela` 三条本机通道；好友默认关闭零干扰，开启后同一套 9 档菜单即可无缝切本机跑片。
- **并发防串图与主备防双计费**：每次任务使用独立随机上传子目录防重名覆盖；拿到任务 ID 后锁死原槽轮询，提交中途断线标记 `submission_uncertain` 绝不自动重提。
- **全链路 UTF-8 与可移植画布**：强制 `PYTHONUTF8=1` 根治中文路径乱码，项目与示范工程资源全走相对路径，任意盘符目录可无损还原。

---

## 文档索引

| 面向谁 | 文档路径 | 说明 |
|---|---|---|
| 协作者 / 抽卡师（实战网页） | [docs/SHORT_DRAMA_PLAYBOOK.html](docs/SHORT_DRAMA_PLAYBOOK.html) | 双击离线看：开源赛道短剧首尾帧全流程、9+3 选型、实机圈注界面、翻车急救与报错反馈 |
| 发给朋友一键转 AI | [docs/FRIEND_START_PROMPT.txt](docs/FRIEND_START_PROMPT.txt) | 填好云端网址即可直接微信转发的一站式装机启动词 |
| 朋友（交互网页） | [docs/FRIEND_TUTORIAL.html](docs/FRIEND_TUTORIAL.html) | 双击即看，含状态图示、档位对比与一键复制话术 |
| 朋友（Markdown） | [docs/HUMAN_QUICKSTART.md](docs/HUMAN_QUICKSTART.md) | 极简 3 步部署与日常使用指南 |
| 朋友的 AI Agent | [docs/AGENT_DEPLOY_GUIDE.md](docs/AGENT_DEPLOY_GUIDE.md) | 机器可执行部署、MCP 接驳、微信凭据注入与无损更新 |
| 写提示词与改画布 | [skills/h3/SKILL.md](skills/h3/SKILL.md) | 唯一外发 V4 MiniMax H3 技能（含 `director-craft.md` 等 3 张按需附页） |
| 维护者（云端运维） | [docs/AUTODL_IMAGE_CHECKLIST.md](docs/AUTODL_IMAGE_CHECKLIST.md) | AutoDL 基础镜像 10 分钟一键固化与双实例验收单 |
| 版本更新记录 | [CHANGELOG.md](CHANGELOG.md) | 按时间倒序记录各版本功能演进、工作流调整与修复项 |
