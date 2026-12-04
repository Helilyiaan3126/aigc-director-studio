import { CanvasNodeType, type CanvasNodeData, type CanvasNodeMetadata, type ViewportTransform } from "@/types/canvas";
import type { CanvasProject } from "@/stores/canvas/use-canvas-store";
import { projectFileUrl, resolveProjectMediaUrl, studioApi } from "./api";
import type { ProjectAsset } from "./types";

const DEFAULT_VIEWPORT: ViewportTransform = { x: 0, y: 0, k: 1 };
const DEFAULT_SAVE_DEBOUNCE_MS = 400;
const VIEWPORT_CACHE_PREFIX = "aigc-workbench:viewport:";

export const WORKBENCH_CLIENT_ID = `web_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

type SaveCallbacks = {
    onSaved?: (canvas: CanvasProject) => void;
    onConflict?: (serverCanvas: CanvasProject) => void;
};

type PendingSaveEntry = {
    timer: ReturnType<typeof setTimeout>;
    projectId: string;
    canvas: CanvasProject;
    callbacks?: SaveCallbacks;
};

type PendingViewportEntry = {
    timer: ReturnType<typeof setTimeout>;
    projectId: string;
    canvasId: string;
    viewport: ViewportTransform;
};

const pendingSaves = new Map<string, PendingSaveEntry>();
const pendingViewports = new Map<string, PendingViewportEntry>();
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
        recordCanvasRevision(projectId, normalized.id, normalized.revision);
        return normalized;
    });
}

async function performCanvasSave(
    projectId: string,
    canvas: CanvasProject,
    callbacks?: SaveCallbacks,
): Promise<void> {
    const key = saveKey(projectId, canvas.id);
    const expectedRevision = knownRevisions.get(key) ?? canvas.revision;
    try {
        const res = await studioApi.saveCanvas<Partial<CanvasProject>>(projectId, canvas.id, canvas, {
            ...(expectedRevision ? { expectedRevision } : {}),
            clientId: WORKBENCH_CLIENT_ID,
            source: "ui",
        });
        const saved = normalizeBridgeCanvas(res.canvas);
        recordCanvasRevision(projectId, saved.id, saved.revision);
        callbacks?.onSaved?.(saved);
    } catch (err) {
        const apiErr = err as Error & { status?: number; payload?: { detail?: { canvas?: Partial<CanvasProject> } } };
        if (apiErr.status === 409) {
            let serverRaw = apiErr.payload?.detail?.canvas;
            if (!serverRaw) {
                try {
                    const latest = await studioApi.getCanvas<Partial<CanvasProject>>(projectId, canvas.id);
                    serverRaw = latest.canvas;
                } catch {
                    // Ignore secondary fetch errors
                }
            }
            if (serverRaw) {
                const serverCanvas = normalizeBridgeCanvas(serverRaw);
                recordCanvasRevision(projectId, serverCanvas.id, serverCanvas.revision);
                callbacks?.onConflict?.(serverCanvas);
                return;
            }
        }
        throw err;
    }
}

export function debouncedSaveCanvasToBridge(
    projectId: string,
    canvas: CanvasProject,
    delayMs = DEFAULT_SAVE_DEBOUNCE_MS,
    callbacks?: SaveCallbacks,
): void {
    const key = saveKey(projectId, canvas.id);
    const existing = pendingSaves.get(key);
    if (existing) clearTimeout(existing.timer);

    const sanitized = sanitizeCanvasForBridge(canvas);
    const timer = setTimeout(() => {
        pendingSaves.delete(key);
        void performCanvasSave(projectId, sanitized, callbacks).catch((err) => {
            console.warn("[studio-ext] Failed to save canvas to Bridge:", err);
        });
    }, delayMs);

    pendingSaves.set(key, { timer, projectId, canvas: sanitized, callbacks });
}

export function debouncedSaveViewportToBridge(
    projectId: string,
    canvasId: string,
    viewport: ViewportTransform,
    delayMs = 500,
): void {
    const key = saveKey(projectId, canvasId);
    if (typeof window !== "undefined") {
        try {
            window.localStorage.setItem(`${VIEWPORT_CACHE_PREFIX}${key}`, JSON.stringify(viewport));
        } catch {
            // Ignore localStorage quota issues
        }
    }
    const existing = pendingViewports.get(key);
    if (existing) clearTimeout(existing.timer);

    const timer = setTimeout(() => {
        pendingViewports.delete(key);
        void studioApi.saveCanvasViewport(projectId, canvasId, viewport).catch((err) => {
            console.warn("[studio-ext] Failed to save viewport to Bridge:", err);
        });
    }, delayMs);

    pendingViewports.set(key, { timer, projectId, canvasId, viewport });
}

export function readCachedViewport(projectId: string, canvasId: string): ViewportTransform | null {
    if (typeof window === "undefined") return null;
    try {
        const raw = window.localStorage.getItem(`${VIEWPORT_CACHE_PREFIX}${saveKey(projectId, canvasId)}`);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as Partial<ViewportTransform>;
        if (typeof parsed.x === "number" && typeof parsed.y === "number" && typeof parsed.k === "number") {
            return { x: parsed.x, y: parsed.y, k: parsed.k };
        }
    } catch {
        return null;
    }
    return null;
}

export function cancelCanvasSave(projectId: string, canvasId: string): void {
    const key = saveKey(projectId, canvasId);
    const existing = pendingSaves.get(key);
    if (existing) {
        clearTimeout(existing.timer);
        pendingSaves.delete(key);
    }
    const existingViewport = pendingViewports.get(key);
    if (existingViewport) {
        clearTimeout(existingViewport.timer);
        pendingViewports.delete(key);
    }
}

export async function flushCanvasSave(projectId: string, canvasId: string): Promise<void> {
    const key = saveKey(projectId, canvasId);
    const existing = pendingSaves.get(key);
    if (existing) {
        clearTimeout(existing.timer);
        pendingSaves.delete(key);
        await performCanvasSave(existing.projectId, existing.canvas, existing.callbacks);
    }
    const existingViewport = pendingViewports.get(key);
    if (existingViewport) {
        clearTimeout(existingViewport.timer);
        pendingViewports.delete(key);
        await studioApi.saveCanvasViewport(existingViewport.projectId, existingViewport.canvasId, existingViewport.viewport);
    }
}

export async function flushPendingCanvasSaves(): Promise<void> {
    const entries = [...pendingSaves.values()];
    pendingSaves.clear();
    const viewportEntries = [...pendingViewports.values()];
    pendingViewports.clear();
    await Promise.all([
        ...entries.map(async (entry) => {
            clearTimeout(entry.timer);
            try {
                await performCanvasSave(entry.projectId, entry.canvas, entry.callbacks);
            } catch (err) {
                console.warn("[studio-ext] Failed to flush canvas save to Bridge:", err);
            }
        }),
        ...viewportEntries.map(async (entry) => {
            clearTimeout(entry.timer);
            try {
                await studioApi.saveCanvasViewport(entry.projectId, entry.canvasId, entry.viewport);
            } catch (err) {
                console.warn("[studio-ext] Failed to flush viewport save to Bridge:", err);
            }
        }),
    ]);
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
