import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { getCanvas, listCanvases, withFileWrite } from "./canvases.ts";
import { getCard, listCards } from "./cards.ts";
import { readLastLocation } from "./config.ts";
import {
    atomicWriteBytes,
    atomicWriteJson,
    HttpError,
    normalizeRelPath,
    nowIso,
    readJsonIfExists,
    resolveSafeInside,
} from "./fs-utils.ts";
import type {
    AnnotationAnchor,
    AnnotationCropArtifacts,
    AnnotationStatus,
    CanvasDocument,
    VideoCard,
    WorkbenchAnnotation,
    WorkbenchAnnotationDetail,
    WorkbenchContextDigest,
} from "./types.ts";

const VALID_ANCHOR_KINDS = new Set([
    "canvas_point",
    "node",
    "image_region",
    "card_slot",
    "asset_file",
    "text_selection",
]);

const VALID_STATUSES = new Set<AnnotationStatus>([
    "pending",
    "in_progress",
    "awaiting_review",
    "resolved",
    "rejected",
]);

const VALID_ANNOTATION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

type AnnotationsFile = {
    nextSeq: number;
    annotations: WorkbenchAnnotation[];
};

function annotationsFilePath(projectDir: string): string {
    return path.join(projectDir, ".workbench", "annotations.json");
}

export function withAnnotationLock<T>(projectDir: string, write: () => Promise<T>) {
    return withFileWrite(annotationsFilePath(projectDir), write);
}

function cropsDirPath(projectDir: string): string {
    return path.join(projectDir, ".workbench", "annotations-crops");
}

async function readAnnotationsStore(projectDir: string): Promise<AnnotationsFile> {
    const data = await readJsonIfExists<AnnotationsFile>(annotationsFilePath(projectDir));
    if (!data || !Array.isArray(data.annotations)) {
        return { nextSeq: 1, annotations: [] };
    }
    return {
        nextSeq: typeof data.nextSeq === "number" && data.nextSeq >= 1 ? Math.floor(data.nextSeq) : data.annotations.length + 1,
        annotations: data.annotations.map(annotation => ({
            ...annotation,
            replies: (annotation.replies ?? []).map(reply => ({
                ...reply, role: reply.role ?? (reply.author === "user" ? "user" : "agent"),
            })),
        })),
    };
}

async function writeAnnotationsStore(projectDir: string, store: AnnotationsFile): Promise<void> {
    await atomicWriteJson(annotationsFilePath(projectDir), store);
}

function formatAnnotationId(seq: number): string {
    return seq < 100 ? `A${String(seq).padStart(2, "0")}` : `A${seq}`;
}

function validateAnchor(anchor: AnnotationAnchor): AnnotationAnchor {
    if (!anchor || typeof anchor !== "object" || !VALID_ANCHOR_KINDS.has(anchor.kind)) {
        throw new HttpError(400, "无效的批注锚点 anchor.kind");
    }
    if (anchor.kind === "text_selection") {
        const { selectedText, startOffset, endOffset } = anchor;
        if (typeof selectedText !== "string" || !selectedText.trim()) {
            throw new HttpError(400, "请选择批注文字");
        }
        if (startOffset !== undefined || endOffset !== undefined) {
            if (typeof startOffset !== "number" || typeof endOffset !== "number" ||
                !Number.isInteger(startOffset) || !Number.isInteger(endOffset) ||
                startOffset < 0 || startOffset >= endOffset) {
                throw new HttpError(400, "无效的划词起止位置");
            }
        }
    }
    if (anchor.kind === "image_region") {
        const r = anchor.rect;
        if (
            !r ||
            typeof r.rx !== "number" ||
            typeof r.ry !== "number" ||
            typeof r.rw !== "number" ||
            typeof r.rh !== "number"
        ) {
            throw new HttpError(400, "image_region 锚点需要有效的归一化 rect");
        }
    }
    return anchor;
}

function inferCanvasIdFromAnchor(anchor: AnnotationAnchor, explicitCanvasId?: string): string | undefined {
    if (explicitCanvasId && explicitCanvasId.trim()) return explicitCanvasId.trim();
    if ("canvasId" in anchor && typeof anchor.canvasId === "string" && anchor.canvasId.trim()) {
        return anchor.canvasId.trim();
    }
    return undefined;
}

