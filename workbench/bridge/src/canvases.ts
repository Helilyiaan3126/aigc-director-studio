import crypto from "node:crypto";
import type { Dirent } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { atomicWriteJson, HttpError, nowIso, readJsonIfExists } from "./fs-utils.ts";
import type { CanvasDocument } from "./types.ts";

const VALID_CANVAS_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

export function validateCanvasId(canvasId: string): string {
    if (typeof canvasId !== "string" || !VALID_CANVAS_ID_RE.test(canvasId)) {
        throw new HttpError(400, `无效的画布 ID: ${String(canvasId)}`);
    }
    return canvasId;
}

function canvasFilePath(projectDir: string, canvasId: string): string {
    const safeId = validateCanvasId(canvasId);
    return path.join(projectDir, ".workbench", "canvases", `${safeId}.json`);
}

// Queue the whole read/modify/write operation, including undo history for ops.
const pendingWrites = new Map<string, Promise<unknown>>();

export async function withCanvasWrite<T>(
    projectDir: string,
    canvasId: string,
    write: () => Promise<T>,
): Promise<T> {
    return withFileWrite(canvasFilePath(projectDir, canvasId), write);
}

export async function withFileWrite<T>(filePath: string, write: () => Promise<T>): Promise<T> {
    const file = path.resolve(filePath);
    const key = process.platform === "win32" ? file.toLowerCase() : file;
    const previous = pendingWrites.get(key) ?? Promise.resolve();
    const current = previous.then(write, write);
    pendingWrites.set(key, current);
    try {
        return await current;
    } finally {
        if (pendingWrites.get(key) === current) pendingWrites.delete(key);
    }
}

function normalizeRevision(value: unknown, fallback = 1): number {
    return typeof value === "number" && Number.isFinite(value) && value >= 1
        ? Math.floor(value)
        : fallback;
}

function normalizeViewport(
    input: Partial<CanvasDocument["viewport"]> | undefined,
    fallback: { x: number; y: number; k: number } = { x: 0, y: 0, k: 1 },
): { x: number; y: number; k: number } {
    if (
        input &&
        typeof input.x === "number" &&
        Number.isFinite(input.x) &&
        typeof input.y === "number" &&
        Number.isFinite(input.y) &&
        typeof input.k === "number" &&
        Number.isFinite(input.k)
    ) {
        return { x: input.x, y: input.y, k: input.k };
    }
    return fallback;
}

function normalizeCanvasDoc(
    id: string,
    input: Partial<CanvasDocument>,
    existingCreatedAt?: string,
    forcedRevision?: number,
    fallbackViewport?: { x: number; y: number; k: number },
): CanvasDocument {
    const now = nowIso();
    return {
        id,
        title: typeof input.title === "string" && input.title.trim() ? input.title.trim() : "未命名画布",
        revision: forcedRevision ?? normalizeRevision(input.revision, 1),
        createdAt: existingCreatedAt || input.createdAt || now,
        updatedAt: now,
        nodes: Array.isArray(input.nodes) ? input.nodes : [],
        connections: Array.isArray(input.connections) ? input.connections : [],
        chatSessions: Array.isArray(input.chatSessions) ? input.chatSessions : [],
        activeChatId: typeof input.activeChatId === "string" ? input.activeChatId : null,
        backgroundMode: typeof input.backgroundMode === "string" ? input.backgroundMode : "dots",
        showImageInfo: typeof input.showImageInfo === "boolean" ? input.showImageInfo : true,
        viewport: normalizeViewport(input.viewport, fallbackViewport),
    };
}

function normalizeReadCanvas(doc: CanvasDocument): CanvasDocument {
    return {
        ...doc,
        revision: normalizeRevision(doc.revision, 1),
        nodes: Array.isArray(doc.nodes) ? doc.nodes : [],
        connections: Array.isArray(doc.connections) ? doc.connections : [],
        chatSessions: Array.isArray(doc.chatSessions) ? doc.chatSessions : [],
        activeChatId: typeof doc.activeChatId === "string" ? doc.activeChatId : null,
        backgroundMode: typeof doc.backgroundMode === "string" ? doc.backgroundMode : "dots",
        showImageInfo: typeof doc.showImageInfo === "boolean" ? doc.showImageInfo : true,
        viewport: normalizeViewport(doc.viewport),
    };
}

export async function listCanvases(projectDir: string): Promise<{ canvases: CanvasDocument[] }> {
    const dir = path.join(projectDir, ".workbench", "canvases");
    let entries: Dirent[];
    try {
        entries = await fs.readdir(dir, { withFileTypes: true });
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") {
            return { canvases: [] };
        }
        throw err;
    }

    const canvases: CanvasDocument[] = [];
    for (const entry of entries) {
        if (!entry.isFile() || entry.name.startsWith(".") || !entry.name.toLowerCase().endsWith(".json")) {
            continue;
        }
        const doc = await readJsonIfExists<CanvasDocument>(path.join(dir, entry.name));
        if (doc && doc.id) {
            canvases.push(normalizeReadCanvas(doc));
        }
    }

    canvases.sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));
    return { canvases };
}

