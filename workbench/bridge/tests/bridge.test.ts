import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import {
    CODEX_IMAGE_PROFILE_ID,
    extractCodexImagesFromJsonl,
    extractCodexThreadIdFromJsonl,
} from "../src/codex-image.ts";
import { createBridgeServer } from "../src/server.ts";
import { createSystemUpdater } from "../src/system-update.ts";
import type {
    BridgeHealth,
    CanvasDocument,
    CloudPowerStatus,
    ComputeStatus,
    ComputeTargetInfo,
    ProfileSchema,
    ProjectAsset,
    ShotBoardItem,
    StudioProjectSummary,
    SystemUpdateStatus,
    VideoCard,
} from "../src/types.ts";

const fakeTarget = {
    id: "cloud-backup", label: "Backup", kind: "cloud", mediaScope: "video", slot: "backup",
    configured: true, available: true, reachable: true, busy: false, activeJobs: 0,
};

type FakeEngineState = {
    requests: Array<{ method: string; path: string; body?: unknown }>;
    compute?: ComputeStatus & { targets?: ComputeTargetInfo[] };
    profiles: ProfileSchema[];
    batches: Map<string, { batch_id: string; status: string; spec: Record<string, unknown> }>;
    jobs: Map<string, Record<string, unknown>>;
    nextCompileError: { status: number; payload: unknown } | null;
    nextUpscaleError: { status: number; payload: unknown } | null;
    supportsReloadEndpoint: boolean;
    externalOutputDir: string;
    cloudPower: CloudPowerStatus;
    cloudSleepConflict: string | null;
};

