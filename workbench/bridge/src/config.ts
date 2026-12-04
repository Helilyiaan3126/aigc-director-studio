import fsSync from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { atomicWriteJson, readJsonIfExists } from "./fs-utils.ts";

export type WorkbenchUserConfig = {
    studioRoot?: string;
};

export type WorkbenchLastLocation = {
    projectId: string | null;
    canvasId: string | null;
    updatedAt?: string;
};

export function getUserConfigPath(homeDir = os.homedir()): string {
    return path.join(homeDir, ".aigc-workbench", "config.json");
}

function readUserConfigStudioRootSync(configPath: string): string | undefined {
    try {
        if (!fsSync.existsSync(configPath)) return undefined;
        const raw = fsSync.readFileSync(configPath, "utf8");
        const clean = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
        const parsed = JSON.parse(clean) as WorkbenchUserConfig;
        if (typeof parsed?.studioRoot === "string" && parsed.studioRoot.trim()) {
            return parsed.studioRoot.trim();
        }
    } catch {
        return undefined;
    }
    return undefined;
}

export function resolveStudioRoot(
    explicit?: string,
    options?: {
        envStudioRoot?: string;
        homeDir?: string;
        platform?: NodeJS.Platform;
    },
): string {
    if (explicit && explicit.trim()) {
        return path.resolve(explicit.trim());
    }

    const envRoot = options && "envStudioRoot" in options ? options.envStudioRoot : process.env.STUDIO_ROOT;
    if (envRoot && envRoot.trim()) {
        return path.resolve(envRoot.trim());
    }

    const homeDir = options?.homeDir || os.homedir();
    const fromUserConfig = readUserConfigStudioRootSync(getUserConfigPath(homeDir));
    if (fromUserConfig) {
        return path.resolve(fromUserConfig);
    }

    return path.join(homeDir, "AIGC-Studio");
}

export async function ensureStudioRootInitialized(studioRoot: string): Promise<void> {
    const resolved = path.resolve(studioRoot);
    await fs.mkdir(path.join(resolved, "projects"), { recursive: true });
    const studioJsonPath = path.join(resolved, "studio.json");
    try {
        await fs.access(studioJsonPath);
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") {
            await atomicWriteJson(studioJsonPath, {
                studio_root: resolved,
                active_project: null,
            });
        } else {
            throw err;
        }
    }
}

export async function readLastLocation(studioRoot: string): Promise<WorkbenchLastLocation> {
    const filePath = path.join(path.resolve(studioRoot), ".workbench-last.json");
    const existing = await readJsonIfExists<WorkbenchLastLocation>(filePath);
    if (!existing) {
        return { projectId: null, canvasId: null };
    }
    return {
        projectId: typeof existing.projectId === "string" && existing.projectId.trim() ? existing.projectId.trim() : null,
        canvasId: typeof existing.canvasId === "string" && existing.canvasId.trim() ? existing.canvasId.trim() : null,
        ...(typeof existing.updatedAt === "string" ? { updatedAt: existing.updatedAt } : {}),
    };
}

export async function writeLastLocation(
    studioRoot: string,
    location: { projectId?: string | null; canvasId?: string | null },
): Promise<WorkbenchLastLocation> {
    const filePath = path.join(path.resolve(studioRoot), ".workbench-last.json");
    const next: WorkbenchLastLocation = {
        projectId: typeof location.projectId === "string" && location.projectId.trim() ? location.projectId.trim() : null,
        canvasId: typeof location.canvasId === "string" && location.canvasId.trim() ? location.canvasId.trim() : null,
        updatedAt: new Date().toISOString(),
    };
    await atomicWriteJson(filePath, next);
    return next;
}
