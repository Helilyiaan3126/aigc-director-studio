import crypto from "node:crypto";
import path from "node:path";
import { getCanvas, saveCanvas, validateCanvasId } from "./canvases.ts";
import { atomicWriteJson, HttpError, nowIso, readJsonIfExists } from "./fs-utils.ts";
import type { CanvasBridgeOp, CanvasDocument, CanvasUndoBatch } from "./types.ts";

const MAX_UNDO_BATCHES = 20;

type CanvasNodeLike = {
    id: string;
    type: string;
    title: string;
    position: { x: number; y: number };
    width: number;
    height: number;
    metadata?: Record<string, unknown>;
    [key: string]: unknown;
};

type CanvasConnectionLike = {
    id: string;
    fromNodeId: string;
    toNodeId: string;
    [key: string]: unknown;
};

const DEFAULT_NODE_SIZE: Record<string, { width: number; height: number; title: string }> = {
    image: { width: 320, height: 320, title: "图片" },
    video: { width: 360, height: 240, title: "视频" },
    text: { width: 300, height: 180, title: "文本" },
    config: { width: 320, height: 220, title: "生成配置" },
    audio: { width: 300, height: 140, title: "音频" },
    group: { width: 520, height: 360, title: "分组" },
};

function historyFilePath(projectDir: string, canvasId: string): string {
    const safeId = validateCanvasId(canvasId);
    return path.join(projectDir, ".workbench", "canvas-history", `${safeId}.json`);
}

async function readHistory(projectDir: string, canvasId: string): Promise<CanvasUndoBatch[]> {
    const data = await readJsonIfExists<{ batches?: CanvasUndoBatch[] }>(historyFilePath(projectDir, canvasId));
    return Array.isArray(data?.batches) ? data.batches : [];
}

async function writeHistory(projectDir: string, canvasId: string, batches: CanvasUndoBatch[]): Promise<void> {
    await atomicWriteJson(historyFilePath(projectDir, canvasId), {
        batches: batches.slice(-MAX_UNDO_BATCHES),
    });
}

function summarizeOps(ops: CanvasBridgeOp[], explicitSummary?: string): string {
    if (explicitSummary && explicitSummary.trim()) return explicitSummary.trim();
    const counts = new Map<string, number>();
    for (const op of ops) {
        counts.set(op.type, (counts.get(op.type) || 0) + 1);
    }
    const labels: Record<string, string> = {
        add_node: "新增节点",
        update_node: "修改节点",
        delete_nodes: "删除节点",
        connect_nodes: "连接节点",
        delete_connections: "删除连线",
        arrange_stage_layout: "分阶段摆盘",
    };
    return [...counts.entries()].map(([k, n]) => `${labels[k] || k}×${n}`).join("，") || "画布更新";
}

function classifyStageColumn(node: CanvasNodeLike): 0 | 1 | 2 {
    const meta = node.metadata || {};
    if (node.type === "video" || typeof meta.studioCardId === "string" && meta.studioCardId.trim()) {
        return 2;
    }
    if (node.type === "image") {
        const rel = typeof meta.studioAssetRelPath === "string" ? meta.studioAssetRelPath : "";
        if (rel.startsWith("assets/")) return 0;
        return 1;
    }
    return 0;
}

