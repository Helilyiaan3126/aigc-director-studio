import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, test } from "node:test";
import { createCard, rejectCandidate, syncCandidateJob, updateCard } from "../src/cards.ts";
import { createEngineClient, type EngineJobRecord } from "../src/engine-client.ts";
import { listProjects } from "../src/projects.ts";
import { createBridgeServer } from "../src/server.ts";

describe("Small-team Bridge", () => {
    let root: string;
    let project: string;
    let bridge: ReturnType<typeof createBridgeServer>;
    let url: string;
    let engineUrl: string;
    const engine = createServer();

    before(async () => {
        root = await fs.mkdtemp(path.join(os.tmpdir(), "studio-team-"));
        project = path.join(root, "projects", "team");
        await fs.mkdir(project, { recursive: true });
        await new Promise<void>(resolve => engine.listen(0, "127.0.0.1", resolve));
        const address = engine.address();
        assert.ok(address && typeof address === "object");
        engineUrl = `http://127.0.0.1:${address.port}`;
        bridge = createBridgeServer({
            studioRoot: root, port: 0, host: "127.0.0.1", engineUrl,
            codexEnv: { STUDIO_EDITION: "pro" },
        });
        url = (await bridge.start()).url;
    });
    after(async () => {
        await bridge.stop();
        await new Promise<void>((resolve, reject) => engine.close(err => err ? reject(err) : resolve()));
        await fs.rm(root, { recursive: true, force: true });
    });
    const api = (route: string, method = "GET", body?: unknown, headers?: Record<string, string>) =>
        fetch(url + "/api/" + route, { method, headers, body: JSON.stringify(body) });

    test("pending Engine sync merges with a concurrent prompt edit and a candidate rejection", async () => {
        const { card } = await createCard(project, "team", { candidates: [{
            id: "candidate", cardId: "shot", status: "running", rejected: false, createdAt: "now",
            dispatchMode: "local", engineJobId: "job", frozenRun: {
                promptPrimary: "original", promptZhNote: "", params: {}, profileId: "video", references: [], seed: 1,
            },
        }], id: "shot" });
        const started = Promise.withResolvers<void>();
        const finished = Promise.withResolvers<EngineJobRecord>();
        const engine = { ...createEngineClient(async () => ""), getJob: () => {
            started.resolve();
            return finished.promise;
        } };
        const syncing = syncCandidateJob(project, card.id, "candidate", engine);
        await started.promise;
        const edits = await Promise.allSettled(["first", "second"].map(promptPrimary =>
            updateCard(project, card.id, { promptPrimary, expectedRevision: card.revision })));
        const winner = edits.find(result => result.status === "fulfilled");
        assert.ok(winner);
        assert.equal(edits.filter(result => result.status === "rejected" && result.reason.status === 409).length, 1);
        await rejectCandidate(project, card.id, "candidate", true);
        finished.resolve({ job_id: "job", status: "done", progress: { percent: 100 } });
        const result = await syncing;
        assert.equal(result.card.promptPrimary, winner.value.card.promptPrimary);
        assert.equal(result.card.revision, card.revision + 3);
        assert.equal(result.candidate.status, "completed");
        assert.equal(result.candidate.progress?.percent, 100);
        assert.equal(result.candidate.rejected, true);
    });

    test("parallel annotations keep their own crops, author and replies", async () => {
        const route = "projects/team/annotations";
        const ids = await Promise.all(["甲", "乙", "丙"].map(async author => {
            const res = await api(route, "POST", {
                anchor: { kind: "asset_file", relPath: "assets/image.png" }, content: author,
                cropPngBase64: Buffer.from(author).toString("base64"),
            }, { "x-studio-author": encodeURIComponent(" " + author + " ") });
            assert.equal(res.status, 201);
            const { annotation } = await res.json();
            assert.equal(annotation.author, author);
            assert.equal(await fs.readFile(path.join(project, annotation.crops.cropRelPath), "utf8"), author);
            return annotation.id;
        }));
        assert.deepEqual(ids.sort(), ["A01", "A02", "A03"]);
        await Promise.all(["甲", "乙"].map(author => api(route + "/A01", "PATCH", {
            author, reply: { role: "user", message: author },
        })));
        const { annotation } = await (await api(route + "/A01")).json();
        assert.deepEqual(annotation.replies.map((r: { author: string }) => r.author).sort(), ["乙", "甲"]);
        assert.ok(annotation.replies.every((r: { role: string }) => r.role === "user"));
    });

    test("stale undo reports the latest editor and preserves their edit until forced", async () => {
        const route = "projects/team/canvases";
        const { canvas } = await (await api(route, "POST")).json();
        const target = route + "/" + canvas.id;
        const batch = await (await api(target + "/ops", "POST", {
            author: "导演", ops: [{ type: "add_node", id: "first" }],
        })).json();
        assert.equal(batch.canvas.lastAuthor, "导演");
        const { canvas: edited } = await (await api(target, "PUT", {
            nodes: [{ id: "second" }], expectedRevision: batch.canvas.revision,
        }, { "x-studio-author": encodeURIComponent("美术") })).json();
        const stale = await api(target + "/undo", "POST", { batchId: batch.batchId });
        assert.equal(stale.status, 409);
        const conflict = await stale.json();
        assert.equal(conflict.error, "undo_conflict");
        assert.equal(conflict.expectedRevision, batch.canvas.revision);
        assert.equal(conflict.currentRevision, edited.revision);
        assert.equal(conflict.author, "美术");
        assert.deepEqual((await (await api(target)).json()).canvas.nodes, edited.nodes);
        const forced = await api(target + "/undo", "POST", { batchId: batch.batchId, force: true });
        assert.equal(forced.status, 200);
        assert.deepEqual((await forced.json()).canvas.nodes, []);
    });

    test("frozen media revalidates with GET and HEAD; unmatched ranges still stream", async () => {
        const rel = ".workbench/frozen-blobs/frame.png";
        const file = path.join(project, rel);
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(file, "abcdef");
        const route = "projects/team/file?relPath=" + rel;
        const media = await api(route);
        assert.equal(await media.text(), "abcdef");
        assert.equal(media.headers.get("cache-control"), "public, max-age=31536000, immutable");
        const tag = 'W/"6-' + Math.trunc((await fs.stat(file)).mtimeMs) + '"';
        assert.equal(media.headers.get("etag"), tag);
        for (const method of ["HEAD", "GET"]) {
            const cached = await api(route, method, undefined, { "if-none-match": tag });
            assert.equal(cached.status, 304);
            assert.equal(await cached.text(), "");
        }
        const range = await api(route, "GET", undefined, { range: "bytes=2-4", "if-none-match": '"old"' });
        assert.equal(range.status, 206);
        assert.equal(await range.text(), "cde");
        assert.equal((await api(route, "HEAD", undefined, { range: "bytes=99-" })).status, 416);
    });

    test("project scans share an in-flight promise and refresh after an asset upload", async () => {
        const first = listProjects(root);
        assert.equal(listProjects(root), first);
        const before = (await first).projects[0].assetCount;
        const uploaded = await fetch(url + "/api/projects/team/assets/upload?dir=assets&filename=cache.png", {
            method: "POST", body: "frame",
        });
        assert.equal(uploaded.status, 201);
        const after = await (await api("projects")).json();
        assert.equal(after.projects[0].assetCount, before + 1);
    });

    test("project SSE broadcasts presence join, update and disconnect to observers", async () => {
        const observe = new AbortController();
        const peer = new AbortController();
        const response = await fetch(url + "/api/projects/team/events", { signal: observe.signal });
        const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
        let buffer = "";
        async function nextPeers() {
            for (;;) {
                const split = buffer.indexOf("\n\n");
                if (split < 0) {
                    const chunk = await reader.read();
                    assert.equal(chunk.done, false);
                    buffer += chunk.value;
                    continue;
                }
                const frame = buffer.slice(0, split);
                buffer = buffer.slice(split + 2);
                if (frame.startsWith("event: presence.updated\n")) return JSON.parse(frame.split("data: ")[1]).peers;
            }
        }
        try {
            await fetch(url + "/api/events?projectId=team&clientId=p1&author=Ali", { signal: peer.signal });
            const joined = await nextPeers();
            assert.equal(joined.length, 1);
            assert.equal(joined[0].author, "Ali");
            const moved = await api("events/presence", "POST", {
                projectId: "team", clientId: "p1", canvasId: "scene", view: "canvas",
            });
            assert.equal(moved.status, 200);
            const updated = await nextPeers();
            assert.equal(updated[0].canvasId, "scene");
            assert.equal(updated[0].connectedAt, joined[0].connectedAt);
            assert.deepEqual((await (await api("presence?projectId=team")).json()).peers, updated);
            peer.abort();
            assert.deepEqual(await nextPeers(), []);
            assert.deepEqual((await (await api("presence?projectId=team")).json()).peers, []);
        } finally {
            peer.abort();
            observe.abort();
        }
    });

    test("Vite replaces forwarding headers before the studio proxy sends a request", async (t) => {
        const web = new URL("../../web/", import.meta.url);
        const vite = createRequire(new URL("package.json", web))("vite");
        engine.on("request", (req, res) => res.end(req.headers["x-forwarded-for"]));
        t.after(() => engine.removeAllListeners("request"));
        const server = await vite.createServer({
            root: fileURLToPath(web), configLoader: "runner", cacheDir: path.join(root, "vite-cache"),
            logLevel: "silent", optimizeDeps: { noDiscovery: true, include: [] },
            server: { host: "127.0.0.1", port: 0, watch: null, hmr: false, proxy: {
                // Isolate the pre-proxy middleware from the outgoing proxyReq hook.
                "/studio-api": { target: engineUrl, configure() {} },
            } },
        });
        t.after(() => server.close());
        await server.listen();
        const proxy = server.httpServer.address();
        const reply = await fetch(`http://127.0.0.1:${proxy.port}/studio-api/echo`, {
            headers: { "x-forwarded-for": "192.168.1.50" },
        });
        assert.equal(await reply.text(), "127.0.0.1");
    });

    test("host-only operations require loopback throughout the forwarding chain", async (t) => {
        const calls: string[] = [];
        engine.on("request", (req, res) => {
            calls.push(`${req.method} ${req.url}`);
            res.end("{}");
        });
        t.after(() => engine.removeAllListeners("request"));
        const writes = [["engine/workflows", "POST"], ["engine/workflows/example", "PUT"],
            ["engine/workflows/example", "DELETE"]];
        for (const chain of ["192.168.1.7, 127.0.0.1", "127.0.0.1, 192.168.1.50"]) {
            for (const [route, method] of [["system/update-status", "GET"], ["system/update", "POST"],
                ["system/branches", "GET"], ["branches", "GET"], ["settings/remote", "PUT"], ...writes]) {
                const denied = await api(route, method, undefined, { "x-forwarded-for": chain });
                assert.equal(denied.status, 403, `${method} ${route}`);
                assert.deepEqual(await denied.json(), { error: "host_only", message: "仅主机本机可执行该管理操作" });
            }
        }
        assert.deepEqual(calls, []);
        const ipv6 = createBridgeServer({ studioRoot: root, port: 0, host: "::1", engineUrl, codexEnv: { STUDIO_EDITION: "pro" } });
        const { port } = await ipv6.start();
        t.after(() => ipv6.stop());
        for (const localUrl of [url, `http://[::1]:${port}`]) {
            assert.equal((await fetch(localUrl + "/api/engine/workflows", { method: "POST" })).status, 200);
        }
        for (const ip of ["127.0.0.1", "::1"]) {
            for (const [route, method] of writes) {
                assert.equal((await api(route, method, undefined, { "x-forwarded-for": ip })).status, 200);
                assert.equal(calls.at(-1), method + " /api/" + route.slice("engine/".length));
            }
        }
        const remote = { "x-forwarded-for": "192.168.1.7" };
        for (const [route, method] of [["engine/workflows", "GET"], ["engine/workflows/example/preflight", "POST"],
            ["engine/workflows/preflight-all", "POST"]]) {
            assert.equal((await api(route, method, undefined, remote)).status, 200);
        }
        assert.equal((await api("engine/workflows", "OPTIONS", undefined, remote)).status, 204);
        assert.equal((await api("projects", "GET", undefined, remote)).status, 200);
        assert.equal((await api("projects/team/canvases", "POST", { title: "LAN" }, remote)).status, 201);
    });

    test("overlapping upscale requests dispatch once and a failed submission can be retried", async (t) => {
        const cardId = "upscale-race";
        await fs.writeFile(path.join(project, "source.mp4"), "video");
        await createCard(project, "team", { id: cardId, candidates: [{
            id: "take", cardId, status: "completed", rejected: false, createdAt: "now",
            dispatchMode: "local", outputRelPath: "source.mp4", frozenRun: {
                promptPrimary: "", promptZhNote: "", params: {}, profileId: "video", references: [], seed: 1,
            },
        }] });
        const route = `projects/team/cards/${cardId}/candidates/take/upscale`;
        const started = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        let dispatches = 0;
        engine.on("request", async (req, res) => {
            if (req.method !== "POST" || req.url !== "/api/upscale") {
                res.writeHead(404).end();
                return;
            }
            if (++dispatches === 1) {
                started.resolve();
                await release.promise;
                res.writeHead(503).end(JSON.stringify({ error: "engine unavailable" }));
            } else {
                res.end(JSON.stringify({ batch_id: "batch", job_id: "job", status: "running" }));
            }
        });
        t.after(() => engine.removeAllListeners("request"));
        const first = api(route, "POST");
        try {
            await Promise.race([started.promise, first.then(() => assert.fail("first request ended before dispatch"))]);
            const duplicate = await fetch(url + "/api/" + route, { method: "POST", signal: AbortSignal.timeout(5000) });
            assert.equal(duplicate.status, 409);
            assert.equal(dispatches, 1);
            const pending = await (await api(route + "/sync", "POST")).json();
            assert.equal(pending.candidate.upscale.progress.stage, "submitting");
        } finally {
            release.resolve();
        }
        const failed = await (await first).json();
        assert.equal(failed.candidate.upscale.status, "failed");
        const retried = await (await api(route, "POST")).json();
        assert.equal(retried.candidate.upscale.engineJobId, "job");
        assert.equal((await api(route, "POST")).status, 409);
        assert.equal(dispatches, 2);
    });
});
