import { CanvasNodeType, type CanvasNodeData, type CanvasNodeMetadata, type ViewportTransform } from "@/types/canvas";
import type { CanvasProject } from "@/stores/canvas/use-canvas-store";
import { projectFileUrl, resolveProjectMediaUrl, studioApi } from "./api";
import { getAuthorName, getClientId, getTabCanvasViewport, setTabCanvasViewport, subscribeClientId } from "./collab-identity";
import type { ProjectAsset } from "./types";

const DEFAULT_VIEWPORT: ViewportTransform = { x: 0, y: 0, k: 1 };
const DEFAULT_SAVE_DEBOUNCE_MS = 400;
export let WORKBENCH_CLIENT_ID = getClientId();
subscribeClientId(() => { WORKBENCH_CLIENT_ID = getClientId(); });

type SaveCallbacks = {
    onSaved?: (canvas: CanvasProject) => void;
    onConflict?: (serverCanvas: CanvasProject, author?: string) => void;
};

type PendingSave = {
    projectId: string;
    canvas: CanvasProject;
    baseRevision: number;
    callbacks?: SaveCallbacks;
    timer?: ReturnType<typeof setTimeout>;
    conflict?: { serverCanvas: CanvasProject; author?: string };
};

const pendingSaves = new Map<string, PendingSave>();
const inFlight = new Map<string, Promise<void>>();
const knownRevisions = new Map<string, number>();

function isTransientOrBase64Url(value: unknown): value is string {
    return typeof value === "string" && (value.startsWith("blob:") || value.startsWith("data:"));
}

function sanitizeNodeForBridge(node: CanvasNodeData): CanvasNodeData {
    const metadata = node.metadata;
    if (!metadata?.studioAssetRelPath) return node;

    let changed = false;
    const nextMeta: CanvasNodeMetadata = { ...metadata };

    if (node.type !== CanvasNodeType.Text && isTransientOrBase64Url(nextMeta.content)) {
        nextMeta.content = "";
        changed = true;
    }

    if (Array.isArray(nextMeta.images)) {
        let imagesChanged = false;
        const nextImages = nextMeta.images.map((image) => {
            if (!isTransientOrBase64Url(image.content)) return image;
            imagesChanged = true;
            return { ...image, content: "" };
        });
        if (imagesChanged) {
            nextMeta.images = nextImages;
            changed = true;
        }
    }

    return changed ? { ...node, metadata: nextMeta } : node;
}

/**
 * Strip transient blob URLs and inline base64 payloads from nodes linked to
 * Studio project assets so saved canvas JSON stays portable and lightweight.
 */
export function sanitizeCanvasForBridge(canvas: CanvasProject): CanvasProject {
    return {
        ...canvas,
        nodes: Array.isArray(canvas.nodes) ? canvas.nodes.map(sanitizeNodeForBridge) : [],
    };
}

function resolveMediaNode(node: CanvasNodeData): CanvasNodeData {
    const meta = node.metadata;
    if (!meta || (node.type !== CanvasNodeType.Image && node.type !== CanvasNodeType.Video && node.type !== CanvasNodeType.Audio)) return node;
    const resolveContent = (content?: string, relPath = meta.studioAssetRelPath, projectId = meta.studioProjectId) =>
        content ? resolveProjectMediaUrl(content) : projectId && relPath ? projectFileUrl(projectId, relPath) : "";
    return {
        ...node,
        metadata: {
            ...meta,
            content: resolveContent(meta.content),
            ...(meta.images && { images: meta.images.map((image) => ({
                ...image,
                content: resolveContent(image.content, image.studioAssetRelPath, image.studioProjectId),
            })) }),
        },
    };
}

export function normalizeBridgeCanvas(source: Partial<CanvasProject>): CanvasProject {
    const now = new Date().toISOString();
    const revision =
        typeof source.revision === "number" && Number.isFinite(source.revision) && source.revision >= 1
            ? Math.floor(source.revision)
            : 1;
    return {
        id: source.id || `canvas_${Date.now()}`,
        title: source.title || "未命名画布",
        revision,
        createdAt: source.createdAt || now,
        updatedAt: source.updatedAt || now,
        nodes: Array.isArray(source.nodes) ? source.nodes.map(resolveMediaNode) : [],
        connections: Array.isArray(source.connections) ? source.connections : [],
        chatSessions: Array.isArray(source.chatSessions) ? source.chatSessions : [],
        activeChatId: typeof source.activeChatId === "string" ? source.activeChatId : null,
        backgroundMode: source.backgroundMode || "lines",
        showImageInfo: typeof source.showImageInfo === "boolean" ? source.showImageInfo : false,
        viewport:
            source.viewport &&
            typeof source.viewport.x === "number" &&
            typeof source.viewport.y === "number" &&
            typeof source.viewport.k === "number"
                ? source.viewport
                : DEFAULT_VIEWPORT,
    };
}

function saveKey(projectId: string, canvasId: string): string {
    return `${projectId}:${canvasId}`;
}

export function recordCanvasRevision(projectId: string, canvasId: string, revision?: number): void {
    if (typeof revision === "number" && Number.isFinite(revision) && revision >= 1) {
        knownRevisions.set(saveKey(projectId, canvasId), Math.floor(revision));
    }
}

export async function loadCanvasesFromBridge(projectId: string): Promise<CanvasProject[]> {
    const res = await studioApi.listCanvases<Partial<CanvasProject>>(projectId);
    return (res.canvases || []).map((item) => {
        const normalized = normalizeBridgeCanvas(item);
        normalized.viewport = getTabCanvasViewport(projectId, normalized.id) ?? normalized.viewport;
        recordCanvasRevision(projectId, normalized.id, normalized.revision);
        return normalized;
    });
}

