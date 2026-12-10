import type { Dirent } from "node:fs";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import {
    atomicWriteBytes,
    HttpError,
    normalizeRelPath,
    readJsonIfExists,
    resolveSafeInside,
} from "./fs-utils.ts";
import type { AssetKind, AssetTreeNode, ProjectAsset, VideoCard } from "./types.ts";

const ALLOWED_ROOTS = new Set(["assets", "docs", "outputs", "style_refs", "characters", "script"] as const);
type AllowedRoot = "assets" | "docs" | "outputs" | "style_refs" | "characters" | "script";

const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".svg", ".avif"]);
const VIDEO_EXTS = new Set([".mp4", ".mov", ".mkv", ".webm", ".avi"]);
const AUDIO_EXTS = new Set([".mp3", ".wav", ".ogg", ".flac", ".aac", ".m4a"]);
const TEXT_EXTS = new Set([".md", ".txt", ".json", ".yaml", ".yml", ".csv", ".srt"]);
const PREVIEW_TEXT_EXTS = new Set([".md", ".txt", ".json"]);

const MIME_MAP: Record<string, string> = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".bmp": "image/bmp",
    ".svg": "image/svg+xml",
    ".avif": "image/avif",
    ".mp4": "video/mp4",
    ".mov": "video/quicktime",
    ".mkv": "video/x-matroska",
    ".webm": "video/webm",
    ".avi": "video/x-msvideo",
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".ogg": "audio/ogg",
    ".flac": "audio/flac",
    ".aac": "audio/aac",
    ".m4a": "audio/mp4",
    ".json": "application/json; charset=utf-8",
    ".md": "text/markdown; charset=utf-8",
    ".txt": "text/plain; charset=utf-8",
    ".yaml": "text/yaml; charset=utf-8",
    ".yml": "text/yaml; charset=utf-8",
    ".csv": "text/csv; charset=utf-8",
    ".srt": "text/plain; charset=utf-8",
    ".pdf": "application/pdf",
};

export function classifyAssetKind(ext: string): AssetKind {
    const lower = ext.toLowerCase();
    if (IMAGE_EXTS.has(lower)) return "image";
    if (VIDEO_EXTS.has(lower)) return "video";
    if (AUDIO_EXTS.has(lower)) return "audio";
    if (TEXT_EXTS.has(lower)) return "text";
    return "other";
}

export function getMimeType(filePath: string): string {
    const ext = path.extname(filePath).toLowerCase();
    return MIME_MAP[ext] || "application/octet-stream";
}

function assertAllowedAssetRelPath(relPath: string): { norm: string; rootDir: AllowedRoot } {
    const norm = normalizeRelPath(relPath).replace(/\/+$/, "");
    const first = norm.split("/")[0];
    if (!ALLOWED_ROOTS.has(first as AllowedRoot)) {
        throw new HttpError(400, `资产路径必须位于允许的目录（assets/、docs/、outputs/、style_refs/、characters/、script/）下: ${relPath}`);
    }
    return { norm, rootDir: first as AllowedRoot };
}

