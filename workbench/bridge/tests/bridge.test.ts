import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { createBridgeServer } from "../src/server.ts";
import type {
    BridgeHealth,
    CanvasDocument,
    ProfileSchema,
    ProjectAsset,
    ShotBoardItem,
    StudioProjectSummary,
    VideoCard,
} from "../src/types.ts";

type FakeEngineState = {
    requests: Array<{ method: string; path: string; body?: unknown }>;
    profiles: ProfileSchema[];
    batches: Map<string, { batch_id: string; status: string; spec: Record<string, unknown> }>;
    jobs: Map<string, Record<string, unknown>>;
    nextCompileError: { status: number; payload: unknown } | null;
    nextUpscaleError: { status: number; payload: unknown } | null;
    supportsReloadEndpoint: boolean;
    externalOutputDir: string;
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
            send(200, { ok: true, engine: "fake-h3-engine" });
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
            send(201, { ok: true, batch_id: batchId, status: "compiled" });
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

        // Range request + Cache-Control: no-store
        const rangeRes = await fetch(
            `${bridgeUrl}/api/projects/demo-film/file?relPath=${encodeURIComponent("assets/characters/hero.png")}`,
            { headers: { Range: "bytes=4-9" } },
        );
        assert.equal(rangeRes.status, 206);
        assert.equal(rangeRes.headers.get("cache-control"), "no-store");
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
        const prof1 = await apiJson<{ ok: boolean; profiles: ProfileSchema[] }>(
            bridgeUrl,
            "/api/engine/profiles?refresh=1",
        );
        assert.equal(prof1.status, 200);
        assert.equal(prof1.data.ok, true);
        assert.equal(prof1.data.profiles.length, 2);
        assert.equal(prof1.data.profiles[0].slots.length, 2);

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
                body: JSON.stringify({ aspect: "16:9" }),
            },
        );
        assert.equal(upRes.status, 200);
        assert.equal(upRes.data.candidate.upscale?.status, "running");

        const upscaleReq = fakeEngine.state.requests.find((r) => r.path === "/api/upscale");
        assert.ok(upscaleReq);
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
});
