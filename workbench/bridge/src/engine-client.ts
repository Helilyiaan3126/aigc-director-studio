import { computeStatusSchema, profileAvailabilitySchema } from "./compute.ts";
import type { ComputeStatus, JobProgress, ProfileSchema } from "./types.ts";

export class EngineClientError extends Error {
    status: number;
    rawBody: string;

    constructor(status: number, message: string, rawBody: string) {
        super(message);
        this.name = "EngineClientError";
        this.status = status;
        this.rawBody = rawBody;
    }
}

export type EngineJobRecord = {
    job_id: string;
    batch_id?: string;
    project_id?: string;
    status: "queued" | "running" | "done" | "failed" | string;
    current_shot?: string | null;
    completed_shots?: number;
    total_shots?: number;
    results?: Array<{
        shot_id?: string;
        video_path?: string;
        all_videos?: string[];
        image_path?: string;
        all_images?: string[];
        media_type?: string;
        elapsed_sec?: number;
        [key: string]: unknown;
    }>;
    video_path?: string;
    image_path?: string;
    error?: string | null;
    raw_log?: string;
    log?: string;
    progress?: JobProgress & {
        current_step?: number;
        total_steps?: number;
        node_type?: string;
        queue_position?: number;
        elapsed_sec?: number;
    };
    elapsed_sec?: number;
    [key: string]: unknown;
};

export function extractProgress(job: EngineJobRecord): JobProgress | undefined {
    const p = job.progress;
    const progress: JobProgress = {};
    const fields = {
        stage: p?.stage || (job.current_shot ? `生成中: ${job.current_shot}` : undefined),
        label: p?.label,
        message: p?.message,
        nodeType: p?.nodeType ?? p?.node_type,
    };
    for (const key of ["stage", "label", "message", "nodeType"] as const) {
        if (typeof fields[key] === "string") progress[key] = fields[key];
    }
    const numbers = {
        percent: p?.percent,
        currentStep: p?.currentStep ?? p?.current_step ?? (p?.percent === undefined ? job.completed_shots : undefined),
        totalSteps: p?.totalSteps ?? p?.total_steps ?? (p?.percent === undefined ? job.total_shots : undefined),
        queuePosition: p?.queuePosition ?? p?.queue_position,
        elapsedSec: p?.elapsedSec ?? p?.elapsed_sec ?? job.elapsed_sec ?? job.results?.[0]?.elapsed_sec,
    };
    for (const key of ["percent", "currentStep", "totalSteps", "queuePosition", "elapsedSec"] as const) {
        const value = numbers[key];
        if (typeof value === "number" && Number.isFinite(value)) progress[key] = value;
    }
    return Object.keys(progress).length ? progress : undefined;
}

export type EngineClient = {
    getBaseUrl: () => Promise<string>;
    checkHealth: () => Promise<{ healthy: boolean; error?: string; data?: unknown; compute?: ComputeStatus }>;
    getProfiles: (refresh?: boolean) => Promise<ProfileSchema[]>;
    dispatchWithoutGate: (
        shotSpec: Record<string, unknown>,
    ) => Promise<{ batchId: string; jobId: string; status: string; warnings?: string[] }>;
    getJob: (jobId: string) => Promise<EngineJobRecord>;
    triggerUpscale: (spec: {
        project_id: string;
        shot_id: string;
        input_video: string;
        output_dir: string;
        aspect?: string;
        backend?: string;
        compute_target?: string;
    }) => Promise<{ batchId: string; jobId: string; status: string }>;
};

async function parseErrorResponse(res: Response, stepLabel: string): Promise<EngineClientError> {
    const rawBody = await res.text();
    let detail = rawBody;
    try {
        const parsed = JSON.parse(rawBody) as { error?: unknown; errors?: unknown };
        if (Array.isArray(parsed.errors) && parsed.errors.length > 0) {
            detail = parsed.errors.map(String).join("; ");
        } else if (typeof parsed.error === "string" && parsed.error.trim()) {
            detail = parsed.error;
        }
    } catch {
        // Keep rawBody as detail
    }
    const msg = `${stepLabel} 失败 (HTTP ${res.status}): ${detail || res.statusText}`;
    return new EngineClientError(res.status, msg, rawBody);
}

