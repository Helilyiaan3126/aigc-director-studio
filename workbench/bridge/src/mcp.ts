import fs from "node:fs/promises";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import type { BridgeHealth, WorkbenchAnnotationDetail } from "./types.ts";

const MAX_INLINE_IMAGE_BYTES = 4 * 1024 * 1024;
const BRIDGE_URL = (process.env.WORKBENCH_BRIDGE_URL || "http://127.0.0.1:" + (process.env.WORKBENCH_BRIDGE_PORT || "18373")).replace(/\/+$/, "");

async function bridgeFetch<T>(pathname: string, init?: RequestInit): Promise<T> {
    const url = `${BRIDGE_URL}${pathname.startsWith("/") ? pathname : `/${pathname}`}`;
    let res: Response;
    try {
        res = await fetch(url, {
            ...init,
            headers: {
                ...(init?.body ? { "Content-Type": "application/json" } : {}),
                ...(init?.headers || {}),
            },
        });
    } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        throw new Error(
            `无法连接本地 Studio Bridge (${BRIDGE_URL})，请先启动工作台（npm run workbench 或 start-workbench.ps1）。原始错误: ${detail}`,
        );
    }

    const text = await res.text();
    let parsed: Record<string, unknown> = {};
    try {
        parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
        parsed = { error: text || `HTTP ${res.status}` };
    }
    if (!res.ok) {
        const msg =
            typeof parsed.error === "string" ? parsed.error : `Studio Bridge 返回错误 HTTP ${res.status}`;
        const detail = parsed.detail ? `\n${JSON.stringify(parsed.detail)}` : "";
        throw new Error(`${msg}${detail}`);
    }
    return parsed as T;
}

async function resolveProjectId(explicit?: string): Promise<string> {
    if (explicit && explicit.trim()) return explicit.trim();
    const health = await bridgeFetch<BridgeHealth>("/api/health");
    if (!health.activeProject) {
        throw new Error("当前没有激活的工作台项目，请先在工作台切换项目或传入 projectId。");
    }
    return health.activeProject;
}

function stripDataBlobs(node: Record<string, unknown>): Record<string, unknown> {
    const meta = node.metadata;
    if (!meta || typeof meta !== "object") return node;
    const cleanMeta: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(meta as Record<string, unknown>)) {
        if (typeof value === "string" && (value.startsWith("data:") || value.startsWith("blob:"))) {
            continue;
        }
        if (key === "images" && Array.isArray(value)) {
            cleanMeta[key] = value.map((item) => {
                if (!item || typeof item !== "object") return item;
                const copy = { ...(item as Record<string, unknown>) };
                if (
                    typeof copy.content === "string" &&
                    (copy.content.startsWith("data:") || copy.content.startsWith("blob:"))
                ) {
                    delete copy.content;
                }
                return copy;
            });
            continue;
        }
        cleanMeta[key] = value;
    }
    return { ...node, metadata: cleanMeta };
}

async function readPngAsBase64IfSmall(filePath?: string): Promise<string | null> {
    if (!filePath) return null;
    try {
        const st = await fs.stat(filePath);
        if (!st.isFile() || st.size <= 0 || st.size > MAX_INLINE_IMAGE_BYTES) {
            return null;
        }
        const buf = await fs.readFile(filePath);
        return buf.toString("base64");
    } catch {
        return null;
    }
}

const canvasOpSchema = z.discriminatedUnion("type", [
    z.object({
        type: z.literal("add_node"),
        id: z.string().optional(),
        nodeType: z.string().optional(),
        title: z.string().optional(),
        position: z.object({ x: z.number(), y: z.number() }).optional(),
        width: z.number().optional(),
        height: z.number().optional(),
        metadata: z.record(z.unknown()).optional(),
    }),
    z.object({
        type: z.literal("update_node"),
        id: z.string(),
        title: z.string().optional(),
        position: z.object({ x: z.number(), y: z.number() }).optional(),
        width: z.number().optional(),
        height: z.number().optional(),
        metadata: z.record(z.unknown()).optional(),
    }),
    z.object({
        type: z.literal("delete_nodes"),
        ids: z.array(z.string()),
    }),
    z.object({
        type: z.literal("connect_nodes"),
        id: z.string().optional(),
        fromNodeId: z.string(),
        toNodeId: z.string(),
        slot: z.string().trim().min(1).optional().describe("目标素材槽，如 first_frame、last_frame、video1、image1..9"),
        targetHandle: z.string().trim().min(1).optional().describe("slot 的别名"),
    }),
    z.object({
        type: z.literal("delete_connections"),
        ids: z.array(z.string()).optional(),
        all: z.boolean().optional(),
    }),
    z.object({
        type: z.literal("arrange_stage_layout"),
    }),
]);

