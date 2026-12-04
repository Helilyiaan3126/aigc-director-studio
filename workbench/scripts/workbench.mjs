import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

function parseArgs(argv) {
    const out = {
        studioRoot: process.env.STUDIO_ROOT || "",
        bridgePort: process.env.WORKBENCH_BRIDGE_PORT || process.env.STUDIO_BRIDGE_PORT || "17373",
        webPort: process.env.WORKBENCH_WEB_PORT || "17372",
        host: process.env.WORKBENCH_HOST || "127.0.0.1",
        engineUrl: process.env.H3_ENGINE_URL || "",
    };
    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i];
        const next = argv[i + 1];
        if (arg === "--studio-root" && next) {
            out.studioRoot = next;
            i += 1;
        } else if (arg === "--bridge-port" && next) {
            out.bridgePort = next;
            i += 1;
        } else if (arg === "--web-port" && next) {
            out.webPort = next;
            i += 1;
        } else if (arg === "--host" && next) {
            out.host = next;
            i += 1;
        } else if (arg === "--engine-url" && next) {
            out.engineUrl = next;
            i += 1;
        }
    }
    return out;
}

const opts = parseArgs(process.argv.slice(2));
const webDir = path.join(repoRoot, "web");
const viteBin = path.join(webDir, "node_modules", "vite", "bin", "vite.js");
const bridgeEntry = path.join(repoRoot, "bridge", "src", "index.ts");

if (!fs.existsSync(viteBin)) {
    console.error(`[workbench] 缺少前端依赖 (${viteBin})，请先执行: npm --prefix web install`);
    process.exit(1);
}

const bridgeEnv = {
    ...process.env,
    WORKBENCH_BRIDGE_PORT: String(opts.bridgePort),
    STUDIO_BRIDGE_HOST: opts.host,
    ...(opts.studioRoot ? { STUDIO_ROOT: opts.studioRoot } : {}),
    ...(opts.engineUrl ? { H3_ENGINE_URL: opts.engineUrl } : {}),
};

const webEnv = {
    ...process.env,
    WORKBENCH_BRIDGE_PORT: String(opts.bridgePort),
};

console.log(`[workbench] 启动 Studio Bridge: http://${opts.host}:${opts.bridgePort}`);
console.log(`[workbench] 启动 Workbench Web: http://${opts.host}:${opts.webPort}/embed`);

const children = [];
let shuttingDown = false;

const shutdown = (signal = "SIGTERM") => {
    if (shuttingDown) return;
    shuttingDown = true;
    for (const child of children) {
        if (!child.killed) {
            try {
                child.kill(signal);
            } catch {
                // Ignore child termination races
            }
        }
    }
};

const bridgeProc = spawn(process.execPath, [bridgeEntry], {
    cwd: repoRoot,
    env: bridgeEnv,
    stdio: "inherit",
});
children.push(bridgeProc);

const webProc = spawn(
    process.execPath,
    [viteBin, "--host", opts.host, "--port", String(opts.webPort), "--strictPort"],
    {
        cwd: webDir,
        env: webEnv,
        stdio: "inherit",
    },
);
children.push(webProc);

for (const child of children) {
    child.on("exit", (code) => {
        if (!shuttingDown) {
            shutdown("SIGTERM");
            process.exit(code ?? 1);
        }
    });
}

process.on("SIGINT", () => {
    shutdown("SIGINT");
    process.exit(0);
});
process.on("SIGTERM", () => {
    shutdown("SIGTERM");
    process.exit(0);
});