function sanitizeFilename(filename: string): string {
    if (
        typeof filename !== "string" ||
        filename.includes("\0") ||
        filename.includes("/") ||
        filename.includes("\\") ||
        filename.includes("..")
    ) {
        throw new HttpError(400, `非法文件名: ${String(filename)}`);
    }
    const trimmed = filename.trim();
    if (!trimmed || trimmed === "." || trimmed === ".." || trimmed.startsWith(".")) {
        throw new HttpError(400, `非法文件名: ${String(filename)}`);
    }
    const cleaned = trimmed.replace(/[<>:"|?*]/g, "_");
    if (!cleaned || cleaned === "." || cleaned === "..") {
        throw new HttpError(400, `非法文件名: ${String(filename)}`);
    }
    return cleaned;
}

export async function buildAssetReferenceMap(projectDir: string): Promise<Map<string, string[]>> {
    const cardsDir = path.join(projectDir, ".workbench", "cards");
    const refMap = new Map<string, string[]>();
    let entries: Dirent[];
    try {
        entries = await fs.readdir(cardsDir, { withFileTypes: true });
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return refMap;
        throw err;
    }

    for (const entry of entries) {
        if (!entry.isFile() || entry.name.startsWith(".") || !entry.name.toLowerCase().endsWith(".json")) {
            continue;
        }
        const card = await readJsonIfExists<VideoCard>(path.join(cardsDir, entry.name));
        if (!card || !card.id) continue;
        const slots = card.slots || {};
        for (const rawRel of Object.values(slots)) {
            if (typeof rawRel !== "string" || !rawRel.trim()) continue;
            const norm = normalizeRelPath(rawRel.trim());
            const list = refMap.get(norm) || [];
            if (!list.includes(card.id)) {
                list.push(card.id);
                refMap.set(norm, list);
            }
        }
    }
    return refMap;
}

async function readTextPreview(absPath: string): Promise<string | undefined> {
    let handle: fs.FileHandle | undefined;
    try {
        handle = await fs.open(absPath, "r");
        const buf = Buffer.alloc(4096);
        const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
        return buf.subarray(0, bytesRead).toString("utf8").slice(0, 1000);
    } catch {
        return undefined;
    } finally {
        await handle?.close().catch(() => {});
    }
}

async function buildAssetRecord(
    absPath: string,
    relPath: string,
    rootDir: AllowedRoot,
    refMap: Map<string, string[]>,
): Promise<ProjectAsset> {
    const st = await fs.stat(absPath);
    const name = path.posix.basename(relPath);
    const ext = path.posix.extname(name).toLowerCase();
    const folderRelPath = path.posix.dirname(relPath);
    const kind = classifyAssetKind(ext);
    let textPreview: string | undefined;
    if (
        (rootDir === "docs" || rootDir === "assets" || rootDir === "style_refs" || rootDir === "script") &&
        PREVIEW_TEXT_EXTS.has(ext)
    ) {
        textPreview = await readTextPreview(absPath);
    }
    return {
        relPath,
        name,
        rootDir,
        folderRelPath,
        kind,
        ext,
        sizeBytes: st.size,
        updatedAt: st.mtime.toISOString(),
        referencedByCardIds: refMap.get(relPath) || [],
        ...(textPreview !== undefined ? { textPreview } : {}),
    };
}

async function scanDirectoryTree(
    absDir: string,
    relDir: string,
    rootDir: AllowedRoot,
    refMap: Map<string, string[]>,
    assetsOut: ProjectAsset[],
): Promise<AssetTreeNode | null> {
    let entries: Dirent[];
    try {
        entries = await fs.readdir(absDir, { withFileTypes: true });
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw err;
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));
    const children: AssetTreeNode[] = [];
    let fileCount = 0;

    for (const entry of entries) {
        if (entry.name.startsWith(".")) continue;
        const childAbs = path.join(absDir, entry.name);
        const childRel = `${relDir}/${entry.name}`;
        if (entry.isDirectory()) {
            const childNode = await scanDirectoryTree(childAbs, childRel, rootDir, refMap, assetsOut);
            if (childNode) {
                children.push(childNode);
                fileCount += childNode.fileCount;
            }
        } else if (entry.isFile()) {
            const asset = await buildAssetRecord(childAbs, childRel, rootDir, refMap);
            assetsOut.push(asset);
            fileCount += 1;
        }
    }

    return {
        name: path.posix.basename(relDir),
        relPath: relDir,
        children,
        fileCount,
    };
}

export async function listAssets(
    projectDir: string,
    projectId: string,
): Promise<{ projectId: string; tree: AssetTreeNode[]; assets: ProjectAsset[] }> {
    const refMap = await buildAssetReferenceMap(projectDir);
    const tree: AssetTreeNode[] = [];
    const assets: ProjectAsset[] = [];

    for (const rootDir of ["assets", "docs", "outputs", "style_refs", "characters", "script"] as const) {
        const node = await scanDirectoryTree(
            path.join(projectDir, rootDir),
            rootDir,
            rootDir,
            refMap,
            assets,
        );
        if (node) {
            tree.push(node);
        }
    }

    return { projectId, tree, assets };
}

export async function uploadAsset(
    projectDir: string,
    dir: string,
    filename: string,
    bytes: Uint8Array,
): Promise<{ asset: ProjectAsset }> {
    const { norm: normDir, rootDir } = assertAllowedAssetRelPath(dir);
    resolveSafeInside(projectDir, normDir);
    const safeName = sanitizeFilename(filename);
    const relPath = normalizeRelPath(`${normDir}/${safeName}`);
    const absPath = resolveSafeInside(projectDir, relPath);

    await atomicWriteBytes(absPath, bytes);
    const refMap = await buildAssetReferenceMap(projectDir);
    const asset = await buildAssetRecord(absPath, relPath, rootDir, refMap);
    return { asset };
}

export async function replaceAsset(
    projectDir: string,
    relPath: string,
    bytes: Uint8Array,
): Promise<{ asset: ProjectAsset; affectedCardIds: string[] }> {
    const { norm, rootDir } = assertAllowedAssetRelPath(relPath);
    if (!norm.includes("/")) {
        throw new HttpError(400, `目标必须是具体文件路径: ${relPath}`);
    }
    const absPath = resolveSafeInside(projectDir, norm);

    try {
        const st = await fs.stat(absPath);
        if (!st.isFile()) {
            throw new HttpError(404, `资产文件不存在: ${norm}`);
        }
    } catch (err) {
        if (err instanceof HttpError) throw err;
        if ((err as NodeJS.ErrnoException).code === "ENOENT") {
            throw new HttpError(404, `资产文件不存在: ${norm}`);
        }
        throw err;
    }

    await atomicWriteBytes(absPath, bytes);
    const refMap = await buildAssetReferenceMap(projectDir);
    const asset = await buildAssetRecord(absPath, norm, rootDir, refMap);
    return {
        asset,
        affectedCardIds: asset.referencedByCardIds,
    };
}

export async function deleteAsset(
    projectDir: string,
    relPath: string,
): Promise<{ ok: true; relPath: string; affectedCardIds: string[] }> {
    const { norm } = assertAllowedAssetRelPath(relPath);
    if (!norm.includes("/")) {
        throw new HttpError(400, `目标必须是具体文件路径: ${relPath}`);
    }
    const absPath = resolveSafeInside(projectDir, norm);

    try {
        const st = await fs.stat(absPath);
        if (!st.isFile()) {
            throw new HttpError(404, `资产文件不存在: ${norm}`);
        }
    } catch (err) {
        if (err instanceof HttpError) throw err;
        if ((err as NodeJS.ErrnoException).code === "ENOENT") {
            throw new HttpError(404, `资产文件不存在: ${norm}`);
        }
        throw err;
    }

    const refMap = await buildAssetReferenceMap(projectDir);
    const affectedCardIds = refMap.get(norm) || [];
    await fs.unlink(absPath);

    return {
        ok: true,
        relPath: norm,
        affectedCardIds,
    };
}

export async function streamFileWithRange(
    req: IncomingMessage,
    res: ServerResponse,
    absPath: string,
    immutable = false,
): Promise<void> {
    let st;
    try {
        st = await fs.stat(absPath);
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") {
            throw new HttpError(404, "文件不存在");
        }
        throw err;
    }
    if (!st.isFile()) {
        throw new HttpError(404, "文件不存在");
    }

    const size = st.size;
    const mime = getMimeType(absPath);
    const rangeHeader = req.headers.range;
    const isHead = req.method === "HEAD";

    const tag = `"${size}-${Math.trunc(st.mtimeMs)}"`;
    res.setHeader("ETag", `W/${tag}`);
    res.setHeader("Cache-Control", immutable ? "public, max-age=31536000, immutable" : "private, no-cache");
    const validators = req.headers["if-none-match"]?.split(",").map(value => value.trim());
    if (validators?.some(value => value === "*" || value.replace(/^W\//, "") === tag)) {
        res.writeHead(304);
        res.end();
        return;
    }

    if (rangeHeader) {
        const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
        if (!match) {
            res.writeHead(416, {
                "Content-Range": `bytes */${size}`,
                "Cache-Control": "no-store",
            });
            res.end();
            return;
        }

        let start: number;
        let end: number;
        if (match[1] === "" && match[2] === "") {
            res.writeHead(416, { "Content-Range": `bytes */${size}`, "Cache-Control": "no-store" });
            res.end();
            return;
        } else if (match[1] === "") {
            const suffix = Number(match[2]);
            if (!Number.isFinite(suffix) || suffix <= 0 || size === 0) {
                res.writeHead(416, { "Content-Range": `bytes */${size}`, "Cache-Control": "no-store" });
                res.end();
                return;
            }
            start = Math.max(0, size - suffix);
            end = size - 1;
        } else {
            start = Number(match[1]);
            end = match[2] === "" ? size - 1 : Math.min(Number(match[2]), size - 1);
        }

        if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= size || start > end) {
            res.writeHead(416, {
                "Content-Range": `bytes */${size}`,
                "Cache-Control": "no-store",
            });
            res.end();
            return;
        }

        const chunkLen = end - start + 1;
        res.writeHead(206, {
            "Content-Type": mime,
            "Content-Length": String(chunkLen),
            "Content-Range": `bytes ${start}-${end}/${size}`,
            "Accept-Ranges": "bytes",
        });
        if (isHead) {
            res.end();
            return;
        }
        createReadStream(absPath, { start, end }).pipe(res);
        return;
    }

    res.writeHead(200, {
        "Content-Type": mime,
        "Content-Length": String(size),
        "Accept-Ranges": "bytes",
    });
    if (isHead) {
        res.end();
        return;
    }
    createReadStream(absPath).pipe(res);
}