export function getPendingCanvasSave(projectId: string, canvasId: string) {
    return pendingSaves.get(saveKey(projectId, canvasId));
}

export function hasPendingCanvasSave(canvasId: string, projectId?: string): boolean {
    if (projectId) return pendingSaves.has(saveKey(projectId, canvasId));
    return Array.from(pendingSaves.values()).some((entry) => entry.canvas.id === canvasId);
}

export const isCanvasDirty = hasPendingCanvasSave;

export function pauseForCanvasConflict(projectId: string, canvas: CanvasProject, author?: string) {
    const entry = getPendingCanvasSave(projectId, canvas.id);
    if (!entry) return;
    if ((entry.conflict?.serverCanvas.revision ?? 0) > (canvas.revision ?? 0)) return;
    clearTimeout(entry.timer);
    entry.conflict = { serverCanvas: canvas, author: author ?? entry.conflict?.author };
}

async function saveSnapshot(key: string, entry: PendingSave) {
    const snapshot = entry.canvas;
    // Viewports belong to the tab. Omitting this field preserves the Bridge's legacy default.
    const { viewport: _viewport, ...content } = sanitizeCanvasForBridge(snapshot);
    try {
        const { canvas } = await studioApi.saveCanvas<Partial<CanvasProject>>(entry.projectId, snapshot.id, content, {
            expectedRevision: entry.baseRevision,
            clientId: getClientId(),
            source: "ui",
            author: getAuthorName(),
        });
        if (pendingSaves.get(key) !== entry || entry.conflict) return;
        const saved = normalizeBridgeCanvas(canvas);
        entry.baseRevision = saved.revision ?? entry.baseRevision;
        recordCanvasRevision(entry.projectId, saved.id, saved.revision);
        if (entry.canvas === snapshot) pendingSaves.delete(key);
        entry.callbacks?.onSaved?.(saved);
    } catch (err) {
        if (pendingSaves.get(key) !== entry) return;
        const error = err as { status?: number; payload?: { detail?: { canvas?: Partial<CanvasProject>; author?: string } } };
        if (error.status !== 409) throw err;
        const detail = error.payload?.detail;
        const remote = detail?.canvas ?? (await studioApi.getCanvas<Partial<CanvasProject>>(entry.projectId, snapshot.id)).canvas;
        if (pendingSaves.get(key) !== entry) return;
        const server = normalizeBridgeCanvas(remote);
        pauseForCanvasConflict(entry.projectId, server, detail?.author);
        if (entry.conflict) entry.callbacks?.onConflict?.(entry.conflict.serverCanvas, entry.conflict.author);
    }
}

export function scheduleCanvasSave(
    projectId: string,
    canvas: CanvasProject,
    delayMs = DEFAULT_SAVE_DEBOUNCE_MS,
    callbacks?: SaveCallbacks,
): void {
    const key = saveKey(projectId, canvas.id);
    const entry = pendingSaves.get(key) ?? {
        projectId,
        canvas,
        baseRevision: canvas.revision ?? knownRevisions.get(key) ?? 1,
    };
    clearTimeout(entry.timer);
    entry.canvas = canvas;
    if (callbacks) entry.callbacks = callbacks;
    pendingSaves.set(key, entry);
    if (entry.conflict) {
        entry.callbacks?.onConflict?.(entry.conflict.serverCanvas, entry.conflict.author);
        return;
    }
    if (!inFlight.has(key)) {
        entry.timer = setTimeout(() => {
            void flushCanvasSave(projectId, canvas.id).catch((err) => {
                console.warn("[studio-ext] Failed to save canvas to Bridge:", err);
            });
        }, delayMs);
    }
}

export const debouncedSaveCanvasToBridge = scheduleCanvasSave;
export function debouncedSaveViewportToBridge(projectId: string, canvasId: string, viewport: ViewportTransform, _delayMs?: number) {
    setTabCanvasViewport(projectId, canvasId, viewport);
}
export const readCachedViewport = getTabCanvasViewport;

export function cancelCanvasSave(projectId: string, canvasId: string): void {
    const key = saveKey(projectId, canvasId);
    clearTimeout(pendingSaves.get(key)?.timer);
    pendingSaves.delete(key);
}

export async function flushCanvasSave(projectId: string, canvasId: string): Promise<void> {
    const key = saveKey(projectId, canvasId);
    for (;;) {
        const active = inFlight.get(key);
        if (active) {
            await active;
            continue;
        }
        const entry = pendingSaves.get(key);
        if (!entry || entry.conflict) return;
        clearTimeout(entry.timer);
        const request = saveSnapshot(key, entry).finally(() => inFlight.delete(key));
        inFlight.set(key, request);
        await request;
    }
}

export async function flushPendingCanvasSaves(): Promise<void> {
    await Promise.all(Array.from(pendingSaves.values(), async ({ projectId, canvas }) => {
        try {
            await flushCanvasSave(projectId, canvas.id);
        } catch (err) {
            console.warn("[studio-ext] Failed to flush canvas save to Bridge:", err);
        }
    }));
}

export function resolveStudioAssetNodeMetadata(
    projectId: string,
    asset: Pick<ProjectAsset, "relPath" | "kind" | "sizeBytes" | "textPreview">,
    cacheBust?: string | number,
): CanvasNodeMetadata {
    return {
        studioAssetRelPath: asset.relPath,
        studioProjectId: projectId,
        content: projectFileUrl(projectId, asset.relPath, cacheBust),
        status: "success",
        ...(typeof asset.sizeBytes === "number" ? { bytes: asset.sizeBytes } : {}),
    };
}
