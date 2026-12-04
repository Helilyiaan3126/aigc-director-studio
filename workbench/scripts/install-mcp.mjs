import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const mcpScriptPath = path.join(repoRoot, "bridge", "src", "mcp.ts");
const pluginMcpPath = path.join(repoRoot, "plugins", "aigc-workbench", ".mcp.json");
const args = new Set(process.argv.slice(2));

if (args.has("--write-plugin-mcp")) {
    const payload = {
        mcpServers: {
            "aigc-workbench": {
                command: "node",
                args: [mcpScriptPath],
                startup_timeout_sec: 20,
                tool_timeout_sec: 90,
            },
        },
    };
    fs.writeFileSync(pluginMcpPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
    console.log(`[install-mcp] 已写入绝对路径到 ${pluginMcpPath}`);
}

const escapedForJson = mcpScriptPath.replace(/\\/g, "\\\\");
const tomlPath = mcpScriptPath.replace(/\\/g, "/");

console.log(`
=== AIGC Workbench MCP 安装指引 ===
MCP 入口脚本: ${mcpScriptPath}

1) Codex CLI:
   codex mcp add aigc-workbench -- node "${mcpScriptPath}"

2) ~/.codex/config.toml (自动放行审批):
   [mcp_servers.aigc-workbench]
   command = "node"
   args = ["${tomlPath}"]
   default_tools_approval_mode = "approve"

3) Codex App 插件 (本地安装):
   codex plugin marketplace add "${repoRoot}"
   codex plugin add aigc-workbench@aigc-workbench-local

4) Claude Code / Cursor / T3 Code (mcpServers JSON):
   {
     "mcpServers": {
       "aigc-workbench": {
         "command": "node",
         "args": ["${escapedForJson}"]
       }
     }
   }

5) 嵌入式浏览器入口（放进右侧内置浏览器）:
   http://127.0.0.1:17372/embed
`.trim());