async function startFakeEngine(externalOutputDir: string) {
    const state: FakeEngineState = {
        requests: [],
        profiles: [
            {
                id: "local_cobijada_768p",
                label: "Local Cobijada 768p Ref2VA",
                backend: "local",
                mode: "ref2va",
                kind: "video",
                steps: 8,
                sampler: "euler",
                fps: 24,
                uses_speed_slider: true,
                max_refs: 4,
                default_duration_sec: 8,
                presets: { "16:9": "1344x768", "9:16": "768x1344" },
                summary: "Ref2VA 4-slot local workflow",
                slots: [
                    { key: "image1", label: "参考图 1", mediaType: "image", required: true, maxCount: 1 },
                    { key: "image2", label: "参考图 2", mediaType: "image", required: false, maxCount: 1 },
                ],
                params: [
                    {
                        key: "aspect",
                        label: "画幅",
                        type: "select",
                        options: ["16:9", "9:16"],
                        default: "16:9",
                    },
                    {
                        key: "duration_sec",
                        label: "时长(秒)",
                        type: "number",
                        min: 2,
                        max: 15,
                        step: 0.5,
                        default: 8,
                    },
                ],
                hints: {
                    forbiddenPhrases: ["slow motion", "慢动作"],
                    frameGrid: "17k+5",
                    fps: 24,
                    promptLanguage: "zh",
                },
            },
            {
                id: "relayvsr_2k",
                label: "2K 超分 (RelayVSR)",
                backend: "local",
                mode: "upscale",
                kind: "upscale",
                steps: 4,
                sampler: "euler",
                fps: 24,
                uses_speed_slider: false,
                presets: { "16:9": "2560x1440" },
                summary: "RelayVSR 2K upscaler",
                slots: [
                    { key: "input_video", label: "输入视频", mediaType: "video", required: true, maxCount: 1 },
                ],
                params: [],
                hints: {
                    forbiddenPhrases: [],
                    frameGrid: null,
                    fps: 24,
                },
            },
        ],
        batches: new Map(),
        jobs: new Map(),
        nextCompileError: null,
        nextUpscaleError: null,
        supportsReloadEndpoint: false,
        externalOutputDir,
        cloudPower: {
            configured: false,
            phase: "unconfigured",
            idleShutdownMinutes: 20,
            errorHold: false,
        },
        cloudSleepConflict: null,
    };

    let seq = 0;

    const server = http.createServer(async (req, res) => {
        const url = new URL(req.url || "/", "http://127.0.0.1");
        const pathname = url.pathname.replace(/\/+$/, "") || "/";
        const method = (req.method || "GET").toUpperCase();

        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
        const rawText = Buffer.concat(chunks).toString("utf8");
        const body = rawText ? (JSON.parse(rawText) as Record<string, unknown>) : undefined;

        state.requests.push({ method, path: pathname, body });

        const send = (status: number, data: unknown) => {
            const payload = Buffer.from(JSON.stringify(data), "utf8");
            res.writeHead(status, {
                "Content-Type": "application/json",
                "Content-Length": String(payload.length),
            });
            res.end(payload);
        };

        if (method === "GET" && pathname === "/api/health") {
            send(200, { ok: true, engine: "fake-h3-engine", edition: "pro", targets: [fakeTarget], autodl: state.cloudPower, ...state.compute });
            return;
        }
        if (pathname === "/api/targets" || pathname.startsWith("/api/workflows")) {
            send(200, { path: pathname + url.search, method, body });
            return;
        }
        if (method === "GET" && pathname === "/api/cloud/status") {
            send(200, state.cloudPower);
            return;
        }
        if (method === "POST" && pathname === "/api/cloud/wake") {
            state.cloudPower = {
                ...state.cloudPower,
                configured: true,
                phase: "waking",
                message: "正在启动云端显卡（预计 40–90 秒）...",
            };
            send(202, { ok: true, cloud: state.cloudPower });
            return;
        }
        if (method === "POST" && pathname === "/api/cloud/sleep") {
            if (state.cloudSleepConflict) {
                send(409, { ok: false, error: state.cloudSleepConflict });
                return;
            }
            state.cloudPower = {
                ...state.cloudPower,
                configured: true,
                phase: "idle",
                comfyReady: false,
                message: "云端显卡已关机停表",
            };
            send(200, { ok: true, cloud: state.cloudPower });
            return;
        }
        if (method === "GET" && pathname === "/api/profiles") {
            send(200, { profiles: state.profiles });
            return;
        }
        if (method === "POST" && pathname === "/api/profiles/reload") {
            if (!state.supportsReloadEndpoint) {
                send(404, { error: "Not found" });
                return;
            }
            send(200, { profiles: state.profiles });
            return;
        }
        if (method === "POST" && pathname === "/api/compile") {
            if (state.nextCompileError) {
                const err = state.nextCompileError;
                state.nextCompileError = null;
                send(err.status, err.payload);
                return;
            }
            seq += 1;
            const batchId = `b_fake_${seq}`;
            state.batches.set(batchId, { batch_id: batchId, status: "compiled", spec: body || {} });
            send(201, { ok: true, batch_id: batchId, status: "compiled", shots: [{ warnings: body?.pins ? ["R15"] : [] }] });
            return;
        }
        if (method === "POST" && pathname === "/api/upscale") {
            if (state.nextUpscaleError) {
                const err = state.nextUpscaleError;
                state.nextUpscaleError = null;
                send(err.status, err.payload);
                return;
            }
            seq += 1;
            const batchId = `b_up_${seq}`;
            const jobId = `j_up_${seq}`;
            const spec = body || {};
            state.batches.set(batchId, { batch_id: batchId, status: "approved", spec });
            state.jobs.set(jobId, {
                job_id: jobId,
                batch_id: batchId,
                status: "running",
                progress: { stage: "upscale", current_step: 1, total_steps: 4, elapsed_sec: 1.2 },
                results: [],
            });
            send(202, {
                ok: true,
                batch_id: batchId,
                job_id: jobId,
                status: spec.auto_approve ? "queued" : "compiled",
            });
            return;
        }

        const batchMatch = /^\/api\/batches\/([^/]+)\/(approve|run)$/.exec(pathname);
        if (method === "POST" && batchMatch) {
            const [, batchId, action] = batchMatch;
            const batch = state.batches.get(batchId);
            if (!batch) {
                send(404, { error: "batch not found" });
                return;
            }
            if (action === "approve") {
                batch.status = "approved";
                send(200, { ok: true, batch_id: batchId, status: "approved" });
                return;
            }
            if (action === "run") {
                if (batch.status !== "approved") {
                    send(409, { ok: false, error: "must approve before run" });
                    return;
                }
                seq += 1;
                const jobId = `j_fake_${seq}`;
                if (batch.spec.profile === "local_image_test") {
                    const externalImage = path.join(state.externalOutputDir, `${jobId}-first.png`);
                    const projectImage = path.join(String(batch.spec.output_dir), `${jobId}-second.png`);
                    await Promise.all([fs.writeFile(externalImage, "fake image one"), fs.writeFile(projectImage, "fake image two")]);
                    state.jobs.set(jobId, {
                        job_id: jobId, status: "done", elapsed_sec: 1.5,
                        results: [{ media_type: "image", image_path: externalImage, all_images: [externalImage, projectImage] }],
                    });
                    send(202, { ok: true, job_id: jobId, status: "queued" });
                    return;
                }
                state.jobs.set(jobId, {
                    job_id: jobId,
                    batch_id: batchId,
                    status: "running",
                    current_shot: String(batch.spec.shot_id || "shot"),
                    completed_shots: 0,
                    total_shots: 1,
                    progress: { stage: "sampling", current_step: 3, total_steps: 8, elapsed_sec: 2.5 },
                    results: [],
                });
                send(202, { ok: true, batch_id: batchId, job_id: jobId, status: "queued" });
                return;
            }
        }

        if (method === "GET" && pathname === "/api/jobs") {
            send(200, { jobs: Array.from(state.jobs.values()) });
            return;
        }

        const jobMatch = /^\/api\/jobs\/([^/]+)$/.exec(pathname);
        if (method === "GET" && jobMatch) {
            const job = state.jobs.get(jobMatch[1]);
            if (!job) {
                send(404, { error: "job not found" });
                return;
            }
            send(200, job);
            return;
        }

        send(404, { error: `Unhandled ${method} ${pathname}` });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address() as { port: number };
    return {
        state,
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    };
}

async function apiJson<T>(
    baseUrl: string,
    pathUrl: string,
    init?: RequestInit,
): Promise<{ status: number; headers: Headers; data: T }> {
    const res = await fetch(`${baseUrl}${pathUrl}`, {
        ...init,
        headers: {
            ...(typeof init?.body === "string" ? { "Content-Type": "application/json" } : {}),
            ...(init?.headers || {}),
        },
    });
    const text = await res.text();
    const data = (text ? JSON.parse(text) : {}) as T;
    return { status: res.status, headers: res.headers, data };
}

describe("Studio Bridge Vertical Slice (Issues 01–07)", () => {
    let tmpRoot: string;
    let studioRoot: string;
    let externalOutDir: string;
    let fakeEngine: Awaited<ReturnType<typeof startFakeEngine>>;
    let bridge: ReturnType<typeof createBridgeServer>;
    let bridgeUrl: string;

    before(async () => {
        tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "aigc-bridge-test-"));
        studioRoot = path.join(tmpRoot, "studio");
        externalOutDir = path.join(tmpRoot, "fake-engine-outputs");
        await fs.mkdir(path.join(studioRoot, "projects", "seed-proj", "assets"), { recursive: true });
        await fs.mkdir(path.join(studioRoot, "projects", "seed-proj", "docs"), { recursive: true });
        await fs.mkdir(path.join(studioRoot, "projects", "seed-proj", "outputs"), { recursive: true });
        await fs.mkdir(externalOutDir, { recursive: true });

        await fs.writeFile(
            path.join(studioRoot, "projects", "seed-proj", "PROJECT.md"),
            "# 种子项目\n\n这是用于验证目录发现的初始项目。\n\n## 更多\n",
            "utf8",
        );
        await fs.writeFile(
            path.join(studioRoot, "projects", "seed-proj", "docs", "readme.md"),
            "# 设定文档\n\n" + "A".repeat(1200),
            "utf8",
        );

        fakeEngine = await startFakeEngine(externalOutDir);

        await fs.writeFile(
            path.join(studioRoot, "studio.json"),
            JSON.stringify(
                {
                    studio_root: studioRoot,
                    active_project: "seed-proj",
                    h3_engine: { api_url: fakeEngine.url },
                    custom_preserved_flag: true,
                },
                null,
                2,
            ),
            "utf8",
        );

        bridge = createBridgeServer({
            studioRoot,
            port: 0,
            host: "127.0.0.1",
            codexEnv: { ...process.env, CODEX_IMAGE_ENABLED: "false" },
        });
        const info = await bridge.start();
        bridgeUrl = info.url;
    });

    after(async () => {
        await bridge.stop();
        await fakeEngine.close();
        await fs.rm(tmpRoot, { recursive: true, force: true });
    });

    test("Issue 01: Health, CORS, project discovery, scaffolded creation, invalid/duplicate IDs, and bidirectional studio.json sync", async () => {
        const preflight = await fetch(`${bridgeUrl}/api/projects`, { method: "OPTIONS" });
        assert.equal(preflight.status, 204);
        assert.equal(preflight.headers.get("access-control-allow-origin"), "*");

        const health = await apiJson<BridgeHealth>(bridgeUrl, "/api/health");
        assert.equal(health.status, 200);
        assert.equal(health.data.ok, true);
        assert.equal(health.data.activeProject, "seed-proj");
        assert.equal(health.data.engineHealthy, true);
        assert.equal(health.headers.get("access-control-allow-origin"), "*");

        const list1 = await apiJson<{
            activeProjectId: string | null;
            projects: StudioProjectSummary[];
        }>(bridgeUrl, "/api/projects");
        assert.equal(list1.status, 200);
        assert.equal(list1.data.activeProjectId, "seed-proj");
        assert.equal(list1.data.projects.length, 1);
        assert.equal(list1.data.projects[0].title, "种子项目");
        assert.equal(list1.data.projects[0].summary, "这是用于验证目录发现的初始项目。");
        assert.equal(list1.data.projects[0].assetCount, 1);

        // Invalid project IDs rejected (400)
        for (const badId of ["InvalidID", "a", "../escape", "has space"]) {
            const badRes = await apiJson<{ error: string }>(bridgeUrl, "/api/projects", {
                method: "POST",
                body: JSON.stringify({ projectId: badId, title: "Bad" }),
            });
            assert.equal(badRes.status, 400);
        }

        // Valid creation + scaffold verification
        const created = await apiJson<{ project: StudioProjectSummary; activeProjectId: string | null }>(
            bridgeUrl,
            "/api/projects",
            {
                method: "POST",
                body: JSON.stringify({
                    projectId: "demo-film",
                    title: "演示短片",
                    summary: "测试项目创建骨架",
                    aspect: "16:9",
                }),
            },
        );
        assert.equal(created.status, 201);
        assert.equal(created.data.project.id, "demo-film");
        assert.equal(created.data.project.title, "演示短片");

        const demoDir = path.join(studioRoot, "projects", "demo-film");
        for (const rel of [
            "PROJECT.md",
            "docs",
            "assets/characters",
            "assets/scenes",
            "assets/voices",
            "specs",
            "outputs",
            ".workbench/project.json",
            ".workbench/canvases",
            ".workbench/cards",
            ".workbench/frozen-blobs",
        ]) {
            await fs.access(path.join(demoDir, rel));
        }

        // Duplicate project rejected (409)
        const dup = await apiJson<{ error: string }>(bridgeUrl, "/api/projects", {
            method: "POST",
            body: JSON.stringify({ projectId: "demo-film", title: "重复" }),
        });
        assert.equal(dup.status, 409);

        // Switch active project updates studio.json while preserving other keys
        const switched = await apiJson<{ activeProjectId: string }>(
            bridgeUrl,
            "/api/projects/active",
            {
                method: "POST",
                body: JSON.stringify({ projectId: "demo-film" }),
            },
        );
        assert.equal(switched.status, 200);
        assert.equal(switched.data.activeProjectId, "demo-film");

        const studioJsonAfter = JSON.parse(
            await fs.readFile(path.join(studioRoot, "studio.json"), "utf8"),
        ) as Record<string, unknown>;
        assert.equal(studioJsonAfter.active_project, "demo-film");
        assert.equal(studioJsonAfter.custom_preserved_flag, true);

        // External edit to studio.json is reflected on refresh
        studioJsonAfter.active_project = "seed-proj";
        await fs.writeFile(
            path.join(studioRoot, "studio.json"),
            JSON.stringify(studioJsonAfter, null, 2),
            "utf8",
        );
        const list2 = await apiJson<{ activeProjectId: string | null }>(bridgeUrl, "/api/projects");
        assert.equal(list2.data.activeProjectId, "seed-proj");
    });

    test("Issue 02: Asset scanning, upload, path-traversal rejection, Range streaming, replace, and delete", async () => {
        // Seed-proj textPreview capped at 1000 chars
        const seedAssets = await apiJson<{ assets: ProjectAsset[] }>(
            bridgeUrl,
            "/api/projects/seed-proj/assets",
        );
        assert.equal(seedAssets.status, 200);
        const docAsset = seedAssets.data.assets.find((a) => a.relPath === "docs/readme.md");
        assert.ok(docAsset);
        assert.equal(docAsset.kind, "text");
        assert.equal(docAsset.textPreview?.length, 1000);

        // Upload binary asset to demo-film
        const imgBytes = Buffer.from("PNG_IMAGE_V1_PAYLOAD_0123456789");
        const upRes = await fetch(
            `${bridgeUrl}/api/projects/demo-film/assets/upload?dir=${encodeURIComponent("assets/characters")}&filename=${encodeURIComponent("hero.png")}`,
            {
                method: "POST",
                headers: { "Content-Type": "application/octet-stream" },
                body: imgBytes,
            },
        );
        assert.equal(upRes.status, 201);
        const upJson = (await upRes.json()) as { asset: ProjectAsset };
        assert.equal(upJson.asset.relPath, "assets/characters/hero.png");
        assert.equal(upJson.asset.kind, "image");

        // Path traversal rejections -> 400
        const badUploadDir = await fetch(
            `${bridgeUrl}/api/projects/demo-film/assets/upload?dir=${encodeURIComponent("../outside")}&filename=evil.png`,
            { method: "POST", body: imgBytes },
        );
        assert.equal(badUploadDir.status, 400);

        const badUploadFilename = await fetch(
            `${bridgeUrl}/api/projects/demo-film/assets/upload?dir=assets&filename=${encodeURIComponent("../../evil.png")}`,
            { method: "POST", body: imgBytes },
        );
        assert.equal(badUploadFilename.status, 400);

        const badFileRead = await fetch(
            `${bridgeUrl}/api/projects/demo-film/file?relPath=${encodeURIComponent("../../studio.json")}`,
        );
        assert.equal(badFileRead.status, 400);

        // Create card referencing hero.png to verify referencedByCardIds + affectedCardIds
        const cardRes = await apiJson<{ card: VideoCard }>(
            bridgeUrl,
            "/api/projects/demo-film/cards",
            {
                method: "POST",
                body: JSON.stringify({
                    id: "card_ref_check",
                    title: "引用检测卡",
                    slots: { image1: "assets/characters/hero.png" },
                }),
            },
        );
        assert.equal(cardRes.status, 201);

        const listed = await apiJson<{ assets: ProjectAsset[]; tree: Array<{ relPath: string }> }>(
            bridgeUrl,
            "/api/projects/demo-film/assets",
        );
        const hero = listed.data.assets.find((a) => a.relPath === "assets/characters/hero.png");
        assert.ok(hero);
        assert.deepEqual(hero.referencedByCardIds, ["card_ref_check"]);

        // Mutable media supports range reads and conditional revalidation.
        const rangeRes = await fetch(
            `${bridgeUrl}/api/projects/demo-film/file?relPath=${encodeURIComponent("assets/characters/hero.png")}`,
            { headers: { Range: "bytes=4-9" } },
        );
        assert.equal(rangeRes.status, 206);
        assert.equal(rangeRes.headers.get("cache-control"), "private, no-cache");
        assert.equal(rangeRes.headers.get("content-range"), `bytes 4-9/${imgBytes.length}`);
        assert.equal(await rangeRes.text(), "IMAGE_");

        // In-place replace
        const v2Bytes = Buffer.from("PNG_IMAGE_V2_UPDATED");
        const repRes = await apiJson<{ asset: ProjectAsset; affectedCardIds: string[] }>(
            bridgeUrl,
            `/api/projects/demo-film/assets/file?relPath=${encodeURIComponent("assets/characters/hero.png")}`,
            {
                method: "PUT",
                headers: { "Content-Type": "application/octet-stream" },
                body: v2Bytes,
            },
        );
        assert.equal(repRes.status, 200);
        assert.deepEqual(repRes.data.affectedCardIds, ["card_ref_check"]);
        assert.equal(repRes.data.asset.sizeBytes, v2Bytes.length);

        // Delete asset -> card reports missingSlotKeys
        const delRes = await apiJson<{ ok: true; affectedCardIds: string[] }>(
            bridgeUrl,
            `/api/projects/demo-film/assets/file?relPath=${encodeURIComponent("assets/characters/hero.png")}`,
            { method: "DELETE" },
        );
        assert.equal(delRes.status, 200);
        assert.deepEqual(delRes.data.affectedCardIds, ["card_ref_check"]);

        const cardAfterDel = await apiJson<{ card: VideoCard }>(
            bridgeUrl,
            "/api/projects/demo-film/cards/card_ref_check",
        );
        assert.deepEqual(cardAfterDel.data.card.missingSlotKeys, ["image1"]);
    });

    test("Issue 03: Multi-canvas CRUD, duplication, atomic JSON files, and project isolation", async () => {
        const c1 = await apiJson<{ canvas: CanvasDocument }>(
            bridgeUrl,
            "/api/projects/demo-film/canvases",
            {
                method: "POST",
                body: JSON.stringify({
                    title: "主分镜画布",
                    canvas: {
                        nodes: [{ id: "n1", type: "image", metadata: { relPath: "assets/characters/a.png" } }],
                        viewport: { x: 10, y: 20, k: 1.5 },
                    },
                }),
            },
        );
        assert.equal(c1.status, 201);
        const canvasId1 = c1.data.canvas.id;

        // Verify written atomically under .workbench/canvases/
        const diskCanvas = JSON.parse(
            await fs.readFile(
                path.join(studioRoot, "projects", "demo-film", ".workbench", "canvases", `${canvasId1}.json`),
                "utf8",
            ),
        ) as CanvasDocument;
        assert.equal(diskCanvas.title, "主分镜画布");
        assert.equal(diskCanvas.nodes.length, 1);

        // Duplicate canvas
        const c2 = await apiJson<{ canvas: CanvasDocument }>(
            bridgeUrl,
            "/api/projects/demo-film/canvases",
            {
                method: "POST",
                body: JSON.stringify({ duplicateFromCanvasId: canvasId1 }),
            },
        );
        assert.equal(c2.status, 201);
        assert.notEqual(c2.data.canvas.id, canvasId1);
        assert.equal(c2.data.canvas.title, "主分镜画布 (副本)");
        assert.equal(c2.data.canvas.nodes.length, 1);

        // Save canvas update
        const saved = await apiJson<{ canvas: CanvasDocument }>(
            bridgeUrl,
            `/api/projects/demo-film/canvases/${canvasId1}`,
            {
                method: "PUT",
                body: JSON.stringify({ ...c1.data.canvas, title: "主分镜画布 v2" }),
            },
        );
        assert.equal(saved.status, 200);
        assert.equal(saved.data.canvas.title, "主分镜画布 v2");

        // Isolation check: seed-proj has 0 canvases
        const seedCanvases = await apiJson<{ canvases: CanvasDocument[] }>(
            bridgeUrl,
            "/api/projects/seed-proj/canvases",
        );
        assert.equal(seedCanvases.data.canvases.length, 0);

        // Delete duplicated canvas
        const del = await apiJson<{ ok: true }>(
            bridgeUrl,
            `/api/projects/demo-film/canvases/${c2.data.canvas.id}`,
            { method: "DELETE" },
        );
        assert.equal(del.status, 200);
        const listDemo = await apiJson<{ canvases: CanvasDocument[] }>(
            bridgeUrl,
            "/api/projects/demo-film/canvases",
        );
        assert.equal(listDemo.data.canvases.length, 1);
    });

    test("Local image dispatch binds project and data URL references and streams both outputs", async () => {
        const profile = { ...fakeEngine.state.profiles[0], id: "local_image_test", kind: "image" as const };
        fakeEngine.state.profiles.push(profile);
        try {
            const projectDir = path.join(studioRoot, "projects", "seed-proj");
            const referencePath = path.join(projectDir, "assets", "image-ref.png");
            await fs.writeFile(referencePath, "project ref");
            const referenceBytes = Buffer.from("inline ref");
            const dispatched = await apiJson<{ jobId: string; batchId: string; projectId: string }>(bridgeUrl, "/api/engine/image-dispatch", {
                method: "POST",
                body: JSON.stringify({
                    profileId: profile.id, prompt: "测试生图", params: { width: 960, seed: 5 },
                    references: [{ relPath: "assets/image-ref.png" }, { dataUrl: `data:image/png;base64,${referenceBytes.toString("base64")}` }],
                }),
            });
            assert.equal(dispatched.status, 202);
            assert.equal(dispatched.data.projectId, "seed-proj");
            const spec = fakeEngine.state.batches.get(dispatched.data.batchId)?.spec;
            const frozenPath = path.join(projectDir, ".workbench", "frozen-blobs", `${crypto.createHash("sha256").update(referenceBytes).digest("hex")}.png`);
            assert.deepEqual(spec?.refs, { image1: referencePath, image2: frozenPath });
            assert.equal(spec?.width, 960);
            assert.equal(spec?.seed, 5);
            assert.deepEqual(await fs.readFile(frozenPath), referenceBytes);
            const jobRoute = `/api/engine/image-jobs/${dispatched.data.jobId}`;
            const polled = await apiJson<{ status: string; outputRelPaths: string[]; imageUrls: string[] }>(bridgeUrl, `${jobRoute}?projectId=seed-proj`);
            assert.equal(polled.status, 200);
            assert.equal(polled.data.status, "done");
            assert.equal(polled.data.outputRelPaths.length, 2);
            assert.ok(polled.data.outputRelPaths.every((relPath) => relPath.startsWith("outputs/workbench/images/")));
            for (const [index, url] of polled.data.imageUrls.entries()) {
                const response = await fetch(bridgeUrl + url);
                assert.equal(response.headers.get("content-type"), "image/png");
                assert.equal(await response.text(), index === 0 ? "fake image one" : "fake image two");
            }
            const studioConfigPath = path.join(studioRoot, "studio.json");
            const studioConfigText = await fs.readFile(studioConfigPath, "utf8");
            try {
                await fs.writeFile(studioConfigPath, JSON.stringify({ ...JSON.parse(studioConfigText), active_project: null }));
                const cachedDispatch = await apiJson<{ jobId: string; batchId: string; projectId: null }>(bridgeUrl, "/api/engine/image-dispatch", {
                    method: "POST",
                    body: JSON.stringify({
                        profileId: profile.id, prompt: "缓存生图",
                        references: [{ dataUrl: `data:image/png;base64,${referenceBytes.toString("base64")}` }],
                    }),
                });
                assert.equal(cachedDispatch.status, 202);
                assert.equal(cachedDispatch.data.projectId, null);
                const cachedSpec = fakeEngine.state.batches.get(cachedDispatch.data.batchId)?.spec;
                const cachePath = path.join(studioRoot, ".workbench-cache", "images");
                assert.equal(cachedSpec?.project_id, "_workbench");
                assert.equal(cachedSpec?.output_dir, cachePath);
                assert.deepEqual(cachedSpec?.refs, { image1: path.join(cachePath, "frozen-blobs", path.basename(frozenPath)) });
                const cacheJob = await apiJson<{ imageUrls: string[] }>(bridgeUrl, `/api/engine/image-jobs/${cachedDispatch.data.jobId}`);
                assert.ok(cacheJob.data.imageUrls[0].startsWith("/api/engine/cached-image?file="));
                assert.equal(await (await fetch(bridgeUrl + cacheJob.data.imageUrls[0])).text(), "fake image one");
            } finally {
                await fs.writeFile(studioConfigPath, studioConfigText);
            }
            const traversal = await fetch(`${bridgeUrl}/api/engine/cached-image?file=${encodeURIComponent("../studio.json")}`);
            assert.equal(traversal.status, 400);
        } finally {
            fakeEngine.state.profiles.pop();
        }
    });

    test("Issue 04, 05, 06: Profiles, revision lock, SHA-256 Frozen Blob dedup & immutability, compile->approve->run, error propagation, and candidate lifecycle", async () => {
        // Engine profiles passthrough + reload fallback
        const metadata = {
            supports_keyframe_guides: true, enabled: false, pro_enabled: true, default_target: "cloud-primary",
            order: 0, version: "2", tags: ["video"], notes: "test profile",
        };
        Object.assign(fakeEngine.state.profiles[0], metadata);
        const prof1 = await apiJson<{ ok: boolean; profiles: ProfileSchema[] }>(
            bridgeUrl,
            "/api/engine/profiles?refresh=1",
        );
        assert.equal(prof1.status, 200);
        assert.equal(prof1.data.ok, true);
        assert.equal(prof1.data.profiles.length, 2);
        assert.equal(prof1.data.profiles[0].slots.length, 2);
        for (const key of Object.keys(metadata) as Array<keyof typeof metadata>) {
            assert.deepEqual(prof1.data.profiles[0][key], metadata[key]);
        }

        fakeEngine.state.supportsReloadEndpoint = true;
        const profReload = await apiJson<{ ok: boolean; profiles: ProfileSchema[] }>(
            bridgeUrl,
            "/api/engine/profiles/reload",
            { method: "POST" },
        );
        assert.equal(profReload.status, 200);
        assert.equal(profReload.data.profiles.length, 2);

        // Upload two identical files to test SHA-256 deduplication across slots/runs
        const refBytes = Buffer.from("IDENTICAL_REF_CONTENT_FOR_SHA256_DEDUP");
        const expectedSha = crypto.createHash("sha256").update(refBytes).digest("hex");
        await fetch(
            `${bridgeUrl}/api/projects/demo-film/assets/upload?dir=assets/characters&filename=ref_a.png`,
            { method: "POST", body: refBytes },
        );
        await fetch(
            `${bridgeUrl}/api/projects/demo-film/assets/upload?dir=assets/scenes&filename=ref_b.png`,
            { method: "POST", body: refBytes },
        );

        // Create card with dual-column prompts + 2 slots pointing to identical bytes
        const createdCard = await apiJson<{ card: VideoCard }>(
            bridgeUrl,
            "/api/projects/demo-film/cards",
            {
                method: "POST",
                body: JSON.stringify({
                    id: "card_lifecycle",
                    title: "镜头测试卡",
                    profileId: "local_cobijada_768p",
                    promptPrimary: "主角冲刺穿过雨夜巷道",
                    promptZhNote: "导演备注：保持高节奏推进",
                    slots: {
                        image1: "assets/characters/ref_a.png",
                        image2: "assets/scenes/ref_b.png",
                    },
                    params: { aspect: "16:9", duration_sec: 8 },
                }),
            },
        );
        assert.equal(createdCard.status, 201);
        assert.equal(createdCard.data.card.revision, 1);

        // Optimistic revision lock -> 409 on stale revision
        const validUpdate = await apiJson<{ card: VideoCard }>(
            bridgeUrl,
            "/api/projects/demo-film/cards/card_lifecycle",
            {
                method: "PUT",
                body: JSON.stringify({
                    expectedRevision: 1,
                    promptZhNote: "导演备注：保持高节奏推进 v2",
                }),
            },
        );
        assert.equal(validUpdate.status, 200);
        assert.equal(validUpdate.data.card.revision, 2);

        const staleUpdate = await apiJson<{ error: string }>(
            bridgeUrl,
            "/api/projects/demo-film/cards/card_lifecycle",
            {
                method: "PUT",
                body: JSON.stringify({
                    expectedRevision: 1,
                    promptPrimary: "不应该覆盖",
                }),
            },
        );
        assert.equal(staleUpdate.status, 409);

        // Dispatch #1 -> verify compile -> approve -> run sequence
        fakeEngine.state.requests.length = 0;
        const dispatch1 = await apiJson<{ card: VideoCard; candidate: VideoCard["candidates"][number] }>(
            bridgeUrl,
            "/api/projects/demo-film/cards/card_lifecycle/dispatch",
            {
                method: "POST",
                body: JSON.stringify({ seed: 1001 }),
            },
        );
        assert.equal(dispatch1.status, 200);
        const cand1 = dispatch1.data.candidate;
        assert.equal(cand1.status, "running");
        assert.equal(cand1.frozenRun.seed, 1001);
        assert.equal(cand1.frozenRun.references.length, 2);
        assert.equal(cand1.frozenRun.references[0].sha256, expectedSha);
        assert.equal(cand1.frozenRun.references[1].sha256, expectedSha);

        const seqPaths = fakeEngine.state.requests.map((r) => `${r.method} ${r.path}`);
        assert.deepEqual(seqPaths, [
            "POST /api/compile",
            `POST /api/batches/${cand1.engineBatchId}/approve`,
            `POST /api/batches/${cand1.engineBatchId}/run`,
        ]);

        // Verify compile shotSpec pointed refs to frozen-blobs!
        const compileBody = fakeEngine.state.requests[0].body as { refs: Record<string, string>; shot_id: string };
        assert.ok(compileBody.refs.image1.includes(`${expectedSha}.png`));
        assert.ok(compileBody.shot_id.includes(cand1.id));

        // Verify SHA-256 deduplication: only 1 blob file exists on disk!
        const blobsDir = path.join(studioRoot, "projects", "demo-film", ".workbench", "frozen-blobs");
        const blobFiles = await fs.readdir(blobsDir);
        assert.deepEqual(blobFiles, [`${expectedSha}.png`]);

        // Overwrite ref_a.png and delete ref_b.png -> Frozen Blob MUST remain untouched!
        await apiJson(
            bridgeUrl,
            `/api/projects/demo-film/assets/file?relPath=${encodeURIComponent("assets/characters/ref_a.png")}`,
            { method: "PUT", body: Buffer.from("OVERWRITTEN_LIVE_FILE_CONTENT") },
        );
        await apiJson(
            bridgeUrl,
            `/api/projects/demo-film/assets/file?relPath=${encodeURIComponent("assets/scenes/ref_b.png")}`,
            { method: "DELETE" },
        );

        const frozenStream = await fetch(
            `${bridgeUrl}/api/projects/demo-film/frozen-blobs/${expectedSha}.png`,
        );
        assert.equal(frozenStream.status, 200);
        assert.deepEqual(Buffer.from(await frozenStream.arrayBuffer()), refBytes);

        // Complete candidate 1 via Fake Engine job sync
        const outMp4_1 = path.join(externalOutDir, "take1.mp4");
        await fs.writeFile(outMp4_1, Buffer.from("FAKE_MP4_TAKE_1"));
        fakeEngine.state.jobs.set(cand1.engineJobId!, {
            job_id: cand1.engineJobId,
            status: "done",
            results: [{ video_path: outMp4_1, elapsed_sec: 12.4 }],
        });

        const synced1 = await apiJson<{ card: VideoCard; candidate: VideoCard["candidates"][number] }>(
            bridgeUrl,
            `/api/projects/demo-film/cards/card_lifecycle/candidates/${cand1.id}/sync`,
            { method: "POST" },
        );
        assert.equal(synced1.status, 200);
        assert.equal(synced1.data.candidate.status, "completed");
        assert.ok(synced1.data.candidate.outputRelPath?.startsWith("outputs/workbench/"));

        // Reroll from cand1 even though live ref_b.png is deleted & ref_a.png is overwritten!
        const reroll2 = await apiJson<{ card: VideoCard; candidate: VideoCard["candidates"][number] }>(
            bridgeUrl,
            "/api/projects/demo-film/cards/card_lifecycle/dispatch",
            {
                method: "POST",
                body: JSON.stringify({ rerollFromCandidateId: cand1.id, seed: 2002 }),
            },
        );
        assert.equal(reroll2.status, 200);
        const cand2 = reroll2.data.candidate;
        assert.equal(cand2.frozenRun.seed, 2002);
        assert.equal(cand2.frozenRun.references[0].sha256, expectedSha);

        const outMp4_2 = path.join(externalOutDir, "take2.mp4");
        await fs.writeFile(outMp4_2, Buffer.from("FAKE_MP4_TAKE_2"));
        fakeEngine.state.jobs.set(cand2.engineJobId!, {
            job_id: cand2.engineJobId,
            status: "done",
            results: [{ video_path: outMp4_2, elapsed_sec: 11.1 }],
        });
        const synced2 = await apiJson<{ candidate: VideoCard["candidates"][number] }>(
            bridgeUrl,
            `/api/projects/demo-film/cards/card_lifecycle/candidates/${cand2.id}/sync`,
            { method: "POST" },
        );
        assert.equal(synced2.data.candidate.status, "completed");
        assert.notEqual(synced2.data.candidate.outputRelPath, synced1.data.candidate.outputRelPath);

        // Failed compile propagates exact error & rawLog without faking success
        fakeEngine.state.nextCompileError = {
            status: 422,
            payload: { ok: false, errors: ["profile 严禁出现慢动作词: ['slow motion']"] },
        };
        const failedDispatch = await apiJson<{ candidate: VideoCard["candidates"][number] }>(
            bridgeUrl,
            "/api/projects/demo-film/cards/card_lifecycle/dispatch",
            {
                method: "POST",
                body: JSON.stringify({ rerollFromCandidateId: cand1.id, seed: 3003 }),
            },
        );
        assert.equal(failedDispatch.status, 200);
        assert.equal(failedDispatch.data.candidate.status, "failed");
        assert.ok(failedDispatch.data.candidate.error?.includes("慢动作词"));
        assert.ok(failedDispatch.data.candidate.rawLog?.includes("slow motion"));

        // Cloud candidate recording
        const cloudDispatch = await apiJson<{ candidate: VideoCard["candidates"][number] }>(
            bridgeUrl,
            "/api/projects/demo-film/cards/card_lifecycle/dispatch",
            {
                method: "POST",
                body: JSON.stringify({
                    rerollFromCandidateId: cand1.id,
                    dispatchMode: "cloud-record",
                    seed: 4004,
                }),
            },
        );
        assert.equal(cloudDispatch.data.candidate.dispatchMode, "cloud");
        const cloudCompleted = await fetch(
            `${bridgeUrl}/api/projects/demo-film/cards/card_lifecycle/candidates/${cloudDispatch.data.candidate.id}/complete?ext=mp4`,
            { method: "POST", body: Buffer.from("CLOUD_MP4_BYTES") },
        );
        assert.equal(cloudCompleted.status, 200);

        // Adopt / Single-Adopted Invariant / Non-destructive Reject / Re-adopt / Restore
        const adopt1 = await apiJson<{ card: VideoCard }>(
            bridgeUrl,
            `/api/projects/demo-film/cards/card_lifecycle/candidates/${cand1.id}/adopt`,
            { method: "POST" },
        );
        assert.equal(adopt1.data.card.adoptedCandidateId, cand1.id);

        const adopt2 = await apiJson<{ card: VideoCard }>(
            bridgeUrl,
            `/api/projects/demo-film/cards/card_lifecycle/candidates/${cand2.id}/adopt`,
            { method: "POST" },
        );
        assert.equal(adopt2.data.card.adoptedCandidateId, cand2.id);

        // Reject cand2 -> clears adoptedCandidateId, preserves mp4 on disk
        const rej2 = await apiJson<{ card: VideoCard }>(
            bridgeUrl,
            `/api/projects/demo-film/cards/card_lifecycle/candidates/${cand2.id}/reject`,
            { method: "POST" },
        );
        assert.equal(rej2.data.card.adoptedCandidateId, undefined);
        assert.equal(rej2.data.card.candidates.find((c) => c.id === cand2.id)?.rejected, true);
        await fs.access(
            path.join(studioRoot, "projects", "demo-film", synced2.data.candidate.outputRelPath!),
        );

        // Re-adopt cand2 -> un-rejects and restores adoptedCandidateId
        const readopt2 = await apiJson<{ card: VideoCard }>(
            bridgeUrl,
            `/api/projects/demo-film/cards/card_lifecycle/candidates/${cand2.id}/adopt`,
            { method: "POST" },
        );
        assert.equal(readopt2.data.card.adoptedCandidateId, cand2.id);
        assert.equal(readopt2.data.card.candidates.find((c) => c.id === cand2.id)?.rejected, false);

        // Restore candidate inputs back to card draft
        const restored = await apiJson<{ card: VideoCard }>(
            bridgeUrl,
            `/api/projects/demo-film/cards/card_lifecycle/candidates/${cand1.id}/restore`,
            { method: "POST" },
        );
        assert.equal(restored.status, 200);
        assert.equal(restored.data.card.promptPrimary, "主角冲刺穿过雨夜巷道");
        assert.deepEqual(restored.data.card.missingSlotKeys, ["image2"]);
    });

    test("Issue 07: Shot Board natural ordering, free-card filtering, canvas linkage, status sync, and 2K upscale", async () => {
        // Create S10, S02, S01 cards (plus existing free card_ref_check & card_lifecycle without shotId)
        await apiJson(bridgeUrl, "/api/projects/demo-film/cards", {
            method: "POST",
            body: JSON.stringify({ id: "card_s10", shotId: "S10", title: "镜头10" }),
        });
        await apiJson(bridgeUrl, "/api/projects/demo-film/cards", {
            method: "POST",
            body: JSON.stringify({ id: "card_s02", shotId: "S02", title: "镜头02" }),
        });
        await apiJson(bridgeUrl, "/api/projects/demo-film/cards", {
            method: "POST",
            body: JSON.stringify({ id: "card_s01", shotId: "S01", title: "镜头01" }),
        });

        // Link card_s01 to a canvas node
        const canvasRes = await apiJson<{ canvas: CanvasDocument }>(
            bridgeUrl,
            "/api/projects/demo-film/canvases",
            {
                method: "POST",
                body: JSON.stringify({
                    title: "分镜关联画布",
                    canvas: {
                        nodes: [{ id: "node_s01", type: "video", metadata: { studioCardId: "card_s01" } }],
                    },
                }),
            },
        );
        const linkedCanvasId = canvasRes.data.canvas.id;

        // Bind card_lifecycle to S01? No, test card_s01 directly or bind card_lifecycle -> S01?
        // Let's test card_s01 dispatch -> running -> candidates_ready -> adopted, and upscale on card_lifecycle's completed candidate!
        const board1 = await apiJson<{ shots: ShotBoardItem[] }>(
            bridgeUrl,
            "/api/projects/demo-film/shots",
        );
        assert.equal(board1.status, 200);
        assert.deepEqual(
            board1.data.shots.map((s) => s.shotId),
            ["S01", "S02", "S10"],
        );
        assert.equal(board1.data.shots[0].status, "pending");
        assert.equal(board1.data.shots[0].canvasId, linkedCanvasId);
        assert.equal(board1.data.shots[0].canvasNodeId, "node_s01");

        // Bind card_lifecycle (which already has completed + adopted candidate) to S03
        await apiJson(bridgeUrl, "/api/projects/demo-film/cards/card_lifecycle", {
            method: "PUT",
            body: JSON.stringify({ shotId: "S03" }),
        });
        const board2 = await apiJson<{ shots: ShotBoardItem[] }>(
            bridgeUrl,
            "/api/projects/demo-film/shots",
        );
        assert.deepEqual(
            board2.data.shots.map((s) => s.shotId),
            ["S01", "S02", "S03", "S10"],
        );
        const s03 = board2.data.shots.find((s) => s.shotId === "S03")!;
        assert.equal(s03.status, "adopted");
        assert.ok(s03.adoptedCandidate);
        assert.equal(s03.totalCandidates, 4);
        assert.equal(s03.activeCandidates, 4);

        // Trigger 2K upscale on S03 adopted candidate -> verifies auto_approve: true & completion writeback
        fakeEngine.state.requests.length = 0;
        const targetCandId = s03.adoptedCandidate.id;
        const upRes = await apiJson<{ card: VideoCard; candidate: VideoCard["candidates"][number] }>(
            bridgeUrl,
            `/api/projects/demo-film/cards/card_lifecycle/candidates/${targetCandId}/upscale`,
            {
                method: "POST",
                body: JSON.stringify({ aspect: "16:9", computeTarget: "cloud-backup" }),
            },
        );
        assert.equal(upRes.status, 200);
        assert.equal(upRes.data.candidate.upscale?.status, "running");

        const upscaleReq = fakeEngine.state.requests.find((r) => r.path === "/api/upscale");
        assert.ok(upscaleReq);
        assert.equal((upscaleReq.body as { compute_target: string }).compute_target, "cloud-backup");
        assert.equal((upscaleReq.body as { auto_approve?: boolean }).auto_approve, true);

        const upMp4 = path.join(externalOutDir, "take2_2k.mp4");
        await fs.writeFile(upMp4, Buffer.from("FAKE_2K_UPSCALE_MP4"));
        fakeEngine.state.jobs.set(upRes.data.candidate.upscale!.engineJobId!, {
            job_id: upRes.data.candidate.upscale!.engineJobId,
            status: "done",
            results: [{ video_path: upMp4 }],
        });

        const upSynced = await apiJson<{ card: VideoCard; candidate: VideoCard["candidates"][number] }>(
            bridgeUrl,
            `/api/projects/demo-film/cards/card_lifecycle/candidates/${targetCandId}/upscale/sync`,
            { method: "POST" },
        );
        assert.equal(upSynced.status, 200);
        assert.equal(upSynced.data.candidate.upscale?.status, "completed");
        assert.ok(upSynced.data.candidate.upscale?.outputRelPath?.startsWith("outputs/workbench/"));
    });

    test("Forwards optional image/video params and terminates polling on submission_uncertain", async () => {
        const imageProfile = { ...fakeEngine.state.profiles[0], id: "local_image_test", kind: "image" as const, slots: [] };
        fakeEngine.state.profiles.push(imageProfile);
        try {
            const imgDispatch = await apiJson<{ jobId: string; batchId: string }>(bridgeUrl, "/api/engine/image-dispatch", {
                method: "POST",
                body: JSON.stringify({
                    profileId: imageProfile.id,
                    prompt: "角色四视图",
                    params: { compute_target: "local-image", unet_model: "krea2_turbo_nvfp4.safetensors", fourview_strength: 0.75 },
                }),
            });
            assert.equal(imgDispatch.status, 202);
            const imgSpec = fakeEngine.state.batches.get(imgDispatch.data.batchId)?.spec;
            assert.equal(imgSpec?.compute_target, "local-image");
            assert.equal(imgSpec?.unet_model, "krea2_turbo_nvfp4.safetensors");
            assert.equal(imgSpec?.fourview_strength, 0.75);

            fakeEngine.state.jobs.set(imgDispatch.data.jobId, {
                job_id: imgDispatch.data.jobId,
                status: "submission_uncertain",
                error: "提交结果待确认",
            });
            const imgUncertain = await apiJson<{ status: string; error?: string }>(
                bridgeUrl,
                `/api/engine/image-jobs/${imgDispatch.data.jobId}`,
            );
            assert.equal(imgUncertain.status, 200);
            assert.equal(imgUncertain.data.status, "submission_uncertain");
            assert.match(imgUncertain.data.error || "", /待确认/);
        } finally {
            fakeEngine.state.profiles.pop();
        }

        const vidCard = await apiJson<{ card: VideoCard }>(bridgeUrl, "/api/projects/demo-film/cards", {
            method: "POST",
            body: JSON.stringify({
                id: "card_uncertain",
                title: "参数与断线测试",
                profileId: "fl2va_anime2d_768p",
                promptPrimary: "武术动作测试",
                params: { compute_target: "cloud-primary", anime_strength: 0.6, wushu_strength: 0.4, ref_image_size: "match", ref_size: "1.6" },
            }),
        });
        assert.equal(vidCard.status, 201);

        const vidDispatch = await apiJson<{ candidate: VideoCard["candidates"][number] }>(
            bridgeUrl,
            "/api/projects/demo-film/cards/card_uncertain/dispatch",
            { method: "POST", body: JSON.stringify({}) },
        );
        assert.equal(vidDispatch.status, 200);
        const vidSpec = fakeEngine.state.batches.get(vidDispatch.data.candidate.engineBatchId!)?.spec;
        assert.equal(vidSpec?.compute_target, "cloud-primary");
        assert.equal(vidSpec?.ref_image_size, "match");
        assert.equal(vidSpec?.ref_size, "1.6");
        assert.equal(vidSpec?.anime_strength, 0.6);
        assert.equal(vidSpec?.wushu_strength, 0.4);

        fakeEngine.state.jobs.set(vidDispatch.data.candidate.engineJobId!, {
            job_id: vidDispatch.data.candidate.engineJobId,
            status: "submission_uncertain",
            error: "提交结果待确认",
        });
        const vidSync = await apiJson<{ candidate: VideoCard["candidates"][number] }>(
            bridgeUrl,
            `/api/projects/demo-film/cards/card_uncertain/candidates/${vidDispatch.data.candidate.id}/sync`,
            { method: "POST" },
        );
        assert.equal(vidSync.status, 200);
        assert.equal(vidSync.data.candidate.status, "failed");
        assert.match(vidSync.data.candidate.error || "", /待确认/);

        // Also check submission_uncertain during 2K upscale
        const outMp4 = path.join(externalOutDir, "for_upscale.mp4");
        await fs.writeFile(outMp4, Buffer.from("FAKE_MP4"));
        const upCard = await apiJson<{ card: VideoCard }>(bridgeUrl, "/api/projects/demo-film/cards", {
            method: "POST",
            body: JSON.stringify({ id: "card_up_uncertain", title: "超分断线测试" }),
        });
        assert.equal(upCard.status, 201);
        const upCandDispatch = await apiJson<{ candidate: VideoCard["candidates"][number] }>(
            bridgeUrl,
            "/api/projects/demo-film/cards/card_up_uncertain/dispatch",
            { method: "POST", body: JSON.stringify({}) },
        );
        fakeEngine.state.jobs.set(upCandDispatch.data.candidate.engineJobId!, {
            job_id: upCandDispatch.data.candidate.engineJobId,
            status: "done",
            results: [{ video_path: outMp4 }],
        });
        await apiJson(
            bridgeUrl,
            `/api/projects/demo-film/cards/card_up_uncertain/candidates/${upCandDispatch.data.candidate.id}/sync`,
            { method: "POST" },
        );
        const upStart = await apiJson<{ candidate: VideoCard["candidates"][number] }>(
            bridgeUrl,
            `/api/projects/demo-film/cards/card_up_uncertain/candidates/${upCandDispatch.data.candidate.id}/upscale`,
            { method: "POST", body: JSON.stringify({ aspect: "16:9" }) },
        );
        const upReq = fakeEngine.state.requests.filter((r) => r.path === "/api/upscale").pop();
        assert.equal((upReq?.body as { backend?: string })?.backend, "remote_http");

        fakeEngine.state.jobs.set(upStart.data.candidate.upscale!.engineJobId!, {
            job_id: upStart.data.candidate.upscale!.engineJobId,
            status: "submission_uncertain",
        });
        const upSync = await apiJson<{ candidate: VideoCard["candidates"][number] }>(
            bridgeUrl,
            `/api/projects/demo-film/cards/card_up_uncertain/candidates/${upCandDispatch.data.candidate.id}/upscale/sync`,
            { method: "POST" },
        );
        assert.equal(upSync.status, 200);
        assert.equal(upSync.data.candidate.upscale?.status, "failed");
        assert.match(upSync.data.candidate.upscale?.error || "", /待确认/);
    });

    test("Hybrid freezes separate Video, Picture and anchor inputs and forwards native sampling", async () => {
        const route = "/api/projects/demo-film";
        const slots = { first_frame: "assets/frame.png", video1: "assets/room_360_ref_22f.mp4", image1: "assets/actor.png" };
        for (const rel of Object.values(slots)) {
            const res = await fetch(bridgeUrl + route + "/assets/upload?dir=assets&filename=" + path.basename(rel),
                { method: "POST", body: Buffer.from(rel) });
            assert.ok(res.ok);
        }
        const params = { no_lora: true, pins: "0", keyframe_until: 0, duration_sec: 15, ref_image_size: "match" };
        const created = await apiJson<{ card: VideoCard }>(bridgeUrl, route + "/cards", {
            method: "POST", body: JSON.stringify({ profileId: "tela_hybrid_int8_768p", promptPrimary: "<Video 1> <Picture 1>",
                slots, params: { ...params, steps: 6, sampler: "lcm" } }),
        });
        const dispatch = await apiJson<{ candidate: VideoCard["candidates"][number] }>(bridgeUrl,
            route + "/cards/" + created.data.card.id + "/dispatch", { method: "POST", body: "{}" });
        assert.deepEqual(dispatch.data.candidate.compileWarnings, ["R15"]);
        const spec = fakeEngine.state.batches.get(dispatch.data.candidate.engineBatchId!)!.spec;
        const refs = spec.refs as Record<string, string>;
        assert.deepEqual(Object.keys(refs).sort(), Object.keys(slots).sort());
        for (const [slot, relative] of Object.entries(slots)) assert.equal(await fs.readFile(refs[slot], "utf8"), relative);
        for (const [key, value] of Object.entries(params)) assert.equal(spec[key], value);
        for (const key of ["input_video", "steps", "sampler"]) assert.ok(!(key in spec));
    });

    test("creates cards with the preferred available video profile", async () => {
        const profiles = fakeEngine.state.profiles;
        const original = [...profiles];
        try {
            for (const id of ["tela_hybrid_int8_768p", "tela_hybrid_w4a8_480p"]) {
                profiles.push({ ...original[0], id, backend: id.startsWith("tela") ? "tela" : "cloud" });
                const refreshed = await apiJson<{ profiles: ProfileSchema[] }>(bridgeUrl, "/api/engine/profiles?refresh=1");
                assert.equal(refreshed.data.profiles.find(p => p.id === id)?.backend, profiles.at(-1)?.backend);
                const result = await apiJson<{ card: VideoCard }>(bridgeUrl, "/api/projects/demo-film/cards", {
                    method: "POST", body: JSON.stringify({}),
                });
                assert.equal(result.status, 201);
                assert.equal(result.data.card.profileId, id);
            }
        } finally {
            profiles.splice(0, profiles.length, ...original);
        }
    });

    test("forwards availability on profile reads and reloads, and defaults to a runnable video workflow", async t => {
        const state = fakeEngine.state;
        const original = state.profiles;
        const reload = state.supportsReloadEndpoint;
        t.after(() => {
            state.profiles = original;
            state.supportsReloadEndpoint = reload;
        });
        const turbo: ProfileSchema = {
            ...original[0], id: "tela_hybrid_w4a8_480p", backend: "tela",
            localSupported: true, localReady: true, localOffloadLevel: "moderate",
            localModelsMissing: [], localReason: "", cloudReady: true, runnable: true,
        };
        const cloud: ProfileSchema = {
            ...original[0], id: "tela_hybrid_int8_768p", backend: "cloud", localReady: false, cloudReady: true, runnable: true,
        };
        const weak: ProfileSchema = {
            ...turbo, localSupported: false, localReady: false, localReason: "本机显存不足",
            localOffloadLevel: "unsupported", cloudReady: false, runnable: false,
        };
        state.profiles = [weak, cloud];
        state.supportsReloadEndpoint = true;
        for (const path of ["/api/engine/profiles", "/api/engine/profiles/reload"]) {
            const reply = await apiJson<{ profiles: ProfileSchema[] }>(bridgeUrl, path, { method: path.endsWith("reload") ? "POST" : "GET" });
            assert.deepEqual(reply.data.profiles.find(p => p.id === weak.id), weak);
        }
        async function create(profiles: ProfileSchema[]) {
            state.profiles = profiles;
            const result = await apiJson<{ card: VideoCard }>(bridgeUrl, "/api/projects/seed-proj/cards", { method: "POST", body: "{}" });
            assert.equal(result.status, 201);
            return result.data.card.profileId;
        }
        assert.equal(await create([cloud, turbo]), turbo.id);
        assert.equal(await create([cloud, { ...turbo, cloudReady: false }]), turbo.id);
        assert.equal(await create([weak, cloud]), cloud.id);
        assert.equal(await create([{ ...turbo, localReady: false, localModelsMissing: true }, cloud]), turbo.id);
        const other = { ...turbo, id: "tela_fl2va_w4a8_480p", cloudReady: false };
        assert.equal(await create([original[1], weak, { ...cloud, runnable: false }, other]), other.id);
    });
});

