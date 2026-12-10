import type { Dirent } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { atomicWriteJson, HttpError, nowIso, readJsonIfExists } from "./fs-utils.ts";
import type { StudioConfig, StudioProjectSummary, VideoCard } from "./types.ts";

const CREATE_PROJECT_ID_RE = /^[a-z0-9][a-z0-9_-]{1,63}$/;
const SAFE_PROJECT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

type ProjectMetaFile = {
    id?: string;
    title?: string;
    summary?: string;
    aspect?: string;
    createdAt?: string;
    updatedAt?: string;
};

export function validateProjectIdSegment(projectId: string): string {
    if (
        typeof projectId !== "string" ||
        !SAFE_PROJECT_ID_RE.test(projectId) ||
        projectId.includes("..")
    ) {
        throw new HttpError(400, `无效的项目 ID: ${String(projectId)}`);
    }
    return projectId;
}

export async function getProjectDir(studioRoot: string, projectId: string): Promise<string> {
    const safeId = validateProjectIdSegment(projectId);
    const projectDir = path.join(studioRoot, "projects", safeId);
    try {
        const st = await fs.stat(projectDir);
        if (!st.isDirectory()) {
            throw new HttpError(404, `项目不存在: ${safeId}`);
        }
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") {
            throw new HttpError(404, `项目不存在: ${safeId}`);
        }
        throw err;
    }
    return projectDir;
}

export async function readStudioConfig(studioRoot: string): Promise<StudioConfig> {
    const configPath = path.join(studioRoot, "studio.json");
    const existing = await readJsonIfExists<StudioConfig>(configPath);
    if (!existing) {
        return {
            studio_root: studioRoot,
            active_project: null,
        };
    }
    return {
        ...existing,
        studio_root: existing.studio_root || studioRoot,
        active_project: existing.active_project ?? null,
    };
}

export async function setActiveProject(
    studioRoot: string,
    projectId: string,
): Promise<{ activeProjectId: string }> {
    const safeId = validateProjectIdSegment(projectId);
    await getProjectDir(studioRoot, safeId);
    const configPath = path.join(studioRoot, "studio.json");
    const existing = await readJsonIfExists<Record<string, unknown>>(configPath);
    const next: StudioConfig = {
        ...(existing || {}),
        studio_root:
            typeof existing?.studio_root === "string" && existing.studio_root
                ? existing.studio_root
                : studioRoot,
        active_project: safeId,
    };
    await atomicWriteJson(configPath, next);
    return { activeProjectId: safeId };
}

