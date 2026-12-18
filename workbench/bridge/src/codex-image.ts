import { createInterface } from "node:readline";
import { spawn, spawnSync } from "node:child_process";
import type { Dirent } from "node:fs";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { atomicWriteBytes, HttpError } from "./fs-utils.ts";
import type { ProfileSchema } from "./types.ts";

export const CODEX_IMAGE_PROFILE_ID = "codex_builtin_image";
export const CODEX_IMAGE_JOB_PREFIX = "codex_img_";

const PROJECT_IMAGES_PATH = "outputs/workbench/images";
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".avif"]);
const WINDOWS_IMAGE_PATH_RE = /^[A-Za-z]:[\\/].+\.(?:avif|bmp|gif|jpe?g|png|webp)$/i;
const POSIX_IMAGE_PATH_RE = /^\/.+\.(?:avif|bmp|gif|jpe?g|png|webp)$/i;
const DATA_URL_IMAGE_RE = /^data:image\/(png|jpeg|jpg|webp|gif|bmp|avif);base64,([A-Za-z0-9+/]+={0,2})$/i;
const SAFE_THREAD_ID_RE = /^[A-Za-z0-9._-]+$/;
const MAX_JOBS_IN_MEMORY = 200;

export type CodexAvailability = {
    available: boolean;
    command?: string;
    reason?: string;
};

export type ExtractedCodexImage =
    | { kind: "path"; path: string }
    | { kind: "bytes"; bytes: Buffer; ext: string };

const stages = {
    starting: ["正在启动 Codex 生图", 8],
    connected: ["已连接 Codex 会话", 18],
    planning: ["正在构思画面与构图", 30],
    generating: ["Codex 正在绘制图像...", 55],
    saving: ["正在回收并保存成片", 92],
    done: ["已完成", 100],
} as const;

function codexProgress(stage: keyof typeof stages, percent: number = stages[stage][1]) {
    const [label] = stages[stage];
    return { stage, label, message: label, percent };
}

type CodexProgress = ReturnType<typeof codexProgress>;

function progressFromLine(line: string, previous: CodexProgress): CodexProgress {
    let event: unknown;
    try {
        event = JSON.parse(line);
    } catch {
        return previous;
    }
    if (!event || typeof event !== "object" || !("type" in event) || typeof event.type !== "string") return previous;
    const item = "item" in event && event.item && typeof event.item === "object" ? event.item : undefined;
    const kind = item && "type" in item ? item.type : undefined;
    const status = item && "status" in item ? item.status : "status" in event ? event.status : undefined;
    const tokens = event.type.split(".");
    const imageItem = kind === "image_generation" || kind === "image_generation_call";
    let next = previous;
    if (((event.type === "item.completed" || event.type === "response.output_item.done") && imageItem) || (tokens.includes("image_generation_call") && tokens.includes("completed"))) {
        next = codexProgress("saving");
    } else if (tokens.includes("partial_image") || kind === "partial_image" || status === "partial_image") {
        next = codexProgress("generating", previous.percent >= 70 ? 82 : 70);
    } else if (
        imageItem || event.type === "item.started" || status === "generating" || status === "in_progress" ||
        tokens.some(token => ["image_generation_call", "generating", "in_progress"].includes(token))
    ) {
        next = codexProgress("generating");
    } else if (event.type === "turn.started") {
        next = codexProgress("planning");
    } else if (event.type === "thread.started") {
        next = codexProgress("connected");
    }
    return next.percent >= previous.percent ? next : previous;
}

type CodexImageJobRecord = {
    jobId: string;
    projectId: string | null;
    outputDir: string;
    workDir: string;
    createdAtMs: number;
    status: "running" | "done" | "failed";
    progress: CodexProgress;
    elapsedSec?: number;
    outputRelPaths?: string[];
    imageUrls?: string[];
    error?: string;
    rawLog?: string;
};

const jobs = new Map<string, CodexImageJobRecord>();
let cachedDefaultAvailability: { expiresAt: number; value: CodexAvailability } | null = null;