test("friend health forwards hardware and missing model reports without probing unconfigured cloud services", async t => {
    const studioRoot = await fs.mkdtemp(path.join(os.tmpdir(), "studio-local-gpu-"));
    t.after(() => fs.rm(studioRoot, { recursive: true, force: true }));
    const engine = await startFakeEngine(studioRoot);
    t.after(() => engine.close());
    const compute: NonNullable<FakeEngineState["compute"]> = {
        features: { localGpu: true, cloudConfigured: false },
        localHardware: {
            probed: true, platform: "win32", gpuVendor: "NVIDIA", gpuName: "Test GPU", vramTotalMb: 4096, vramFreeMb: null,
            computeCap: null, ramTotalGb: 32, ramAvailGb: null, tier: "unsupported", localRunnable: false,
            offloadLevel: "unsupported", recommendedVramBudget: "auto", maxResolution: "none", supportedResolutions: [],
            summary: "4 GB", reason: "显存不足",
        },
        localTela: {
            binaryReady: true, binaryPath: "tela", modelsDir: "models", modelsReady: false,
            missingModels: ["missing.safetensors"], presentModels: [],
        },
        targets: [{
            ...fakeTarget, id: "local:tela", label: "本机 Tela", kind: "local", mediaScope: "video", configured: false,
            available: false, reachable: false, supported: false, disabledReason: "显存不足", offloadLevel: "unsupported",
            binaryReady: true, modelsReady: false, missingModels: ["missing.safetensors"],
        }],
    };
    engine.state.compute = compute;
    const bridge = createBridgeServer({
        studioRoot, port: 0, host: "127.0.0.1", engineUrl: engine.url,
        codexEnv: { STUDIO_EDITION: "friend", REMOTE_COMFY_PRIMARY_URL: engine.url },
    });
    const { url } = await bridge.start();
    t.after(() => bridge.stop());
    const { data } = await apiJson<BridgeHealth>(url, "/api/health?probeRemote=1");
    assert.equal(data.engineHealthy, true);
    assert.equal(data.edition, "friend");
    assert.deepEqual(data.features, compute.features);
    assert.deepEqual(data.localHardware, compute.localHardware);
    assert.deepEqual(data.localTela, compute.localTela);
    assert.deepEqual(data.computeTargets, compute.targets);
    assert.deepEqual(engine.state.requests.map(r => r.path), ["/api/health"]);
    engine.state.compute = { features: compute.features, localHardware: { localRunnable: false }, localTela: null };
    const partial = await apiJson<BridgeHealth>(url, "/api/health?probeRemote=1");
    assert.equal(partial.data.engineHealthy, true);
    assert.equal(partial.data.localHardware?.localRunnable, false);
    assert.equal(partial.data.features?.cloudConfigured, false);
    assert.deepEqual(engine.state.requests.map(r => r.path), ["/api/health", "/api/health"]);
});

