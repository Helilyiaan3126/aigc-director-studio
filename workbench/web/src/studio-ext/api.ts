import { getAuthorName, getClientId, getTabActiveProjectId } from "./collab-identity";
import type {
    JobProgress, PresencePeer,
    AnnotationAnchor,
    AnnotationStatus,
    AssetTreeNode,
    StudioEdition, ComputeTargetInfo, WorkflowDetailResponse, WorkflowRecord, WorkflowPreflightResult, WorkflowPreflightAllResponse,
    BridgeHealth,
    BranchSandboxInfo,
    BranchListResponse,
    CanvasBridgeOp,
    CloudPowerStatus,
    ProfileSchema,
    ProjectAsset,
    ShotBoardItem,
    StudioProjectSummary,
    SystemUpdateStatus,
    VideoCard,
    WorkbenchAnnotation,
    WorkbenchAnnotationDetail,
    WorkbenchContextDigest,
} from "./types";

const BRIDGE_BASE = (typeof import.meta !== "undefined" && import.meta.env?.VITE_STUDIO_BRIDGE_URL) || "";

export function studioBridgeUrl(path: string): string {
    const apiPath = path.replace(/^\/studio-api(?:\/api)?(?=\/|$)/, "/api");
    return BRIDGE_BASE
        ? BRIDGE_BASE.replace(/\/$/, "") + apiPath
        : apiPath.replace(/^\/api(?=\/|$)/, "/studio-api");
}

