import crypto from "node:crypto";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

export class HttpError extends Error {
    status: number;
    payload?: unknown;

    constructor(status: number, message: string, payload?: unknown) {
        super(message);
        this.name = "HttpError";
        this.status = status;
        this.payload = payload;
    }
}

export function nowIso(): string {
    return new Date().toISOString();
}

export function sanitizeToken(s: string): string {
    const cleaned = s.trim().replace(/[^A-Za-z0-9_-]/g, "_");
    return cleaned || "item";
}

export function normalizeRelPath(p: string): string {
    let out = p.replace(/\\/g, "/");
    while (out.startsWith("./")) {
        out = out.slice(2);
    }
    out = out.replace(/^\/+/, "").replace(/\/+/g, "/");
    return out;
}

export function resolveSafeInside(rootDir: string, relPath: string): string {
    if (typeof relPath !== "string" || relPath.includes("\0")) {
        throw new HttpError(400, "非法路径：包含空字节或无效类型");
    }
    const trimmed = relPath.trim();
    if (!trimmed) {
        throw new HttpError(400, "非法路径：路径不能为空");
    }
    if (/^[A-Za-z]:/.test(trimmed) || trimmed.startsWith("\\\\") || trimmed.startsWith("//")) {
        throw new HttpError(400, `非法路径（禁止绝对或网络路径）: ${relPath}`);
    }

    const norm = normalizeRelPath(trimmed);
    const segments = norm.split("/");
    if (segments.some((seg) => seg === ".." || seg === "")) {
        // Allow trailing slash only if collapsed? Better reject empty segments except avoid false positive on single trailing slash
        const nonTrailing = norm.endsWith("/") ? norm.slice(0, -1).split("/") : segments;
        if (nonTrailing.some((seg) => seg === ".." || seg === "")) {
            throw new HttpError(400, `非法路径（禁止越界访问）: ${relPath}`);
        }
    }

    const resolvedRoot = path.resolve(rootDir);
    const resolvedTarget = path.resolve(resolvedRoot, norm);
    const relative = path.relative(resolvedRoot, resolvedTarget);
    if (
        !relative ||
        relative === ".." ||
        relative.startsWith(`..${path.sep}`) ||
        relative.startsWith("../") ||
        path.isAbsolute(relative)
    ) {
        throw new HttpError(400, `路径越界被拒绝: ${relPath}`);
    }

    return resolvedTarget;
}

export async function atomicWriteBytes(filePath: string, data: Uint8Array): Promise<void> {
    const dir = path.dirname(filePath);
    await fs.mkdir(dir, { recursive: true });
    const tmpPath = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(4).toString("hex")}`;
    try {
        await fs.writeFile(tmpPath, data);
        await fs.rename(tmpPath, filePath);
    } catch (err) {
        await fs.unlink(tmpPath).catch(() => {});
        throw err;
    }
}

export async function atomicWriteJson(filePath: string, data: unknown): Promise<void> {
    const json = `${JSON.stringify(data, null, 2)}\n`;
    await atomicWriteBytes(filePath, Buffer.from(json, "utf8"));
}

export async function readJsonIfExists<T>(filePath: string): Promise<T | null> {
    try {
        const raw = await fs.readFile(filePath, "utf8");
        const clean = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
        return JSON.parse(clean) as T;
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") {
            return null;
        }
        throw err;
    }
}

export async function sha256File(filePath: string): Promise<string> {
    return new Promise<string>((resolve, reject) => {
        const hash = crypto.createHash("sha256");
        const stream = createReadStream(filePath);
        stream.on("data", (chunk) => hash.update(chunk));
        stream.on("error", reject);
        stream.on("end", () => resolve(hash.digest("hex")));
    });
}

export function naturalCompare(a: string, b: string): number {
    return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
}