describe("Codex Built-in Image Provider", () => {
    const TINY_PNG = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
        "base64",
    );

    test("extractCodexImagesFromJsonl extracts POSIX path, Windows path, data URL, and raw base64", () => {
        const jsonl = [
            "not json telemetry line",
            JSON.stringify({
                type: "item.completed",
                item: {
                    id: "ig_1",
                    type: "image_generation",
                    status: "completed",
                    savedPath: "C:\\temp\\codex-out\\shot_win.png",
                },
            }),
            JSON.stringify({
                type: "item.completed",
                item: {
                    id: "ig_2",
                    type: "image_generation",
                    status: "completed",
                    saved_path: "/tmp/codex-out/shot_posix.webp",
                },
            }),
            JSON.stringify({
                type: "item.completed",
                item: {
                    id: "ig_3",
                    type: "image_generation",
                    status: "completed",
                    result: `data:image/png;base64,${TINY_PNG.toString("base64")}`,
                },
            }),
            JSON.stringify({
                type: "item.completed",
                item: {
                    id: "ig_4",
                    type: "image_generation",
                    status: "completed",
                    result: TINY_PNG.toString("base64"),
                },
            }),
        ].join("\n");

        const items = extractCodexImagesFromJsonl(jsonl);
        assert.equal(items.length, 4);
        assert.deepEqual(items[0], { kind: "path", path: "C:\\temp\\codex-out\\shot_win.png" });
        assert.deepEqual(items[1], { kind: "path", path: "/tmp/codex-out/shot_posix.webp" });
        assert.equal(items[2].kind, "bytes");
        assert.equal(items[2].ext, "png");
        assert.deepEqual(items[2].bytes, TINY_PNG);
        assert.equal(items[3].kind, "bytes");
        assert.equal(items[3].ext, "png");
        assert.deepEqual(items[3].bytes, TINY_PNG);
    });

    test("exposes codex_builtin_image first even when H3 engine is offline and dispatches locally without hitting engine", async () => {
        const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "studio-codex-img-"));
        const studioRoot = path.join(tmpRoot, "studio");
        const projDir = path.join(studioRoot, "projects", "codex-proj");
        await fs.mkdir(path.join(projDir, "assets"), { recursive: true });
        await fs.mkdir(path.join(projDir, ".workbench"), { recursive: true });
        await fs.writeFile(
            path.join(studioRoot, "studio.json"),
            JSON.stringify({ studio_root: studioRoot, active_project: "codex-proj" }),
        );
        await fs.writeFile(
            path.join(projDir, ".workbench", "project.json"),
            JSON.stringify({ id: "codex-proj", title: "Codex Test" }),
        );
        await fs.writeFile(path.join(projDir, "assets", "ref1.png"), TINY_PNG);

        const extOutDir = path.join(tmpRoot, "ext");
        const fakeEngine = await startFakeEngine(extOutDir);

        // Build mock Codex script (plus Windows .cmd shim on win32 so cmd.exe wrapper path is verified too)
        const mockJs = path.join(tmpRoot, "mock-codex.mjs");
        const capturedMetaPath = path.join(tmpRoot, "captured-codex-call.json");
        await fs.writeFile(
            mockJs,
            `
import fs from "node:fs";
import path from "node:path";
const stdinText = fs.readFileSync(0, "utf8");
const args = process.argv.slice(2);
const outPng = path.join(${JSON.stringify(tmpRoot)}, "codex-generated.png");
fs.writeFileSync(outPng, Buffer.from(${JSON.stringify(TINY_PNG.toString("base64"))}, "base64"));
fs.writeFileSync(${JSON.stringify(capturedMetaPath)}, JSON.stringify({ args, stdinText }));
console.log(JSON.stringify({ type: "thread.started", thread_id: "t_mock" }));
console.log(JSON.stringify({
    type: "item.completed",
    item: { id: "ig_mock", type: "image_generation", status: "completed", savedPath: outPng }
}));
`,
            "utf8",
        );
        let codexBin = mockJs;
        if (process.platform === "win32") {
            const mockCmd = path.join(tmpRoot, "mock-codex.cmd");
            await fs.writeFile(mockCmd, `@echo off\r\n"${process.execPath}" "${mockJs}" %*\r\n`, "utf8");
            codexBin = mockCmd;
        }

        const codexEnv = {
            ...process.env,
            CODEX_IMAGE_ENABLED: "auto",
            CODEX_BIN: codexBin,
        };

        // 1. Offline engine bridge still serves codex_builtin_image
        const offlineBridge = createBridgeServer({
            studioRoot,
            port: 0,
            host: "127.0.0.1",
            engineUrl: "http://127.0.0.1:1",
            codexEnv,
        });
        const offlineInfo = await offlineBridge.start();
        try {
            const offlineProfiles = await apiJson<{
                ok: boolean;
                engineHealthy: boolean;
                codexImageAvailable: boolean;
                defaultImageProfileId: string | null;
                profiles: ProfileSchema[];
            }>(offlineInfo.url, "/api/engine/profiles");
            assert.equal(offlineProfiles.status, 200);
            assert.equal(offlineProfiles.data.ok, true);
            assert.equal(offlineProfiles.data.engineHealthy, false);
            assert.equal(offlineProfiles.data.codexImageAvailable, true);
            assert.equal(offlineProfiles.data.defaultImageProfileId, CODEX_IMAGE_PROFILE_ID);
            assert.equal(offlineProfiles.data.profiles.length, 1);
            assert.equal(offlineProfiles.data.profiles[0].id, CODEX_IMAGE_PROFILE_ID);
        } finally {
            await offlineBridge.stop();
        }

        // 2. Online engine bridge prepends codex_builtin_image first & dispatches with zero engine requests
        const onlineBridge = createBridgeServer({
            studioRoot,
            port: 0,
            host: "127.0.0.1",
            engineUrl: fakeEngine.url,
            codexEnv,
        });
        const onlineInfo = await onlineBridge.start();
        try {
            const health = await apiJson<BridgeHealth>(onlineInfo.url, "/api/health");
            assert.equal(health.status, 200);
            assert.equal(health.data.codexImageAvailable, true);

            const profilesRes = await apiJson<{
                codexImageAvailable: boolean;
                defaultImageProfileId: string | null;
                profiles: ProfileSchema[];
            }>(onlineInfo.url, "/api/engine/profiles");
            assert.equal(profilesRes.data.codexImageAvailable, true);
            assert.equal(profilesRes.data.defaultImageProfileId, CODEX_IMAGE_PROFILE_ID);
            assert.equal(profilesRes.data.profiles[0].id, CODEX_IMAGE_PROFILE_ID);
            assert.equal(profilesRes.data.profiles.length, 3);

            fakeEngine.state.requests.length = 0;
            const dispatch = await apiJson<{
                ok: boolean;
                jobId: string;
                projectId: string | null;
            }>(onlineInfo.url, "/api/engine/image-dispatch", {
                method: "POST",
                body: JSON.stringify({
                    profileId: CODEX_IMAGE_PROFILE_ID,
                    prompt: "雨夜江南小院水墨插画",
                    params: { aspect: "16:9", quality: "high" },
                    references: [{ relPath: "assets/ref1.png" }],
                }),
            });
            assert.equal(dispatch.status, 202);
            assert.equal(dispatch.data.ok, true);
            assert.equal(dispatch.data.projectId, "codex-proj");

            let finalJob: {
                status: string;
                outputRelPaths?: string[];
                imageUrls?: string[];
                error?: string;
            } | null = null;
            for (let i = 0; i < 60; i += 1) {
                const polled = await apiJson<typeof finalJob>(
                    onlineInfo.url,
                    `/api/engine/image-jobs/${dispatch.data.jobId}?projectId=codex-proj`,
                );
                assert.equal(polled.status, 200);
                finalJob = polled.data;
                if (finalJob?.status === "done" || finalJob?.status === "failed") break;
                await new Promise((r) => setTimeout(r, 50));
            }
            assert.equal(finalJob?.status, "done", finalJob?.error);
            assert.equal(finalJob?.outputRelPaths?.length, 1);
            assert.ok(finalJob?.outputRelPaths?.[0].startsWith("outputs/workbench/images/codex_img_"));

            const fetchedImg = await fetch(onlineInfo.url + finalJob!.imageUrls![0]);
            assert.equal(fetchedImg.status, 200);
            assert.deepEqual(Buffer.from(await fetchedImg.arrayBuffer()), TINY_PNG);

            // Must NOT touch H3 engine / cloud GPU at all!
            assert.equal(fakeEngine.state.requests.length, 0);

            const captured = JSON.parse(await fs.readFile(capturedMetaPath, "utf8")) as {
                args: string[];
                stdinText: string;
            };
            assert.ok(captured.args.includes("image_generation"));
            assert.ok(captured.args.includes("-i"));
            assert.match(captured.stdinText, /雨夜江南小院水墨插画/);
            assert.match(captured.stdinText, /16:9/);
        } finally {
            await onlineBridge.stop();
            await fakeEngine.close();
            await fs.rm(tmpRoot, { recursive: true, force: true });
        }
    });

    test("extractCodexThreadIdFromJsonl extracts valid thread_id and rejects unsafe path traversal", () => {
        assert.equal(
            extractCodexThreadIdFromJsonl([
                JSON.stringify({ type: "thread.started", thread_id: "01a241a5-51e1-7642-88e7-43a5427f0c74" }),
                JSON.stringify({ type: "turn.started" }),
            ].join("\n")),
            "01a241a5-51e1-7642-88e7-43a5427f0c74",
        );
        assert.equal(
            extractCodexThreadIdFromJsonl(
                JSON.stringify({ type: "thread.started", thread_id: "../escape" }),
            ),
            null,
        );
        assert.equal(
            extractCodexThreadIdFromJsonl(
                JSON.stringify({ type: "thread.started", thread_id: ".." }),
            ),
            null,
        );
    });

    test("resolves codex-cli 0.172+ output from CODEX_HOME/generated_images/<thread_id> and excludes input ref paths", async () => {
        const GENERATED_PNG = Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR42mP8z8BQzwAEjDAGMDAAX5oFAf8A/S8AAAAASUVORK5CYII=",
            "base64",
        );
        const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "studio-codex-thread-img-"));
        const studioRoot = path.join(tmpRoot, "studio");
        const projDir = path.join(studioRoot, "projects", "codex-proj");
        const tmpCodexHome = path.join(tmpRoot, "codex-home");
        await fs.mkdir(path.join(projDir, "assets"), { recursive: true });
        await fs.mkdir(path.join(projDir, ".workbench"), { recursive: true });
        await fs.writeFile(
            path.join(studioRoot, "studio.json"),
            JSON.stringify({ studio_root: studioRoot, active_project: "codex-proj" }),
        );
        await fs.writeFile(
            path.join(projDir, ".workbench", "project.json"),
            JSON.stringify({ id: "codex-proj", title: "Codex Thread Test" }),
        );
        const refDiskPath = path.join(projDir, "assets", "ref1.png");
        await fs.writeFile(refDiskPath, TINY_PNG);

        const extOutDir = path.join(tmpRoot, "ext");
        const fakeEngine = await startFakeEngine(extOutDir);

        const mockJs = path.join(tmpRoot, "mock-codex-0172.mjs");
        await fs.writeFile(
            mockJs,
            `
import fs from "node:fs";
import path from "node:path";
const threadId = "01a241a5-mock-thread";
const outDir = path.join(${JSON.stringify(tmpCodexHome)}, "generated_images", threadId);
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, "exec-real-shape.png"), Buffer.from(${JSON.stringify(GENERATED_PNG.toString("base64"))}, "base64"));
console.log(JSON.stringify({ type: "thread.started", thread_id: threadId }));
console.log(JSON.stringify({ type: "turn.started" }));
console.log(JSON.stringify({ type: "item.completed", item: { id: "item_0", type: "agent_message", text: ${JSON.stringify(refDiskPath)} } }));
console.log(JSON.stringify({ type: "item.completed", item: { id: "item_1", type: "agent_message", text: "已生成 1:1 图像。" } }));
console.log(JSON.stringify({ type: "turn.completed" }));
`,
            "utf8",
        );

        const codexEnv = {
            ...process.env,
            CODEX_IMAGE_ENABLED: "auto",
            CODEX_BIN: mockJs,
            CODEX_HOME: tmpCodexHome,
        };
        const bridge = createBridgeServer({
            studioRoot,
            port: 0,
            host: "127.0.0.1",
            engineUrl: fakeEngine.url,
            codexEnv,
        });
        const info = await bridge.start();
        try {
            fakeEngine.state.requests.length = 0;
            const dispatch = await apiJson<{ ok: boolean; jobId: string }>(info.url, "/api/engine/image-dispatch", {
                method: "POST",
                body: JSON.stringify({
                    profileId: CODEX_IMAGE_PROFILE_ID,
                    prompt: "黄昏暖光人像改图",
                    params: { aspect: "1:1", quality: "low" },
                    references: [{ relPath: "assets/ref1.png" }],
                }),
            });
            assert.equal(dispatch.status, 202);

            let finalJob: { status: string; imageUrls?: string[]; error?: string } | null = null;
            for (let i = 0; i < 60; i += 1) {
                const polled = await apiJson<typeof finalJob>(
                    info.url,
                    `/api/engine/image-jobs/${dispatch.data.jobId}?projectId=codex-proj`,
                );
                finalJob = polled.data;
                if (finalJob?.status === "done" || finalJob?.status === "failed") break;
                await new Promise((r) => setTimeout(r, 50));
            }
            assert.equal(finalJob?.status, "done", finalJob?.error);
            assert.equal(finalJob?.imageUrls?.length, 1);

            const fetchedImg = await fetch(info.url + finalJob!.imageUrls![0]);
            assert.equal(fetchedImg.status, 200);
            const received = Buffer.from(await fetchedImg.arrayBuffer());
            assert.deepEqual(received, GENERATED_PNG);
            assert.notDeepEqual(received, TINY_PNG);
            assert.equal(fakeEngine.state.requests.length, 0);
        } finally {
            await bridge.stop();
            await fakeEngine.close();
            await fs.rm(tmpRoot, { recursive: true, force: true });
        }
    });

    test("/api/health reports masked remoteComfy, probes only with ?probeRemote=1, and caches result", async () => {
        const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "studio-health-remote-"));
        const studioRoot = path.join(tmpRoot, "studio");
        await fs.mkdir(path.join(studioRoot, "projects", "p1", ".workbench"), { recursive: true });
        await fs.writeFile(
            path.join(studioRoot, "studio.json"),
            JSON.stringify({ studio_root: studioRoot, active_project: "p1" }),
        );
        await fs.writeFile(
            path.join(studioRoot, "projects", "p1", ".workbench", "project.json"),
            JSON.stringify({ id: "p1", title: "Health Test" }),
        );

        let remoteProbeCount = 0;
        let seenAuthHeader = "";
        const mockComfy = http.createServer((req, res) => {
            if ((req.url || "").startsWith("/history")) {
                remoteProbeCount += 1;
                seenAuthHeader = String(req.headers.authorization || "");
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end("{}");
                return;
            }
            res.writeHead(404);
            res.end();
        });
        await new Promise<void>((resolve) => mockComfy.listen(0, "127.0.0.1", resolve));
        const comfyPort = (mockComfy.address() as { port: number }).port;
        const primaryUrl = `http://127.0.0.1:${comfyPort}`;
        const secretToken = "super-secret-remote-token-xyz";

        const fakeEngine = await startFakeEngine(path.join(tmpRoot, "ext"));
        const bridge = createBridgeServer({
            studioRoot,
            port: 0,
            host: "127.0.0.1",
            engineUrl: fakeEngine.url,
            codexEnv: {
                ...process.env,
                CODEX_IMAGE_ENABLED: "false",
                REMOTE_COMFY_PRIMARY_URL: primaryUrl,
                REMOTE_COMFY_TOKEN: secretToken,
            },
        });
        const info = await bridge.start();
        try {
            // 1. Default health check must NOT probe remote ComfyUI
            const h1 = await apiJson<BridgeHealth>(info.url, "/api/health");
            assert.equal(h1.status, 200);
            assert.equal(remoteProbeCount, 0);
            assert.equal(h1.data.remoteComfy?.primary.configured, true);
            assert.equal(h1.data.remoteComfy?.primary.host, "1***");
            assert.equal(h1.data.remoteComfy?.primary.reachable, null);
            assert.equal(h1.data.remoteComfy?.backup.configured, false);
            assert.equal(JSON.stringify(h1.data).includes(primaryUrl), false);
            assert.equal(JSON.stringify(h1.data).includes(secretToken), false);

            // 2. Explicit ?probeRemote=1 hits remote ComfyUI once with Bearer token
            const h2 = await apiJson<BridgeHealth>(info.url, "/api/health?probeRemote=1");
            assert.equal(h2.status, 200);
            assert.equal(remoteProbeCount, 1);
            assert.equal(seenAuthHeader, `Bearer ${secretToken}`);
            assert.equal(h2.data.remoteComfy?.primary.reachable, true);
            assert.ok(h2.data.remoteComfy?.primary.checkedAt);

            // 3. Subsequent default health check serves cached result without probing remote again
            const h3 = await apiJson<BridgeHealth>(info.url, "/api/health");
            assert.equal(h3.status, 200);
            assert.equal(remoteProbeCount, 1);
            assert.equal(h3.data.remoteComfy?.primary.reachable, true);
        } finally {
            await bridge.stop();
            await fakeEngine.close();
            await new Promise<void>((resolve) => mockComfy.close(() => resolve()));
            await fs.rm(tmpRoot, { recursive: true, force: true });
        }
    });

    test("/api/system/update-status and POST /api/system/update enforce runtime, active-job, and clean-tree guards", async () => {
        const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "studio-sys-update-"));
        const studioRoot = path.join(tmpRoot, "studio");
        const repoRoot = path.join(tmpRoot, "repo");
        await fs.mkdir(path.join(studioRoot, "projects"), { recursive: true });
        await fs.mkdir(path.join(repoRoot, "scripts"), { recursive: true });
        await fs.mkdir(path.join(repoRoot, ".git"), { recursive: true });
        await fs.writeFile(
            path.join(studioRoot, "studio.json"),
            JSON.stringify({ studio_root: studioRoot, active_project: null }),
        );
        await fs.writeFile(path.join(repoRoot, "scripts", "studio.mjs"), "// stub updater");

        const fakeEngine = await startFakeEngine(path.join(tmpRoot, "ext"));
        const headSha = "1111111111111111111111111111111111111111";
        let remoteSha = "2222222222222222222222222222222222222222";
        let dirtyTree = false;
        let spawnCount = 0;

        const updater = createSystemUpdater({
            repoRoot,
            getEngineUrl: async () => fakeEngine.url,
            runGit: async (_cwd, args) => {
                if (args[0] === "rev-parse") {
                    return { ok: true, status: 0, stdout: headSha, stderr: "" };
                }
                if (args[0] === "ls-remote") {
                    return { ok: true, status: 0, stdout: `${remoteSha}\trefs/heads/main`, stderr: "" };
                }
                if (args[0] === "diff") {
                    return dirtyTree
                        ? { ok: false, status: 1, stdout: "", stderr: "" }
                        : { ok: true, status: 0, stdout: "", stderr: "" };
                }
                return { ok: false, status: 1, stdout: "", stderr: "unexpected git command" };
            },
            spawnUpdate: () => {
                spawnCount += 1;
            },
        });

        const devUpdater = createSystemUpdater({
            repoRoot,
            getEngineUrl: async () => fakeEngine.url,
            runGit: async (_cwd, args) => {
                if (args[0] === "ls-remote") assert.deepEqual(args, ["ls-remote", "origin", "refs/heads/dev"]);
                const stdout = args[0] === "symbolic-ref" ? "dev" : args[0] === "ls-remote" ? remoteSha : headSha;
                return { ok: true, status: 0, stdout, stderr: "" };
            },
        });
        const devStatus = await devUpdater.getStatus();
        assert.equal(devStatus.branch, "dev");
        assert.equal(devStatus.remoteCommit, remoteSha);

        const bridge = createBridgeServer({
            studioRoot,
            port: 0,
            host: "127.0.0.1",
            engineUrl: fakeEngine.url,
            repoRoot,
            systemUpdater: updater,
            codexEnv: { ...process.env, CODEX_IMAGE_ENABLED: "false" },
        });
        const info = await bridge.start();
        try {
            // 1. Update status shows hasUpdate=true and canAutoRestart=false before .studio-runtime.json exists
            const s1 = await apiJson<SystemUpdateStatus>(info.url, "/api/system/update-status");
            assert.equal(s1.status, 200);
            assert.equal(s1.data.supported, true);
            assert.equal(s1.data.hasUpdate, true);
            assert.equal(s1.data.canAutoRestart, false);
            assert.equal(s1.data.branch, "main");
            assert.equal(s1.data.currentCommit, headSha);
            assert.equal(s1.data.remoteCommit, remoteSha);

            // 2. Trigger update returns 409 when canAutoRestart is false
            const u1 = await apiJson<{ error: string }>(info.url, "/api/system/update", { method: "POST" });
            assert.equal(u1.status, 409);
            assert.equal(spawnCount, 0);

            // 3. With runtime file present, active running job blocks update with 409
            await fs.writeFile(path.join(repoRoot, ".studio-runtime.json"), JSON.stringify({ ports: [8199, 17373, 17372], processes: [] }));
            fakeEngine.state.jobs.set("j_running", { job_id: "j_running", status: "running" });
            const u2 = await apiJson<{ error: string }>(info.url, "/api/system/update", { method: "POST" });
            assert.equal(u2.status, 409);
            assert.match(u2.data.error, /正在生成/);
            assert.equal(spawnCount, 0);

            // 4. Dirty tracked git tree blocks update with 409 even after engine jobs finish
            fakeEngine.state.jobs.set("j_running", { job_id: "j_running", status: "done" });
            dirtyTree = true;
            const u3 = await apiJson<{ error: string }>(info.url, "/api/system/update", { method: "POST" });
            assert.equal(u3.status, 409);
            assert.match(u3.data.error, /未提交修改/);
            assert.equal(spawnCount, 0);

            // 5. Idle engine + clean tree succeeds with 202, invokes spawnUpdate once, and writes updating status file
            dirtyTree = false;
            const u4 = await apiJson<{ ok: boolean; status: SystemUpdateStatus }>(info.url, "/api/system/update", {
                method: "POST",
            });
            assert.equal(u4.status, 202);
            assert.equal(u4.data.ok, true);
            assert.equal(u4.data.status.state, "updating");
            assert.equal(spawnCount, 1);

            const diskStatus = JSON.parse(
                await fs.readFile(path.join(repoRoot, ".studio-logs", "update-status.json"), "utf8"),
            ) as { state: string; beforeCommit?: string };
            assert.equal(diskStatus.state, "updating");
            assert.equal(diskStatus.beforeCommit, headSha);

            // 6. Status endpoint reflects updating state immediately without failing
            remoteSha = headSha;
            const s2 = await apiJson<SystemUpdateStatus>(info.url, "/api/system/update-status");
            assert.equal(s2.status, 200);
            assert.equal(s2.data.state, "updating");
        } finally {
            await bridge.stop();
            await fakeEngine.close();
            await fs.rm(tmpRoot, { recursive: true, force: true });
        }
    });

    test("/api/health attaches cloudPower and proxies /api/cloud/{status,wake,sleep} including 409 guards", async () => {
        const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "studio-cloud-power-"));
        const studioRoot = path.join(tmpRoot, "studio");
        await fs.mkdir(path.join(studioRoot, "projects"), { recursive: true });
        await fs.writeFile(
            path.join(studioRoot, "studio.json"),
            JSON.stringify({ studio_root: studioRoot, active_project: null }),
        );

        const fakeEngine = await startFakeEngine(path.join(tmpRoot, "ext"));
        fakeEngine.state.cloudPower = {
            configured: true,
            phase: "idle",
            maskedInstance: "pro-7962***",
            idleShutdownMinutes: 20,
            errorHold: false,
        };
        const bridge = createBridgeServer({
            studioRoot,
            port: 0,
            host: "127.0.0.1",
            engineUrl: fakeEngine.url,
            codexEnv: { ...process.env, CODEX_IMAGE_ENABLED: "false" },
        });
        const info = await bridge.start();
        try {
            const h1 = await apiJson<BridgeHealth>(info.url, "/api/health?probeRemote=1");
            assert.equal(h1.status, 200);
            assert.equal(h1.data.cloudPower?.configured, true);
            assert.equal(h1.data.cloudPower?.phase, "idle");
            assert.equal(h1.data.cloudPower?.maskedInstance, "pro-7962***");

            const w1 = await apiJson<{ ok: boolean; cloud: CloudPowerStatus }>(info.url, "/api/cloud/wake", {
                method: "POST",
            });
            assert.equal(w1.status, 202);
            assert.equal(w1.data.cloud.phase, "waking");

            fakeEngine.state.cloudSleepConflict = "当前还有视频或图片正在生成，不能立即关机";
            const s1 = await apiJson<{ ok: boolean; error: string }>(info.url, "/api/cloud/sleep", {
                method: "POST",
            });
            assert.equal(s1.status, 409);
            assert.match(s1.data.error, /正在生成/);

            fakeEngine.state.cloudSleepConflict = null;
            const s2 = await apiJson<{ ok: boolean; cloud: CloudPowerStatus }>(info.url, "/api/cloud/sleep", {
                method: "POST",
            });
            assert.equal(s2.status, 200);
            assert.equal(s2.data.cloud.phase, "idle");
        } finally {
            await bridge.stop();
            await fakeEngine.close();
            await fs.rm(tmpRoot, { recursive: true, force: true });
        }
    });
});

