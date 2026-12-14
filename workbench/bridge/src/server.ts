import http from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import {
    buildContextDigest,
    createAnnotation,
    deleteAnnotation,
    findPendingDirectAnnotation,
    getAnnotationDetail,
    listAnnotations,
    updateAnnotation,
} from "./annotations.ts";
import {
    deleteAsset,
    listAssets,
    replaceAsset,
    streamFileWithRange,
    uploadAsset,
} from "./assets.ts";
import { applyCanvasOps, undoCanvasBatch } from "./canvas-ops.ts";
import {
    createCanvas,
    deleteCanvas,
    getCanvas,
    listCanvases,
    saveCanvas,
    saveCanvasViewport,
    withCanvasWrite,
} from "./canvases.ts";
import {
    adoptCandidate,
    buildShotBoard,
    completeCloudCandidate,
    createCard,
    deleteCard,
    dispatchCard,
    failCloudCandidate,
    getCard,
    listCards,
    rejectCandidate,
    restoreCandidateToCard,
    syncCandidateJob,
    syncUpscaleJob,
    updateCard,
    upscaleCandidate,
} from "./cards.ts";
import { readLastLocation, writeLastLocation } from "./config.ts";
import {
    buildCodexImageProfile,
    CODEX_IMAGE_PROFILE_ID,
    detectCodexImageAvailability,
} from "./codex-image.ts";
import { createEngineClient, defaultEngineUrl, EngineClientError } from "./engine-client.ts";
import { createEventBus } from "./events.ts";
import { dispatchImage, getImageJob, resolveCachedImage, type ImageDispatch } from "./image-dispatch.ts";
import { createBranchLauncher, type BranchLauncher } from "./branch-launcher.ts";
import { HttpError, resolveSafeInside } from "./fs-utils.ts";
import { createSystemUpdater, type SystemUpdater } from "./system-update.ts";
import {
    createProject,
    getProjectDir,
    listProjects,
    invalidateProjectsCache,
    readStudioConfig,
    setActiveProject,
} from "./projects.ts";
import type {
    AnnotationAnchor,
    AnnotationStatus,
    BridgeHealth,
    CanvasBridgeOp,
    CanvasDocument,
    CloudPowerStatus,
    RemoteEndpointHealth,
    VideoCard,
} from "./types.ts";

const MAX_BODY_BYTES = 200 * 1024 * 1024;


export type BridgeServerOptions = {
    studioRoot: string;
    engineUrl?: string;
    port?: number;
    host?: string;
    codexEnv?: NodeJS.ProcessEnv;
    repoRoot?: string;
    systemUpdater?: SystemUpdater;
    branchLauncher?: BranchLauncher;
};

function setCorsHeaders(res: ServerResponse): void {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS, HEAD");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Range, Authorization, X-Studio-Author, X-Studio-Client-Id, If-None-Match");
    res.setHeader(
        "Access-Control-Expose-Headers",
        "Content-Range, Accept-Ranges, Content-Length, ETag",
    );
}

function sendJson(res: ServerResponse, status: number, data: unknown): void {
    const body = Buffer.from(JSON.stringify(data), "utf8");
    setCorsHeaders(res);
    res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Length": String(body.length),
        "Cache-Control": "no-store",
    });
    res.end(body);
}

async function readRawBody(req: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<Buffer> {
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of req) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += buf.length;
        if (total > maxBytes) {
            throw new HttpError(413, `请求体超过最大限制 (${maxBytes} bytes)`);
        }
        chunks.push(buf);
    }
    return Buffer.concat(chunks);
}

async function readJsonBody<T = Record<string, unknown>>(req: IncomingMessage): Promise<T> {
    const raw = await readRawBody(req);
    if (raw.length === 0) {
        return {} as T;
    }
    try {
        return JSON.parse(raw.toString("utf8")) as T;
    } catch (err) {
        throw new HttpError(
            400,
            `JSON 解析失败: ${err instanceof Error ? err.message : String(err)}`,
        );
    }
}

function authorName(raw: unknown): string | undefined {
    if (typeof raw !== "string") return;
    let name = raw;
    try { name = decodeURIComponent(raw); } catch { /* Literal percent in a display name. */ }
    return [...name.trim()].slice(0, 32).join("") || undefined;
}

function requestActor(req: IncomingMessage, body?: unknown) {
    const data = body && typeof body === "object" ? body : {};
    const author = authorName("author" in data && data.author) ?? authorName(req.headers["x-studio-author"]);
    const id = "clientId" in data ? data.clientId : req.headers["x-studio-client-id"];
    return { author, clientId: typeof id === "string" ? id.trim() || undefined : undefined };
}

function decodeSeg(raw: string): string {
    try {
        return decodeURIComponent(raw);
    } catch {
        throw new HttpError(400, `无效的 URL 编码片段: ${raw}`);
    }
}

