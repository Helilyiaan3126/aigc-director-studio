import { execFile } from "node:child_process";
import path from "node:path";
import { HttpError } from "./fs-utils.ts";
import type { BranchListResponse, StudioEdition } from "./types.ts";

type RunResult = { code: number; stdout: string; stderr: string };
type CreateOptions = {
    branch: string;
    base?: string;
    edition?: StudioEdition;
    desktop?: boolean;
    start?: boolean;
    freshDeps?: boolean;
};

function argument(value: unknown, field: string): string {
    if (typeof value !== "string" || !value.trim() || /^-|[\0\r\n]/.test(value.trim())) {
        throw new HttpError(400, `无效的 ${field}`);
    }
    return value.trim();
}

function errorStatus(message: string): number {
    if (/already exists|active jobs?|already checked out|already used by worktree|已存在|运行中.*任务|已检出/i.test(message)) return 409;
    if (/not found|does not exist|不存在|未找到/i.test(message)) return 404;
    if (/invalid|required|unknown option|无效|非法|不能为空/i.test(message)) return 400;
    return 500;
}

export function createBranchLauncher(options: {
    repoRoot?: string;
    runLauncher?: (args: string[]) => Promise<RunResult>;
} = {}) {
    const repoRoot = options.repoRoot ?? path.resolve(import.meta.dirname, "../../..");
    const run = options.runLauncher ?? ((args: string[]) => new Promise<RunResult>((resolve, reject) => {
        execFile(process.execPath, [path.join(repoRoot, "scripts", "branch-launcher.mjs"), ...args, "--json"], {
            cwd: repoRoot, windowsHide: true, encoding: "utf8", maxBuffer: 8 * 1024 * 1024,
            timeout: ["create", "start"].includes(args[0]) ? 120_000 : 20_000,
        }, (error, stdout, stderr) => {
            if (error && (error.killed || typeof error.code !== "number")) return reject(new HttpError(500, error.message));
            resolve({ code: Number(error?.code ?? 0), stdout, stderr });
        });
    }));

    async function invoke(args: string[]) {
        const { code, stdout, stderr } = await run(args);
        let data;
        try {
            data = JSON.parse(stdout);
        } catch {
            if (!code) throw new HttpError(500, "分支启动器返回了无效 JSON");
        }
        if (code) {
            const message = typeof data?.error === "string" ? data.error : stderr.trim() || stdout.trim() || "分支启动器失败";
            throw new HttpError(errorStatus(message), message);
        }
        return data;
    }

    return {
        list: (): Promise<BranchListResponse> => invoke(["list"]),
        create(body: CreateOptions) {
            const args = ["create", argument(body?.branch, "branch")];
            if (body.base !== undefined) args.push("--base", argument(body.base, "base"));
            if (body.edition !== undefined) {
                if (!["pro", "friend"].includes(body.edition)) throw new HttpError(400, "无效的 edition");
                args.push("--edition", body.edition);
            }
            if (body.desktop === true) args.push("--desktop");
            if (body.start === true) args.push("--start");
            if (body.freshDeps === true) args.push("--fresh-deps");
            return invoke(args);
        },
        start(slug: string, body: { open?: boolean } = {}) {
            return invoke(["start", argument(slug, "slug"), ...(body?.open === true ? ["--open"] : [])]);
        },
        stop(slug: string, body: { force?: boolean } = {}) {
            return invoke(["stop", argument(slug, "slug"), ...(body?.force === true ? ["--force"] : [])]);
        },
        shortcut: (slug: string) => invoke(["shortcut", argument(slug, "slug")]),
        remove(slug: string, body: { force?: boolean; deleteBranch?: boolean } = {}) {
            const args = ["remove", argument(slug, "slug")];
            if (body.force === true) args.push("--force");
            if (body.deleteBranch === true) args.push("--delete-branch");
            return invoke(args);
        },
    };
}

export type BranchLauncher = ReturnType<typeof createBranchLauncher>;