function decodePngBase64(raw: string): Buffer {
    const stripped = raw.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, "").trim();
    return Buffer.from(stripped, "base64");
}

function sanitizeNodeForDigest(node: Record<string, unknown>): Record<string, unknown> {
    const out: Record<string, unknown> = {
        id: node.id,
        type: node.type,
        title: node.title,
        position: node.position,
        width: node.width,
        height: node.height,
    };
    const meta = node.metadata && typeof node.metadata === "object"
        ? (node.metadata as Record<string, unknown>)
        : null;
    if (meta) {
        const cleanMeta: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(meta)) {
            if (typeof value === "string") {
                if (value.startsWith("data:") || value.startsWith("blob:")) continue;
                cleanMeta[key] = value.length > 600 ? `${value.slice(0, 600)}…` : value;
            } else if (
                key === "studioAssetRelPath" ||
                key === "studioCardId" ||
                key === "studioProjectId" ||
                key === "generationMode" ||
                key === "model" ||
                key === "status"
            ) {
                cleanMeta[key] = value;
            } else if (Array.isArray(value) && key === "references") {
                cleanMeta[key] = value;
            }
        }
        out.metadata = cleanMeta;
    }
    return out;
}

function resolveAnchorPaths(
    projectDir: string,
    annotation: WorkbenchAnnotation,
): { overviewAbsPath?: string; cropAbsPath?: string; assetAbsPath?: string } {
    const out: { overviewAbsPath?: string; cropAbsPath?: string; assetAbsPath?: string } = {};
    if (annotation.crops?.overviewRelPath) {
        try {
            out.overviewAbsPath = resolveSafeInside(projectDir, annotation.crops.overviewRelPath);
        } catch {
            // Ignore malformed path
        }
    }
    if (annotation.crops?.cropRelPath) {
        try {
            out.cropAbsPath = resolveSafeInside(projectDir, annotation.crops.cropRelPath);
        } catch {
            // Ignore malformed path
        }
    }
    const anchor = annotation.anchor;
    const rawAssetRel =
        anchor.kind === "asset_file"
            ? anchor.relPath
            : "assetRelPath" in anchor
              ? anchor.assetRelPath
              : undefined;
    if (rawAssetRel && rawAssetRel.trim()) {
        try {
            out.assetAbsPath = resolveSafeInside(projectDir, rawAssetRel.trim());
        } catch {
            // Ignore malformed path
        }
    }
    return out;
}

export async function listAnnotations(
    projectDir: string,
    filters?: { canvasId?: string; status?: string },
): Promise<{ annotations: WorkbenchAnnotation[] }> {
    const store = await readAnnotationsStore(projectDir);
    let items = [...store.annotations];
    if (filters?.canvasId) {
        items = items.filter((item) => item.canvasId === filters.canvasId);
    }
    if (filters?.status) {
        const wanted = new Set(
            filters.status
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean),
        );
        if (wanted.size > 0) {
            items = items.filter((item) => wanted.has(item.status));
        }
    }
    items.sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));
    return { annotations: items };
}