export function createBridgeServer(options: BridgeServerOptions) {
    const studioRoot = path.resolve(options.studioRoot);
    const host = options.host || "127.0.0.1";
    const configuredPort = options.port ?? 17373;

    const resolveEngineUrl = async (): Promise<string> => {
        if (options.engineUrl && options.engineUrl.trim()) {
            return options.engineUrl.trim();
        }
        const cfg = await readStudioConfig(studioRoot);
        return process.env.H3_ENGINE_URL || (process.env.H3_ENGINE_PORT ? defaultEngineUrl() : cfg.h3_engine?.api_url?.trim()) || defaultEngineUrl();
    };

    const engineClient = createEngineClient(resolveEngineUrl);
    const branchLauncher = options.branchLauncher ?? createBranchLauncher({ repoRoot: options.repoRoot });
    const eventBus = createEventBus();
    const systemUpdater =
        options.systemUpdater ??
        createSystemUpdater({
            repoRoot: options.repoRoot,
            getEngineUrl: resolveEngineUrl,
        });

    const remoteProbeCache: Partial<
        Record<"primary" | "backup", { url: string; reachable: boolean; checkedAt: string; ts: number }>
    > = {};

    const maskHost = (rawUrl: string): string => {
        try {
            const hostName = new URL(rawUrl).hostname || "";
            return hostName ? `${hostName.slice(0, 1)}***` : "";
        } catch {
            return "";
        }
    };

    const resolveRemoteComfyHealth = async (
        probeRemote: boolean,
        engineData: unknown,
    ): Promise<{ primary: RemoteEndpointHealth; backup: RemoteEndpointHealth }> => {
        const envSource = options.codexEnv ?? process.env;
        const engineRemote =
            engineData && typeof engineData === "object" && "remote_http" in engineData
                ? (engineData as { remote_http?: Record<string, { configured?: boolean; host?: string }> }).remote_http
                : undefined;
        const authHeader = (envSource.REMOTE_COMFY_AUTH_HEADER || "Authorization").trim() || "Authorization";
        const authToken = (envSource.REMOTE_COMFY_TOKEN || "").trim();
        const headers: Record<string, string> = authToken
            ? {
                  [authHeader]:
                      authHeader.toLowerCase() === "authorization" ? `Bearer ${authToken}` : authToken,
              }
            : {};

        const resolveSlot = async (slot: "primary" | "backup"): Promise<RemoteEndpointHealth> => {
            const rawUrl = (envSource[`REMOTE_COMFY_${slot.toUpperCase()}_URL`] || "").trim().replace(/\/+$/, "");
            const engineSlot = engineRemote?.[slot];
            const configured = Boolean(rawUrl || engineSlot?.configured);
            if (!configured) {
                return { configured: false, reachable: null };
            }
            const hostLabel = rawUrl ? maskHost(rawUrl) : (engineSlot?.host || "");
            const now = Date.now();
            const cached = remoteProbeCache[slot];
            if (probeRemote && rawUrl) {
                if (cached && cached.url === rawUrl && now - cached.ts < 5_000) {
                    return { configured: true, host: hostLabel, reachable: cached.reachable, checkedAt: cached.checkedAt };
                }
                let reachable = false;
                try {
                    const res = await fetch(`${rawUrl}/history?max_items=1`, {
                        headers,
                        redirect: "error",
                        signal: AbortSignal.timeout(2500),
                    });
                    reachable = res.ok;
                } catch {
                    reachable = false;
                }
                const checkedAt = new Date().toISOString();
                remoteProbeCache[slot] = { url: rawUrl, reachable, checkedAt, ts: now };
                return { configured: true, host: hostLabel, reachable, checkedAt };
            }
            if (cached && (!rawUrl || cached.url === rawUrl) && now - cached.ts < 300_000) {
                return { configured: true, host: hostLabel, reachable: cached.reachable, checkedAt: cached.checkedAt };
            }
            return { configured: true, host: hostLabel, reachable: null };
        };

        const [primary, backup] = await Promise.all([resolveSlot("primary"), resolveSlot("backup")]);
        return { primary, backup };
    };

    const getBoundPort = (): number => {
        const addr = server.address();
        if (addr && typeof addr === "object") {
            return addr.port;
        }
        return configuredPort;
    };

    const resolveCloudPowerHealth = async (
        probeRemote: boolean,
        engineHealthy: boolean,
        engineUrl: string,
        engineData: unknown,
    ): Promise<CloudPowerStatus | null> => {
        const fallbackAutodl =
            engineData && typeof engineData === "object" && "autodl" in engineData
                ? ((engineData as { autodl?: CloudPowerStatus | null }).autodl ?? null)
                : null;
        if (!probeRemote || !engineHealthy) {
            return fallbackAutodl;
        }
        try {
            const base = engineUrl.trim().replace(/\/+$/, "");
            const reply = await fetch(`${base}/api/cloud/status?refresh=1`, {
                signal: AbortSignal.timeout(4000),
            });
            if (reply.ok) {
                return (await reply.json()) as CloudPowerStatus;
            }
        } catch {
            // Fall back to /api/health autodl field if /api/cloud/status refresh fails
        }
        return fallbackAutodl;
    };

    function normalizeEdition(value: unknown) {
        const edition = typeof value === "string" ? value.trim().toLowerCase() : "";
        return edition === "friend" || edition === "pro" ? edition : undefined;
    }

    const configuredEdition = () => normalizeEdition(options.codexEnv?.STUDIO_EDITION ?? process.env.STUDIO_EDITION);
    const engineEdition = (data: unknown) => normalizeEdition(data && typeof data === "object" && "edition" in data && data.edition) ?? "friend";

    async function assertProEdition() {
        if ((configuredEdition() ?? engineEdition((await engineClient.checkHealth()).data)) !== "pro") {
            throw new HttpError(403, "该操作需要专业版");
        }
    }

    async function assertProWriteAllowed(req: IncomingMessage) {
        const origin = req.headers.origin;
        if (origin !== undefined) {
            const url = URL.parse(origin);
            if (!url || !["http:", "https:"].includes(url.protocol) || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) {
                throw new HttpError(403, "禁止非本机来源修改配置");
            }
        }
        await assertProEdition();
    }

    const proxyEngineJson = async (
        res: ServerResponse,
        targetPath: string,
        method: "GET" | "POST" | "PUT" | "DELETE",
        body?: unknown,
    ): Promise<void> => {
        const engineUrl = (await resolveEngineUrl()).trim().replace(/\/+$/, "");
        let reply: Response;
        try {
            reply = await fetch(`${engineUrl}${targetPath}`, {
                method,
                headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
                body: JSON.stringify(body),
                signal: AbortSignal.timeout(15000),
            });
        } catch {
            throw new HttpError(502, "本地引擎未就绪，请确认 H3 Engine (:8199) 已启动");
        }
        const text = await reply.text();
        let parsed: Record<string, unknown> = {};
        try {
            parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
        } catch {
            parsed = { error: text || `HTTP ${reply.status}` };
        }
        sendJson(res, reply.status, parsed);
    };

    const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
        setCorsHeaders(res);
        const method = (req.method || "GET").toUpperCase();

        const urlObj = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
        const pathname = urlObj.pathname.replace(/^\/studio-api(?:\/api)?(?=\/|$)/, "/api").replace(/\/+$/, "") || "/";
        const query = urlObj.searchParams;
        const segments = pathname === "/" ? [] : pathname.slice(1).split("/").map(decodeSeg);

        const [, workflowPath, workflowId, preflight] =
            /^\/api\/engine(\/workflows(?:\/([^/]+)(\/preflight)?)?)$/.exec(pathname) ?? [];
        const workflowWrite = workflowPath && ((method === "POST" && !workflowId) ||
            ((method === "PUT" || method === "DELETE") && workflowId && !preflight));
        const adminRoute = workflowWrite || pathname.startsWith("/api/system/update") ||
            /^\/api\/(?:system\/)?branches(?:\/|$)/.test(pathname) ||
            (method !== "GET" && /^\/api\/settings(?:\/|$)/.test(pathname));
        if (adminRoute) {
            const loopback = ["127.0.0.1", "::1", "::ffff:127.0.0.1"];
            const forwarded = req.headers["x-forwarded-for"]?.toString().split(",");
            if (!loopback.includes(req.socket.remoteAddress ?? "") || forwarded?.some(ip => !loopback.includes(ip.trim()))) {
                return sendJson(res, 403, { error: "host_only", message: "仅主机本机可执行该管理操作" });
            }
        }

        if (method === "OPTIONS") {
            res.writeHead(204);
            res.end();
            return;
        }

        function subscribe(projectId: string) {
            const author = authorName(query.get("author")) ?? requestActor(req).author;
            const view = query.get("view");
            eventBus.subscribe(projectId, res, {
                clientId: query.get("clientId")?.trim(),
                ...(author && { author }),
                ...(view && { view }),
                ...(query.has("canvasId") && { canvasId: query.get("canvasId") || null }),
            });
        }

        if (method === "GET" && (pathname === "/api/events" || pathname === "/api/presence")) {
            const projectId = query.get("projectId") ?? "";
            await getProjectDir(studioRoot, projectId);
            if (pathname === "/api/events") return subscribe(projectId);
            return sendJson(res, 200, { peers: eventBus.listPresence(projectId) });
        }
        function updatePresence(projectId: string, body: Record<string, unknown>) {
            const { clientId, author } = requestActor(req, body);
            if (!clientId) throw new HttpError(400, "缺少 clientId");
            const peers = eventBus.updatePresence(projectId, clientId, {
                ...(author && { author }),
                ...(typeof body.view === "string" && { view: body.view }),
                ...(body.canvasId === null || typeof body.canvasId === "string" ? { canvasId: body.canvasId } : {}),
            });
            return sendJson(res, 200, { ok: true, peers });
        }

        if (method === "POST" && pathname === "/api/events/presence") {
            const body = await readJsonBody(req);
            const projectId = typeof body.projectId === "string" ? body.projectId : "";
            await getProjectDir(studioRoot, projectId);
            return updatePresence(projectId, body);
        }

        function sendMutation(status: number, result: unknown) {
            invalidateProjectsCache(studioRoot);
            sendJson(res, status, result);
        }

        // GET /api/health
        if (method === "GET" && pathname === "/api/health") {
            const probeRemote = query.get("probeRemote") === "1";
            const [cfg, engineUrl, health] = await Promise.all([
                readStudioConfig(studioRoot),
                resolveEngineUrl(),
                engineClient.checkHealth(),
            ]);
            const cloudConfigured = health.compute?.features?.cloudConfigured !== false;
            const [remoteComfy, cloudPower] = await Promise.all([
                cloudConfigured ? resolveRemoteComfyHealth(probeRemote, health.data) : undefined,
                cloudConfigured ? resolveCloudPowerHealth(probeRemote, health.healthy, engineUrl, health.data) : null,
            ]);
            const payload: BridgeHealth = {
                ok: true,
                service: "aigc-studio-bridge",
                port: getBoundPort(),
                studioRoot,
                activeProject: cfg.active_project ?? null,
                engineUrl,
                edition: configuredEdition() ?? engineEdition(health.data),
                ...health.compute,
                ...(health.data && typeof health.data === "object" && "targets" in health.data && Array.isArray(health.data.targets)
                    ? { computeTargets: health.data.targets } : {}),
                engineHealthy: health.healthy,
                codexImageAvailable: detectCodexImageAvailability({ env: options.codexEnv }).available,
                remoteComfy,
                cloudPower,
            };
            sendJson(res, 200, payload);
            return;
        }

        // GET /api/cloud/status & POST /api/cloud/wake & POST /api/cloud/sleep
        if (method === "GET" && pathname === "/api/cloud/status") {
            const refresh = query.get("refresh") === "1" || query.get("refresh") === "true";
            await proxyEngineJson(res, refresh ? "/api/cloud/status?refresh=1" : "/api/cloud/status", "GET");
            return;
        }
        if (method === "POST" && (pathname === "/api/cloud/wake" || pathname === "/api/cloud/sleep")) {
            await proxyEngineJson(res, pathname, method, await readJsonBody(req));
            return;
        }
        if (method === "GET" && pathname === "/api/engine/targets") {
            await proxyEngineJson(res, query.get("probe") === "1" ? "/api/targets?probe=1" : "/api/targets", method);
            return;
        }
        if (workflowPath) {
            const check = method === "POST" && (preflight || workflowId === "preflight-all");
            if (workflowWrite || check || (method === "GET" && !preflight)) {
                if (workflowWrite) await assertProWriteAllowed(req);
                const body = method === "POST" || method === "PUT" ? await readJsonBody(req) : undefined;
                await proxyEngineJson(res, "/api" + workflowPath, method as "GET" | "POST" | "PUT" | "DELETE", body);
                return;
            }
        }

        const branches = pathname.match(/^\/api\/system\/branches(?:\/([^/]+)(?:\/(start|stop|shortcut))?)?$/);
        if (branches) {
            if (method === "GET") await assertProEdition();
            else await assertProWriteAllowed(req);

            const slug = branches[1] && decodeSeg(branches[1]);
            const action = branches[2];
            if (!slug && method === "GET") return sendJson(res, 200, await branchLauncher.list());
            if (!slug && method === "POST") return sendJson(res, 201, await branchLauncher.create(await readJsonBody(req)));
            if (slug && method === "POST") {
                if (action === "start") return sendJson(res, 200, await branchLauncher.start(slug, await readJsonBody(req)));
                if (action === "stop") return sendJson(res, 200, await branchLauncher.stop(slug, await readJsonBody(req)));
                if (action === "shortcut") return sendJson(res, 200, await branchLauncher.shortcut(slug));
            }
            if (slug && !action && method === "DELETE") {
                return sendJson(res, 200, await branchLauncher.remove(slug, {
                    force: query.get("force") === "1", deleteBranch: query.get("deleteBranch") === "1",
                }));
            }
        }

        // GET /api/system/update-status & POST /api/system/update
        if (method === "GET" && pathname === "/api/system/update-status") {
            const force = query.get("force") === "1" || query.get("force") === "true";
            sendJson(res, 200, await systemUpdater.getStatus(force));
            return;
        }
        if (method === "POST" && pathname === "/api/system/update") {
            sendJson(res, 202, { ok: true, status: await systemUpdater.triggerUpdate() });
            return;
        }

        // GET /api/projects
        if (method === "GET" && pathname === "/api/projects") {
            sendJson(res, 200, await listProjects(studioRoot));
            return;
        }

        // POST /api/projects
        if (method === "POST" && pathname === "/api/projects") {
            const body = await readJsonBody<{
                projectId: string;
                title: string;
                summary?: string;
                aspect?: string;
            }>(req);
            sendMutation(201, await createProject(studioRoot, body));
            return;
        }

        // POST /api/projects/active
        if (method === "POST" && pathname === "/api/projects/active") {
            const body = await readJsonBody<{ projectId: string }>(req);
            sendMutation(200, await setActiveProject(studioRoot, body.projectId));
            return;
        }

        // GET / PUT /api/workbench/last-location
        if (method === "GET" && pathname === "/api/workbench/last-location") {
            sendJson(res, 200, await readLastLocation(studioRoot));
            return;
        }
        if (method === "PUT" && pathname === "/api/workbench/last-location") {
            const body = await readJsonBody<{ projectId?: string | null; canvasId?: string | null }>(req);
            sendJson(res, 200, await writeLastLocation(studioRoot, body));
            return;
        }

        if (method === "POST" && pathname === "/api/engine/image-dispatch") {
            sendJson(
                res,
                202,
                await dispatchImage(studioRoot, engineClient, await readJsonBody<ImageDispatch>(req), {
                    codexEnv: options.codexEnv,
                }),
            );
            return;
        }

        const imageJob = /^\/api\/engine\/image-jobs\/([^/]+)$/.exec(pathname);
        if (method === "GET" && imageJob) {
            sendJson(res, 200, await getImageJob(studioRoot, engineClient, decodeSeg(imageJob[1]), query.get("projectId")));
            return;
        }

        if (method === "GET" && pathname === "/api/engine/cached-image") {
            await streamFileWithRange(req, res, await resolveCachedImage(studioRoot, query.get("file") || ""));
            return;
        }

        // GET /api/engine/profiles & POST /api/engine/profiles/reload
        if (
            (method === "GET" && pathname === "/api/engine/profiles") ||
            (method === "POST" && pathname === "/api/engine/profiles/reload")
        ) {
            const refresh =
                method === "POST" || query.get("refresh") === "1" || query.get("refresh") === "true";
            const codex = detectCodexImageAvailability({ refresh, env: options.codexEnv });
            let engineHealthy = false;
            let engineError: string | undefined;
            let engineProfiles: Awaited<ReturnType<typeof engineClient.getProfiles>> = [];
            try {
                engineProfiles = await engineClient.getProfiles(refresh);
                engineHealthy = true;
            } catch (err) {
                engineError = err instanceof Error ? err.message : String(err);
            }
            const filtered = engineProfiles.filter((item) => item.id !== CODEX_IMAGE_PROFILE_ID);
            const profiles = codex.available ? [buildCodexImageProfile(), ...filtered] : filtered;
            const fallbackImage = filtered.find((p) => p.id === "h3_image_t2i");
            const defaultImageProfileId = codex.available
                ? CODEX_IMAGE_PROFILE_ID
                : (fallbackImage?.id ?? null);
            sendJson(res, 200, {
                ok: engineHealthy || codex.available,
                engineHealthy,
                codexImageAvailable: codex.available,
                defaultImageProfileId,
                profiles,
                ...(engineError ? { error: engineError } : {}),
            });
            return;
        }

        // Project-scoped routes: /api/projects/:projectId/...
        if (segments[0] === "api" && segments[1] === "projects" && segments.length >= 4) {
            const projectId = segments[2];
            const projectDir = await getProjectDir(studioRoot, projectId);
            const sub = segments.slice(3);

            // Assets
            if (method === "GET" && sub.length === 1 && sub[0] === "assets") {
                sendJson(res, 200, await listAssets(projectDir, projectId));
                return;
            }
            if (
                method === "POST" &&
                sub.length === 2 &&
                sub[0] === "assets" &&
                sub[1] === "upload"
            ) {
                const dir = query.get("dir") || "";
                const filename = query.get("filename") || "";
                const bytes = await readRawBody(req);
                sendMutation(201, await uploadAsset(projectDir, dir, filename, bytes));
                return;
            }
            if (
                method === "PUT" &&
                sub.length === 2 &&
                sub[0] === "assets" &&
                sub[1] === "file"
            ) {
                const relPath = query.get("relPath") || "";
                const bytes = await readRawBody(req);
                sendMutation(200, await replaceAsset(projectDir, relPath, bytes));
                return;
            }
            if (
                method === "DELETE" &&
                sub.length === 2 &&
                sub[0] === "assets" &&
                sub[1] === "file"
            ) {
                const relPath = query.get("relPath") || "";
                sendMutation(200, await deleteAsset(projectDir, relPath));
                return;
            }

            // File streaming
            if ((method === "GET" || method === "HEAD") && sub.length === 1 && sub[0] === "file") {
                const relPath = query.get("relPath") || "";
                const absPath = resolveSafeInside(projectDir, relPath);
                const relative = path.relative(projectDir, absPath).split(path.sep).join("/");
                await streamFileWithRange(req, res, absPath, relative.startsWith(".workbench/frozen-blobs/"));
                return;
            }
            if (
                (method === "GET" || method === "HEAD") &&
                sub.length === 2 &&
                sub[0] === "frozen-blobs"
            ) {
                const blobsRoot = path.join(projectDir, ".workbench", "frozen-blobs");
                const absPath = resolveSafeInside(blobsRoot, sub[1]);
                await streamFileWithRange(req, res, absPath, true);
                return;
            }

            if (sub.length === 1 && sub[0] === "presence") {
                if (method === "GET") return sendJson(res, 200, { peers: eventBus.listPresence(projectId) });
                if (method === "POST") return updatePresence(projectId, await readJsonBody(req));
            }

            // SSE Event Stream
            if (method === "GET" && sub.length === 1 && sub[0] === "events") {
                subscribe(projectId);
                return;
            }

            // Canvases
            if (sub[0] === "canvases") {
                if (method === "GET" && sub.length === 1) {
                    sendJson(res, 200, await listCanvases(projectDir));
                    return;
                }
                if (method === "POST" && sub.length === 1) {
                    const body = await readJsonBody<{
                        title?: string;
                        duplicateFromCanvasId?: string;
                        canvas?: Partial<CanvasDocument>;
                    }>(req);
                    sendMutation(201, await createCanvas(projectDir, body));
                    return;
                }
                if (sub.length === 2) {
                    const canvasId = sub[1];
                    if (method === "GET") {
                        sendJson(res, 200, await getCanvas(projectDir, canvasId));
                        return;
                    }
                    if (method === "PUT") {
                        const body = await readJsonBody<
                            Partial<CanvasDocument> & {
                                expectedRevision?: number;
                                clientId?: string;
                                source?: "agent" | "ui";
                            }
                        >(req);
                        const expectedRevision =
                            typeof body.expectedRevision === "number" ? body.expectedRevision : undefined;
                        const actor = requestActor(req, body);
                        const source = body.source === "agent" ? "agent" : "ui";
                        const result = await withCanvasWrite(projectDir, canvasId, () =>
                            saveCanvas(projectDir, canvasId, body, { expectedRevision, author: actor.author }),
                        );
                        eventBus.publish(projectId, "canvas.updated", {
                            projectId,
                            canvasId,
                            revision: result.canvas.revision,
                            ...actor,
                            source,
                        });
                        sendMutation(200, result);
                        return;
                    }
                    if (method === "DELETE") {
                        sendMutation(200, await withCanvasWrite(projectDir, canvasId, () =>
                            deleteCanvas(projectDir, canvasId),
                        ));
                        return;
                    }
                }
                if (sub.length === 3) {
                    const canvasId = sub[1];
                    const action = sub[2];
                    if (method === "PATCH" && action === "viewport") {
                        const body = await readJsonBody<{ x: number; y: number; k: number }>(req);
                        sendMutation(200, await withCanvasWrite(projectDir, canvasId, () =>
                            saveCanvasViewport(projectDir, canvasId, body),
                        ));
                        return;
                    }
                    if (method === "POST" && action === "ops") {
                        const body = await readJsonBody<{
                            expectedRevision?: number;
                            source?: "agent" | "ui";
                            summary?: string;
                            ops: CanvasBridgeOp[];
                        }>(req);
                        const result = await withCanvasWrite(projectDir, canvasId, () =>
                            applyCanvasOps(projectDir, canvasId, { ...body, author: requestActor(req, body).author }),
                        );
                        eventBus.publish(projectId, "canvas.updated", {
                            projectId,
                            canvasId,
                            revision: result.canvas.revision,
                            ...requestActor(req, body),
                            source: body.source === "ui" ? "ui" : "agent",
                            batchId: result.batchId,
                            summary: result.summary,
                            touchedNodeIds: result.touchedNodeIds,
                        });
                        sendMutation(200, result);
                        return;
                    }
                    if (method === "POST" && action === "undo") {
                        const body = await readJsonBody<{ batchId?: string; force?: boolean }>(req);
                        const result = await withCanvasWrite(projectDir, canvasId, () =>
                            undoCanvasBatch(projectDir, canvasId, body.batchId, { force: body.force, author: requestActor(req, body).author }),
                        );
                        eventBus.publish(projectId, "canvas.updated", {
                            projectId,
                            canvasId,
                            revision: result.canvas.revision,
                            source: "ui",
                            ...requestActor(req, body),
                            undoneBatchId: result.undoneBatchId,
                            touchedNodeIds: result.touchedNodeIds,
                        });
                        sendMutation(200, result);
                        return;
                    }
                }
            }

            // Annotations & Crops
            if (sub[0] === "annotations") {
                if (method === "GET" && sub.length === 1) {
                    sendJson(
                        res,
                        200,
                        await listAnnotations(projectDir, {
                            canvasId: query.get("canvasId") || undefined,
                            status: query.get("status") || undefined,
                        }),
                    );
                    return;
                }
                if (method === "POST" && sub.length === 1) {
                    const body = await readJsonBody<{
                        canvasId?: string;
                        anchor: AnnotationAnchor;
                        content: string;
                        mode?: "staged" | "direct";
                        overviewPngBase64?: string;
                        cropPngBase64?: string;
                        naturalWidth?: number;
                        naturalHeight?: number;
                        pixelBox?: { x: number; y: number; w: number; h: number };
                    }>(req);
                    const result = await createAnnotation(projectDir, projectId, { ...body, author: requestActor(req, body).author });
                    eventBus.publish(projectId, "annotation.created", {
                        projectId,
                        annotationId: result.annotation.id,
                        annotation: result.annotation,
                    });
                    sendJson(res, 201, result);
                    return;
                }
                // Match /annotations/wait BEFORE /annotations/:annotationId
                if (method === "GET" && sub.length === 2 && sub[1] === "wait") {
                    const requestedCanvasId = query.get("canvasId") || undefined;
                    const rawTimeout = Number(query.get("timeoutSec"));
                    const timeoutSec = Number.isFinite(rawTimeout)
                        ? Math.min(60, Math.max(1, Math.floor(rawTimeout)))
                        : 30;
                    const existing = await findPendingDirectAnnotation(projectDir, requestedCanvasId);
                    if (existing) {
                        sendJson(res, 200, { status: "matched", annotation: existing });
                        return;
                    }
                    await new Promise<void>((resolve) => {
                        let settled = false;
                        let timer: ReturnType<typeof setTimeout> | null = null;
                        let unsubscribe: (() => void) | null = null;

                        const finish = (status: "matched" | "timeout", annotation: unknown) => {
                            if (settled) return;
                            settled = true;
                            if (timer) clearTimeout(timer);
                            if (unsubscribe) unsubscribe();
                            req.off("close", onAbort);
                            if (!res.writableEnded && !res.destroyed) {
                                sendJson(res, 200, { status, annotation });
                            }
                            resolve();
                        };

                        const onAbort = () => finish("timeout", null);
                        req.on("close", onAbort);

                        unsubscribe = eventBus.onEvent((ev) => {
                            if (ev.projectId !== projectId || ev.event !== "annotation.created") return;
                            const ann = ev.data.annotation as
                                | { mode?: string; status?: string; canvasId?: string }
                                | undefined;
                            if (!ann || ann.mode !== "direct" || ann.status !== "pending") return;
                            if (requestedCanvasId && ann.canvasId !== requestedCanvasId) return;
                            finish("matched", ann);
                        });

                        timer = setTimeout(() => finish("timeout", null), timeoutSec * 1000);
                        timer.unref();
                    });
                    return;
                }
                if (sub.length === 2) {
                    const annotationId = sub[1];
                    if (method === "GET") {
                        sendJson(res, 200, await getAnnotationDetail(projectDir, annotationId));
                        return;
                    }
                    if (method === "PATCH") {
                        const body = await readJsonBody<{
                            content?: string;
                            status?: AnnotationStatus;
                            agentSummary?: string;
                            agentBatchId?: string;
                            agentTouchedNodeIds?: string[];
                            reply?: { role?: "user" | "agent"; author?: string; message: string };
                        }>(req);
                        const result = await updateAnnotation(projectDir, annotationId, {
                            ...body, author: requestActor(req, body).author,
                            reply: body.reply && { ...body.reply, author: authorName(body.reply.author) },
                        });
                        eventBus.publish(projectId, "annotation.updated", {
                            projectId,
                            annotationId,
                            annotation: result.annotation,
                        });
                        sendJson(res, 200, result);
                        return;
                    }
                    if (method === "DELETE") {
                        const result = await deleteAnnotation(projectDir, annotationId);
                        eventBus.publish(projectId, "annotation.deleted", {
                            projectId,
                            annotationId,
                        });
                        sendJson(res, 200, result);
                        return;
                    }
                }
            }

            if (
                (method === "GET" || method === "HEAD") &&
                sub.length === 2 &&
                sub[0] === "annotations-crops"
            ) {
                const cropsRoot = path.join(projectDir, ".workbench", "annotations-crops");
                const absPath = resolveSafeInside(cropsRoot, sub[1]);
                await streamFileWithRange(req, res, absPath);
                return;
            }

            if (method === "GET" && sub.length === 1 && sub[0] === "context-digest") {
                sendJson(
                    res,
                    200,
                    await buildContextDigest(
                        studioRoot,
                        projectDir,
                        projectId,
                        query.get("canvasId") || undefined,
                    ),
                );
                return;
            }

            // Video Cards
            if (sub[0] === "cards") {
                function sendCard(result: { card: VideoCard }, body?: unknown, status = 200) {
                    eventBus.publish(projectId, "card.updated", {
                        projectId, cardId: result.card.id, revision: result.card.revision, ...requestActor(req, body),
                    });
                    sendMutation(status, result);
                }
                if (method === "GET" && sub.length === 1) {
                    sendJson(res, 200, await listCards(projectDir));
                    return;
                }
                if (method === "POST" && sub.length === 1) {
                    const body = await readJsonBody<Partial<VideoCard>>(req);
                    let defaultProfileId = "cloud_u32_768p";
                    if (typeof body.profileId !== "string" || !body.profileId.trim()) {
                        try {
                            const videos = (await engineClient.getProfiles()).filter(p => p.kind === "video");
                            const runnable = videos.filter(p => p.runnable !== false && !(p.localReady === false && p.cloudReady === false));
                            defaultProfileId = runnable.find(p => p.id === "tela_w4a8_pika_480p" && p.localReady !== false && (p.localReady || !p.cloudReady))?.id
                                ?? runnable.find(p => p.id === "cloud_u32_768p" && p.cloudReady !== false)?.id
                                ?? runnable[0]?.id ?? videos[0]?.id ?? defaultProfileId;
                        } catch {
                            // 离线时仍可创建视频卡。
                        }
                    }
                    const result = await createCard(projectDir, projectId, body, defaultProfileId);
                    sendCard(result, body, 201);
                    return;
                }
                if (sub.length === 2) {
                    const cardId = sub[1];
                    if (method === "GET") {
                        sendJson(res, 200, await getCard(projectDir, cardId));
                        return;
                    }
                    if (method === "PUT") {
                        const body = await readJsonBody<
                            Partial<VideoCard> & { expectedRevision?: number }
                        >(req);
                        const result = await updateCard(projectDir, cardId, body);
                        sendCard(result, body);
                        return;
                    }
                    if (method === "DELETE") {
                        const result = await deleteCard(projectDir, cardId);
                        eventBus.publish(projectId, "card.deleted", { projectId, cardId, ...requestActor(req) });
                        sendMutation(200, result);
                        return;
                    }
                }
                if (method === "POST" && sub.length === 3 && sub[2] === "dispatch") {
                    const body = await readJsonBody<{
                        rerollFromCandidateId?: string;
                        seed?: number;
                        dispatchMode?: "local" | "cloud-record";
                        modelOverride?: string;
                        paramOverrides?: Record<string, unknown>;
                    }>(req);
                    sendCard(await dispatchCard(studioRoot, projectId, sub[1], engineClient, body), body);
                    return;
                }
                if (sub.length >= 5 && sub[2] === "candidates") {
                    const cardId = sub[1];
                    const candidateId = sub[3];
                    const action = sub[4];

                    if (method === "POST" && sub.length === 5) {
                        if (action === "sync") {
                            const body = await readJsonBody(req);
                            sendCard(await syncCandidateJob(projectDir, cardId, candidateId, engineClient), body);
                            return;
                        }
                        if (action === "complete") {
                            const ext = query.get("ext") || "mp4";
                            const bytes = await readRawBody(req);
                            sendCard(await completeCloudCandidate(
                                projectDir,
                                cardId,
                                candidateId,
                                bytes,
                                ext,
                            ));
                            return;
                        }
                        if (action === "fail") {
                            const body = await readJsonBody<{ error?: string; rawLog?: string }>(
                                req,
                            );
                            sendCard(await failCloudCandidate(
                                projectDir,
                                cardId,
                                candidateId,
                                body.error || "生成失败",
                                body.rawLog,
                            ), body);
                            return;
                        }
                        if (action === "adopt") {
                            const body = await readJsonBody(req);
                            const result = await adoptCandidate(projectDir, cardId, candidateId);
                            sendCard(result, body);
                            return;
                        }
                        if (action === "reject") {
                            const body = await readJsonBody<{ rejected?: boolean }>(req);
                            const result = await rejectCandidate(
                                projectDir,
                                cardId,
                                candidateId,
                                body.rejected,
                            );
                            sendCard(result, body);
                            return;
                        }
                        if (action === "restore") {
                            const body = await readJsonBody(req);
                            const result = await restoreCandidateToCard(projectDir, cardId, candidateId);
                            sendCard(result, body);
                            return;
                        }
                        if (action === "upscale") {
                            const body = await readJsonBody<{ aspect?: string; computeTarget?: string; compute_target?: string }>(req);
                            sendCard(await upscaleCandidate(
                                projectDir,
                                projectId,
                                cardId,
                                candidateId,
                                engineClient,
                                body.aspect,
                                body.computeTarget ?? body.compute_target,
                            ), body);
                            return;
                        }
                    }

                    if (
                        method === "POST" &&
                        sub.length === 6 &&
                        sub[4] === "upscale" &&
                        sub[5] === "sync"
                    ) {
                        const body = await readJsonBody(req);
                        sendCard(await syncUpscaleJob(projectDir, cardId, candidateId, engineClient), body);
                        return;
                    }
                }
            }

            // Shot Board
            if (method === "GET" && sub.length === 1 && sub[0] === "shots") {
                sendJson(res, 200, await buildShotBoard(projectDir));
                return;
            }
        }

        throw new HttpError(404, `接口不存在: ${method} ${pathname}`);
    };

    const server = http.createServer((req, res) => {
        handleRequest(req, res).catch((err) => {
            if (res.headersSent) {
                res.destroy();
                return;
            }
            if (err instanceof HttpError) {
                const detail = err.payload;
                if (err.status === 409 && detail && typeof detail === "object" &&
                    "error" in detail && detail.error === "undo_conflict") {
                    return sendJson(res, 409, { ...detail, message: err.message });
                }
                sendJson(res, err.status, {
                    ...(detail && typeof detail === "object" && "author" in detail ? { author: detail.author } : {}),
                    error: err.message,
                    ...(err.payload !== undefined ? { detail: err.payload } : {}),
                });
                return;
            }
            if (err instanceof EngineClientError) {
                const status = err.status >= 400 && err.status < 600 ? err.status : 502;
                sendJson(res, status, {
                    error: err.message,
                    rawBody: err.rawBody,
                });
                return;
            }
            sendJson(res, 500, {
                error: err instanceof Error ? err.message : "Internal Server Error",
            });
        });
    });

    const start = async (): Promise<{ host: string; port: number; url: string }> => {
        await new Promise<void>((resolve, reject) => {
            server.once("error", reject);
            server.listen(configuredPort, host, () => {
                server.removeListener("error", reject);
                resolve();
            });
        });
        const actualPort = getBoundPort();
        return {
            host,
            port: actualPort,
            url: `http://${host}:${actualPort}`,
        };
    };

    const stop = async (): Promise<void> => {
        eventBus.closeAll();
        server.closeAllConnections?.();
        await new Promise<void>((resolve, reject) => {
            server.close((err) => {
                if (err) reject(err);
                else resolve();
            });
        });
    };

    return { server, start, stop };
}