async function fetchJson<T>(
    url: string,
    init: RequestInit | undefined,
    stepLabel: string,
): Promise<T> {
    const res = await fetch(url, {
        ...init,
        headers: {
            "Content-Type": "application/json",
            ...(init?.headers || {}),
        },
    });
    if (!res.ok) {
        throw await parseErrorResponse(res, stepLabel);
    }
    return (await res.json()) as T;
}

function normalizeProfile(raw: Partial<Omit<ProfileSchema, "backend">> & { backend?: string }): ProfileSchema {
    const fps = typeof raw.fps === "number" ? raw.fps : 24;
    return {
        ...profileAvailabilitySchema.parse(raw),
        supports_keyframe_guides: raw.supports_keyframe_guides,
        enabled: raw.enabled,
        pro_enabled: raw.pro_enabled,
        default_target: raw.default_target,
        order: raw.order,
        version: raw.version,
        tags: raw.tags,
        notes: raw.notes,
        id: String(raw.id || ""),
        label: String(raw.label || raw.id || ""),
        backend: raw.backend === "tela" ? "tela" : raw.backend === "cloud" || raw.backend === "remote_http" ? "cloud" : "local",
        mode: String(raw.mode || "ref2va"),
        kind: raw.kind === "image" || raw.kind === "upscale" ? raw.kind : "video",
        steps: typeof raw.steps === "number" ? raw.steps : 8,
        sampler: String(raw.sampler || ""),
        fps,
        uses_speed_slider: Boolean(raw.uses_speed_slider),
        ...(typeof raw.max_refs === "number" ? { max_refs: raw.max_refs } : {}),
        ...(typeof raw.default_duration_sec === "number"
            ? { default_duration_sec: raw.default_duration_sec }
            : {}),
        ...(typeof raw.default_upscale_2k === "boolean"
            ? { default_upscale_2k: raw.default_upscale_2k }
            : {}),
        presets: raw.presets && typeof raw.presets === "object" ? raw.presets : {},
        summary: String(raw.summary || ""),
        slots: Array.isArray(raw.slots) ? raw.slots : [],
        params: Array.isArray(raw.params) ? raw.params : [],
        hints: raw.hints
            ? {
                  forbiddenPhrases: Array.isArray(raw.hints.forbiddenPhrases)
                      ? raw.hints.forbiddenPhrases
                      : [],
                  frameGrid: raw.hints.frameGrid ?? null,
                  fps: typeof raw.hints.fps === "number" ? raw.hints.fps : fps,
                  ...(typeof raw.hints.minFrames === "number"
                      ? { minFrames: raw.hints.minFrames }
                      : {}),
                  ...(typeof raw.hints.maxFrames === "number"
                      ? { maxFrames: raw.hints.maxFrames }
                      : {}),
                  ...(raw.hints.promptLanguage ? { promptLanguage: raw.hints.promptLanguage } : {}),
              }
            : {
                  forbiddenPhrases: [],
                  frameGrid: null,
                  fps,
              },
    };
}

export function defaultEngineUrl(): string {
    return process.env.H3_ENGINE_URL || "http://127.0.0.1:" + (process.env.H3_ENGINE_PORT || "18199");
}