export async function createAnnotation(
    projectDir: string,
    projectId: string,
    input: {
        canvasId?: string;
        author?: string;
        anchor: AnnotationAnchor;
        content: string;
        mode?: "staged" | "direct";
        overviewPngBase64?: string;
        cropPngBase64?: string;
        naturalWidth?: number;
        naturalHeight?: number;
        pixelBox?: { x: number; y: number; w: number; h: number };
    },
): Promise<{ annotation: WorkbenchAnnotation }> {
    const content = typeof input?.content === "string" ? input.content.trim() : "";
    if (!content) {
        throw new HttpError(400, "批注内容不能为空");
    }
    const anchor = validateAnchor(input.anchor);
    const mode = input.mode === "direct" ? "direct" : "staged";
    return withAnnotationLock(projectDir, async () => {
        const store = await readAnnotationsStore(projectDir);
        const id = formatAnnotationId(store.nextSeq);
        store.nextSeq += 1;

        let crops: AnnotationCropArtifacts | undefined;
        const cropsDir = cropsDirPath(projectDir);
        if (input.overviewPngBase64 || input.cropPngBase64 || input.naturalWidth || input.pixelBox) {
            crops = {
                ...(typeof input.naturalWidth === "number" ? { naturalWidth: input.naturalWidth } : {}),
                ...(typeof input.naturalHeight === "number" ? { naturalHeight: input.naturalHeight } : {}),
                ...(input.pixelBox ? { pixelBox: input.pixelBox } : {}),
            };
            if (typeof input.overviewPngBase64 === "string" && input.overviewPngBase64.trim()) {
                const filename = `${id}-overview.png`;
                await atomicWriteBytes(path.join(cropsDir, filename), decodePngBase64(input.overviewPngBase64));
                crops.overviewRelPath = normalizeRelPath(`.workbench/annotations-crops/${filename}`);
            }
            if (typeof input.cropPngBase64 === "string" && input.cropPngBase64.trim()) {
                const filename = `${id}-crop.png`;
                await atomicWriteBytes(path.join(cropsDir, filename), decodePngBase64(input.cropPngBase64));
                crops.cropRelPath = normalizeRelPath(`.workbench/annotations-crops/${filename}`);
            }
        }

        const now = nowIso();
        const annotation: WorkbenchAnnotation = {
            id,
            author: input.author,
            projectId,
            ...(inferCanvasIdFromAnchor(anchor, input.canvasId)
                ? { canvasId: inferCanvasIdFromAnchor(anchor, input.canvasId) }
                : {}),
            anchor,
            content,
            mode,
            status: "pending",
            ...(crops ? { crops } : {}),
            replies: [],
            createdAt: now,
            updatedAt: now,
        };

        store.annotations.push(annotation);
        await writeAnnotationsStore(projectDir, store);
        return { annotation };
    });
}

export async function getAnnotationDetail(
    projectDir: string,
    annotationId: string,
): Promise<WorkbenchAnnotationDetail> {
    if (!VALID_ANNOTATION_ID_RE.test(annotationId)) {
        throw new HttpError(400, `无效的批注 ID: ${annotationId}`);
    }
    const store = await readAnnotationsStore(projectDir);
    const annotation = store.annotations.find((item) => item.id === annotationId);
    if (!annotation) {
        throw new HttpError(404, `批注不存在: ${annotationId}`);
    }

    const paths = resolveAnchorPaths(projectDir, annotation);
    let targetNode: Record<string, unknown> | null = null;
    let targetCard: VideoCard | null = null;

    const anchor = annotation.anchor;
    const nodeId = "nodeId" in anchor ? anchor.nodeId : undefined;
    const canvasId = annotation.canvasId || ("canvasId" in anchor ? anchor.canvasId : undefined);
    let cardId = "cardId" in anchor ? anchor.cardId : undefined;

    if (canvasId && nodeId) {
        try {
            const { canvas } = await getCanvas(projectDir, canvasId);
            const found = (canvas.nodes as Record<string, unknown>[]).find((n) => n.id === nodeId);
            if (found) {
                targetNode = sanitizeNodeForDigest(found);
                const meta = found.metadata as Record<string, unknown> | undefined;
                if (!cardId && typeof meta?.studioCardId === "string") {
                    cardId = meta.studioCardId;
                }
            }
        } catch {
            // Canvas may have been deleted
        }
    }

    if (cardId) {
        try {
            const res = await getCard(projectDir, cardId);
            targetCard = res.card;
        } catch {
            // Card may have been deleted
        }
    }

    return {
        annotation,
        ...paths,
        targetNode,
        targetCard,
    };
}

