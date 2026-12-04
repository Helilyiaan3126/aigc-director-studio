# AIGC Workbench 跨客户端插件包

一套工作台底座（前端 `:17372` + Studio Bridge `:17373` + 标准 MCP），可在 **Codex 桌面版 / Codex CLI / T3 Code / Claude Code / Cursor / ZCode** 中通用，项目画布与批注全部保存在项目目录 `.workbench/` 内，支持直接压缩或 Git 共享给队友接着审片。

## 第一步：启动工作台（Windows / macOS 通用）

```bash
cd /path/to/AIGC-Workbench
npm --prefix bridge install
npm --prefix web install
npm run workbench
```

- 默认自动识别或初始化工作区根目录（优先级：`STUDIO_ROOT` 环境变量 → `~/.aigc-workbench/config.json` → `~/AIGC-Studio`）。
- 未配置本地 `h3-engine` / ComfyUI 时，自动以「纯画布 + 云端模型 + 批注联动」模式运行。

## 第二步：接入任意 AI 客户端

一键打印当前系统绝对路径的 MCP 注册命令与配置：

```bash
npm run workbench:install-mcp
```

### Codex 桌面版（Codex App）

```powershell
# 在仓库根目录执行
codex plugin marketplace add "$PWD"
codex plugin add aigc-workbench@aigc-workbench-local
```

若需要写入当前仓库的绝对路径进插件 `.mcp.json`，先运行：

```bash
node scripts/install-mcp.mjs --write-plugin-mcp
```

### Codex CLI

```bash
codex mcp add aigc-workbench -- node /abs/path/to/AIGC-Workbench/bridge/src/mcp.ts
```

### T3 Code / Claude Code / Cursor / ZCode

- **T3 Code**：直接导入项目目录即可使用自带的启停与自检脚本；并按 `npm run workbench:install-mcp` 输出配置 `aigc-workbench` MCP，右侧内置浏览器打开 `http://127.0.0.1:17372/embed`。
- **Claude Code / Cursor**：将 `npm run workbench:install-mcp` 输出的 JSON 粘贴到对应 `mcpServers` 配置即可。
- **ZCode**：在 **Settings → Plugin Management** 选择 `plugins/aigc-workbench` 目录安装。