export function createWorkbenchMcpServer(): McpServer {
    const server = new McpServer(
        { name: "aigc-workbench", version: "0.1.0" },
        {
            instructions:
                "AIGC Workbench 标准 MCP 工具。每轮先调用 workbench_get_digest 读取当前画布与待处理批注摘要；遇到 image_region 批注先调 workbench_get_annotation 看红框总览和局部放大图；改完通过 workbench_apply_canvas_ops / workbench_update_video_card 落盘，最后调用 workbench_resolve_annotation(status='awaiting_review') 汇报修改结果。",
        },
    );

    server.registerTool(
        "workbench_get_digest",
        {
            description:
                "读取当前活跃项目画布与待处理批注的高密度上下文简报（默认约 1-2k Token，含批注焦点节点及 1 跳相邻节点，不倾倒整份冗余画布）。",
            inputSchema: {
                projectId: z.string().optional().describe("可选项目 ID，省略时自动取当前活跃项目"),
                canvasId: z.string().optional().describe("可选画布 ID，省略时自动取最近打开或最新画布"),
            },
        },
        async ({ projectId, canvasId }) => {
            const pid = await resolveProjectId(projectId);
            const q = canvasId ? `?canvasId=${encodeURIComponent(canvasId)}` : "";
            const digest = await bridgeFetch(`/api/projects/${encodeURIComponent(pid)}/context-digest${q}`);
            return {
                content: [{ type: "text", text: JSON.stringify(digest, null, 2) }],
            };
        },
    );

    server.registerTool(
        "workbench_get_annotation",
        {
            description:
                "读取单条批注完整详情、目标节点/VideoCard 信息，并自动附带红框标注总览图与局部放大裁图供多模态识图。",
            inputSchema: {
                annotationId: z.string().describe("批注短编号，如 A01"),
                projectId: z.string().optional(),
                includeImages: z
                    .boolean()
                    .optional()
                    .describe("是否附带红框总览与局部放大 PNG 图像块（默认 true）"),
            },
        },
        async ({ annotationId, projectId, includeImages }) => {
            const pid = await resolveProjectId(projectId);
            const detail = await bridgeFetch<WorkbenchAnnotationDetail>(
                `/api/projects/${encodeURIComponent(pid)}/annotations/${encodeURIComponent(annotationId)}`,
            );
            const content: Array<
                { type: "text"; text: string } | { type: "image"; data: string; mimeType: string }
            > = [{ type: "text", text: JSON.stringify(detail, null, 2) }];

            if (includeImages !== false) {
                const overviewB64 = await readPngAsBase64IfSmall(detail.overviewAbsPath);
                if (overviewB64) {
                    content.push({ type: "image", data: overviewB64, mimeType: "image/png" });
                }
                const cropB64 = await readPngAsBase64IfSmall(detail.cropAbsPath);
                if (cropB64) {
                    content.push({ type: "image", data: cropB64, mimeType: "image/png" });
                }
            }
            return { content };
        },
    );

    server.registerTool(
        "workbench_get_canvas",
        {
            description: "按画布 ID 读取完整节点与连线结构（支持只拉取指定 nodeIds，自动剔除冗余 base64）。",
            inputSchema: {
                canvasId: z.string(),
                projectId: z.string().optional(),
                nodeIds: z.array(z.string()).optional().describe("可选节点 ID 过滤列表"),
            },
        },
        async ({ canvasId, projectId, nodeIds }) => {
            const pid = await resolveProjectId(projectId);
            const { canvas } = await bridgeFetch<{ canvas: Record<string, unknown> }>(
                `/api/projects/${encodeURIComponent(pid)}/canvases/${encodeURIComponent(canvasId)}`,
            );
            const wanted = nodeIds && nodeIds.length > 0 ? new Set(nodeIds) : null;
            const rawNodes = Array.isArray(canvas.nodes) ? (canvas.nodes as Record<string, unknown>[]) : [];
            const filteredNodes = (wanted ? rawNodes.filter((n) => wanted.has(String(n.id))) : rawNodes).map(
                stripDataBlobs,
            );
            return {
                content: [
                    {
                        type: "text",
                        text: JSON.stringify(
                            {
                                canvas: {
                                    ...canvas,
                                    nodes: filteredNodes,
                                },
                            },
                            null,
                            2,
                        ),
                    },
                ],
            };
        },
    );

    server.registerTool(
        "workbench_apply_canvas_ops",
        {
            description:
                "以原子批操作修改画布（增删改节点、连线、自动分阶段摆盘），video/image 节点的 metadata 可填 studioProjectId 和 studioAssetRelPath，connect_nodes 可指定 slot 或 targetHandle。自动记入服务端撤销快照并经 SSE 秒级推送至右侧浏览器。",
            inputSchema: {
                canvasId: z.string(),
                ops: z.array(canvasOpSchema).min(1),
                expectedRevision: z.number().optional().describe("可选乐观锁版本号，冲突时返回 409"),
                summary: z.string().optional().describe("本批改动一句话中文摘要，会显示在浏览器横幅"),
                projectId: z.string().optional(),
            },
        },
        async ({ canvasId, ops, expectedRevision, summary, projectId }) => {
            const pid = await resolveProjectId(projectId);
            const res = await bridgeFetch(
                `/api/projects/${encodeURIComponent(pid)}/canvases/${encodeURIComponent(canvasId)}/ops`,
                {
                    method: "POST",
                    body: JSON.stringify({
                        ops,
                        source: "agent",
                        ...(expectedRevision !== undefined ? { expectedRevision } : {}),
                        ...(summary ? { summary } : {}),
                    }),
                },
            );
            return {
                content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
            };
        },
    );

    server.registerTool(
        "workbench_update_video_card",
        {
            description: "修改项目内指定 Video Card 的双栏提示词、参考槽位、Profile 或参数。",
            inputSchema: {
                cardId: z.string(),
                patch: z.object({
                    title: z.string().optional(),
                    shotId: z.string().optional(),
                    profileId: z.string().optional(),
                    promptPrimary: z.string().optional(),
                    promptZhNote: z.string().optional(),
                    slots: z.record(z.string()).optional(),
                    params: z.record(z.unknown()).optional(),
                }),
                expectedRevision: z.number().optional(),
                projectId: z.string().optional(),
            },
        },
        async ({ cardId, patch, expectedRevision, projectId }) => {
            const pid = await resolveProjectId(projectId);
            const res = await bridgeFetch(
                `/api/projects/${encodeURIComponent(pid)}/cards/${encodeURIComponent(cardId)}`,
                {
                    method: "PUT",
                    body: JSON.stringify({
                        ...patch,
                        ...(expectedRevision !== undefined ? { expectedRevision } : {}),
                    }),
                },
            );
            return {
                content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
            };
        },
    );

    server.registerTool(
        "workbench_resolve_annotation",
        {
            description: "回写批注状态（如 awaiting_review / in_progress / resolved）、修改说明与关联操作批次 ID。",
            inputSchema: {
                annotationId: z.string(),
                status: z.enum(["in_progress", "awaiting_review", "resolved", "pending"]).optional(),
                agentSummary: z.string().optional(),
                agentBatchId: z.string().optional(),
                agentTouchedNodeIds: z.array(z.string()).optional(),
                replyMessage: z.string().optional(),
                projectId: z.string().optional(),
            },
        },
        async ({
            annotationId,
            status,
            agentSummary,
            agentBatchId,
            agentTouchedNodeIds,
            replyMessage,
            projectId,
        }) => {
            const pid = await resolveProjectId(projectId);
            const res = await bridgeFetch(
                `/api/projects/${encodeURIComponent(pid)}/annotations/${encodeURIComponent(annotationId)}`,
                {
                    method: "PATCH",
                    body: JSON.stringify({
                        ...(status ? { status } : {}),
                        ...(agentSummary !== undefined ? { agentSummary } : {}),
                        ...(agentBatchId !== undefined ? { agentBatchId } : {}),
                        ...(agentTouchedNodeIds !== undefined ? { agentTouchedNodeIds } : {}),
                        ...(replyMessage ? { reply: { author: "agent", message: replyMessage } } : {}),
                    }),
                },
            );
            return {
                content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
            };
        },
    );

    server.registerTool(
        "workbench_wait_for_annotation",
        {
            description:
                "高频审片可选待命工具：长轮询等待下一条直发批注（mode='direct', status='pending'）到达后立即返回。",
            inputSchema: {
                projectId: z.string().optional(),
                canvasId: z.string().optional(),
                timeoutSec: z.number().min(1).max(60).optional(),
            },
        },
        async ({ projectId, canvasId, timeoutSec }) => {
            const pid = await resolveProjectId(projectId);
            const params = new URLSearchParams();
            if (canvasId) params.set("canvasId", canvasId);
            if (timeoutSec !== undefined) params.set("timeoutSec", String(timeoutSec));
            const qs = params.toString();
            const res = await bridgeFetch(
                `/api/projects/${encodeURIComponent(pid)}/annotations/wait${qs ? `?${qs}` : ""}`,
            );
            return {
                content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
            };
        },
    );

    return server;
}

const isEntrypoint =
    process.argv[1] &&
    (process.argv[1].endsWith("mcp.ts") || process.argv[1].endsWith("mcp.js"));

if (isEntrypoint) {
    const server = createWorkbenchMcpServer();
    await server.connect(new StdioServerTransport());
}
