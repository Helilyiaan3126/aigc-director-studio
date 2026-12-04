import { ensureStudioRootInitialized, resolveStudioRoot } from "./config.ts";
import { createBridgeServer } from "./server.ts";

const studioRoot = resolveStudioRoot();
const port = Number(process.env.WORKBENCH_BRIDGE_PORT || process.env.STUDIO_BRIDGE_PORT || 17373);
const host = process.env.STUDIO_BRIDGE_HOST || "127.0.0.1";
const engineUrl = process.env.H3_ENGINE_URL || undefined;

await ensureStudioRootInitialized(studioRoot);

const bridge = createBridgeServer({
    studioRoot,
    port,
    host,
    engineUrl,
});

const info = await bridge.start();
console.log(
    `[studio-bridge] listening on ${info.url} (studioRoot=${studioRoot})`,
);

const shutdown = async () => {
    await bridge.stop();
    process.exit(0);
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