export function createEngineClient(resolveEngineUrl: () => string | Promise<string> = defaultEngineUrl): EngineClient {
    const getBaseUrl = async (): Promise<string> => {
        const raw = await resolveEngineUrl();
        return raw.replace(/\/+$/, "");
    };

    return {
        getBaseUrl,

        async checkHealth() {
            try {
                const base = await getBaseUrl();
                const res = await fetch(`${base}/api/health`, {
                    signal: AbortSignal.timeout(3000),
                });
                if (!res.ok) {
                    return { healthy: false, error: `HTTP ${res.status}` };
                }
                const data: unknown = await res.json();
                return { healthy: true, data, compute: computeStatusSchema.parse(data) };
            } catch (err) {
                return {
                    healthy: false,
                    error: err instanceof Error ? err.message : String(err),
                };
            }
        },

        async getProfiles(refresh = false): Promise<ProfileSchema[]> {
            const base = await getBaseUrl();
            if (refresh) {
                const reloadRes = await fetch(`${base}/api/profiles/reload`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: "{}",
                });
                if (reloadRes.ok) {
                    const data = (await reloadRes.json()) as { profiles?: Array<Partial<ProfileSchema>> };
                    return (data.profiles || []).map(normalizeProfile);
                }
                if (reloadRes.status !== 404 && reloadRes.status !== 405) {
                    throw await parseErrorResponse(reloadRes, "引擎 Profile 刷新");
                }
            }
            const data = await fetchJson<{ profiles?: Array<Partial<ProfileSchema>> }>(
                `${base}/api/profiles`,
                { method: "GET" },
                "获取引擎 Profiles",
            );
            return (data.profiles || []).map(normalizeProfile);
        },

        async dispatchWithoutGate(shotSpec: Record<string, unknown>) {
            const base = await getBaseUrl();
            const compiled = await fetchJson<{ batch_id?: string; ok?: boolean; shots?: { warnings?: string[] }[] }>(
                `${base}/api/compile`,
                {
                    method: "POST",
                    body: JSON.stringify(shotSpec),
                },
                "引擎编译 (/api/compile)",
            );
            const batchId = compiled.batch_id;
            if (!batchId) {
                throw new EngineClientError(502, "引擎编译未返回 batch_id", JSON.stringify(compiled));
            }

            await fetchJson(
                `${base}/api/batches/${encodeURIComponent(batchId)}/approve`,
                {
                    method: "POST",
                    body: JSON.stringify({ note: "workbench-auto-approve" }),
                },
                `引擎自动放行 (/api/batches/${batchId}/approve)`,
            );

            const runResp = await fetchJson<{ job_id?: string; status?: string }>(
                `${base}/api/batches/${encodeURIComponent(batchId)}/run`,
                {
                    method: "POST",
                    body: JSON.stringify({}),
                },
                `引擎执行 (/api/batches/${batchId}/run)`,
            );

            const jobId = runResp.job_id;
            if (!jobId) {
                throw new EngineClientError(502, "引擎执行未返回 job_id", JSON.stringify(runResp));
            }

            return {
                batchId,
                jobId,
                status: runResp.status || "queued",
                warnings: compiled.shots?.flatMap(shot => shot.warnings ?? []),
            };
        },

        async getJob(jobId: string): Promise<EngineJobRecord> {
            const base = await getBaseUrl();
            return fetchJson<EngineJobRecord>(
                `${base}/api/jobs/${encodeURIComponent(jobId)}`,
                { method: "GET" },
                `查询引擎任务 (${jobId})`,
            );
        },

        async triggerUpscale(spec) {
            const base = await getBaseUrl();
            const resp = await fetchJson<{ batch_id?: string; job_id?: string; status?: string }>(
                `${base}/api/upscale`,
                {
                    method: "POST",
                    body: JSON.stringify({
                        ...spec,
                        auto_approve: true,
                    }),
                },
                "触发 2K 超分 (/api/upscale)",
            );
            if (!resp.batch_id || !resp.job_id) {
                throw new EngineClientError(502, "超分接口未返回 batch_id/job_id", JSON.stringify(resp));
            }
            return {
                batchId: resp.batch_id,
                jobId: resp.job_id,
                status: resp.status || "queued",
            };
        },
    };
}
