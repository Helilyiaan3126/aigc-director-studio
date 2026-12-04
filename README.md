# AIGC Director Studio（好友版）

轻量本地无限画布工作台 + MiniMax H3 远端纯 HTTP 调度引擎 + 官方机械忠实版 H3 提示词技能。

本地只跑界面与轻量调度（零模型权重、零 SSH、零云平台账号）：本机装有 **Codex** 时生图默认自动走 **Codex 内置生图（免占云端显卡）**，生视频与 2K 超分（及无 Codex 时的备用 H3 Image 生图）统一通过纯 HTTP 发往维护者固化好的云端 ComfyUI 主/备实例。支持 Windows 10/11 与 macOS。

---

## 给朋友看：3 步上手

不需要自己敲命令，直接把本仓库与维护者微信私发的云端地址交给你的 AI 助手（T3 Code / Codex / Cursor / TRAE / WorkBuddy 等）：

1. **首次体检与安装**：把 [docs/FRIEND_START_PROMPT.txt](docs/FRIEND_START_PROMPT.txt)（填入微信发来的 AutoDL Token 与实例 ID 后整段转发）或 [docs/AGENT_DEPLOY_GUIDE.md](docs/AGENT_DEPLOY_GUIDE.md) 交给 AI 助手，内含 `doctor` 一键体检与缺依赖安装命令。
2. **一次配置自动开机**：配置好 `AUTODL_TOKEN` 与主/备实例 ID 写入本地 `.env.local`（不会进 Git）后，平时显卡关机 0 元显卡费，点生成或首页「开机」会自动开机并拿回最新连接（空闲 20 分钟自动关机停表，报错不关机）；也兼容静态 6006 地址模式。
3. **启动创作与一键升级**：打开 `http://127.0.0.1:17372/embed`（或 `http://127.0.0.1:17372`），在首页状态大卡一眼确认服务、自动开关机与云端连通后，从「生图 → 转视频（首尾帧）→ 2K 超分」开始拍片；后续版本更新直接在网页顶栏点「一键更新并重启」即可把界面、后台与技能一并无损升级。

新手朋友可直接双击打开离线交互教程：[docs/FRIEND_TUTORIAL.html](docs/FRIEND_TUTORIAL.html)（图文+一键复制话术）；纯文字简版见 [docs/HUMAN_QUICKSTART.md](docs/HUMAN_QUICKSTART.md)。

---

## 系统结构与物理隔离

```text
朋友电脑（Win / Mac，零权重、零 SSH）
├── 程序仓（本仓库，几 MB，可随时无损 git pull 更新）
│   ├── workbench/     无限画布前端 (:17372) + Bridge (:17373，含 Codex 内置生图) + 7 工具 stdio MCP
│   ├── engine/        H3 调度引擎 (:8199) + 7 套现役 U32/FL2VA/2K/生图工作流 + AutoDL 自动开关机 + 轻量预检
│   ├── skills/h3/     唯一外发技能（V4 官方机械忠实版 + 按需导演物理调度附页 + 工作台联动）
│   ├── scripts/       Win+Mac 跨平台启停/安装/一键无损更新、云端预检与增量补件、MCP 注册与无 MCP CLI
│   └── .env.local     本地私密配置（仅存 AutoDL 密钥/实例 ID 或静态 URL，Git 忽略）
│
└── 独立创作目录（默认 ~/AIGC-Studio，更新程序绝不覆盖）
    ├── studio.json
    └── projects/
        ├── zhiqing-demo/   首次安装从 GitHub Release 拉取的示范工程
        └── <你的新项目>/
                                │
                                ▼ （只发 4 类纯 HTTP 请求：/upload/image, /prompt, /history, /view）
云端算力（维护者统一运维的 AutoDL 基础镜像固化双实例：主 + 备）
```

### 核心防坑机制
- **按需自动开机与空闲停表**：支持 AutoDL Pro API 自动开机与自动发现最新 6006 连接（主实例无库存自动切备实例）、任务出错刻意保机方便排查、确认本地及远端 ComfyUI 均空闲满 20 分钟自动关机停表。
- **并发防串图**：每次任务自动生成独立随机上传子目录（`aigc_job_<timestamp>_<uuid>`），多人同时上传同名或中文名参考图互不覆盖。
- **主备切换防双计费**：提交前主槽不可达自动切备槽并重传素材；拿到 `prompt_id` 后永久锁死原槽轮询；若提交响应中途断线，标记 `submission_uncertain` 绝不自动重提。
- **全链路 UTF-8**：所有启动入口与 Python 子进程强制 `PYTHONUTF8=1`，根治 Windows 中文路径与日志乱码。
- **动态端口与可移植画布**：Vite 代理与 Bridge 均读取环境变量端口，示范工程资源链接使用相对路径，任意盘符/目录均可完整还原画布与成片。

---

## 文档索引

| 面向谁 | 文档路径 | 说明 |
|---|---|---|
| 发给朋友一键转 AI | [docs/FRIEND_START_PROMPT.txt](docs/FRIEND_START_PROMPT.txt) | 填好云端网址即可直接微信转发的一站式装机启动词 |
| 朋友（交互网页） | [docs/FRIEND_TUTORIAL.html](docs/FRIEND_TUTORIAL.html) | 双击即看，含状态图示、档位对比与一键复制话术 |
| 朋友（Markdown） | [docs/HUMAN_QUICKSTART.md](docs/HUMAN_QUICKSTART.md) | 极简 3 步部署与日常使用指南 |
| 朋友的 AI Agent | [docs/AGENT_DEPLOY_GUIDE.md](docs/AGENT_DEPLOY_GUIDE.md) | 机器可执行部署、MCP 接驳、微信凭据注入与无损更新 |
| 写提示词与改画布 | [skills/h3/SKILL.md](skills/h3/SKILL.md) | 唯一外发 V4 MiniMax H3 技能（含 `director-craft.md` 等 3 张按需附页） |
| 维护者（云端运维） | [docs/AUTODL_IMAGE_CHECKLIST.md](docs/AUTODL_IMAGE_CHECKLIST.md) | AutoDL 基础镜像 10 分钟一键固化与双实例验收单 |
