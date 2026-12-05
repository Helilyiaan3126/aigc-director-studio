import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HttpError } from "./fs-utils.ts";
import type { SystemUpdateState, SystemUpdateStatus } from "./types.ts";

export type GitRunResult = {
    ok: boolean;
    status: number | null;
    stdout: string;
    stderr: string;
    error?: string;
};

export type SystemUpdaterOptions = {
    repoRoot?: string;
    getEngineUrl: () => Promise<string>;
    runGit?: (repoRoot: string, args: string[], timeoutMs?: number) => Promise<GitRunResult>;
    hasActiveJobs?: () => Promise<boolean>;
    spawnUpdate?: (repoRoot: string) => Promise<void> | void;
    now?: () => number;
};

export type SystemUpdater = {
    getStatus: (force?: boolean) => Promise<SystemUpdateStatus>;
    triggerUpdate: () => Promise<SystemUpdateStatus>;
};

type DiskUpdateStatus = {
    state?: SystemUpdateState;
    phase?: string;
    beforeCommit?: string;
    currentCommit?: string;
    message?: string;
    updatedAt?: string;
};

const CACHE_TTL_MS = 10 * 60_000;
const STALE_UPDATING_MS = 10 * 60_000;
const STALE_SUCCEEDED_MS = 2 * 60_000;

function resolveDefaultRepoRoot(): string {
    return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
}

function defaultRunGit(
    repoRoot: string,
    args: string[],
    timeoutMs = 3500,
): Promise<GitRunResult> {
    return new Promise((resolve) => {
        execFile(
            "git",
            args,
            {
                cwd: repoRoot,
                encoding: "utf8",
                timeout: timeoutMs,
                windowsHide: true,
                env: {
                    ...process.env,
                    GIT_TERMINAL_PROMPT: "0",
                    LC_ALL: "C",
                },
            },
            (err, stdout, stderr) => {
                const status =
                    err && typeof (err as { code?: unknown }).code === "number"
                        ? (err as { code: number }).code
                        : err
                          ? null
                          : 0;
                resolve({
                    ok: !err && status === 0,
                    status,
                    stdout: (stdout || "").trim(),
                    stderr: (stderr || "").trim(),
                    ...(err ? { error: err.message } : {}),
                });
            },
        );
    });
}

async function defaultSpawnUpdate(repoRoot: string): Promise<void> {
    const logsDir = path.join(repoRoot, ".studio-logs");
    await fsp.mkdir(logsDir, { recursive: true });
    const logFd = fs.openSync(path.join(logsDir, "update.log"), "a");
    try {
        const child = spawn(
            process.execPath,
            [
                path.join(repoRoot, "scripts", "studio.mjs"),
                "update",
                "--force-stop",
                "--restart",
                "--delay-ms",
                "500",
            ],
            {
                cwd: repoRoot,
                detached: true,
                windowsHide: true,
                stdio: ["ignore", logFd, logFd],
                env: {
                    ...process.env,
                    GIT_TERMINAL_PROMPT: "0",
                },
            },
        );
        child.unref();
    } finally {
        fs.closeSync(logFd);
    }
}

function parseRemoteSha(stdout: string): string | null {
    const firstLine = stdout.split(/\r?\n/)[0] || "";
    const candidate = firstLine.split(/\s+/)[0]?.trim() || "";
    return /^[0-9a-f]{7,64}$/i.test(candidate) ? candidate : null;
}

/**
 * Manage unified studio update checks and detached self-update restarts.
 */