export function isCodexImageProfileId(id?: string | null): boolean {
    return typeof id === "string" && id.trim() === CODEX_IMAGE_PROFILE_ID;
}

export function isCodexImageJobId(jobId?: string | null): boolean {
    return typeof jobId === "string" && jobId.startsWith(CODEX_IMAGE_JOB_PREFIX);
}

export function buildCodexImageProfile(): ProfileSchema {
    return {
        id: CODEX_IMAGE_PROFILE_ID,
        label: "Codex 内置生图（默认 · 免云端显卡）",
        backend: "local",
        mode: "t2i",
        kind: "image",
        steps: 1,
        sampler: "codex",
        fps: 0,
        uses_speed_slider: false,
        max_refs: 4,
        presets: {
            "1:1": "1024x1024",
            "16:9": "1536x1024",
            "9:16": "1024x1536",
            "4:3": "1536x1024",
            "3:4": "1024x1536",
        },
        summary: "直接调用本机 Codex CLI 内置 image_generation 生图/改图，不占用云端 AutoDL 显卡。",
        slots: [
            { key: "ref1", label: "参考图 1", mediaType: "image", required: false, maxCount: 1 },
            { key: "ref2", label: "参考图 2", mediaType: "image", required: false, maxCount: 1 },
            { key: "ref3", label: "参考图 3", mediaType: "image", required: false, maxCount: 1 },
            { key: "ref4", label: "参考图 4", mediaType: "image", required: false, maxCount: 1 },
        ],
        params: [
            {
                key: "aspect",
                label: "画幅比例",
                type: "select",
                options: ["1:1", "16:9", "9:16", "4:3", "3:4"],
                default: "1:1",
            },
            {
                key: "quality",
                label: "质量",
                type: "select",
                options: ["auto", "low", "medium", "high"],
                default: "auto",
            },
        ],
        hints: {
            forbiddenPhrases: [],
            frameGrid: null,
            fps: 0,
            promptLanguage: "any",
        },
    };
}

function pickPreferredWindowsExecutable(lines: string[]): string | null {
    const clean = lines.map((line) => line.trim()).filter(Boolean);
    if (!clean.length) return null;
    for (const ext of [".exe", ".cmd", ".bat", ".ps1"]) {
        const match = clean.find((item) => item.toLowerCase().endsWith(ext));
        if (match) return match;
    }
    return clean[0];
}

function resolveCodexBinary(explicitBin: string, env: NodeJS.ProcessEnv): string | null {
    const trimmed = explicitBin.trim();
    if (trimmed) {
        if (trimmed.includes("/") || trimmed.includes("\\") || path.isAbsolute(trimmed)) {
            return fsSync.existsSync(trimmed) ? trimmed : null;
        }
        const locator = process.platform === "win32" ? "where.exe" : "which";
        const probe = spawnSync(locator, [trimmed], {
            encoding: "utf8",
            windowsHide: true,
            timeout: 2500,
            env,
        });
        if (probe.status === 0 && probe.stdout) {
            const lines = probe.stdout.split(/\r?\n/);
            return process.platform === "win32"
                ? pickPreferredWindowsExecutable(lines)
                : lines.map((l) => l.trim()).find(Boolean) || trimmed;
        }
        return null;
    }

    if (process.platform === "win32") {
        const probe = spawnSync("where.exe", ["codex"], {
            encoding: "utf8",
            windowsHide: true,
            timeout: 2500,
            env,
        });
        if (probe.status !== 0 || !probe.stdout) return null;
        return pickPreferredWindowsExecutable(probe.stdout.split(/\r?\n/));
    }

    const probe = spawnSync("which", ["codex"], {
        encoding: "utf8",
        timeout: 2500,
        env,
    });
    if (probe.status === 0 && probe.stdout) {
        const first = probe.stdout.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
        if (first) return first;
    }
    return null;
}