export function resolveProjectMediaUrl(value: string): string {
    const match = /^(?:https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?)?(\/(?:studio-api(?:\/api)?|api)\/projects\/[^/?#]+\/file\?[^#\s]+)$/i.exec(value);
    return match ? studioBridgeUrl(match[1]) : value;
}

export function projectFileUrl(projectId: string, relPath: string, cacheBust?: string | number): string {
    const q = new URLSearchParams({ relPath });
    if (cacheBust !== undefined) q.set("v", String(cacheBust));
    return studioBridgeUrl(`/api/projects/${encodeURIComponent(projectId)}/file?${q.toString()}`);
}

export function frozenBlobUrl(projectId: string, frozenBlobFile: string): string {
    return studioBridgeUrl(`/api/projects/${encodeURIComponent(projectId)}/frozen-blobs/${encodeURIComponent(frozenBlobFile)}`);
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await fetch(studioBridgeUrl(path), {
        ...init,
        headers: {
            ...(init?.body && !(init.body instanceof ArrayBuffer) && !(init.body instanceof Uint8Array) && typeof init.body === "string"
                ? { "Content-Type": "application/json" }
                : {}),
            ...(init?.method && !["GET", "HEAD"].includes(init.method) && {
                "X-Studio-Author": encodeURIComponent(getAuthorName()),
                "X-Studio-Client-Id": getClientId(),
            }),
            ...(init?.headers || {}),
        },
    });
    const text = await response.text();
    let parsed: Record<string, unknown> = {};
    try {
        parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
        parsed = { error: text || `HTTP ${response.status}` };
    }
    if (!response.ok) {
        const message = typeof parsed.error === "string" ? parsed.error : Array.isArray(parsed.errors) ? parsed.errors.join("; ") : `HTTP ${response.status}`;
        const err = new Error(message) as Error & { status?: number; payload?: unknown };
        err.status = response.status;
        err.payload = parsed;
        throw err;
    }
    return parsed as T;
}

export type EngineImageDispatch = {
    projectId?: string;
    profileId: string;
    prompt: string;
    params?: Record<string, unknown>;
    references?: Array<{ relPath?: string; dataUrl?: string; name?: string }>;
};

export function dispatchEngineImage(payload: EngineImageDispatch, signal?: AbortSignal) {
    return requestJson<{ ok: true; batchId: string; jobId: string; status: string; projectId: string | null }>("/api/engine/image-dispatch", {
        method: "POST",
        body: JSON.stringify(payload),
        signal,
    });
}

export function getEngineImageJob(jobId: string, projectId?: string | null, signal?: AbortSignal) {
    const query = projectId ? `?projectId=${encodeURIComponent(projectId)}` : "";
    return requestJson<{ jobId: string; status: string; progress?: JobProgress; elapsedSec?: number; imageUrls?: string[]; outputRelPaths?: string[]; error?: string; rawLog?: string }>(
        `/api/engine/image-jobs/${encodeURIComponent(jobId)}${query}`, { signal },
    );
}

type WorkflowUpdate = Partial<Pick<WorkflowDetailResponse, "graph" | "manifest">>;
type ProbeInput = { target?: string; url?: string; graph?: Record<string, unknown>; manifest?: Record<string, unknown> };
const workflows = "/api/engine/workflows";
const workflowPath = (id: string) => workflows + "/" + encodeURIComponent(id);
const jsonBody = (method: string, payload: unknown) => ({ method, body: JSON.stringify(payload) });

type SandboxResponse = { ok: boolean; sandbox: BranchSandboxInfo };
const branches = "/api/system/branches";
const branchPath = (slug: string) => branches + "/" + encodeURIComponent(slug);

async function branchRequest<T extends { ok: boolean; error?: string }>(path: string, init?: RequestInit) {
    const result = await requestJson<T>(path, init);
    if (!result.ok) throw new Error(result.error || "分支操作失败");
    return result;
}

export const saveStudioCanvas = <T = unknown>(
    projectId: string,
    canvasId: string,
    canvas: T,
    options?: { expectedRevision?: number; clientId?: string; source?: "agent" | "ui"; author?: string },
) =>
    requestJson<{ canvas: T }>(`/api/projects/${encodeURIComponent(projectId)}/canvases/${encodeURIComponent(canvasId)}`, {
        method: "PUT",
        headers: { "X-Studio-Author": encodeURIComponent(options?.author ?? getAuthorName()) },
        body: JSON.stringify({
            ...(canvas as Record<string, unknown>),
            author: options?.author ?? getAuthorName(),
            ...(options?.expectedRevision !== undefined ? { expectedRevision: options.expectedRevision } : {}),
            ...(options?.clientId ? { clientId: options.clientId } : {}),
            ...(options?.source ? { source: options.source } : {}),
        }),
    });

export const studioApi = {
    listBranches: () => branchRequest<BranchListResponse>(branches),
    createBranchSandbox: (payload: { branch: string; base?: string; edition?: StudioEdition; desktop?: boolean; start?: boolean }) =>
        branchRequest<SandboxResponse>(branches, jsonBody("POST", payload)),
    startBranchSandbox: (slug: string, opts: { open?: boolean } = {}) =>
        branchRequest<SandboxResponse>(branchPath(slug) + "/start", jsonBody("POST", opts)),
    stopBranchSandbox: (slug: string) => branchRequest<SandboxResponse>(branchPath(slug) + "/stop", jsonBody("POST", {})),
    createBranchShortcut: (slug: string) => branchRequest<SandboxResponse & { desktopShortcut: string }>(branchPath(slug) + "/shortcut", { method: "POST" }),
    removeBranchSandbox: (slug: string, opts?: { deleteBranch?: boolean }) =>
        branchRequest<{ ok: boolean; slug: string }>(branchPath(slug) + (opts?.deleteBranch ? "?deleteBranch=1" : ""), { method: "DELETE" }),
    getComputeTargets: (opts?: { probe?: boolean }) => requestJson<{ edition: StudioEdition; concurrencyMode: string; preferredSlot: string; targets: ComputeTargetInfo[] }>("/api/engine/targets" + (opts?.probe ? "?probe=1" : "")),
    listWorkflows: () => requestJson<{ ok: boolean; edition: StudioEdition; workflows: WorkflowRecord[] }>(workflows),
    getWorkflow: (id: string) => requestJson<WorkflowDetailResponse>(workflowPath(id)),
    createWorkflow: (payload: WorkflowUpdate & { id: string; clone_from?: string }) => requestJson<WorkflowDetailResponse>(workflows, jsonBody("POST", payload)),
    updateWorkflow: (id: string, payload: WorkflowUpdate) => requestJson<WorkflowDetailResponse>(workflowPath(id), jsonBody("PUT", payload)),
    deleteWorkflow: (id: string) => requestJson<{ ok: boolean; id: string }>(workflowPath(id), { method: "DELETE" }),
    preflightWorkflow: (id: string, payload: ProbeInput) => requestJson<WorkflowPreflightResult>(workflowPath(id) + "/preflight", jsonBody("POST", payload)),
    preflightAllWorkflows: (payload: ProbeInput & { include_disabled?: boolean }) => requestJson<WorkflowPreflightAllResponse>(workflows + "/preflight-all", jsonBody("POST", payload)),
    getHealth: (opts?: { probeRemote?: boolean }) =>
        requestJson<BridgeHealth>(opts?.probeRemote ? "/api/health?probeRemote=1" : "/api/health"),

    getCloudPowerStatus: (opts?: { refresh?: boolean }) =>
        requestJson<CloudPowerStatus>(opts?.refresh ? "/api/cloud/status?refresh=1" : "/api/cloud/status"),

    wakeCloudGpu: (slot?: string) =>
        requestJson<{ ok: true; cloud: CloudPowerStatus }>("/api/cloud/wake", {
            body: slot ? JSON.stringify({ slot }) : undefined,
            method: "POST",
        }),

    sleepCloudGpu: (slot?: string) =>
        requestJson<{ ok: true; cloud: CloudPowerStatus }>("/api/cloud/sleep", {
            body: slot ? JSON.stringify({ slot }) : undefined,
            method: "POST",
        }),

    getSystemUpdateStatus: (opts?: { force?: boolean }) =>
        requestJson<SystemUpdateStatus>(
            opts?.force ? "/api/system/update-status?force=1" : "/api/system/update-status",
        ),

    triggerSystemUpdate: () =>
        requestJson<{ ok: true; status: SystemUpdateStatus }>("/api/system/update", {
            method: "POST",
        }),

    listProjects: () => requestJson<{ activeProjectId: string | null; studioRoot: string; projects: StudioProjectSummary[] }>("/api/projects"),

    createProject: (payload: { projectId: string; title: string; summary?: string; aspect?: string }) =>
        requestJson<{ project: StudioProjectSummary; activeProjectId: string | null }>("/api/projects", {
            method: "POST",
            body: JSON.stringify(payload),
        }),

    setActiveProject: (projectId: string) =>
        requestJson<{ activeProjectId: string }>("/api/projects/active", {
            method: "POST",
            body: JSON.stringify({ projectId }),
        }),

    listAssets: (projectId: string) =>
        requestJson<{ projectId: string; tree: AssetTreeNode[]; assets: ProjectAsset[] }>(`/api/projects/${encodeURIComponent(projectId)}/assets`),

    uploadAsset: async (projectId: string, dir: string, filename: string, file: File | Blob) => {
        const q = new URLSearchParams({ dir, filename });
        const buf = await file.arrayBuffer();
        return requestJson<{ asset: ProjectAsset }>(`/api/projects/${encodeURIComponent(projectId)}/assets/upload?${q.toString()}`, {
            method: "POST",
            headers: { "Content-Type": "application/octet-stream" },
            body: buf,
        });
    },

    replaceAsset: async (projectId: string, relPath: string, file: File | Blob) => {
        const q = new URLSearchParams({ relPath });
        const buf = await file.arrayBuffer();
        return requestJson<{ asset: ProjectAsset; affectedCardIds: string[] }>(`/api/projects/${encodeURIComponent(projectId)}/assets/file?${q.toString()}`, {
            method: "PUT",
            headers: { "Content-Type": "application/octet-stream" },
            body: buf,
        });
    },

    deleteAsset: (projectId: string, relPath: string) => {
        const q = new URLSearchParams({ relPath });
        return requestJson<{ ok: true; relPath: string; affectedCardIds: string[] }>(`/api/projects/${encodeURIComponent(projectId)}/assets/file?${q.toString()}`, {
            method: "DELETE",
        });
    },

    listCanvases: <T = unknown>(projectId: string) =>
        requestJson<{ canvases: T[] }>(`/api/projects/${encodeURIComponent(projectId)}/canvases`),

    getCanvas: <T = unknown>(projectId: string, canvasId: string) =>
        requestJson<{ canvas: T }>(`/api/projects/${encodeURIComponent(projectId)}/canvases/${encodeURIComponent(canvasId)}`),

    createCanvas: <T = unknown>(projectId: string, payload: { title?: string; duplicateFromCanvasId?: string; canvas?: Partial<T> }) =>
        requestJson<{ canvas: T }>(`/api/projects/${encodeURIComponent(projectId)}/canvases`, {
            method: "POST",
            body: JSON.stringify(payload),
        }),

    saveCanvas: saveStudioCanvas,
    saveStudioCanvas,

    saveCanvasViewport: (projectId: string, canvasId: string, viewport: { x: number; y: number; k: number }) =>
        requestJson<{ ok: true; revision: number; viewport: { x: number; y: number; k: number } }>(
            `/api/projects/${encodeURIComponent(projectId)}/canvases/${encodeURIComponent(canvasId)}/viewport`,
            {
                method: "PATCH",
                body: JSON.stringify(viewport),
            },
        ),

    applyCanvasOps: <T = unknown>(
        projectId: string,
        canvasId: string,
        payload: {
            expectedRevision?: number;
            source?: "agent" | "ui";
            summary?: string;
            ops: CanvasBridgeOp[];
        },
    ) =>
        requestJson<{ canvas: T; batchId: string; summary: string; touchedNodeIds: string[] }>(
            `/api/projects/${encodeURIComponent(projectId)}/canvases/${encodeURIComponent(canvasId)}/ops`,
            {
                method: "POST",
                body: JSON.stringify(payload),
            },
        ),

    undoCanvasBatch: <T = unknown>(projectId: string, canvasId: string, batchId?: string) =>
        requestJson<{ canvas: T; undoneBatchId: string; touchedNodeIds: string[] }>(
            `/api/projects/${encodeURIComponent(projectId)}/canvases/${encodeURIComponent(canvasId)}/undo`,
            {
                method: "POST",
                body: JSON.stringify(batchId ? { batchId } : {}),
            },
        ),

    deleteCanvas: (projectId: string, canvasId: string) =>
        requestJson<{ ok: true }>(`/api/projects/${encodeURIComponent(projectId)}/canvases/${encodeURIComponent(canvasId)}`, {
            method: "DELETE",
        }),

    listAnnotations: (projectId: string, filters?: { canvasId?: string; status?: string }) => {
        const q = new URLSearchParams();
        if (filters?.canvasId) q.set("canvasId", filters.canvasId);
        if (filters?.status) q.set("status", filters.status);
        const qs = q.toString();
        return requestJson<{ annotations: WorkbenchAnnotation[] }>(
            `/api/projects/${encodeURIComponent(projectId)}/annotations${qs ? `?${qs}` : ""}`,
        );
    },

    createAnnotation: (
        projectId: string,
        payload: {
            canvasId?: string;
            author?: string;
            anchor: AnnotationAnchor;
            content: string;
            mode?: "staged" | "direct";
            overviewPngBase64?: string;
            cropPngBase64?: string;
            naturalWidth?: number;
            naturalHeight?: number;
            pixelBox?: { x: number; y: number; w: number; h: number };
        },
    ) =>
        requestJson<{ annotation: WorkbenchAnnotation }>(
            `/api/projects/${encodeURIComponent(projectId)}/annotations`,
            {
                method: "POST",
                body: JSON.stringify({ ...payload, author: payload.author ?? getAuthorName() }),
            },
        ),

    getAnnotation: (projectId: string, annotationId: string) =>
        requestJson<WorkbenchAnnotationDetail>(
            `/api/projects/${encodeURIComponent(projectId)}/annotations/${encodeURIComponent(annotationId)}`,
        ),

    updateAnnotation: (
        projectId: string,
        annotationId: string,
        patch: {
            author?: string;
            content?: string;
            status?: AnnotationStatus;
            agentSummary?: string;
            agentBatchId?: string;
            agentTouchedNodeIds?: string[];
            reply?: { author?: string; role?: "user" | "agent"; message: string };
        },
    ) =>
        requestJson<{ annotation: WorkbenchAnnotation }>(
            `/api/projects/${encodeURIComponent(projectId)}/annotations/${encodeURIComponent(annotationId)}`,
            {
                method: "PATCH",
                body: JSON.stringify({
                    ...patch,
                    ...(patch.reply && { reply: {
                        ...patch.reply,
                        role: patch.reply.role ?? (patch.reply.author === "agent" ? "agent" : "user"),
                    } }),
                }),
            },
        ),

    replyAnnotation: (projectId: string, annotationId: string, message: string, author = getAuthorName()) =>
        studioApi.updateAnnotation(projectId, annotationId, { author, reply: { message, author, role: "user" } }),

    deleteAnnotation: (projectId: string, annotationId: string) =>
        requestJson<{ ok: true }>(
            `/api/projects/${encodeURIComponent(projectId)}/annotations/${encodeURIComponent(annotationId)}`,
            { method: "DELETE" },
        ),

    annotationCropUrl: (projectId: string, relPath: string, cacheBust?: string | number) => {
        const filename = relPath.split("/").pop() || relPath;
        const q = cacheBust !== undefined ? `?v=${encodeURIComponent(String(cacheBust))}` : "";
        return studioBridgeUrl(
            `/api/projects/${encodeURIComponent(projectId)}/annotations-crops/${encodeURIComponent(filename)}${q}`,
        );
    },

    getContextDigest: (projectId: string, canvasId?: string) => {
        const q = canvasId ? `?canvasId=${encodeURIComponent(canvasId)}` : "";
        return requestJson<WorkbenchContextDigest>(
            `/api/projects/${encodeURIComponent(projectId)}/context-digest${q}`,
        );
    },

    getLastLocation: async () => {
        const last = await requestJson<{ projectId: string | null; canvasId: string | null; updatedAt?: string }>("/api/workbench/last-location");
        const tabProject = getTabActiveProjectId();
        return tabProject && last.projectId !== tabProject ? { projectId: tabProject, canvasId: null } : last;
    },

    setLastLocation: (projectId: string | null, canvasId: string | null) =>
        requestJson<{ projectId: string | null; canvasId: string | null; updatedAt?: string }>("/api/workbench/last-location", {
            method: "PUT",
            body: JSON.stringify({ projectId, canvasId }),
        }),

    eventsUrl: (projectId: string, location?: { clientId: string; author: string; canvasId: string; view: string }) =>
        studioBridgeUrl(`/api/projects/${encodeURIComponent(projectId)}/events${location ? "?" + new URLSearchParams(location) : ""}`),

    fetchPresence: (projectId: string) =>
        requestJson<{ peers: PresencePeer[] }>(`/api/projects/${encodeURIComponent(projectId)}/presence`),

    updatePresence: (projectId: string, peer: Pick<PresencePeer, "clientId" | "author" | "canvasId" | "view">) =>
        requestJson<{ peers: PresencePeer[] }>(`/api/projects/${encodeURIComponent(projectId)}/presence`, jsonBody("POST", peer)),

    listEngineProfiles: (refresh = false) =>
        requestJson<{
            ok: boolean;
            engineHealthy: boolean;
            codexImageAvailable?: boolean;
            defaultImageProfileId?: string | null;
            error?: string;
            profiles: ProfileSchema[];
        }>(`/api/engine/profiles${refresh ? "?refresh=1" : ""}`),

    reloadEngineProfiles: () =>
        requestJson<{
            ok: boolean;
            engineHealthy?: boolean;
            codexImageAvailable?: boolean;
            defaultImageProfileId?: string | null;
            profiles: ProfileSchema[];
        }>("/api/engine/profiles/reload", { method: "POST" }),

    listCards: (projectId: string) =>
        requestJson<{ cards: VideoCard[] }>(`/api/projects/${encodeURIComponent(projectId)}/cards`),

    getCard: (projectId: string, cardId: string) =>
        requestJson<{ card: VideoCard }>(`/api/projects/${encodeURIComponent(projectId)}/cards/${encodeURIComponent(cardId)}`),

    createCard: (projectId: string, payload: Partial<VideoCard>) =>
        requestJson<{ card: VideoCard }>(`/api/projects/${encodeURIComponent(projectId)}/cards`, {
            method: "POST",
            body: JSON.stringify(payload),
        }),

    updateCard: (projectId: string, cardId: string, patch: Partial<VideoCard> & { expectedRevision?: number }) =>
        requestJson<{ card: VideoCard }>(`/api/projects/${encodeURIComponent(projectId)}/cards/${encodeURIComponent(cardId)}`, {
            method: "PUT",
            body: JSON.stringify(patch),
        }),

    deleteCard: (projectId: string, cardId: string) =>
        requestJson<{ ok: true }>(`/api/projects/${encodeURIComponent(projectId)}/cards/${encodeURIComponent(cardId)}`, {
            method: "DELETE",
        }),

    dispatchCard: (
        projectId: string,
        cardId: string,
        options: {
            rerollFromCandidateId?: string;
            seed?: number;
            dispatchMode?: "local" | "cloud-record";
            modelOverride?: string;
            paramOverrides?: Record<string, unknown>;
        } = {},
    ) =>
        requestJson<{ card: VideoCard; candidate: VideoCard["candidates"][number] }>(
            `/api/projects/${encodeURIComponent(projectId)}/cards/${encodeURIComponent(cardId)}/dispatch`,
            {
                method: "POST",
                body: JSON.stringify(options),
            },
        ),

    syncCandidate: (projectId: string, cardId: string, candidateId: string) =>
        requestJson<{ card: VideoCard; candidate: VideoCard["candidates"][number] }>(
            `/api/projects/${encodeURIComponent(projectId)}/cards/${encodeURIComponent(cardId)}/candidates/${encodeURIComponent(candidateId)}/sync`,
            { method: "POST" },
        ),

    completeCloudCandidate: async (projectId: string, cardId: string, candidateId: string, blob: Blob, ext = "mp4") => {
        const q = new URLSearchParams({ ext });
        const buf = await blob.arrayBuffer();
        return requestJson<{ card: VideoCard; candidate: VideoCard["candidates"][number] }>(
            `/api/projects/${encodeURIComponent(projectId)}/cards/${encodeURIComponent(cardId)}/candidates/${encodeURIComponent(candidateId)}/complete?${q.toString()}`,
            {
                method: "POST",
                headers: { "Content-Type": "application/octet-stream" },
                body: buf,
            },
        );
    },

    failCloudCandidate: (projectId: string, cardId: string, candidateId: string, error: string, rawLog?: string) =>
        requestJson<{ card: VideoCard; candidate: VideoCard["candidates"][number] }>(
            `/api/projects/${encodeURIComponent(projectId)}/cards/${encodeURIComponent(cardId)}/candidates/${encodeURIComponent(candidateId)}/fail`,
            {
                method: "POST",
                body: JSON.stringify({ error, rawLog }),
            },
        ),

    adoptCandidate: (projectId: string, cardId: string, candidateId: string) =>
        requestJson<{ card: VideoCard }>(
            `/api/projects/${encodeURIComponent(projectId)}/cards/${encodeURIComponent(cardId)}/candidates/${encodeURIComponent(candidateId)}/adopt`,
            { method: "POST" },
        ),

    rejectCandidate: (projectId: string, cardId: string, candidateId: string, rejected?: boolean) =>
        requestJson<{ card: VideoCard }>(
            `/api/projects/${encodeURIComponent(projectId)}/cards/${encodeURIComponent(cardId)}/candidates/${encodeURIComponent(candidateId)}/reject`,
            {
                method: "POST",
                body: JSON.stringify(rejected === undefined ? {} : { rejected }),
            },
        ),

    restoreCandidate: (projectId: string, cardId: string, candidateId: string) =>
        requestJson<{ card: VideoCard }>(
            `/api/projects/${encodeURIComponent(projectId)}/cards/${encodeURIComponent(cardId)}/candidates/${encodeURIComponent(candidateId)}/restore`,
            { method: "POST" },
        ),

    upscaleCandidate: (projectId: string, cardId: string, candidateId: string, aspect?: string) =>
        requestJson<{ card: VideoCard; candidate: VideoCard["candidates"][number] }>(
            `/api/projects/${encodeURIComponent(projectId)}/cards/${encodeURIComponent(cardId)}/candidates/${encodeURIComponent(candidateId)}/upscale`,
            {
                method: "POST",
                body: JSON.stringify(aspect ? { aspect } : {}),
            },
        ),

    syncUpscale: (projectId: string, cardId: string, candidateId: string) =>
        requestJson<{ card: VideoCard; candidate: VideoCard["candidates"][number] }>(
            `/api/projects/${encodeURIComponent(projectId)}/cards/${encodeURIComponent(cardId)}/candidates/${encodeURIComponent(candidateId)}/upscale/sync`,
            { method: "POST" },
        ),

    listShots: (projectId: string) =>
        requestJson<{ shots: ShotBoardItem[] }>(`/api/projects/${encodeURIComponent(projectId)}/shots`),
};