for (const edition of ["friend", "pro"] as const) {
    test(`edition, targets, workflow proxy and cloud slot forwarding (${edition})`, async (t) => {
        const studioRoot = await fs.mkdtemp(path.join(os.tmpdir(), "studio-edition-"));
        t.after(() => fs.rm(studioRoot, { recursive: true, force: true }));
        const engine = await startFakeEngine(studioRoot);
        t.after(() => engine.close());
        const bridge = createBridgeServer({
            studioRoot, port: 0, host: "127.0.0.1", engineUrl: engine.url,
            codexEnv: { STUDIO_EDITION: edition === "friend" ? " FRIEND " : "" },
        });
        const { url } = await bridge.start();
        t.after(() => bridge.stop());

        const health = await apiJson<BridgeHealth>(url, "/api/health");
        assert.equal(health.data.edition, edition);
        assert.deepEqual(health.data.computeTargets, [fakeTarget]);

        for (const action of ["wake", "sleep"]) {
            const path = "/api/cloud/" + action;
            const body = { slot: "backup" };
            const result = await apiJson(url, path, { method: "POST", body: JSON.stringify(body) });
            assert.equal(result.status, action === "wake" ? 202 : 200);
            assert.deepEqual(engine.state.requests.at(-1), { path, method: "POST", body });
        }

        for (const [method, route, write] of [
            ["GET", "targets?probe=1", false], ["GET", "workflows", false], ["GET", "workflows/sample", false],
            ["POST", "workflows", true], ["PUT", "workflows/sample", true], ["DELETE", "workflows/sample", true],
            ["POST", "workflows/preflight-all", false], ["POST", "workflows/sample/preflight", false],
        ] as const) {
            const body = method === "PUT" || method === "POST" ? { id: "sample" } : undefined;
            const before = engine.state.requests.length;
            const result = await apiJson(url, "/api/engine/" + route, { method, body: JSON.stringify(body) });
            if (edition === "friend" && write) {
                assert.equal(result.status, 403);
                assert.equal(engine.state.requests.length, before);
            } else {
                assert.equal(result.status, 200);
                assert.deepEqual(result.data, { path: "/api/" + route, method, ...(body && { body }) });
            }
        }
    });
}

