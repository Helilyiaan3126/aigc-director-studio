import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { createBridgeServer } from "../src/server.ts";
import type { CanvasDocument, ProfileSchema, ShotBoardItem, VideoCard } from "../src/types.ts";

let tmpRoot = "";
let studioRoot = "";
let fakeEngineServer: http.Server;
let bridgeInstance: ReturnType<typeof createBridgeServer>;
let bridgeUrl = "";

before(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "aigc-wb-e2e-"));
    studioRoot = path.join(tmpRoot, "studio");
    await fs.mkdir(path.join(studioRoot, "projects"), { recursive: true });

    let seq = 0;
    const batches = new Map<string, { status: string; spec: Record<string, unknown> }>();
    const jobs = new Map<string, Record<string, unknown>>();
    const profiles: ProfileSchema[] = [
        {
            id: "local_cobijada_768p",
            label: "Local Cobijada 768p",
            backend: "local",
            mode: "ref2va",
            kind: "video",
            steps: 8,
            sampler: "res_multistep",
            fps: 24,
            uses_speed_slider: true,
            max_refs: 4,
            default_duration_sec: 8,
            presets: { "9:16": "768x1344", "16:9": "1344x768" },
            summary: "E2E fake profile",
            slots: [
                { key: "image1", label: "主参考图", mediaType: "image", required: true, maxCount: 1 },
                { key: "image2", label: "辅助参考图", mediaType: "image", required: false, maxCount: 1 },
            ],
            params: [
                { key: "aspect", label: "画幅", type: "select", options: ["9:16", "16:9"], default: "9:16" },
                { key: "duration_sec", label: "时长", type: "number", min: 2, max: 15, step: 0.5, default: 8 },
            ],
            hints: { forbiddenPhrases: ["慢动作", "slow motion"], frameGrid: "17k+5", fps: 24, promptLanguage: "zh" },
        },
        {
            id: "relayvsr_2k",
            label: "2K 超分",
            backend: "local",
            mode: "upscale",
            kind: "upscale",
            steps: 1,
            sampler: "euler",
            fps: 24,
            uses_speed_slider: false,
            presets: { "9:16": "1440x2560", "16:9": "2560x1440" },
            summary: "E2E fake upscale",
            slots: [{ key: "input_video", label: "输入视频", mediaType: "video", required: true, maxCount: 1 }],
            params: [],
            hints: { forbiddenPhrases: [], frameGrid: null, fps: 24 },
        },
    ];

    fakeEngineServer = http.createServer(async (req, res) => {
        const url = new URL(req.url || "/", "http://127.0.0.1");
        const pathname = url.pathname.replace(/\/+$/, "") || "/";
        const method = (req.method || "GET").toUpperCase();
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
        const body = chunks.length ? (JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>) : {};
        const send = (status: number, data: unknown) => {
            const raw = Buffer.from(JSON.stringify(data), "utf8");
            res.writeHead(status, { "Content-Type": "application/json", "Content-Length": String(raw.length) });
            res.end(raw);
        };

        if (method === "GET" && pathname === "/api/health") return send(200, { ok: true });
        if (method === "GET" && pathname === "/api/profiles") return send(200, { profiles });
        if (method === "POST" && pathname === "/api/profiles/reload") return send(200, { ok: true, profiles });
        if (method === "POST" && pathname === "/api/compile") {
            seq += 1;
            const batchId = `b_e2e_${seq}`;
            batches.set(batchId, { status: "compiled", spec: body });
            return send(201, { ok: true, batch_id: batchId, status: "compiled" });
        }
        const batchMatch = /^\/api\/batches\/([^/]+)\/(approve|run)$/.exec(pathname);
        if (method === "POST" && batchMatch) {
            const [, batchId, action] = batchMatch;
            const b = batches.get(batchId);
            if (!b) return send(404, { error: "not found" });
            if (action === "approve") {
                b.status = "approved";
                return send(200, { ok: true, status: "approved" });
            }
            if (b.status !== "approved") return send(409, { ok: false, error: "not approved" });
            seq += 1;
            const jobId = `j_e2e_${seq}`;
            const outDir = String(b.spec.output_dir || tmpRoot);
            const shotId = String(b.spec.shot_id || "shot");
            await fs.mkdir(outDir, { recursive: true });
            const videoPath = path.join(outDir, `${shotId}.mp4`);
            await fs.writeFile(videoPath, Buffer.from(`MP4_VIDEO_${shotId}_SEED_${b.spec.seed ?? 0}`));
            jobs.set(jobId, {
                job_id: jobId,
                status: "done",
                results: [{ shot_id: shotId, video_path: videoPath }],
            });
            return send(202, { ok: true, job_id: jobId, status: "queued" });
        }
        if (method === "POST" && pathname === "/api/upscale") {
            assert.equal(body.auto_approve, true);
            seq += 1;
            const jobId = `j_e2e_up_${seq}`;
            const outDir = String(body.output_dir || tmpRoot);
            const shotId = String(body.shot_id || "up_2k");
            await fs.mkdir(outDir, { recursive: true });
            const videoPath = path.join(outDir, `${shotId}.mp4`);
            await fs.writeFile(videoPath, Buffer.from(`UPSCALE_2K_${shotId}`));
            jobs.set(jobId, {
                job_id: jobId,
                status: "done",
                results: [{ shot_id: shotId, video_path: videoPath }],
            });
            return send(202, { ok: true, batch_id: `b_up_${seq}`, job_id: jobId, status: "queued" });
        }
        const jobMatch = /^\/api\/jobs\/([^/]+)$/.exec(pathname);
        if (method === "GET" && jobMatch) {
            const j = jobs.get(jobMatch[1]);
            return j ? send(200, j) : send(404, { error: "job not found" });
        }
        send(404, { error: "not found" });
    });

    await new Promise<void>((resolve) => fakeEngineServer.listen(0, "127.0.0.1", resolve));
    const engAddr = fakeEngineServer.address();
    const engPort = typeof engAddr === "object" && engAddr ? engAddr.port : 0;

    bridgeInstance = createBridgeServer({
        studioRoot,
        engineUrl: `http://127.0.0.1:${engPort}`,
        host: "127.0.0.1",
        port: 0,
        codexEnv: { ...process.env, CODEX_IMAGE_ENABLED: "false" },
    });
    const addr = await bridgeInstance.start();
    bridgeUrl = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
    await bridgeInstance.stop();
    await new Promise<void>((resolve) => fakeEngineServer.close(() => resolve()));
    await fs.rm(tmpRoot, { recursive: true, force: true });
});

