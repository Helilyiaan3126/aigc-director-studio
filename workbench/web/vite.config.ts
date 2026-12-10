import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type Connect, type Plugin } from "vite";

import { parseChangelog } from "./src/lib/release";

const webDir = dirname(fileURLToPath(import.meta.url));
const localVersion = readFileSync(resolve(webDir, "../VERSION"), "utf8").trim() || "dev";
const localChangelog = readFileSync(resolve(webDir, "../CHANGELOG.md"), "utf8");

const setForwardedAddress: Connect.NextHandleFunction = (req, _res, next) => {
    req.headers["x-forwarded-for"] = req.socket.remoteAddress || "";
    next();
};

function studioProxyAddress(): Plugin {
    return {
        name: "studio-proxy-address",
        configureServer(server) {
            server.middlewares.use(setForwardedAddress);
        },
        configurePreviewServer(server) {
            server.middlewares.use(setForwardedAddress);
        },
    };
}

// Expose /plugins/index.json with local plugin files from public/plugins.
// The frontend can discover and list them when enabled; development reads the directory live, while builds emit a static registry.
function localPluginsManifest(): Plugin {
    const pluginsDir = resolve(webDir, "public/plugins");
    const listLocalPlugins = () => {
        try {
            return readdirSync(pluginsDir)
                .filter((file) => file.endsWith(".js"))
                .sort()
                .map((file) => `/plugins/${file}`);
        } catch {
            return [];
        }
    };
    return {
        name: "local-plugins-manifest",
        configureServer(server) {
            server.middlewares.use("/plugins/index.json", (_req, res) => {
                res.setHeader("Content-Type", "application/json");
                res.end(JSON.stringify(listLocalPlugins()));
            });
        },
        generateBundle() {
            this.emitFile({ type: "asset", fileName: "plugins/index.json", source: JSON.stringify(listLocalPlugins()) });
        },
    };
}

export default defineConfig({
    base: process.env.VITE_BASE || "/",
    cacheDir: resolve(webDir, ".vite-cache"),
    plugins: [studioProxyAddress(), react(), localPluginsManifest()],
    resolve: {
        alias: {
            "@": resolve(webDir, "src"),
        },
    },
    build: {
        rollupOptions: {
            output: {
                onlyExplicitManualChunks: true,
                manualChunks(id) {
                    if (id.includes("/node_modules/antd/")) return "antd";
                },
            },
        },
    },
    server: {
        proxy: {
            "/studio-api": {
                target: process.env.WORKBENCH_BRIDGE_URL || "http://127.0.0.1:" + (process.env.WORKBENCH_BRIDGE_PORT || "17373"),
                changeOrigin: true,
                configure(proxy) {
                    proxy.on("proxyReq", (outgoing, incoming) => {
                        const address = incoming.socket.remoteAddress;
                        outgoing.setHeader("x-forwarded-for", address ?? "unknown");
                    });
                },
                rewrite: (path) => path.replace(/^\/studio-api(?:\/api)?(?=\/|$)/, "/api"),
            },
        },
    },
    define: {
        __APP_VERSION__: JSON.stringify(localVersion),
        __APP_RELEASES__: JSON.stringify(parseChangelog(localChangelog)),
    },
});