export function detectCodexImageAvailability(options?: {
    refresh?: boolean;
    env?: NodeJS.ProcessEnv;
}): CodexAvailability {
    const customEnv = Boolean(options?.env && options.env !== process.env);
    const env = options?.env ?? process.env;
    if (!customEnv && !options?.refresh && cachedDefaultAvailability && Date.now() < cachedDefaultAvailability.expiresAt) {
        return cachedDefaultAvailability.value;
    }

    const compute = (): CodexAvailability => {
        const mode = (env.CODEX_IMAGE_ENABLED ?? "auto").trim().toLowerCase();
        if (["false", "0", "off", "no", "disabled"].includes(mode)) {
            return { available: false, reason: "disabled by CODEX_IMAGE_ENABLED" };
        }
        const explicitBin = env.CODEX_BIN || "";
        const resolved = resolveCodexBinary(explicitBin, env);
        if (resolved) {
            return { available: true, command: resolved };
        }
        if (["true", "1", "on", "yes"].includes(mode)) {
            return { available: true, command: explicitBin.trim() || "codex" };
        }
        return { available: false, reason: "codex CLI not found" };
    };

    const result = compute();
    if (!customEnv) {
        cachedDefaultAvailability = { expiresAt: Date.now() + 15_000, value: result };
    }
    return result;
}

function sniffBase64ImageExt(raw: string): string | null {
    const trimmed = raw.trim();
    if (trimmed.length < 24 || /\s/.test(trimmed)) return null;
    if (trimmed.startsWith("iVBORw0KGgo")) return "png";
    if (trimmed.startsWith("/9j/")) return "jpg";
    if (trimmed.startsWith("UklGR")) return "webp";
    if (trimmed.startsWith("R0lGOD")) return "gif";
    return null;
}

function collectImageCandidatesFromValue(
    value: unknown,
    out: ExtractedCodexImage[],
    seenPaths: Set<string>,
): void {
    if (typeof value === "string") {
        const str = value.trim();
        if (!str) return;
        const dataMatch = DATA_URL_IMAGE_RE.exec(str);
        if (dataMatch) {
            const rawExt = dataMatch[1].toLowerCase();
            out.push({
                kind: "bytes",
                bytes: Buffer.from(dataMatch[2], "base64"),
                ext: rawExt === "jpeg" ? "jpg" : rawExt,
            });
            return;
        }
        if (!str.includes("\n") && (POSIX_IMAGE_PATH_RE.test(str) || WINDOWS_IMAGE_PATH_RE.test(str))) {
            if (!seenPaths.has(str)) {
                seenPaths.add(str);
                out.push({ kind: "path", path: str });
            }
            return;
        }
        const rawExt = sniffBase64ImageExt(str);
        if (rawExt) {
            out.push({
                kind: "bytes",
                bytes: Buffer.from(str, "base64"),
                ext: rawExt,
            });
        }
        return;
    }
    if (Array.isArray(value)) {
        for (const item of value) {
            collectImageCandidatesFromValue(item, out, seenPaths);
        }
        return;
    }
    if (value && typeof value === "object") {
        const record = value as Record<string, unknown>;
        for (const key of ["savedPath", "saved_path", "path", "filePath", "file_path", "result", "b64_json", "dataUrl", "url"]) {
            if (key in record) {
                collectImageCandidatesFromValue(record[key], out, seenPaths);
            }
        }
        for (const [key, nested] of Object.entries(record)) {
            if (["savedPath", "saved_path", "path", "filePath", "file_path", "result", "b64_json", "dataUrl", "url"].includes(key)) {
                continue;
            }
            collectImageCandidatesFromValue(nested, out, seenPaths);
        }
    }
}

function normalizePathForCompare(filePath: string): string {
    const resolved = path.resolve(filePath);
    return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

export function extractCodexThreadIdFromJsonl(stdout: string): string | null {
    let fallbackThreadId: string | null = null;
    for (const rawLine of stdout.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || !line.startsWith("{")) continue;
        let parsed: Record<string, unknown>;
        try {
            parsed = JSON.parse(line) as Record<string, unknown>;
        } catch {
            continue;
        }
        const rawThreadId =
            typeof parsed.thread_id === "string"
                ? parsed.thread_id
                : typeof parsed.threadId === "string"
                  ? parsed.threadId
                  : "";
        const trimmed = rawThreadId.trim();
        if (!trimmed || trimmed === "." || trimmed === ".." || !SAFE_THREAD_ID_RE.test(trimmed)) {
            continue;
        }
        if (parsed.type === "thread.started") {
            return trimmed;
        }
        if (!fallbackThreadId) {
            fallbackThreadId = trimmed;
        }
    }
    return fallbackThreadId;
}