export async function applyCanvasOps(
    projectDir: string,
    canvasId: string,
    input: {
        expectedRevision?: number;
        source?: "agent" | "ui";
        summary?: string;
        author?: string;
        ops: CanvasBridgeOp[];
    },
): Promise<{
    canvas: CanvasDocument;
    batchId: string;
    summary: string;
    touchedNodeIds: string[];
}> {
    if (!Array.isArray(input?.ops) || input.ops.length === 0) {
        throw new HttpError(400, "ops 不能为空");
    }

    const { canvas: existing } = await getCanvas(projectDir, canvasId);
    if (input.expectedRevision !== undefined && input.expectedRevision !== existing.revision) {
        throw new HttpError(
            409,
            `画布版本冲突 (expectedRevision=${input.expectedRevision}, current=${existing.revision})`,
            {
                currentRevision: existing.revision,
                expectedRevision: input.expectedRevision,
                author: existing.lastAuthor,
                canvas: existing,
            },
        );
    }

    const beforeNodes = structuredClone(existing.nodes) as CanvasNodeLike[];
    const beforeConnections = structuredClone(existing.connections) as CanvasConnectionLike[];

    let nodes = structuredClone(beforeNodes);
    let connections = structuredClone(beforeConnections);
    const touched = new Set<string>();

    for (let i = 0; i < input.ops.length; i += 1) {
        const op = input.ops[i];
        if (!op || typeof op.type !== "string") {
            throw new HttpError(400, `第 ${i + 1} 条操作缺少有效 type`);
        }

        if (op.type === "add_node") {
            const nodeType = typeof op.nodeType === "string" && op.nodeType.trim() ? op.nodeType.trim() : "text";
            const spec = DEFAULT_NODE_SIZE[nodeType] || { width: 300, height: 200, title: "节点" };
            const id =
                typeof op.id === "string" && op.id.trim()
                    ? op.id.trim()
                    : `${nodeType}_${Date.now()}_${crypto.randomBytes(2).toString("hex")}`;
            if (nodes.some((n) => n.id === id)) {
                throw new HttpError(409, `节点已存在: ${id}`);
            }
            const pos = op.position && typeof op.position.x === "number" && typeof op.position.y === "number"
                ? { x: op.position.x, y: op.position.y }
                : { x: 120 + i * 48, y: 120 + i * 48 };
            const node: CanvasNodeLike = {
                id,
                type: nodeType,
                title: typeof op.title === "string" && op.title.trim() ? op.title.trim() : spec.title,
                position: pos,
                width: typeof op.width === "number" && op.width > 0 ? op.width : spec.width,
                height: typeof op.height === "number" && op.height > 0 ? op.height : spec.height,
                metadata: op.metadata && typeof op.metadata === "object" ? { ...op.metadata } : {},
            };
            nodes.push(node);
            touched.add(id);
            continue;
        }

        if (op.type === "update_node") {
            if (typeof op.id !== "string" || !op.id.trim()) {
                throw new HttpError(400, "update_node 缺少 id");
            }
            const idx = nodes.findIndex((n) => n.id === op.id);
            if (idx === -1) {
                throw new HttpError(404, `节点不存在: ${op.id}`);
            }
            const prev = nodes[idx];
            const nextMeta =
                op.metadata && typeof op.metadata === "object"
                    ? { ...(prev.metadata || {}), ...op.metadata }
                    : prev.metadata;
            nodes[idx] = {
                ...prev,
                ...(typeof op.title === "string" ? { title: op.title } : {}),
                ...(op.position && typeof op.position.x === "number" && typeof op.position.y === "number"
                    ? { position: { x: op.position.x, y: op.position.y } }
                    : {}),
                ...(typeof op.width === "number" && op.width > 0 ? { width: op.width } : {}),
                ...(typeof op.height === "number" && op.height > 0 ? { height: op.height } : {}),
                ...(nextMeta ? { metadata: nextMeta } : {}),
            };
            touched.add(op.id);
            continue;
        }

        if (op.type === "delete_nodes") {
            const ids = new Set(Array.isArray(op.ids) ? op.ids.filter((id) => typeof id === "string" && id.trim()) : []);
            if (ids.size === 0) continue;
            for (const n of nodes) {
                if (ids.has(n.id)) touched.add(n.id);
            }
            nodes = nodes.filter((n) => !ids.has(n.id));
            connections = connections.filter((c) => !ids.has(c.fromNodeId) && !ids.has(c.toNodeId));
            continue;
        }

        if (op.type === "connect_nodes") {
            if (!op.fromNodeId || !op.toNodeId) {
                throw new HttpError(400, "connect_nodes 需要 fromNodeId 与 toNodeId");
            }
            if (!nodes.some((n) => n.id === op.fromNodeId)) {
                throw new HttpError(404, `连线起点节点不存在: ${op.fromNodeId}`);
            }
            if (!nodes.some((n) => n.id === op.toNodeId)) {
                throw new HttpError(404, `连线终点节点不存在: ${op.toNodeId}`);
            }
            const slot = op.slot?.trim() || op.targetHandle?.trim();
            if (op.slot && op.targetHandle && op.slot.trim() !== op.targetHandle.trim()) {
                throw new HttpError(400, "slot 和 targetHandle 指向不同槽位");
            }
            const existing = connections.find(c => c.fromNodeId === op.fromNodeId && c.toNodeId === op.toNodeId);
            if (slot && connections.some(c => c !== existing && c.toNodeId === op.toNodeId && (c.slot || c.targetHandle) === slot)) {
                throw new HttpError(409, `槽位 ${slot} 已有连线`);
            }
            if (existing && slot) {
                Object.assign(existing, { slot, targetHandle: slot });
                touched.add(op.fromNodeId);
                touched.add(op.toNodeId);
            } else if (!existing) {
                connections.push({
                    id: op.id?.trim() || `conn_${Date.now()}_${crypto.randomBytes(2).toString("hex")}`,
                    fromNodeId: op.fromNodeId,
                    toNodeId: op.toNodeId,
                    ...(slot ? { slot, targetHandle: slot } : {}),
                });
                touched.add(op.fromNodeId);
                touched.add(op.toNodeId);
            }
            continue;
        }

        if (op.type === "delete_connections") {
            if (op.all) {
                connections = [];
            } else {
                const ids = new Set(Array.isArray(op.ids) ? op.ids : []);
                connections = connections.filter((c) => !ids.has(c.id));
            }
            continue;
        }

        if (op.type === "arrange_stage_layout") {
            const colX = [80, 520, 980];
            const colY = [80, 80, 80];
            const gapY = 48;
            nodes = nodes.map((node) => {
                if (node.type === "group") return node;
                const col = classifyStageColumn(node);
                const x = colX[col];
                const y = colY[col];
                const height = typeof node.height === "number" && node.height > 0 ? node.height : 200;
                colY[col] = y + height + gapY;
                touched.add(node.id);
                return {
                    ...node,
                    position: { x, y },
                };
            });
            continue;
        }

        throw new HttpError(400, `未知画布操作类型: ${(op as { type: string }).type}`);
    }

    const batchId = `batch_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
    const summary = summarizeOps(input.ops, input.summary);
    const touchedNodeIds = [...touched];
    const source = input.source || "agent";

    const history = await readHistory(projectDir, canvasId);
    history.push({
        batchId,
        createdAt: nowIso(),
        summary,
        source,
        touchedNodeIds,
        beforeRevision: existing.revision,
        afterRevision: existing.revision + 1,
        beforeNodes,
        beforeConnections,
    });

    const { canvas } = await saveCanvas(
        projectDir,
        canvasId,
        {
            ...existing,
            nodes,
            connections,
        },
        { expectedRevision: existing.revision, author: input.author },
    );

    await writeHistory(projectDir, canvasId, history);
    return { canvas, batchId, summary, touchedNodeIds };
}

export async function undoCanvasBatch(
    projectDir: string,
    canvasId: string,
    batchId?: string,
    options?: { force?: boolean; author?: string },
): Promise<{
    canvas: CanvasDocument;
    undoneBatchId: string;
    touchedNodeIds: string[];
}> {
    const history = await readHistory(projectDir, canvasId);
    if (history.length === 0) {
        throw new HttpError(404, "当前画布没有可撤回的批操作记录");
    }

    const index = batchId
        ? history.findIndex((item) => item.batchId === batchId)
        : history.length - 1;
    if (index === -1) {
        throw new HttpError(404, `未找到指定操作批次: ${batchId}`);
    }

    const target = history[index];
    const { canvas: existing } = await getCanvas(projectDir, canvasId);
    const expectedRevision = target.afterRevision ?? target.beforeRevision + 1;
    if (options?.force !== true && existing.revision !== expectedRevision) {
        throw new HttpError(409, "画布在此批操作之后已被修改", {
            error: "undo_conflict",
            currentRevision: existing.revision,
            expectedRevision,
            author: existing.lastAuthor,
        });
    }
    const { canvas } = await saveCanvas(
        projectDir,
        canvasId,
        {
            ...existing,
            nodes: target.beforeNodes,
            connections: target.beforeConnections,
        },
        { expectedRevision: existing.revision, author: options?.author },
    );

    const nextHistory = history.filter((_, idx) => idx !== index);
    // A normal top-of-stack undo restores exactly the previous adjacent batch.
    const previous = history[index - 1];
    if (index === history.length - 1 && existing.revision === expectedRevision && previous &&
        (previous.afterRevision ?? previous.beforeRevision + 1) === target.beforeRevision) {
        previous.afterRevision = canvas.revision;
    }
    await writeHistory(projectDir, canvasId, nextHistory);

    return {
        canvas,
        undoneBatchId: target.batchId,
        touchedNodeIds: target.touchedNodeIds,
    };
}