async function api<T>(pathSuffix: string, init?: RequestInit): Promise<T> {
    const res = await fetch(`${bridgeUrl}${pathSuffix}`, init);
    const data = (await res.json()) as T & { error?: string };
    assert.ok(res.ok, `API ${pathSuffix} failed (${res.status}): ${JSON.stringify(data)}`);
    return data;
}

test("full vertical workbench journey from project creation to 2K upscale", async () => {
    // 1. Create & activate project
    const created = await api<{ project: { id: string } }>("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId: "demo-short", title: "测试短片", aspect: "9:16" }),
    });
    assert.equal(created.project.id, "demo-short");
    await api("/api/projects/active", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId: "demo-short" }),
    });

    // 2. Upload project asset directly to disk
    const originalBytes = Buffer.from("ORIGINAL_PNG_V1");
    await api("/api/projects/demo-short/assets/upload?dir=assets/characters&filename=hero.png", {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
        body: originalBytes,
    });

    // 3. Create canvas placing project asset & create dual-column VideoCard
    const { profiles } = await api<{ profiles: ProfileSchema[] }>("/api/engine/profiles?refresh=1");
    assert.equal(profiles.length, 2);

    const { card } = await api<{ card: VideoCard }>("/api/projects/demo-short/cards", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            shotId: "S01",
            title: "开场镜头",
            profileId: "local_cobijada_768p",
            promptPrimary: "女孩推开红庄木门，暖光微尘飘浮",
            promptZhNote: "导演备注：第一版测试门轴质感",
            slots: { image1: "assets/characters/hero.png" },
            params: { aspect: "9:16", duration_sec: 8 },
        }),
    });

    const { canvas } = await api<{ canvas: CanvasDocument }>("/api/projects/demo-short/canvases", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            title: "主分镜板",
            canvas: {
                nodes: [
                    {
                        id: "node-asset-1",
                        type: "image",
                        title: "hero.png",
                        position: { x: 0, y: 0 },
                        width: 240,
                        height: 320,
                        metadata: { studioAssetRelPath: "assets/characters/hero.png", studioProjectId: "demo-short" },
                    },
                    {
                        id: "node-video-1",
                        type: "video",
                        title: "S01 开场镜头",
                        position: { x: 400, y: 0 },
                        width: 320,
                        height: 400,
                        metadata: { studioCardId: card.id, studioProjectId: "demo-short" },
                    },
                ],
            },
        }),
    });
    assert.equal(canvas.nodes.length, 2);

    // 4. Submit Run 1 & Seed Reroll Run 2
    const run1 = await api<{ card: VideoCard; candidate: { id: string } }>(
        `/api/projects/demo-short/cards/${card.id}/dispatch`,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ seed: 1001 }) },
    );
    const synced1 = await api<{ card: VideoCard; candidate: { id: string; outputRelPath: string } }>(
        `/api/projects/demo-short/cards/${card.id}/candidates/${run1.candidate.id}/sync`,
        { method: "POST" },
    );
    assert.ok(synced1.candidate.outputRelPath);

    const run2 = await api<{ card: VideoCard; candidate: { id: string } }>(
        `/api/projects/demo-short/cards/${card.id}/dispatch`,
        {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ rerollFromCandidateId: run1.candidate.id, seed: 2002 }),
        },
    );
    const synced2 = await api<{ card: VideoCard; candidate: { id: string; outputRelPath: string } }>(
        `/api/projects/demo-short/cards/${card.id}/candidates/${run2.candidate.id}/sync`,
        { method: "POST" },
    );
    assert.notEqual(synced1.candidate.outputRelPath, synced2.candidate.outputRelPath);

    // 5. Overwrite live asset in place and verify Frozen Blob still serves original bytes!
    await api("/api/projects/demo-short/assets/file?relPath=assets/characters/hero.png", {
        method: "PUT",
        headers: { "Content-Type": "application/octet-stream" },
        body: Buffer.from("REPLACED_PNG_V2"),
    });
    const liveRes = await fetch(`${bridgeUrl}/api/projects/demo-short/file?relPath=assets/characters/hero.png`);
    assert.equal(await liveRes.text(), "REPLACED_PNG_V2");

    const frozenFile = synced1.card.candidates[0].frozenRun.references[0].frozenBlobFile;
    const frozenRes = await fetch(`${bridgeUrl}/api/projects/demo-short/frozen-blobs/${frozenFile}`);
    assert.equal(await frozenRes.text(), "ORIGINAL_PNG_V1");

    // 6. Adopt Run 2, reject Run 1 (keep file on disk!), verify Shot Board & 2K upscale
    await api(`/api/projects/demo-short/cards/${card.id}/candidates/${run2.candidate.id}/adopt`, { method: "POST" });
    await api(`/api/projects/demo-short/cards/${card.id}/candidates/${run1.candidate.id}/reject`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rejected: true }),
    });

    // Rejected candidate mp4 still exists on disk
    const mp4Run1Res = await fetch(`${bridgeUrl}/api/projects/demo-short/file?relPath=${encodeURIComponent(synced1.candidate.outputRelPath)}`);
    assert.equal(mp4Run1Res.status, 200);

    const { shots } = await api<{ shots: ShotBoardItem[] }>("/api/projects/demo-short/shots");
    assert.equal(shots.length, 1);
    assert.equal(shots[0].status, "adopted");
    assert.equal(shots[0].totalCandidates, 2);
    assert.equal(shots[0].activeCandidates, 1);
    assert.equal(shots[0].canvasId, canvas.id);
    assert.equal(shots[0].canvasNodeId, "node-video-1");

    // 7. One-click 2K upscale
    await api(`/api/projects/demo-short/cards/${card.id}/candidates/${run2.candidate.id}/upscale`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ aspect: "9:16" }),
    });
    const upSynced = await api<{ candidate: { upscale?: { status: string; outputRelPath?: string } } }>(
        `/api/projects/demo-short/cards/${card.id}/candidates/${run2.candidate.id}/upscale/sync`,
        { method: "POST" },
    );
    assert.equal(upSynced.candidate.upscale?.status, "completed");
    assert.ok(upSynced.candidate.upscale?.outputRelPath);
});