export function resolveCodexHome(env: NodeJS.ProcessEnv = process.env): string {
    const explicit = (env.CODEX_HOME || "").trim();
    if (explicit) {
        const home = os.homedir();
        const expanded =
            explicit === "~"
                ? home
                : explicit.startsWith("~/") || explicit.startsWith("~\\")
                  ? path.join(home, explicit.slice(2))
                  : explicit;
        return path.resolve(expanded);
    }
    const home = (env !== process.env ? env.USERPROFILE || env.HOME : undefined) || os.homedir();
    return path.join(home, ".codex");
}

function splitCodexJsonlImages(stdout: string): {
    primary: ExtractedCodexImage[];
    fallback: ExtractedCodexImage[];
} {
    const primary: ExtractedCodexImage[] = [];
    const fallback: ExtractedCodexImage[] = [];
    const seenPrimaryPaths = new Set<string>();
    const seenFallbackPaths = new Set<string>();
    const fallbackEvents: Record<string, unknown>[] = [];

    for (const rawLine of stdout.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || !line.startsWith("{")) continue;
        let parsed: Record<string, unknown>;
        try {
            parsed = JSON.parse(line) as Record<string, unknown>;
        } catch {
            continue;
        }
        const item = parsed.item;
        if (
            item &&
            typeof item === "object" &&
            !Array.isArray(item) &&
            ["image_generation", "image_generation_call"].includes(String((item as Record<string, unknown>).type))
        ) {
            collectImageCandidatesFromValue(item, primary, seenPrimaryPaths);
        } else {
            fallbackEvents.push(parsed);
        }
    }

    for (const ev of fallbackEvents) {
        const item = ev.item;
        if (
            item &&
            typeof item === "object" &&
            !Array.isArray(item) &&
            ["agent_message", "mcp_tool_call", "dynamic_tool_call", "tool_result"].includes(
                String((item as Record<string, unknown>).type || ""),
            )
        ) {
            collectImageCandidatesFromValue(item, fallback, seenFallbackPaths);
        } else if ("savedPath" in ev || "saved_path" in ev) {
            collectImageCandidatesFromValue(ev, fallback, seenFallbackPaths);
        }
    }

    return { primary, fallback };
}

export function extractCodexImagesFromJsonl(stdout: string): ExtractedCodexImage[] {
    const { primary, fallback } = splitCodexJsonlImages(stdout);
    return primary.length > 0 ? primary : fallback;
}

function extractLastErrorFromJsonl(stdout: string): string {
    let lastError = "";
    for (const rawLine of stdout.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || !line.startsWith("{")) continue;
        try {
            const ev = JSON.parse(line) as Record<string, unknown>;
            if (typeof ev.message === "string" && ev.type === "error") {
                lastError = ev.message;
            }
            const err = ev.error as { message?: unknown } | undefined;
            if (typeof err?.message === "string") {
                lastError = err.message;
            }
            const item = ev.item as Record<string, unknown> | undefined;
            const itemErr = item?.error as { message?: unknown } | undefined;
            if (typeof itemErr?.message === "string") {
                lastError = itemErr.message;
            }
        } catch {
            // ignore non-json
        }
    }
    return lastError;
}