function stripMarkdown(line: string): string {
    return line
        .replace(/^[-*+]\s+/, "")
        .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
        .replace(/\*\*([^*]+)\*\*/g, "$1")
        .replace(/__([^_]+)__/g, "$1")
        .replace(/`([^`]+)`/g, "$1")
        .trim();
}

function parseProjectMarkdown(raw: string): { title?: string; summary?: string; aspect?: string } {
    const lines = raw.split(/\r?\n/);
    let title: string | undefined;
    let aspect: string | undefined;
    const summaryLines: string[] = [];
    let afterTitle = false;

    for (const line of lines) {
        const trimmed = line.trim();
        if (!title && /^#\s+/.test(trimmed)) {
            title = trimmed.replace(/^#\s+/, "").trim();
            afterTitle = true;
            continue;
        }
        if (afterTitle) {
            if (!trimmed) {
                if (summaryLines.length > 0 || aspect) break;
                continue;
            }
            if (/^#{1,6}\s+/.test(trimmed)) {
                break;
            }
            const clean = stripMarkdown(trimmed);
            if (!clean) continue;
            if (/^项目\s*ID\s*[:：]/i.test(clean)) {
                continue;
            }
            if (!aspect && /(?:画幅|比例)/.test(clean)) {
                const match = clean.match(/\b(9:16|16:9|1:1|4:3|3:4|21:9)\b/);
                if (match) aspect = match[1];
            }
            summaryLines.push(clean);
        }
    }

    return {
        title: title || undefined,
        summary: summaryLines.length > 0 ? summaryLines.join("\n") : undefined,
        aspect,
    };
}

async function countFilesRecursive(dirPath: string): Promise<number> {
    let entries: Dirent[];
    try {
        entries = await fs.readdir(dirPath, { withFileTypes: true });
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return 0;
        throw err;
    }

    let count = 0;
    for (const entry of entries) {
        if (entry.name.startsWith(".")) continue;
        const full = path.join(dirPath, entry.name);
        if (entry.isDirectory()) {
            count += await countFilesRecursive(full);
        } else if (entry.isFile()) {
            count += 1;
        }
    }
    return count;
}

async function countJsonFiles(dirPath: string): Promise<number> {
    let entries: Dirent[];
    try {
        entries = await fs.readdir(dirPath, { withFileTypes: true });
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return 0;
        throw err;
    }
    return entries.filter(
        (e) => e.isFile() && !e.name.startsWith(".") && e.name.toLowerCase().endsWith(".json"),
    ).length;
}

async function summarizeCards(
    cardsDir: string,
): Promise<{ cardCount: number; shotCount: number; adoptedShotCount: number; latestCardUpdatedAt?: string }> {
    let entries: Dirent[];
    try {
        entries = await fs.readdir(cardsDir, { withFileTypes: true });
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") {
            return { cardCount: 0, shotCount: 0, adoptedShotCount: 0 };
        }
        throw err;
    }

    let cardCount = 0;
    let shotCount = 0;
    let adoptedShotCount = 0;
    let latestCardUpdatedAt: string | undefined;

    for (const entry of entries) {
        if (!entry.isFile() || entry.name.startsWith(".") || !entry.name.toLowerCase().endsWith(".json")) {
            continue;
        }
        const card = await readJsonIfExists<VideoCard>(path.join(cardsDir, entry.name));
        if (!card) continue;
        cardCount += 1;
        if (card.updatedAt && (!latestCardUpdatedAt || card.updatedAt > latestCardUpdatedAt)) {
            latestCardUpdatedAt = card.updatedAt;
        }
        if (typeof card.shotId === "string" && card.shotId.trim()) {
            shotCount += 1;
            const adopted = card.adoptedCandidateId
                ? (card.candidates || []).find(
                      (c) => c.id === card.adoptedCandidateId && c.status === "completed",
                  )
                : undefined;
            if (adopted) {
                adoptedShotCount += 1;
            }
        }
    }

    return { cardCount, shotCount, adoptedShotCount, latestCardUpdatedAt };
}

export async function summarizeProject(
    projectDir: string,
    projectId: string,
): Promise<StudioProjectSummary> {
    const meta = await readJsonIfExists<ProjectMetaFile>(
        path.join(projectDir, ".workbench", "project.json"),
    );

    let mdTitle: string | undefined;
    let mdSummary: string | undefined;
    let mdAspect: string | undefined;
    let mdMtime: string | undefined;
    try {
        const mdPath = path.join(projectDir, "PROJECT.md");
        const [rawMd, mdStat] = await Promise.all([fs.readFile(mdPath, "utf8"), fs.stat(mdPath)]);
        const parsed = parseProjectMarkdown(rawMd);
        mdTitle = parsed.title;
        mdSummary = parsed.summary;
        mdAspect = parsed.aspect;
        mdMtime = mdStat.mtime.toISOString();
    } catch {
        // PROJECT.md is optional for existing directories
    }

    const [
        assetsCount,
        docsCount,
        outputsCount,
        styleRefsCount,
        charactersCount,
        scriptCount,
        canvasCount,
        cardStats,
        dirStat,
    ] = await Promise.all([
        countFilesRecursive(path.join(projectDir, "assets")),
        countFilesRecursive(path.join(projectDir, "docs")),
        countFilesRecursive(path.join(projectDir, "outputs")),
        countFilesRecursive(path.join(projectDir, "style_refs")),
        countFilesRecursive(path.join(projectDir, "characters")),
        countFilesRecursive(path.join(projectDir, "script")),
        countJsonFiles(path.join(projectDir, ".workbench", "canvases")),
        summarizeCards(path.join(projectDir, ".workbench", "cards")),
        fs.stat(projectDir),
    ]);

    const candidatesForUpdated = [
        meta?.updatedAt,
        cardStats.latestCardUpdatedAt,
        mdMtime,
        dirStat.mtime.toISOString(),
    ].filter((x): x is string => Boolean(x));
    candidatesForUpdated.sort();
    const updatedAt = candidatesForUpdated[candidatesForUpdated.length - 1];

    return {
        id: projectId,
        title: mdTitle || meta?.title || projectId,
        summary: mdSummary ?? meta?.summary ?? "",
        path: projectDir,
        aspect: meta?.aspect || mdAspect,
        assetCount:
            assetsCount +
            docsCount +
            outputsCount +
            styleRefsCount +
            charactersCount +
            scriptCount,
        canvasCount,
        cardCount: cardStats.cardCount,
        shotCount: cardStats.shotCount,
        adoptedShotCount: cardStats.adoptedShotCount,
        updatedAt,
    };
}

async function scanProjects(
    studioRoot: string,
): Promise<{ activeProjectId: string | null; studioRoot: string; projects: StudioProjectSummary[] }> {
    const config = await readStudioConfig(studioRoot);
    const projectsRoot = path.join(studioRoot, "projects");

    let entries: Dirent[] = [];
    try {
        entries = await fs.readdir(projectsRoot, { withFileTypes: true });
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
            throw err;
        }
    }

    const dirs = entries
        .filter((e) => e.isDirectory() && !e.name.startsWith("."))
        .sort((a, b) => a.name.localeCompare(b.name));

    const projects = await Promise.all(
        dirs.map((d) => summarizeProject(path.join(projectsRoot, d.name), d.name)),
    );

    return {
        activeProjectId: config.active_project ?? null,
        studioRoot,
        projects,
    };
}

const projectLists = new Map<string, { expires: number; result: ReturnType<typeof scanProjects> }>();

export function invalidateProjectsCache(studioRoot?: string): void {
    if (studioRoot) projectLists.delete(path.resolve(studioRoot));
    else projectLists.clear();
}

export function listProjects(studioRoot: string): ReturnType<typeof scanProjects> {
    const key = path.resolve(studioRoot);
    const cached = projectLists.get(key);
    if (cached && cached.expires > Date.now()) return cached.result;

    const entry = { expires: Infinity, result: scanProjects(studioRoot) };
    projectLists.set(key, entry);
    entry.result.then(
        () => { entry.expires = Date.now() + 5000; },
        () => { if (projectLists.get(key) === entry) projectLists.delete(key); },
    );
    return entry.result;
}

export async function createProject(
    studioRoot: string,
    input: { projectId: string; title: string; summary?: string; aspect?: string },
): Promise<{ project: StudioProjectSummary; activeProjectId: string | null }> {
    const rawId = typeof input.projectId === "string" ? input.projectId.trim() : "";
    if (!CREATE_PROJECT_ID_RE.test(rawId)) {
        throw new HttpError(
            400,
            "项目 ID 只能包含小写字母、数字、下划线或连字符，长度 2-64 且必须以小写字母或数字开头",
        );
    }

    const title = typeof input.title === "string" ? input.title.trim() : "";
    if (!title) {
        throw new HttpError(400, "项目标题不能为空");
    }

    const summary = typeof input.summary === "string" ? input.summary.trim() : "";
    const aspect = typeof input.aspect === "string" && input.aspect.trim() ? input.aspect.trim() : "16:9";

    const projectsRoot = path.join(studioRoot, "projects");
    const projectDir = path.join(projectsRoot, rawId);

    try {
        await fs.access(projectDir);
        throw new HttpError(409, `项目已存在: ${rawId}`);
    } catch (err) {
        if (err instanceof HttpError) throw err;
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
            throw err;
        }
    }

    const subdirs = [
        "docs",
        "assets/characters",
        "assets/scenes",
        "assets/voices",
        "specs",
        "outputs",
        ".workbench/canvases",
        ".workbench/cards",
        ".workbench/frozen-blobs",
    ];
    for (const sub of subdirs) {
        await fs.mkdir(path.join(projectDir, sub), { recursive: true });
    }

    const now = nowIso();
    const projectMdLines = [`# ${title}`, ""];
    if (summary) {
        projectMdLines.push(summary, "");
    }
    await fs.writeFile(path.join(projectDir, "PROJECT.md"), projectMdLines.join("\n"), "utf8");

    await atomicWriteJson(path.join(projectDir, ".workbench", "project.json"), {
        id: rawId,
        title,
        summary,
        aspect,
        createdAt: now,
        updatedAt: now,
    });

    const config = await readStudioConfig(studioRoot);
    let activeProjectId = config.active_project ?? null;
    if (!activeProjectId) {
        const res = await setActiveProject(studioRoot, rawId);
        activeProjectId = res.activeProjectId;
    }

    const project = await summarizeProject(projectDir, rawId);
    return { project, activeProjectId };
}
