import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createBridgeServer } from "../src/server.ts";
import type { WorkbenchContextDigest } from "../src/types.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");
const mcpEntry = path.join(repoRoot, "bridge", "src", "mcp.ts");
const ONE_PIXEL_PNG_B64 =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

describe("AIGC Workbench Stdio MCP Server", () => {
    let tmpRoot: string;
    let studioRoot: string;
    let bridge: ReturnType<typeof createBridgeServer>;
    let bridgeUrl: string;
    let client: Client;
    let transport: StdioClientTransport;
    let canvasId: string;
    let cardId: string;
    let annotationId: string;

    before(async () => {
        tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "aigc-mcp-test-"));
        studioRoot = path.join(tmpRoot, "studio");
        await fs.mkdir(path.join(studioRoot, "projects", "mcp-proj", "style_refs"), { recursive: true });
        await fs.mkdir(path.join(studioRoot, "projects", "mcp-proj", ".workbench", "canvases"), { recursive: true });
        await fs.mkdir(path.join(studioRoot, "projects", "mcp-proj", ".workbench", "cards"), { recursive: true });
        await fs.writeFile(
            path.join(studioRoot, "studio.json"),
            JSON.stringify({ studio_root: studioRoot, active_project: "mcp-proj" }, null, 2),
            "utf8",
        );

        bridge = createBridgeServer({ studioRoot, port: 0, host: "127.0.0.1" });
        const info = await bridge.start();
        bridgeUrl = info.url;

        // Seed canvas, card, and image_region annotation
        const canvasRes = await fetch(`${bridgeUrl}/api/projects/mcp-proj/canvases`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ title: "MCP Canvas" }),
        }).then((r) => r.json() as Promise<{ canvas: { id: string } }>);
        canvasId = canvasRes.canvas.id;

        const cardRes = await fetch(`${bridgeUrl}/api/projects/mcp-proj/cards`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ title: "Shot 01", promptPrimary: "初始提示词" }),
        }).then((r) => r.json() as Promise<{ card: { id: string } }>);
        cardId = cardRes.card.id;

        await fetch(`${bridgeUrl}/api/projects/mcp-proj/canvases/${canvasId}/ops`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                ops: [
                    {
                        type: "add_node",
                        id: "node-1",
                        nodeType: "image",
                        title: "角色帧",
                        metadata: { studioCardId: cardId },
                    },
                ],
            }),
        });

        const annRes = await fetch(`${bridgeUrl}/api/projects/mcp-proj/annotations`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                canvasId,
                anchor: {
                    kind: "image_region",
                    canvasId,
                    nodeId: "node-1",
                    cardId,
                    rect: { rx: 0.2, ry: 0.2, rw: 0.4, rh: 0.4 },
                },
                content: "请调整镜头提示词并高亮",
                overviewPngBase64: ONE_PIXEL_PNG_B64,
                cropPngBase64: ONE_PIXEL_PNG_B64,
            }),
        }).then((r) => r.json() as Promise<{ annotation: { id: string } }>);
        annotationId = annRes.annotation.id;

        transport = new StdioClientTransport({
            command: process.execPath,
            args: [mcpEntry],
            cwd: repoRoot,
            env: {
                ...process.env,
                WORKBENCH_BRIDGE_URL: bridgeUrl,
            },
        });
        client = new Client({ name: "mcp-test-client", version: "0.1.0" });
        await client.connect(transport);
    });

    after(async () => {
        await client?.close().catch(() => undefined);
        await transport?.close().catch(() => undefined);
        await bridge?.stop().catch(() => undefined);
        await fs.rm(tmpRoot, { recursive: true, force: true });
    });

    test("exposes exact 7 tools and runs full annotation-review cycle", async () => {
        const listRes = await client.listTools();
        const names = listRes.tools.map((t) => t.name).sort();
        assert.deepEqual(names, [
            "workbench_apply_canvas_ops",
            "workbench_get_annotation",
            "workbench_get_canvas",
            "workbench_get_digest",
            "workbench_resolve_annotation",
            "workbench_update_video_card",
            "workbench_wait_for_annotation",
        ]);

        const digestRes = await client.callTool({ name: "workbench_get_digest", arguments: {} });
        const digestText = (digestRes.content as Array<{ type: string; text?: string }>)[0]?.text || "";
        const digest = JSON.parse(digestText) as WorkbenchContextDigest;
        assert.equal(digest.projectId, "mcp-proj");
        assert.equal(digest.activeAnnotations.length, 1);

        const annRes = await client.callTool({
            name: "workbench_get_annotation",
            arguments: { annotationId },
        });
        const blocks = annRes.content as Array<{ type: string; text?: string; mimeType?: string }>;
        const annDetail = JSON.parse(blocks[0].text || "{}") as { cropAbsPath?: string };
        assert.ok(annDetail.cropAbsPath);
        assert.ok(blocks.some((b) => b.type === "image" && b.mimeType === "image/png"));

        const opsRes = await client.callTool({
            name: "workbench_apply_canvas_ops",
            arguments: {
                canvasId,
                summary: "更新角色帧标题",
                ops: [{ type: "update_node", id: "node-1", title: "角色帧-已修改" }],
            },
        });
        const opsJson = JSON.parse(
            ((opsRes.content as Array<{ type: string; text?: string }>)[0]?.text || "{}"),
        ) as { batchId: string; touchedNodeIds: string[] };
        assert.ok(opsJson.batchId);
        assert.ok(opsJson.touchedNodeIds.includes("node-1"));

        const cardRes = await client.callTool({
            name: "workbench_update_video_card",
            arguments: {
                cardId,
                patch: { promptPrimary: "修改后的完整 H3 提示词" },
            },
        });
        const cardJson = JSON.parse(
            ((cardRes.content as Array<{ type: string; text?: string }>)[0]?.text || "{}"),
        ) as { card: { promptPrimary: string } };
        assert.equal(cardJson.card.promptPrimary, "修改后的完整 H3 提示词");

        const resolveRes = await client.callTool({
            name: "workbench_resolve_annotation",
            arguments: {
                annotationId,
                status: "awaiting_review",
                agentSummary: "已更新节点与视频卡",
                agentBatchId: opsJson.batchId,
                agentTouchedNodeIds: opsJson.touchedNodeIds,
            },
        });
        const resolvedJson = JSON.parse(
            ((resolveRes.content as Array<{ type: string; text?: string }>)[0]?.text || "{}"),
        ) as { annotation: { status: string; agentSummary: string } };
        assert.equal(resolvedJson.annotation.status, "awaiting_review");
        assert.equal(resolvedJson.annotation.agentSummary, "已更新节点与视频卡");
    });
    test("retains project videos and explicit Hybrid slot handles through MCP", async () => {
        const metadata = { studioProjectId: "mcp-proj", studioAssetRelPath: "assets/room_360_ref_22f.mp4" };
        const result = await client.callTool({ name: "workbench_apply_canvas_ops", arguments: { canvasId, ops: [
            { type: "add_node", nodeType: "video", id: "orbit", metadata },
            { type: "add_node", nodeType: "config", id: "hybrid", metadata: { generationMode: "video", model: "engine:tela_hybrid_w4a8_480p" } },
            { type: "connect_nodes", fromNodeId: "orbit", toNodeId: "hybrid", targetHandle: "video1" },
            { type: "connect_nodes", fromNodeId: "node-1", toNodeId: "hybrid", slot: "first_frame" },
        ] } });
        assert.ok(!result.isError);
        const read = await client.callTool({ name: "workbench_get_canvas", arguments: { canvasId } });
        const { canvas } = JSON.parse((read.content as { text: string }[])[0].text);
        const orbit = canvas.nodes.find((node: { id: string }) => node.id === "orbit");
        assert.equal(orbit.type, "video");
        assert.deepEqual(orbit.metadata, metadata);
        assert.deepEqual(canvas.connections.map((edge: { slot: string; targetHandle: string }) =>
            [edge.slot, edge.targetHandle]), [["video1", "video1"], ["first_frame", "first_frame"]]);
    });
});