async function scanDirForLatestImage(
    rootDir: string,
    excludePaths?: Set<string>,
    maxDepth = 2,
): Promise<string | null> {
    const candidates: Array<{ filePath: string; mtimeMs: number }> = [];

    const walk = async (dir: string, depth: number): Promise<void> => {
        let entries: Dirent[];
        try {
            entries = await fs.readdir(dir, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries) {
            if (entry.isSymbolicLink()) continue;
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                if (depth < maxDepth) {
                    await walk(full, depth + 1);
                }
                continue;
            }
            if (!entry.isFile()) continue;
            const ext = path.extname(entry.name).toLowerCase();
            if (!IMAGE_EXTENSIONS.has(ext)) continue;
            if (excludePaths?.has(normalizePathForCompare(full))) continue;
            const st = await fs.stat(full).catch(() => null);
            if (st && st.isFile() && st.size > 0) {
                candidates.push({ filePath: full, mtimeMs: st.mtimeMs });
            }
        }
    };

    await walk(rootDir, 0);
    candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return candidates[0]?.filePath ?? null;
}

function buildCodexPrompt(input: {
    prompt: string;
    aspect: string;
    quality: string;
    refCount: number;
}): string {
    return [
        "You are an image generation backend for AIGC Director Studio.",
        "Call your built-in image_generation tool ONCE to generate the final requested image.",
        "Do NOT run shell commands, do NOT read or modify repository files, and do NOT invoke MCP tools.",
        `Target aspect ratio: ${input.aspect}`,
        `Quality: ${input.quality}`,
        input.refCount > 0
            ? `Reference images attached: ${input.refCount} image(s) passed via --image in <Picture 1..${input.refCount}> order.`
            : "Reference images attached: none (pure text-to-image).",
        "",
        "User prompt:",
        input.prompt.trim(),
    ].join("\n");
}

function spawnCodexCommand(
    command: string,
    args: string[],
    env: NodeJS.ProcessEnv,
    cwd: string,
) {
    const lower = command.toLowerCase();
    if (lower.endsWith(".mjs") || lower.endsWith(".js")) {
        return spawn(process.execPath, [command, ...args], {
            cwd,
            env,
            stdio: ["pipe", "pipe", "pipe"],
            windowsHide: true,
        });
    }
    if (process.platform === "win32" && (lower.endsWith(".cmd") || lower.endsWith(".bat"))) {
        const vars: NodeJS.ProcessEnv = { ...env, STUDIO_CODEX_CMD: command };
        const quotedArgs = args.map((arg, index) => {
            const key = `STUDIO_CODEX_ARG_${index}`;
            vars[key] = arg;
            return `"%${key}%"`;
        });
        const cmdLine = `"${['"%STUDIO_CODEX_CMD%"', ...quotedArgs].join(" ")}"`;
        return spawn("cmd.exe", ["/d", "/v:off", "/s", "/c", cmdLine], {
            cwd,
            env: vars,
            stdio: ["pipe", "pipe", "pipe"],
            windowsHide: true,
            windowsVerbatimArguments: true,
        });
    }
    if (process.platform === "win32" && lower.endsWith(".ps1")) {
        return spawn(
            "powershell.exe",
            ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", command, ...args],
            {
                cwd,
                env,
                stdio: ["pipe", "pipe", "pipe"],
                windowsHide: true,
            },
        );
    }
    return spawn(command, args, {
        cwd,
        env,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
    });
}

function pruneFinishedJobs(): void {
    if (jobs.size <= MAX_JOBS_IN_MEMORY) return;
    for (const [id, record] of jobs.entries()) {
        if (jobs.size <= MAX_JOBS_IN_MEMORY) break;
        if (record.status !== "running") {
            jobs.delete(id);
        }
    }
}

async function readImageFileResult(filePath: string): Promise<{ bytes: Buffer; ext: string }> {
    const ext = path.extname(filePath).slice(1).toLowerCase() || "png";
    return {
        bytes: await fs.readFile(filePath),
        ext: ext === "jpeg" ? "jpg" : ext,
    };
}