for (const edition of ["pro", "friend"] as const) {
    test(`branch sandbox routes (${edition})`, async (t) => {
        const calls: unknown[][] = [];
        const reply = async (...args: unknown[]) => {
            calls.push(args);
            return { ok: true };
        };
        const listing = { ok: true, currentBranch: "main", availableBranches: ["main"], launcherDir: "", sandboxes: [] };
        const bridge = createBridgeServer({
            studioRoot: os.tmpdir(), port: 0, host: "127.0.0.1", codexEnv: { STUDIO_EDITION: edition },
            branchLauncher: {
                list: async () => { calls.push(["list"]); return listing; },
                create: body => reply("create", body),
                start: (slug, body) => reply("start", slug, body),
                stop: (slug, body) => reply("stop", slug, body),
                shortcut: slug => reply("shortcut", slug),
                remove: (slug, body) => reply("remove", slug, body),
            },
        });
        const { url } = await bridge.start();
        t.after(() => bridge.stop());
        const root = url + "/api/system/branches";
        const denied = await fetch(root, { method: "POST", headers: { Origin: "https://evil.example" } });
        assert.equal(denied.status, 403);
        const create = { branch: "topic", base: "main", edition: "pro", desktop: true, start: true, freshDeps: true };
        for (const [method, suffix, body, expected] of [
            ["GET", "", undefined, ["list"]],
            ["POST", "", create, ["create", create]],
            ["POST", "/topic/start", { open: true }, ["start", "topic", { open: true }]],
            ["POST", "/topic/stop", { force: true }, ["stop", "topic", { force: true }]],
            ["POST", "/topic/shortcut", undefined, ["shortcut", "topic"]],
            ["DELETE", "/topic?force=1&deleteBranch=1", undefined, ["remove", "topic", { force: true, deleteBranch: true }]],
        ] as const) {
            const res = await fetch(root + suffix, { method, body: JSON.stringify(body), headers: { Origin: url } });
            if (edition === "friend") {
                assert.equal(res.status, 403);
            } else {
                assert.equal(res.status, method === "POST" && !suffix ? 201 : 200);
                assert.deepEqual(await res.json(), method === "GET" ? listing : { ok: true });
                assert.deepEqual(calls.shift(), expected);
            }
        }
        assert.deepEqual(calls, []);
    });
}
