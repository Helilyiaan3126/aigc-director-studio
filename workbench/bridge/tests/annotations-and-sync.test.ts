import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { resolveStudioRoot } from "../src/config.ts";
import { createBridgeServer } from "../src/server.ts";
import type { CanvasDocument, ProjectAsset, WorkbenchAnnotation, WorkbenchAnnotationDetail, WorkbenchContextDigest } from "../src/types.ts";

const ONE_PIXEL_PNG_B64 =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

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

describe("Studio Bridge Annotations, Realtime SSE & Sync", () => {
    let tmpRoot: string;
    let studioRoot: string;
    let bridge: ReturnType<typeof createBridgeServer>;
    let bridgeUrl: string;

    before(async () => {
        tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "aigc-sync-test-"));
        studioRoot = path.join(tmpRoot, "studio");
        await fs.mkdir(path.join(studioRoot, "projects", "clean-proj", "style_refs"), { recursive: true });
        await fs.mkdir(path.join(studioRoot, "projects", "clean-proj", "characters", "sheets"), { recursive: true });
        await fs.mkdir(path.join(studioRoot, "projects", "clean-proj", "script"), { recursive: true });
        await fs.mkdir(path.join(studioRoot, "projects", "clean-proj", ".workbench", "canvases"), { recursive: true });
        await fs.mkdir(path.join(studioRoot, "projects", "clean-proj", ".workbench", "cards"), { recursive: true });

        await fs.writeFile(
            path.join(studioRoot, "studio.json"),
            JSON.stringify({ studio_root: studioRoot, active_project: "clean-proj" }, null, 2),
            "utf8",
        );
        await fs.writeFile(
            path.join(studioRoot, "projects", "clean-proj", "PROJECT.md"),
            "# 净室项目\n\n画幅：9:16\n",
            "utf8",
        );
        await fs.writeFile(
            path.join(studioRoot, "projects", "clean-proj", "style_refs", "README.txt"),
            "仅作为画风参考，严禁复用场景。\n",
            "utf8",
        );
        await fs.writeFile(
            path.join(studioRoot, "projects", "clean-proj", "style_refs", "style01.png"),
            Buffer.from(ONE_PIXEL_PNG_B64, "base64"),
        );
        await fs.writeFile(
            path.join(studioRoot, "projects", "clean-proj", "characters", "sheets", "char01.png"),
            Buffer.from(ONE_PIXEL_PNG_B64, "base64"),
        );
        await fs.writeFile(
            path.join(studioRoot, "projects", "clean-proj", "script", "ep01.pdf"),
            Buffer.from("%PDF-1.4\n"),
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
        await fs.rm(tmpRoot, { recursive: true, force: true });
    });

    test("resolveStudioRoot priority (explicit > env > config > fallback)", async () => {
        const fakeHome = path.join(tmpRoot, "fake-home");
        await fs.mkdir(path.join(fakeHome, ".aigc-workbench"), { recursive: true });
        await fs.writeFile(
            path.join(fakeHome, ".aigc-workbench", "config.json"),
            JSON.stringify({ studioRoot: path.join(tmpRoot, "cfg-studio") }),
            "utf8",
        );

        assert.equal(
            resolveStudioRoot(path.join(tmpRoot, "explicit"), {
                envStudioRoot: path.join(tmpRoot, "env"),
                homeDir: fakeHome,
                platform: "linux",
            }),
            path.resolve(path.join(tmpRoot, "explicit")),
        );
        assert.equal(
            resolveStudioRoot(undefined, {
                envStudioRoot: path.join(tmpRoot, "env"),
                homeDir: fakeHome,
                platform: "linux",
            }),
            path.resolve(path.join(tmpRoot, "env")),
        );
        assert.equal(
            resolveStudioRoot(undefined, {
                envStudioRoot: "",
                homeDir: fakeHome,
                platform: "linux",
            }),
            path.resolve(path.join(tmpRoot, "cfg-studio")),
        );
        assert.equal(
            resolveStudioRoot(undefined, {
                envStudioRoot: "",
                homeDir: path.join(tmpRoot, "empty-home"),
                platform: "linux",
            }),
            path.resolve(path.join(tmpRoot, "empty-home", "AIGC-Studio")),
        );
    });

    test("cleanroom roots (style_refs, characters, script), PDF MIME, and last-location", async () => {
        const projectsRes = await apiJson<{ projects: Array<{ id: string; assetCount: number }> }>(
            bridgeUrl,
            "/api/projects",
        );
        assert.equal(projectsRes.status, 200);
        const cleanProj = projectsRes.data.projects.find((p) => p.id === "clean-proj");
        assert.ok(cleanProj);
        assert.equal(cleanProj.assetCount, 4);

        const assetsRes = await apiJson<{ assets: ProjectAsset[] }>(
            bridgeUrl,
            "/api/projects/clean-proj/assets",
        );
        assert.equal(assetsRes.status, 200);
        const readme = assetsRes.data.assets.find((a) => a.relPath === "style_refs/README.txt");
        const pdf = assetsRes.data.assets.find((a) => a.relPath === "script/ep01.pdf");
        assert.ok(readme?.textPreview?.includes("严禁复用场景"));
        assert.equal(pdf?.rootDir, "script");

        const pdfStream = await fetch(
            `${bridgeUrl}/api/projects/clean-proj/file?relPath=${encodeURIComponent("script/ep01.pdf")}`,
        );
        assert.equal(pdfStream.status, 200);
        assert.equal(pdfStream.headers.get("content-type"), "application/pdf");
        await pdfStream.arrayBuffer();

        const putLoc = await apiJson<{ projectId: string | null; canvasId: string | null }>(
            bridgeUrl,
            "/api/workbench/last-location",
            {
                method: "PUT",
                body: JSON.stringify({ projectId: "clean-proj", canvasId: "c1" }),
            },
        );
        assert.equal(putLoc.status, 200);
        assert.equal(putLoc.data.canvasId, "c1");
        const getLoc = await apiJson<{ projectId: string | null; canvasId: string | null }>(
            bridgeUrl,
            "/api/workbench/last-location",
        );
        assert.equal(getLoc.data.projectId, "clean-proj");
        assert.equal(getLoc.data.canvasId, "c1");
    });

    test("concurrent saves with the same canvas revision only acknowledge one edit", async () => {
        const { data: { canvas } } = await apiJson<{ canvas: CanvasDocument }>(
            bridgeUrl, "/api/projects/clean-proj/canvases", { method: "POST" },
        );
        const url = `/api/projects/clean-proj/canvases/${canvas.id}`;
        const edits = await Promise.all(["draft A", "draft B", "draft C"].map((title) =>
            apiJson<{ canvas: CanvasDocument }>(bridgeUrl, url, {
                method: "PUT", body: JSON.stringify({ ...canvas, title, expectedRevision: canvas.revision }),
            }),
        ));
        assert.deepEqual(edits.map((edit) => edit.status).sort(), [200, 409, 409]);
        const winner = edits.find((edit) => edit.status === 200)!.data.canvas;
        const { data: stored } = await apiJson<{ canvas: CanvasDocument }>(bridgeUrl, url);
        assert.equal(stored.canvas.title, winner.title);
        assert.equal(stored.canvas.revision, canvas.revision + 1);

        const retry = await apiJson<{ canvas: CanvasDocument }>(bridgeUrl, url, {
            method: "PUT", body: JSON.stringify({ ...winner, title: "retry", expectedRevision: winner.revision }),
        });
        assert.equal(retry.status, 200);
        assert.equal(retry.data.canvas.revision, winner.revision + 1);
    });

    test("flushing a viewport and a node edit together preserves both on disk", async () => {
        const { data: { canvas } } = await apiJson<{ canvas: CanvasDocument }>(
            bridgeUrl, "/api/projects/clean-proj/canvases", { method: "POST" },
        );
        const url = `/api/projects/clean-proj/canvases/${canvas.id}`;
        const viewport = { x: 60, y: 90, k: 1.25 };
        const nodes = [{ id: "shot-1", type: "text", title: "分镜初稿" }];
        const [edit, pan] = await Promise.all([
            apiJson(bridgeUrl, url, {
                method: "PUT", body: JSON.stringify({ nodes, expectedRevision: canvas.revision }),
            }),
            apiJson(bridgeUrl, url + "/viewport", { method: "PATCH", body: JSON.stringify(viewport) }),
        ]);
        assert.equal(edit.status, 200);
        assert.equal(pan.status, 200);
        const { data: stored } = await apiJson<{ canvas: CanvasDocument }>(bridgeUrl, url);
        assert.deepEqual(stored.canvas.nodes, nodes);
        assert.deepEqual(stored.canvas.viewport, viewport);
        assert.equal(stored.canvas.revision, canvas.revision + 1);
    });

    test("overlapping agent batches keep their nodes and undo history in commit order", async () => {
        const { data: { canvas } } = await apiJson<{ canvas: CanvasDocument }>(
            bridgeUrl, "/api/projects/clean-proj/canvases", { method: "POST" },
        );
        const url = `/api/projects/clean-proj/canvases/${canvas.id}`;
        const results = await Promise.all(["first-shot", "second-shot"].map((id) =>
            apiJson<{ canvas: CanvasDocument; batchId: string }>(bridgeUrl, url + "/ops", {
                method: "POST", body: JSON.stringify({ ops: [{ type: "add_node", id }] }),
            }),
        ));
        assert.deepEqual(results.map((result) => result.status), [200, 200]);
        const [first, second] = results.map((result) => result.data).sort((a, b) =>
            a.canvas.revision - b.canvas.revision,
        );
        assert.equal(second.canvas.nodes.length, 2);
        for (const [batch, expectedNodes] of [[second, first.canvas.nodes], [first, []]] as const) {
            const undo = await apiJson<{ canvas: CanvasDocument; undoneBatchId: string }>(bridgeUrl, url + "/undo", {
                method: "POST",
            });
            assert.equal(undo.status, 200);
            assert.equal(undo.data.undoneBatchId, batch.batchId);
            assert.deepEqual(undo.data.canvas.nodes, expectedNodes);
        }
    });

    test("canvas revision optimistic lock, viewport patch, ops + undo, and SSE live push", async () => {
        const created = await apiJson<{ canvas: CanvasDocument }>(
            bridgeUrl,
            "/api/projects/clean-proj/canvases",
            { method: "POST", body: JSON.stringify({ title: "Sync Canvas" }) },
        );
        assert.equal(created.status, 201);
        const cid = created.data.canvas.id;
        assert.equal(created.data.canvas.revision, 1);

        // Save with matching revision -> bumps to 2
        const saved = await apiJson<{ canvas: CanvasDocument }>(
            bridgeUrl,
            `/api/projects/clean-proj/canvases/${cid}`,
            {
                method: "PUT",
                body: JSON.stringify({ ...created.data.canvas, title: "Sync Canvas v2", expectedRevision: 1 }),
            },
        );
        assert.equal(saved.status, 200);
        assert.equal(saved.data.canvas.revision, 2);

        // Stale revision -> 409
        const stale = await apiJson<{ error: string }>(
            bridgeUrl,
            `/api/projects/clean-proj/canvases/${cid}`,
            {
                method: "PUT",
                body: JSON.stringify({ ...created.data.canvas, expectedRevision: 1 }),
            },
        );
        assert.equal(stale.status, 409);

        // PATCH viewport does NOT bump revision
        const vp = await apiJson<{ ok: true; revision: number; viewport: { x: number; y: number; k: number } }>(
            bridgeUrl,
            `/api/projects/clean-proj/canvases/${cid}/viewport`,
            {
                method: "PATCH",
                body: JSON.stringify({ x: 150, y: -40, k: 0.85 }),
            },
        );
        assert.equal(vp.status, 200);
        assert.equal(vp.data.revision, 2);
        assert.deepEqual(vp.data.viewport, { x: 150, y: -40, k: 0.85 });

        // Connect SSE client and receive canvas.updated from POST /ops
        const sseController = new AbortController();
        const sseRes = await fetch(`${bridgeUrl}/api/projects/clean-proj/events`, {
            signal: sseController.signal,
        });
        assert.equal(sseRes.status, 200);
        const reader = sseRes.body!.getReader();
        const decoder = new TextDecoder();

        const opsRes = await apiJson<{
            canvas: CanvasDocument;
            batchId: string;
            touchedNodeIds: string[];
        }>(bridgeUrl, `/api/projects/clean-proj/canvases/${cid}/ops`, {
            method: "POST",
            body: JSON.stringify({
                expectedRevision: 2,
                source: "agent",
                summary: "新增两节点并连线",
                ops: [
                    { type: "add_node", id: "n1", nodeType: "image", title: "人物参考", metadata: { studioAssetRelPath: "assets/c.png" } },
                    { type: "add_node", id: "n2", nodeType: "video", title: "分镜卡" },
                    { type: "connect_nodes", fromNodeId: "n1", toNodeId: "n2" },
                    { type: "update_node", id: "n1", title: "人物参考-改" },
                    { type: "arrange_stage_layout" },
                ],
            }),
        });
        assert.equal(opsRes.status, 200);
        assert.equal(opsRes.data.canvas.revision, 3);
        assert.equal(opsRes.data.canvas.nodes.length, 2);
        assert.equal(opsRes.data.canvas.connections.length, 1);

        let sseBuffer = "";
        while (!sseBuffer.includes("event: canvas.updated")) {
            const chunk = await reader.read();
            if (chunk.done) break;
            sseBuffer += decoder.decode(chunk.value, { stream: true });
        }
        assert.ok(sseBuffer.includes("event: canvas.updated"));
        await reader.cancel().catch(() => undefined);
        sseController.abort();

        // Undo batch restores 0 nodes and bumps revision to 4
        const undone = await apiJson<{ canvas: CanvasDocument; undoneBatchId: string }>(
            bridgeUrl,
            `/api/projects/clean-proj/canvases/${cid}/undo`,
            { method: "POST", body: JSON.stringify({ batchId: opsRes.data.batchId }) },
        );
        assert.equal(undone.status, 200);
        assert.equal(undone.data.undoneBatchId, opsRes.data.batchId);
        assert.equal(undone.data.canvas.nodes.length, 0);
        assert.equal(undone.data.canvas.connections.length, 0);
    });

    test("annotations CRUD, PNG crops, context-digest focus isolation, and long-poll wait", async () => {
        const canvasRes = await apiJson<{ canvas: CanvasDocument }>(
            bridgeUrl,
            "/api/projects/clean-proj/canvases",
            { method: "POST", body: JSON.stringify({ title: "Digest Canvas" }) },
        );
        const cid = canvasRes.data.canvas.id;

        await apiJson(bridgeUrl, `/api/projects/clean-proj/canvases/${cid}/ops`, {
            method: "POST",
            body: JSON.stringify({
                ops: [
                    { type: "add_node", id: "focus-node", nodeType: "image", title: "焦点人物" },
                    { type: "add_node", id: "neighbor-node", nodeType: "text", title: "1跳相邻文本" },
                    { type: "add_node", id: "distant-node", nodeType: "text", title: "无关远端节点" },
                    { type: "connect_nodes", fromNodeId: "focus-node", toNodeId: "neighbor-node" },
                ],
            }),
        });

        const created = await apiJson<{ annotation: WorkbenchAnnotation }>(
            bridgeUrl,
            "/api/projects/clean-proj/annotations",
            {
                method: "POST",
                body: JSON.stringify({
                    canvasId: cid,
                    anchor: {
                        kind: "image_region",
                        canvasId: cid,
                        nodeId: "focus-node",
                        rect: { rx: 0.1, ry: 0.2, rw: 0.3, rh: 0.4 },
                    },
                    content: "手部结构不对",
                    mode: "staged",
                    overviewPngBase64: ONE_PIXEL_PNG_B64,
                    cropPngBase64: ONE_PIXEL_PNG_B64,
                    naturalWidth: 100,
                    naturalHeight: 100,
                    pixelBox: { x: 10, y: 20, w: 30, h: 40 },
                }),
            },
        );
        assert.equal(created.status, 201);
        const annId = created.data.annotation.id;
        assert.ok(created.data.annotation.crops?.overviewRelPath);
        assert.ok(created.data.annotation.crops?.cropRelPath);

        const detail = await apiJson<WorkbenchAnnotationDetail>(
            bridgeUrl,
            `/api/projects/clean-proj/annotations/${annId}`,
        );
        assert.equal(detail.status, 200);
        assert.ok(detail.data.cropAbsPath);
        assert.equal((detail.data.targetNode as { id?: string } | null)?.id, "focus-node");

        const cropName = path.posix.basename(created.data.annotation.crops!.cropRelPath!);
        const cropHttp = await fetch(`${bridgeUrl}/api/projects/clean-proj/annotations-crops/${cropName}`);
        assert.equal(cropHttp.status, 200);
        assert.equal(cropHttp.headers.get("content-type"), "image/png");
        await cropHttp.arrayBuffer();

        // Context digest includes focused + 1-hop neighbor, excludes distant-node
        const digest = await apiJson<WorkbenchContextDigest>(
            bridgeUrl,
            `/api/projects/clean-proj/context-digest?canvasId=${cid}`,
        );
        assert.equal(digest.status, 200);
        const nodeIds = digest.data.focusedNodes.map((n) => String((n as { id?: string }).id));
        assert.ok(nodeIds.includes("focus-node"));
        assert.ok(nodeIds.includes("neighbor-node"));
        assert.ok(!nodeIds.includes("distant-node"));

        // Long-poll wait times out cleanly when no pending direct annotation exists
        const timeoutWait = await apiJson<{ status: string; annotation: unknown }>(
            bridgeUrl,
            `/api/projects/clean-proj/annotations/wait?canvasId=${cid}&timeoutSec=1`,
        );
        assert.equal(timeoutWait.status, 200);
        assert.equal(timeoutWait.data.status, "timeout");
        assert.equal(timeoutWait.data.annotation, null);

        // Wakes immediately when direct annotation arrives
        const waitPromise = apiJson<{ status: string; annotation: WorkbenchAnnotation | null }>(
            bridgeUrl,
            `/api/projects/clean-proj/annotations/wait?canvasId=${cid}&timeoutSec=5`,
        );
        await new Promise((r) => setTimeout(r, 80));
        const directRes = await apiJson<{ annotation: WorkbenchAnnotation }>(
            bridgeUrl,
            "/api/projects/clean-proj/annotations",
            {
                method: "POST",
                body: JSON.stringify({
                    canvasId: cid,
                    anchor: { kind: "canvas_point", canvasId: cid, x: 50, y: 60 },
                    content: "直接处理这个点位",
                    mode: "direct",
                }),
            },
        );
        const matched = await waitPromise;
        assert.equal(matched.data.status, "matched");
        assert.equal(matched.data.annotation?.id, directRes.data.annotation.id);

        // Delete staged annotation removes crop files from disk
        const overviewAbs = detail.data.overviewAbsPath!;
        const cropAbs = detail.data.cropAbsPath!;
        const del = await apiJson<{ ok: true }>(
            bridgeUrl,
            `/api/projects/clean-proj/annotations/${annId}`,
            { method: "DELETE" },
        );
        assert.equal(del.status, 200);
        await assert.rejects(() => fs.access(overviewAbs));
        await assert.rejects(() => fs.access(cropAbs));
    });
    test("text selection preserves offsets and surrounding context through the detail route", async () => {
        const url = "/api/projects/clean-proj/annotations";
        const anchor = { kind: "text_selection", nodeId: "text-1", field: "content", selectedText: " 字 ",
            startOffset: 2, endOffset: 5, contextBefore: "之前", contextAfter: "之后" };
        const create = (patch: Record<string, unknown>) => apiJson<{ annotation: WorkbenchAnnotation }>(
            bridgeUrl, url, { method: "POST", body: JSON.stringify({ anchor: { ...anchor, ...patch }, content: "改一下" }) });
        const created = await create({});
        assert.equal(created.status, 201);
        const detail = await apiJson<WorkbenchAnnotationDetail>(bridgeUrl, url + "/" + created.data.annotation.id);
        assert.equal(detail.status, 200);
        assert.deepEqual(detail.data.annotation.anchor, anchor);
        for (const patch of [{ startOffset: undefined }, { endOffset: undefined }, { startOffset: -1 },
            { endOffset: 2 }, { startOffset: 1.5 }, { selectedText: "  " }]) {
            assert.equal((await create(patch)).status, 400);
        }
    });

});