export async function updateAnnotation(
    projectDir: string,
    annotationId: string,
    patch: {
        content?: string;
        status?: AnnotationStatus;
        agentSummary?: string;
        agentBatchId?: string;
        agentTouchedNodeIds?: string[];
        author?: string;
        reply?: { role?: "user" | "agent"; author?: string; message: string };
    },
): Promise<{ annotation: WorkbenchAnnotation }> {
    if (!VALID_ANNOTATION_ID_RE.test(annotationId)) {
        throw new HttpError(400, `无效的批注 ID: ${annotationId}`);
    }
    return withAnnotationLock(projectDir, async () => {
        const store = await readAnnotationsStore(projectDir);
        const idx = store.annotations.findIndex((item) => item.id === annotationId);
        if (idx === -1) {
            throw new HttpError(404, `批注不存在: ${annotationId}`);
        }

        const current = store.annotations[idx];
        const now = nowIso();
        const next: WorkbenchAnnotation = {
            ...current,
            replies: [...(current.replies || [])],
            updatedAt: now,
        };

        if (typeof patch.content === "string" && patch.content.trim()) {
            next.content = patch.content.trim();
        }
        if (patch.status !== undefined) {
            if (!VALID_STATUSES.has(patch.status)) {
                throw new HttpError(400, `无效的批注状态: ${String(patch.status)}`);
            }
            next.status = patch.status;
            if (patch.status === "resolved") {
                next.resolvedAt = now;
            } else {
                delete next.resolvedAt;
            }
        }
        if (typeof patch.agentSummary === "string") {
            next.agentSummary = patch.agentSummary;
        }
        if (typeof patch.agentBatchId === "string") {
            next.agentBatchId = patch.agentBatchId;
        }
        if (Array.isArray(patch.agentTouchedNodeIds)) {
            next.agentTouchedNodeIds = patch.agentTouchedNodeIds.filter((s) => typeof s === "string");
        }
        if (patch.reply && typeof patch.reply.message === "string" && patch.reply.message.trim()) {
            const name = patch.reply.author;
            const legacyRole = name === "user" || name === "agent" ? name : undefined;
            const role = patch.reply.role === "user" || patch.reply.role === "agent" ? patch.reply.role
                : legacyRole ?? (patch.author || name ? "user" : "agent");
            next.replies.push({
                id: `r_${Date.now()}_${crypto.randomBytes(2).toString("hex")}`,
                role,
                author: (!legacyRole && name) || patch.author || role,
                message: patch.reply.message.trim(),
                createdAt: now,
            });
        }

        store.annotations[idx] = next;
        await writeAnnotationsStore(projectDir, store);
        return { annotation: next };
    });
}

export async function deleteAnnotation(
    projectDir: string,
    annotationId: string,
): Promise<{ ok: true }> {
    if (!VALID_ANNOTATION_ID_RE.test(annotationId)) {
        throw new HttpError(400, `无效的批注 ID: ${annotationId}`);
    }
    return withAnnotationLock(projectDir, async () => {
        const store = await readAnnotationsStore(projectDir);
        const target = store.annotations.find((item) => item.id === annotationId);
        if (!target) {
            throw new HttpError(404, `批注不存在: ${annotationId}`);
        }

        store.annotations = store.annotations.filter((item) => item.id !== annotationId);
        await writeAnnotationsStore(projectDir, store);

        const cropPaths = [target.crops?.overviewRelPath, target.crops?.cropRelPath].filter(
            (rel): rel is string => Boolean(rel),
        );
        for (const rel of cropPaths) {
            try {
                const abs = resolveSafeInside(projectDir, rel);
                await fs.unlink(abs);
            } catch {
                // Ignore already-deleted crop files
            }
        }

        return { ok: true };
    });
}

export async function findPendingDirectAnnotation(
    projectDir: string,
    canvasId?: string,
): Promise<WorkbenchAnnotation | null> {
    const store = await readAnnotationsStore(projectDir);
    const matches = store.annotations
        .filter(
            (item) =>
                item.mode === "direct" &&
                item.status === "pending" &&
                (!canvasId || item.canvasId === canvasId),
        )
        .sort((a, b) => (a.createdAt || "").localeCompare(b.createdAt || ""));
    return matches[0] || null;
}

