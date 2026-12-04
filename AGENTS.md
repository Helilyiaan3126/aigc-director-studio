# AIGC Director Studio · 仓内 Agent 协作约定

本文件约束在本仓库内协助用户部署、创作、审片和更新的 AI Agent。

## 1. 目录与数据边界
- **本仓库目录**只放程序代码、脚本、工作流定义和技能文档；**不要**把用户创作项目放进本仓库。
- **用户创作数据**存放在独立的 `STUDIO_ROOT`（默认 `~/AIGC-Studio`，可由 `.env.local` 覆盖）。执行安装、启动或更新时，严禁清空、覆盖或删除用户已有项目及 `zhiqing-demo`。
- **云端地址与口令**只能保存在根目录 `.env.local`（已被 `.gitignore` 忽略）。严禁把真实 AutoDL 6006 域名、Token、API Key 或个人邮箱写入任何被 Git 跟踪的文件，也不要在终端回显完整口令。

## 2. 写 MiniMax H3 分镜提示词
- 唯一准绳：[skills/h3/SKILL.md](skills/h3/SKILL.md)（配套参考见 `skills/h3/references/`）。
- 必须严格使用官方六段式（Ref2VA）或官方三段式 + 对齐头行（T2VA/I2VA/FL2VA/L2VA）、`<Picture N>` / `<Subject N>` 持续点名、以及 `<d>[Chinese]...</d>` 对白标记；保持 350–700 汉字紧凑表达，严禁夹带画幅/帧率等引擎参数、细碎摩擦噪词或静止锁死词。

## 3. 工作台画布与批注联动
- 优先使用已注册的 `aigc-workbench` stdio MCP 7 工具；若当前宿主无 MCP，改用 `node scripts/workbench-cli.mjs ...`。
- 每轮先调 `workbench_get_digest` 拉取摘要，不倾倒整张画布 JSON；遇到局部框选批注先调 `workbench_get_annotation` 看图定位；修改完毕回写状态 `awaiting_review` 交用户确认。

## 4. 部署与更新
- 首次部署、微信凭据注入、MCP 接驳和无损更新一律按 [docs/AGENT_DEPLOY_GUIDE.md](docs/AGENT_DEPLOY_GUIDE.md) 执行。
- 更新前确认 `http://127.0.0.1:8199/api/jobs` 无运行中任务，绝不中途强杀出片进程。