async function resolveGeneratedBytes(
    stdout: string,
    workDir: string,
    options?: { env?: NodeJS.ProcessEnv; refPaths?: string[] },
): Promise<{ bytes: Buffer; ext: string } | null> {
    const excludePaths = new Set((options?.refPaths || []).map(normalizePathForCompare));

    const readFirstValidCandidate = async (
        candidates: ExtractedCodexImage[],
    ): Promise<{ bytes: Buffer; ext: string } | null> => {
        for (const item of candidates) {
            if (item.kind === "bytes" && item.bytes.length > 0) {
                return { bytes: item.bytes, ext: item.ext };
            }
            if (item.kind === "path") {
                const candidatePath = path.isAbsolute(item.path)
                    ? item.path
                    : path.resolve(workDir, item.path);
                if (excludePaths.has(normalizePathForCompare(candidatePath))) {
                    continue;
                }
                try {
                    const st = await fs.stat(candidatePath);
                    if (st.isFile() && st.size > 0) {
                        return await readImageFileResult(candidatePath);
                    }
                } catch {
                    // continue to next candidate
                }
            }
        }
        return null;
    };

    const { primary, fallback } = splitCodexJsonlImages(stdout);
    const primaryHit = await readFirstValidCandidate(primary);
    if (primaryHit) return primaryHit;

    // codex exec --json (e.g. 0.172.0) saves image_generation outputs to $CODEX_HOME/generated_images/<thread_id>/ without emitting an image_generation JSONL item.
    const threadId = extractCodexThreadIdFromJsonl(stdout);
    if (threadId) {
        const threadImagesDir = path.join(resolveCodexHome(options?.env ?? process.env), "generated_images", threadId);
        const generatedFile = await scanDirForLatestImage(threadImagesDir, excludePaths);
        if (generatedFile) {
            return await readImageFileResult(generatedFile);
        }
    }

    const workDirFile = await scanDirForLatestImage(workDir, excludePaths);
    if (workDirFile) {
        return await readImageFileResult(workDirFile);
    }

    return await readFirstValidCandidate(fallback);
}