export async function getCanvas(
    projectDir: string,
    canvasId: string,
): Promise<{ canvas: CanvasDocument }> {
    const doc = await readJsonIfExists<CanvasDocument>(canvasFilePath(projectDir, canvasId));
    if (!doc) {
        throw new HttpError(404, `画布不存在: ${canvasId}`);
    }
    return { canvas: normalizeReadCanvas(doc) };
}

export async function createCanvas(
    projectDir: string,
    payload: {
        title?: string;
        duplicateFromCanvasId?: string;
        canvas?: Partial<CanvasDocument>;
    } = {},
): Promise<{ canvas: CanvasDocument }> {
    let base: Partial<CanvasDocument> = payload.canvas ? { ...payload.canvas } : {};
    let defaultTitle = payload.title?.trim() || base.title?.trim() || "未命名画布";

    if (payload.duplicateFromCanvasId) {
        const { canvas: src } = await getCanvas(projectDir, payload.duplicateFromCanvasId);
        base = structuredClone(src);
        delete base.id;
        delete base.revision;
        delete base.createdAt;
        delete base.updatedAt;
        defaultTitle = payload.title?.trim() || `${src.title} (副本)`;
    }

    let id: string;
    if (!payload.duplicateFromCanvasId && typeof payload.canvas?.id === "string" && payload.canvas.id.trim()) {
        id = validateCanvasId(payload.canvas.id.trim());
    } else {
        id = `canvas_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
    }

    return withCanvasWrite(projectDir, id, async () => {
        const file = canvasFilePath(projectDir, id);
        if (await readJsonIfExists<CanvasDocument>(file)) {
            throw new HttpError(409, `画布已存在: ${id}`);
        }
        const doc = normalizeCanvasDoc(id, { ...base, title: defaultTitle }, undefined, 1);
        await atomicWriteJson(file, doc);
        return { canvas: doc };
    });
}

export async function saveCanvas(
    projectDir: string,
    canvasId: string,
    canvasInput: Partial<CanvasDocument>,
    options?: { expectedRevision?: number; author?: string },
): Promise<{ canvas: CanvasDocument }> {
    const safeId = validateCanvasId(canvasId);
    const filePath = canvasFilePath(projectDir, safeId);
    const existingRaw = await readJsonIfExists<CanvasDocument>(filePath);
    const existing = existingRaw ? normalizeReadCanvas(existingRaw) : null;

    if (
        existing &&
        options?.expectedRevision !== undefined &&
        options.expectedRevision !== existing.revision
    ) {
        throw new HttpError(
            409,
            `画布版本冲突 (expectedRevision=${options.expectedRevision}, current=${existing.revision})`,
            {
                currentRevision: existing.revision,
                expectedRevision: options.expectedRevision,
                author: existing.lastAuthor,
                canvas: existing,
            },
        );
    }

    const nextRevision = existing ? existing.revision + 1 : 1;
    const doc = normalizeCanvasDoc(
        safeId,
        canvasInput || {},
        existing?.createdAt,
        nextRevision,
        existing?.viewport,
    );
    doc.lastAuthor = options?.author;
    await atomicWriteJson(filePath, doc);
    return { canvas: doc };
}

export async function saveCanvasViewport(
    projectDir: string,
    canvasId: string,
    viewport: { x: number; y: number; k: number },
): Promise<{ ok: true; revision: number; viewport: { x: number; y: number; k: number } }> {
    if (
        !viewport ||
        typeof viewport.x !== "number" ||
        !Number.isFinite(viewport.x) ||
        typeof viewport.y !== "number" ||
        !Number.isFinite(viewport.y) ||
        typeof viewport.k !== "number" ||
        !Number.isFinite(viewport.k)
    ) {
        throw new HttpError(400, "无效的视口参数 viewport");
    }

    const safeId = validateCanvasId(canvasId);
    const filePath = canvasFilePath(projectDir, safeId);
    const existingRaw = await readJsonIfExists<CanvasDocument>(filePath);
    if (!existingRaw) {
        throw new HttpError(404, `画布不存在: ${safeId}`);
    }
    const existing = normalizeReadCanvas(existingRaw);
    const nextViewport = { x: viewport.x, y: viewport.y, k: viewport.k };
    const updated: CanvasDocument = {
        ...existing,
        viewport: nextViewport,
    };
    await atomicWriteJson(filePath, updated);
    return { ok: true, revision: existing.revision, viewport: nextViewport };
}

export async function deleteCanvas(
    projectDir: string,
    canvasId: string,
): Promise<{ ok: true }> {
    const filePath = canvasFilePath(projectDir, canvasId);
    try {
        await fs.unlink(filePath);
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") {
            throw new HttpError(404, `画布不存在: ${canvasId}`);
        }
        throw err;
    }
    return { ok: true };
}