export function createSystemUpdater(options: SystemUpdaterOptions): SystemUpdater {
    const repoRoot = path.resolve(options.repoRoot || resolveDefaultRepoRoot());
    const runGit = options.runGit ?? defaultRunGit;
    const spawnUpdate = options.spawnUpdate ?? defaultSpawnUpdate;
    const now = options.now ?? (() => Date.now());

    const statusFilePath = path.join(repoRoot, ".studio-logs", "update-status.json");
    const runtimeFilePath = path.join(repoRoot, ".studio-runtime.json");

    let cachedCheck: {
        branch: string;
        ts: number;
        checkedAt: string;
        currentCommit: string | null;
        remoteCommit: string | null;
        checkError?: string;
    } | null = null;

    const isSupported = (): boolean =>
        fs.existsSync(path.join(repoRoot, "scripts", "studio.mjs")) &&
        fs.existsSync(path.join(repoRoot, ".git"));

    const canAutoRestart = (): boolean => fs.existsSync(runtimeFilePath);

    const readDiskStatus = async (): Promise<DiskUpdateStatus | null> => {
        try {
            const raw = await fsp.readFile(statusFilePath, "utf8");
            const parsed = JSON.parse(raw) as DiskUpdateStatus;
            const currentTs = now();
            const updatedMs = parsed.updatedAt ? Date.parse(parsed.updatedAt) : Number.NaN;

            if (parsed.state === "updating") {
                if (!Number.isFinite(updatedMs) || currentTs - updatedMs > STALE_UPDATING_MS) {
                    return {
                        state: "failed",
                        phase: "failed",
                        beforeCommit: parsed.beforeCommit,
                        message: "更新进程长时间未响应，请查看 .studio-logs/update.log",
                        updatedAt: parsed.updatedAt,
                    };
                }
                return parsed;
            }
            if (parsed.state === "succeeded") {
                if (Number.isFinite(updatedMs) && currentTs - updatedMs > STALE_SUCCEEDED_MS) {
                    return null;
                }
                return parsed;
            }
            if (parsed.state === "failed") {
                return parsed;
            }
            return null;
        } catch {
            return null;
        }
    };

    const writeDiskStatus = async (payload: DiskUpdateStatus): Promise<string> => {
        const updatedAt = payload.updatedAt || new Date(now()).toISOString();
        const data = JSON.stringify({ ...payload, updatedAt }, null, 2);
        await fsp.mkdir(path.dirname(statusFilePath), { recursive: true });
        const tempPath = `${statusFilePath}.${process.pid}.tmp`;
        try {
            await fsp.writeFile(tempPath, data, "utf8");
            await fsp.rename(tempPath, statusFilePath);
        } catch {
            await fsp.rm(tempPath, { force: true }).catch(() => undefined);
            await fsp.writeFile(statusFilePath, data, "utf8");
        }
        return updatedAt;
    };

    const checkEngineActiveJobs = async (): Promise<boolean> => {
        if (options.hasActiveJobs) {
            return options.hasActiveJobs();
        }
        const engineUrl = (await options.getEngineUrl()).trim().replace(/\/+$/, "");
        let res: Response;
        try {
            res = await fetch(`${engineUrl}/api/jobs`, {
                signal: AbortSignal.timeout(3000),
            });
        } catch {
            throw new HttpError(
                409,
                "暂时无法确认本地引擎的任务状态，为避免打断出片已暂停更新，请稍后重试。",
            );
        }
        if (!res.ok) {
            throw new HttpError(
                409,
                "暂时无法确认本地引擎的任务状态，为避免打断出片已暂停更新，请稍后重试。",
            );
        }
        const data = (await res.json().catch(() => null)) as {
            jobs?: Array<{ status?: string }>;
        } | null;
        if (!data || !Array.isArray(data.jobs)) {
            throw new HttpError(
                409,
                "暂时无法确认本地引擎的任务状态，为避免打断出片已暂停更新，请稍后重试。",
            );
        }
        return data.jobs.some((job) => job.status === "queued" || job.status === "running");
    };

    const getStatus = async (force = false): Promise<SystemUpdateStatus> => {
        if (!isSupported()) {
            return {
                supported: false,
                canAutoRestart: false,
                state: "idle",
                currentCommit: null,
                remoteCommit: null,
                hasUpdate: false,
                message: "当前运行目录不是 Git 工作台仓库，暂不支持网页自动更新",
            };
        }

        let disk = await readDiskStatus();
        if (force && (disk?.state === "failed" || disk?.state === "succeeded")) {
            await fsp.rm(statusFilePath, { force: true }).catch(() => undefined);
            disk = null;
        }

        const state: SystemUpdateState = disk?.state ?? "idle";
        const restartReady = canAutoRestart();
        const currentTs = now();

        if (state === "updating") {
            return {
                supported: true,
                canAutoRestart: restartReady,
                state: "updating",
                phase: disk?.phase,
                currentCommit: disk?.currentCommit || cachedCheck?.currentCommit || disk?.beforeCommit || null,
                remoteCommit: cachedCheck?.remoteCommit ?? null,
                hasUpdate: true,
                checkedAt: cachedCheck?.checkedAt,
                updatedAt: disk?.updatedAt,
                message: disk?.message || "正在更新界面与后台并准备重启，你的作品与配置不会受影响...",
            };
        }

        const shouldUseCache =
            !force &&
            state === "idle" &&
            cachedCheck !== null &&
            currentTs - cachedCheck.ts < CACHE_TTL_MS;

        let check = cachedCheck;
        if (!shouldUseCache || !check) {
            const branchResult = await runGit(repoRoot, ["symbolic-ref", "--short", "HEAD"], 3000).catch(() => null);
            const branch = (branchResult?.ok && branchResult.stdout.trim()) || "main";
            const [headRes, remoteRes] = await Promise.all([
                runGit(repoRoot, ["rev-parse", "HEAD"], 3000),
                runGit(repoRoot, ["ls-remote", "origin", `refs/heads/${branch}`], 3500),
            ]);
            const currentCommit =
                headRes.ok && headRes.stdout ? headRes.stdout : (disk?.currentCommit ?? null);
            const remoteCommit = remoteRes.ok ? parseRemoteSha(remoteRes.stdout) : null;
            const checkError = remoteCommit
                ? undefined
                : "暂时连不上更新服务器（离线或网络较慢），不影响本地使用";

            check = {
                branch,
                ts: currentTs,
                checkedAt: new Date(currentTs).toISOString(),
                currentCommit,
                remoteCommit,
                ...(checkError ? { checkError } : {}),
            };
            cachedCheck = check;
        }

        const hasUpdate = Boolean(
            check.currentCommit &&
                check.remoteCommit &&
                check.currentCommit !== check.remoteCommit &&
                state !== "succeeded",
        );

        return {
            supported: true,
            canAutoRestart: restartReady,
            state,
            ...(disk?.phase ? { phase: disk.phase } : {}),
            branch: check.branch,
            currentCommit: check.currentCommit,
            remoteCommit: check.remoteCommit,
            hasUpdate,
            checkedAt: check.checkedAt,
            ...(disk?.updatedAt ? { updatedAt: disk.updatedAt } : {}),
            ...(disk?.message ? { message: disk.message } : {}),
            ...(check.checkError ? { checkError: check.checkError } : {}),
        };
    };

    const triggerUpdate = async (): Promise<SystemUpdateStatus> => {
        if (!isSupported()) {
            throw new HttpError(409, "当前运行目录不是 Git 工作台仓库，暂不支持网页自动更新");
        }
        if (!canAutoRestart()) {
            throw new HttpError(
                409,
                "当前工作台不是通过启动脚本拉起的，无法自动重启；请先停止后运行 node scripts/studio.mjs update --force-stop --restart",
            );
        }

        const existing = await readDiskStatus();
        if (existing?.state === "updating") {
            return {
                supported: true,
                canAutoRestart: true,
                state: "updating",
                phase: existing.phase || "starting",
                currentCommit: existing.beforeCommit || null,
                remoteCommit: cachedCheck?.remoteCommit ?? null,
                hasUpdate: true,
                updatedAt: existing.updatedAt,
                message: existing.message || "工作台正在更新中，请稍候...",
            };
        }

        if (await checkEngineActiveJobs()) {
            throw new HttpError(
                409,
                "当前还有视频或图片正在生成，请等任务完成后再点一键更新。",
            );
        }

        const [diffWork, diffStaged, headRes] = await Promise.all([
            runGit(repoRoot, ["diff", "--quiet"], 3000),
            runGit(repoRoot, ["diff", "--cached", "--quiet"], 3000),
            runGit(repoRoot, ["rev-parse", "HEAD"], 3000),
        ]);
        if (!diffWork.ok || !diffStaged.ok) {
            throw new HttpError(
                409,
                "检测到本地程序文件有未提交修改，为防覆盖代码已暂停一键更新，请交给 AI 助手手动检查。",
            );
        }

        const currentCommit = headRes.ok && headRes.stdout ? headRes.stdout : null;
        const message = "正在更新界面与后台并准备重启，你的作品与配置不会受影响...";
        const updatedAt = await writeDiskStatus({
            state: "updating",
            phase: "starting",
            ...(currentCommit ? { beforeCommit: currentCommit } : {}),
            message,
        });
        cachedCheck = null;

        try {
            await spawnUpdate(repoRoot);
        } catch (err) {
            const errMsg = `启动更新进程失败: ${err instanceof Error ? err.message : String(err)}`;
            await writeDiskStatus({
                state: "failed",
                phase: "failed",
                ...(currentCommit ? { beforeCommit: currentCommit } : {}),
                message: errMsg,
            }).catch(() => undefined);
            throw new HttpError(500, errMsg);
        }

        return {
            supported: true,
            canAutoRestart: true,
            state: "updating",
            phase: "starting",
            currentCommit,
            remoteCommit: null,
            hasUpdate: true,
            updatedAt,
            message,
        };
    };

    return { getStatus, triggerUpdate };
}