export async function dispatchCodexImage(input: {
    studioRoot: string;
    projectId: string | null;
    outputDir: string;
    prompt: string;
    params?: Record<string, unknown>;
    refPaths: string[];
    env?: NodeJS.ProcessEnv;
}): Promise<{ batchId: string; jobId: string; status: string; projectId: string | null }> {
    const env = input.env ?? process.env;
    const availability = detectCodexImageAvailability({ env });
    if (!availability.available || !availability.command) {
        throw new HttpError(
            503,
            "未检测到本机 Codex CLI，无法使用 Codex 内置生图；请安装并登录 Codex，或切换至云端 H3 Image 工作流",
        );
    }

    const jobId = `${CODEX_IMAGE_JOB_PREFIX}${Date.now()}_${randomBytes(3).toString("hex")}`;
    const workDir = path.join(input.studioRoot, ".workbench-cache", "codex-jobs", jobId);
    await fs.mkdir(input.outputDir, { recursive: true });
    await fs.mkdir(workDir, { recursive: true });

    const job: CodexImageJobRecord = {
        jobId,
        projectId: input.projectId,
        outputDir: input.outputDir,
        workDir,
        createdAtMs: Date.now(),
        progress: codexProgress("starting"),
        status: "running",
    };
    jobs.set(jobId, job);
    pruneFinishedJobs();

    const params = input.params || {};
    const aspect = typeof params.aspect === "string" && params.aspect.trim() ? params.aspect.trim() : "1:1";
    const quality = typeof params.quality === "string" && params.quality.trim() ? params.quality.trim() : "auto";
    const codexModel = (env.CODEX_IMAGE_MODEL || "").trim();
    const timeoutMs = Math.max(5_000, Number(env.CODEX_IMAGE_TIMEOUT_MS) || 300_000);

    const args = [
        "exec",
        "--dangerously-bypass-approvals-and-sandbox",
        "--json",
        "--ephemeral",
        "--skip-git-repo-check",
        "--enable",
        "image_generation",
        "-C",
        workDir,
        ...(codexModel ? ["-m", codexModel] : []),
        ...input.refPaths.flatMap((refPath) => ["-i", refPath]),
        "--",
        "-",
    ];

    const stdinPrompt = buildCodexPrompt({
        prompt: input.prompt,
        aspect,
        quality,
        refCount: input.refPaths.length,
    });

    void (async () => {
        const stdoutLines: string[] = [];
        const stderrChunks: Buffer[] = [];
        let timedOut = false;

        try {
            const exitCode = await new Promise<number | null>((resolve, reject) => {
                const child = spawnCodexCommand(availability.command!, args, env, workDir);
                const timer = setTimeout(() => {
                    timedOut = true;
                    child.kill();
                }, timeoutMs);

                createInterface({ input: child.stdout, crlfDelay: Infinity }).on("line", (line: string) => {
                    stdoutLines.push(line);
                    job.progress = progressFromLine(line, job.progress);
                });
                child.stderr.on("data", (chunk) => {
                    stderrChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
                });
                child.once("error", (err) => {
                    clearTimeout(timer);
                    reject(err);
                });
                child.once("close", (code) => {
                    clearTimeout(timer);
                    resolve(code);
                });

                child.stdin.on("error", () => {
                    // ignore EPIPE if process exits early
                });
                child.stdin.end(stdinPrompt, "utf8");
            });

            const stdoutText = stdoutLines.join("\n");
            const stderrText = Buffer.concat(stderrChunks).toString("utf8");
            const generated = await resolveGeneratedBytes(stdoutText, workDir, {
                env,
                refPaths: input.refPaths,
            });

            if (!generated) {
                const jsonlError = extractLastErrorFromJsonl(stdoutText);
                const reason = timedOut
                    ? `Codex 生图超时 (${Math.round(timeoutMs / 1000)}s)`
                    : jsonlError ||
                      (exitCode !== 0
                          ? `Codex 生图执行失败（exit=${exitCode}）`
                          : "Codex 未返回生成的图片（请确认当前 Codex 账号与模型支持内置 image_generation）");
                job.status = "failed";
                job.error = reason;
                job.rawLog = [reason, stderrText.trim(), stdoutText.trim().slice(-2000)]
                    .filter(Boolean)
                    .join("\n\n");
                return;
            }

            job.progress = codexProgress("saving");
            const filename = `${jobId}.${generated.ext}`;
            const target = path.join(input.outputDir, filename);
            await atomicWriteBytes(target, generated.bytes);
            const relPath = input.projectId ? `${PROJECT_IMAGES_PATH}/${filename}` : filename;
            const imageUrl = input.projectId
                ? `/api/projects/${encodeURIComponent(input.projectId)}/file?relPath=${encodeURIComponent(relPath)}`
                : `/api/engine/cached-image?file=${encodeURIComponent(filename)}`;

            job.status = "done";
            job.progress = codexProgress("done");
            job.outputRelPaths = [relPath];
            job.imageUrls = [imageUrl];
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            job.status = "failed";
            job.error = `调用本机 Codex 生图失败: ${msg}`;
            job.rawLog = [msg, Buffer.concat(stderrChunks).toString("utf8").trim()].filter(Boolean).join("\n\n");
        } finally {
            job.elapsedSec = Number(((Date.now() - job.createdAtMs) / 1000).toFixed(2));
            await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
        }
    })();

    return {
        batchId: jobId,
        jobId,
        status: "running",
        projectId: input.projectId,
    };
}

export async function getCodexImageJob(jobId: string) {
    const job = jobs.get(jobId);
    if (!job) {
        throw new HttpError(404, `Codex 生图任务不存在: ${jobId}`);
    }
    const elapsedSec = job.elapsedSec ?? Number(((Date.now() - job.createdAtMs) / 1000).toFixed(2));
    const progress = { ...job.progress, elapsedSec };
    if (job.status === "failed") {
        return {
            jobId: job.jobId,
            status: "failed",
            elapsedSec,
            progress,
            error: job.error || "Codex 内置生图失败",
            rawLog: job.rawLog || job.error || "Codex 内置生图失败",
        };
    }
    if (job.status === "done") {
        return {
            jobId: job.jobId,
            status: "done",
            elapsedSec,
            progress,
            outputRelPaths: job.outputRelPaths,
            imageUrls: job.imageUrls,
        };
    }
    return {
        jobId: job.jobId,
        status: "running",
        elapsedSec,
        progress,
    };
}