export async function buildContextDigest(
    studioRoot: string,
    projectDir: string,
    projectId: string,
    requestedCanvasId?: string,
): Promise<WorkbenchContextDigest> {
    let activeCanvas: CanvasDocument | null = null;
    if (requestedCanvasId) {
        activeCanvas = (await getCanvas(projectDir, requestedCanvasId)).canvas;
    } else {
        const last = await readLastLocation(studioRoot);
        if (last.projectId === projectId && last.canvasId) {
            try {
                activeCanvas = (await getCanvas(projectDir, last.canvasId)).canvas;
            } catch {
                activeCanvas = null;
            }
        }
        if (!activeCanvas) {
            const { canvases } = await listCanvases(projectDir);
            activeCanvas = canvases[0] || null;
        }
    }

    const store = await readAnnotationsStore(projectDir);
    const activeStatuses = new Set<AnnotationStatus>(["pending", "in_progress", "awaiting_review", "rejected"]);
    const activeItems = store.annotations
        .filter((item) => activeStatuses.has(item.status) && (!activeCanvas || !item.canvasId || item.canvasId === activeCanvas.id))
        .sort((a, b) => (a.createdAt || "").localeCompare(b.createdAt || ""));

    const recentResolved = store.annotations
        .filter((item) => item.status === "resolved")
        .sort((a, b) => (b.resolvedAt || b.updatedAt || "").localeCompare(a.resolvedAt || a.updatedAt || ""))
        .slice(0, 5)
        .map((item) => ({
            id: item.id,
            content: item.content,
            ...(item.agentSummary ? { agentSummary: item.agentSummary } : {}),
            ...(item.resolvedAt ? { resolvedAt: item.resolvedAt } : {}),
        }));

    const directNodeIds = new Set<string>();
    const directCardIds = new Set<string>();

    for (const item of activeItems) {
        const anchor = item.anchor;
        if ("nodeId" in anchor && anchor.nodeId) directNodeIds.add(anchor.nodeId);
        if ("cardId" in anchor && anchor.cardId) directCardIds.add(anchor.cardId);
    }

    const focusedNodes: Record<string, unknown>[] = [];
    const focusedConnections: unknown[] = [];

    if (activeCanvas) {
        const allNodes = activeCanvas.nodes as Record<string, unknown>[];
        const allConnections = activeCanvas.connections as Array<{ id?: string; fromNodeId?: string; toNodeId?: string }>;
        const neighborNodeIds = new Set<string>(directNodeIds);

        for (const conn of allConnections) {
            if (conn.fromNodeId && directNodeIds.has(conn.fromNodeId) && conn.toNodeId) {
                neighborNodeIds.add(conn.toNodeId);
            }
            if (conn.toNodeId && directNodeIds.has(conn.toNodeId) && conn.fromNodeId) {
                neighborNodeIds.add(conn.fromNodeId);
            }
        }

        for (const node of allNodes) {
            const id = typeof node.id === "string" ? node.id : "";
            if (!neighborNodeIds.has(id)) continue;
            focusedNodes.push(sanitizeNodeForDigest(node));
            const meta = node.metadata as Record<string, unknown> | undefined;
            if (typeof meta?.studioCardId === "string" && meta.studioCardId.trim()) {
                directCardIds.add(meta.studioCardId.trim());
            }
        }

        for (const conn of allConnections) {
            if (
                (conn.fromNodeId && neighborNodeIds.has(conn.fromNodeId)) ||
                (conn.toNodeId && neighborNodeIds.has(conn.toNodeId))
            ) {
                focusedConnections.push(conn);
            }
        }
    }

    const { cards } = await listCards(projectDir);
    const focusedCards = cards
        .filter((card) => directCardIds.has(card.id))
        .map((card) => ({
            id: card.id,
            ...(card.shotId ? { shotId: card.shotId } : {}),
            title: card.title,
            profileId: card.profileId,
            revision: card.revision,
            promptPrimary: card.promptPrimary,
            promptZhNote: card.promptZhNote,
            slots: card.slots,
            ...(card.adoptedCandidateId ? { adoptedCandidateId: card.adoptedCandidateId } : {}),
        }));

    return {
        projectId,
        canvas: activeCanvas
            ? {
                  id: activeCanvas.id,
                  title: activeCanvas.title,
                  revision: activeCanvas.revision,
                  totalNodeCount: activeCanvas.nodes.length,
                  totalConnectionCount: activeCanvas.connections.length,
              }
            : null,
        activeAnnotations: activeItems.map((annotation) => ({
            annotation,
            ...resolveAnchorPaths(projectDir, annotation),
        })),
        recentResolved,
        focusedNodes,
        focusedConnections,
        focusedCards,
    };
}
