import crypto from "node:crypto";
import type { Dirent } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { listCanvases } from "./canvases.ts";
import { EngineClientError } from "./engine-client.ts";
import type { EngineClient, EngineJobRecord } from "./engine-client.ts";
import {
    atomicWriteBytes,
    atomicWriteJson,
    HttpError,
    naturalCompare,
    normalizeRelPath,
    nowIso,
    readJsonIfExists,
    resolveSafeInside,
    sanitizeToken,
    sha256File,
} from "./fs-utils.ts";
import type {
    Candidate,
    FrozenReference,
    FrozenRun,
    ShotBoardItem,
    VideoCard,
} from "./types.ts";

const VALID_CARD_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const VIDEO_EXTS = new Set([".mp4", ".mov", ".mkv", ".webm", ".avi"]);
const AUDIO_EXTS = new Set([".mp3", ".wav", ".ogg", ".flac", ".aac", ".m4a"]);

export function validateCardId(cardId: string): string {
    if (typeof cardId !== "string" || !VALID_CARD_ID_RE.test(cardId)) {
        throw new HttpError(400, `无效的 Video Card ID: ${String(cardId)}`);
    }
    return cardId;
}

function cardFilePath(projectDir: string, cardId: string): string {
    const safeId = validateCardId(cardId);
    return path.join(projectDir, ".workbench", "cards", `${safeId}.json`);
}

function inferMediaType(ext: string): "image" | "video" | "audio" {
    const lower = ext.toLowerCase();
    if (VIDEO_EXTS.has(lower)) return "video";
    if (AUDIO_EXTS.has(lower)) return "audio";
    return "image";
}

function randomPositiveSeed(): number {
    return crypto.randomInt(1, 0x7fffffff);
}

export async function populateMissingSlotKeys(
    projectDir: string,
    card: VideoCard,
): Promise<VideoCard> {
    const missing: string[] = [];
    const slots = card.slots || {};
    for (const [slotKey, rawRel] of Object.entries(slots)) {
        if (typeof rawRel !== "string" || !rawRel.trim()) continue;
        try {
            const absPath = resolveSafeInside(projectDir, rawRel.trim());
            const st = await fs.stat(absPath);
            if (!st.isFile()) {
                missing.push(slotKey);
            }
        } catch {
            missing.push(slotKey);
        }
    }
    return {
        ...card,
        missingSlotKeys: missing,
    };
}

async function readCardOrThrow(projectDir: string, cardId: string): Promise<VideoCard> {
    const card = await readJsonIfExists<VideoCard>(cardFilePath(projectDir, cardId));
    if (!card) {
        throw new HttpError(404, `Video Card 不存在: ${cardId}`);
    }
    return card;
}

async function saveCardAndPopulate(projectDir: string, card: VideoCard): Promise<VideoCard> {
    const toSave: VideoCard = { ...card };
    delete toSave.missingSlotKeys;
    await atomicWriteJson(cardFilePath(projectDir, card.id), toSave);
    return populateMissingSlotKeys(projectDir, toSave);
}

export async function listCards(projectDir: string): Promise<{ cards: VideoCard[] }> {
    const dir = path.join(projectDir, ".workbench", "cards");
    let entries: Dirent[];
    try {
        entries = await fs.readdir(dir, { withFileTypes: true });
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") {
            return { cards: [] };
        }
        throw err;
    }

    const rawCards: VideoCard[] = [];
    for (const entry of entries) {
        if (!entry.isFile() || entry.name.startsWith(".") || !entry.name.toLowerCase().endsWith(".json")) {
            continue;
        }
        const card = await readJsonIfExists<VideoCard>(path.join(dir, entry.name));
        if (card && card.id) {
            rawCards.push(card);
        }
    }

    const cards = await Promise.all(rawCards.map((c) => populateMissingSlotKeys(projectDir, c)));
    cards.sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));
    return { cards };
}

export async function getCard(projectDir: string, cardId: string): Promise<{ card: VideoCard }> {
    const raw = await readCardOrThrow(projectDir, cardId);
    const card = await populateMissingSlotKeys(projectDir, raw);
    return { card };
}

export async function createCard(
    projectDir: string,
    projectId: string,
    payload: Partial<VideoCard> = {},
    defaultProfileId = "cloud_u32_768p",
): Promise<{ card: VideoCard }> {
    let id: string;
    if (typeof payload.id === "string" && payload.id.trim()) {
        id = validateCardId(payload.id.trim());
        const existing = await readJsonIfExists<VideoCard>(cardFilePath(projectDir, id));
        if (existing) {
            throw new HttpError(409, `Video Card 已存在: ${id}`);
        }
    } else {
        id = `card_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
    }

    const now = nowIso();
    const rawSlots: Record<string, string> = {};
    if (payload.slots && typeof payload.slots === "object") {
        for (const [k, v] of Object.entries(payload.slots)) {
            if (typeof v === "string" && v.trim()) {
                rawSlots[k] = normalizeRelPath(v.trim());
            }
        }
    }

    const card: VideoCard = {
        id,
        projectId,
        ...(typeof payload.shotId === "string" && payload.shotId.trim()
            ? { shotId: payload.shotId.trim() }
            : {}),
        title: typeof payload.title === "string" && payload.title.trim() ? payload.title.trim() : "未命名视频卡",
        profileId:
            typeof payload.profileId === "string" && payload.profileId.trim()
                ? payload.profileId.trim()
                : defaultProfileId,
        promptPrimary: typeof payload.promptPrimary === "string" ? payload.promptPrimary : "",
        promptZhNote: typeof payload.promptZhNote === "string" ? payload.promptZhNote : "",
        slots: rawSlots,
        params: payload.params && typeof payload.params === "object" ? { ...payload.params } : {},
        candidates: Array.isArray(payload.candidates) ? payload.candidates : [],
        revision: 1,
        createdAt: now,
        updatedAt: now,
    };

    const saved = await saveCardAndPopulate(projectDir, card);
    return { card: saved };
}

export async function updateCard(
    projectDir: string,
    cardId: string,
    patch: Partial<VideoCard> & { expectedRevision?: number },
): Promise<{ card: VideoCard }> {
    const existing = await readCardOrThrow(projectDir, cardId);

    if (patch.expectedRevision !== undefined && patch.expectedRevision !== existing.revision) {
        throw new HttpError(
            409,
            `Video Card 版本冲突 (expectedRevision=${patch.expectedRevision}, current=${existing.revision})`,
            { currentRevision: existing.revision, expectedRevision: patch.expectedRevision },
        );
    }

    const next: VideoCard = {
        ...existing,
        revision: existing.revision + 1,
        updatedAt: nowIso(),
    };

    if (typeof patch.title === "string") {
        next.title = patch.title.trim() || existing.title;
    }
    if ("shotId" in patch) {
        if (typeof patch.shotId === "string" && patch.shotId.trim()) {
            next.shotId = patch.shotId.trim();
        } else {
            delete next.shotId;
        }
    }
    if (typeof patch.profileId === "string" && patch.profileId.trim()) {
        next.profileId = patch.profileId.trim();
    }
    if (typeof patch.promptPrimary === "string") {
        next.promptPrimary = patch.promptPrimary;
    }
    if (typeof patch.promptZhNote === "string") {
        next.promptZhNote = patch.promptZhNote;
    }
    if (patch.slots && typeof patch.slots === "object") {
        const cleanedSlots: Record<string, string> = {};
        for (const [k, v] of Object.entries(patch.slots)) {
            if (typeof v === "string" && v.trim()) {
                cleanedSlots[k] = normalizeRelPath(v.trim());
            }
        }
        next.slots = cleanedSlots;
    }
    if (patch.params && typeof patch.params === "object") {
        next.params = { ...patch.params };
    }
    if ("adoptedCandidateId" in patch) {
        if (typeof patch.adoptedCandidateId === "string" && patch.adoptedCandidateId.trim()) {
            next.adoptedCandidateId = patch.adoptedCandidateId.trim();
        } else {
            delete next.adoptedCandidateId;
        }
    }

    const saved = await saveCardAndPopulate(projectDir, next);
    return { card: saved };
}

export async function deleteCard(
    projectDir: string,
    cardId: string,
): Promise<{ ok: true }> {
    const filePath = cardFilePath(projectDir, cardId);
    try {
        await fs.unlink(filePath);
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") {
            throw new HttpError(404, `Video Card 不存在: ${cardId}`);
        }
        throw err;
    }
    return { ok: true };
}

export async function freezeRun(
    projectDir: string,
    card: VideoCard,
    options: {
        rerollFromCandidateId?: string;
        seed?: number;
        modelOverride?: string;
        paramOverrides?: Record<string, unknown>;
    } = {},
): Promise<FrozenRun> {
    const seed =
        typeof options.seed === "number" && Number.isFinite(options.seed) && options.seed > 0
            ? Math.trunc(options.seed)
            : randomPositiveSeed();

    const blobsDir = path.join(projectDir, ".workbench", "frozen-blobs");
    await fs.mkdir(blobsDir, { recursive: true });

    if (options.rerollFromCandidateId) {
        const source = card.candidates.find((c) => c.id === options.rerollFromCandidateId);
        if (!source) {
            throw new HttpError(404, `找不到要重开的候选版本: ${options.rerollFromCandidateId}`);
        }
        const prev = source.frozenRun;
        const references: FrozenReference[] = [];
        for (const ref of prev.references) {
            const blobAbs = path.join(blobsDir, ref.frozenBlobFile);
            let blobExists = false;
            try {
                const st = await fs.stat(blobAbs);
                blobExists = st.isFile();
            } catch {
                blobExists = false;
            }
            if (!blobExists) {
                // Fallback only if frozen blob missing and original live file still exists
                const origAbs = resolveSafeInside(projectDir, ref.originalRelPath);
                try {
                    await fs.copyFile(origAbs, blobAbs);
                } catch {
                    throw new HttpError(
                        400,
                        `冻结参考文件缺失且原文件不可用: ${ref.frozenBlobFile}`,
                    );
                }
            }
            references.push({ ...ref });
        }

        return {
            promptPrimary: prev.promptPrimary,
            promptZhNote: prev.promptZhNote,
            profileId: options.modelOverride || prev.profileId,
            params: {
                ...(prev.params || {}),
                ...(options.paramOverrides || {}),
            },
            seed,
            references,
        };
    }

    const references: FrozenReference[] = [];
    const slotEntries = Object.entries(card.slots || {}).sort(([a], [b]) => naturalCompare(a, b));
    for (const [slotKey, rawRel] of slotEntries) {
        if (typeof rawRel !== "string" || !rawRel.trim()) continue;
        const normRel = normalizeRelPath(rawRel.trim());
        const absPath = resolveSafeInside(projectDir, normRel);
        let st;
        try {
            st = await fs.stat(absPath);
        } catch (err) {
            if ((err as NodeJS.ErrnoException).code === "ENOENT") {
                throw new HttpError(400, `槽位 '${slotKey}' 绑定的参考文件不存在: ${normRel}`);
            }
            throw err;
        }
        if (!st.isFile()) {
            throw new HttpError(400, `槽位 '${slotKey}' 绑定路径不是文件: ${normRel}`);
        }

        const sha256 = await sha256File(absPath);
        const ext = path.extname(absPath).toLowerCase() || ".bin";
        const frozenBlobFile = `${sha256}${ext}`;
        const frozenBlobRelPath = `.workbench/frozen-blobs/${frozenBlobFile}`;
        const blobAbs = path.join(blobsDir, frozenBlobFile);

        try {
            await fs.access(blobAbs);
        } catch (err) {
            if ((err as NodeJS.ErrnoException).code === "ENOENT") {
                const bytes = await fs.readFile(absPath);
                await atomicWriteBytes(blobAbs, bytes);
            } else {
                throw err;
            }
        }

        references.push({
            slotKey,
            originalRelPath: normRel,
            sha256,
            frozenBlobRelPath,
            frozenBlobFile,
            mediaType: inferMediaType(ext),
        });
    }

    return {
        promptPrimary: card.promptPrimary,
        promptZhNote: card.promptZhNote,
        profileId: options.modelOverride || card.profileId,
        params: {
            ...(card.params || {}),
            ...(options.paramOverrides || {}),
        },
        seed,
        references,
    };
}

function buildShotSpec(
    projectDir: string,
    projectId: string,
    card: VideoCard,
    candidateId: string,
    frozenRun: FrozenRun,
): Record<string, unknown> {
    const shotToken = `${sanitizeToken(card.shotId || card.id)}_${candidateId}`;
    const outputDir = path.join(projectDir, "outputs", "workbench");
    const blobsDir = path.join(projectDir, ".workbench", "frozen-blobs");

    const refs: Record<string, string> = {};
    let inputVideo: string | undefined;
    for (const ref of frozenRun.references) {
        const blobAbs = path.join(blobsDir, ref.frozenBlobFile);
        refs[ref.slotKey] = blobAbs;
        if (!inputVideo && ref.mediaType === "video") {
            inputVideo = blobAbs;
        }
    }

    const params = frozenRun.params || {};
    const spec: Record<string, unknown> = {
        project_id: projectId,
        shot_id: shotToken,
        profile: frozenRun.profileId,
        output_dir: outputDir,
        prompt_zh: frozenRun.promptPrimary,
        ...(typeof params.compute_target === "string" && params.compute_target.trim() ? { compute_target: params.compute_target.trim() } : {}),
        prompt_exec: frozenRun.promptPrimary,
        seed: frozenRun.seed,
        aspect: typeof params.aspect === "string" && params.aspect ? params.aspect : "16:9",
        refs,
    };

    if (inputVideo) spec.input_video = inputVideo;
    if (params.duration_sec !== undefined) spec.duration_sec = params.duration_sec;
    if (params.frames !== undefined) spec.frames = params.frames;
    if (params.width !== undefined) spec.width = params.width;
    if (params.height !== undefined) spec.height = params.height;
    if (params.ref_size !== undefined) spec.ref_size = params.ref_size;
    if (params.ref_image_size !== undefined) spec.ref_image_size = params.ref_image_size;
    if (params.upscale_2k !== undefined) spec.upscale_2k = params.upscale_2k;
    if (params.motion_repair_strength !== undefined) spec.motion_repair_strength = params.motion_repair_strength;
    if (params.lowres_scale !== undefined) spec.lowres_scale = params.lowres_scale;
    if (params.transition_step !== undefined) spec.transition_step = params.transition_step;
    if (params.unet_model !== undefined) spec.unet_model = params.unet_model;
    if (params.anime_strength !== undefined) spec.anime_strength = params.anime_strength;
    if (params.wushu_strength !== undefined) spec.wushu_strength = params.wushu_strength;
    if (params.backend !== undefined) spec.backend = params.backend;

    return spec;
}

export async function dispatchCard(
    studioRoot: string,
    projectId: string,
    cardId: string,
    engineClient: EngineClient,
    options: {
        rerollFromCandidateId?: string;
        seed?: number;
        dispatchMode?: "local" | "cloud-record";
        modelOverride?: string;
        paramOverrides?: Record<string, unknown>;
    } = {},
): Promise<{ card: VideoCard; candidate: Candidate }> {
    const projectDir = path.join(studioRoot, "projects", projectId);
    const card = await readCardOrThrow(projectDir, cardId);
    const frozenRun = await freezeRun(projectDir, card, options);

    const candId = `cand_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
    const dispatchMode: "local" | "cloud" =
        options.dispatchMode === "cloud-record" ? "cloud" : "local";

    const candidate: Candidate = {
        id: candId,
        cardId: card.id,
        status: "queued",
        rejected: false,
        createdAt: nowIso(),
        dispatchMode,
        frozenRun,
    };

    if (dispatchMode === "local") {
        const shotSpec = buildShotSpec(projectDir, projectId, card, candId, frozenRun);
        try {
            const dispatched = await engineClient.dispatchWithoutGate(shotSpec);
            candidate.status = "running";
            candidate.engineBatchId = dispatched.batchId;
            candidate.engineJobId = dispatched.jobId;
        } catch (err) {
            candidate.status = "failed";
            candidate.completedAt = nowIso();
            if (err instanceof EngineClientError) {
                candidate.error = err.message;
                candidate.rawLog = err.rawBody || err.message;
            } else {
                const msg = err instanceof Error ? err.message : String(err);
                candidate.error = msg;
                candidate.rawLog = err instanceof Error && err.stack ? err.stack : msg;
            }
        }
    }

    const updatedCard: VideoCard = {
        ...card,
        candidates: [...card.candidates, candidate],
        revision: card.revision + 1,
        updatedAt: nowIso(),
    };
    const saved = await saveCardAndPopulate(projectDir, updatedCard);
    const savedCandidate = saved.candidates.find((c) => c.id === candId) || candidate;
    return { card: saved, candidate: savedCandidate };
}

function extractProgress(job: EngineJobRecord): Candidate["progress"] | undefined {
    const p = job.progress;
    const stage = p?.stage || (job.current_shot ? `生成中: ${job.current_shot}` : undefined);
    const currentStep = p?.currentStep ?? p?.current_step ?? job.completed_shots;
    const totalSteps = p?.totalSteps ?? p?.total_steps ?? job.total_shots;
    const elapsedSec =
        p?.elapsedSec ?? p?.elapsed_sec ?? job.elapsed_sec ?? job.results?.[0]?.elapsed_sec;

    if (
        stage === undefined &&
        currentStep === undefined &&
        totalSteps === undefined &&
        elapsedSec === undefined
    ) {
        return undefined;
    }

    return {
        ...(stage !== undefined ? { stage } : {}),
        ...(typeof currentStep === "number" ? { currentStep } : {}),
        ...(typeof totalSteps === "number" ? { totalSteps } : {}),
        ...(typeof elapsedSec === "number" ? { elapsedSec } : {}),
    };
}

async function resolveEngineOutputToProjectRelPath(
    projectDir: string,
    rawVideoPath: string,
    fallbackBaseName: string,
): Promise<string> {
    const resolvedProject = path.resolve(projectDir);
    const resolvedVideo = path.resolve(rawVideoPath);
    const rel = path.relative(resolvedProject, resolvedVideo);
    const isInside =
        rel &&
        rel !== ".." &&
        !rel.startsWith(`..${path.sep}`) &&
        !rel.startsWith("../") &&
        !path.isAbsolute(rel);

    if (isInside) {
        return normalizeRelPath(rel);
    }

    // In test stubs or external output locations, copy into outputs/workbench/ so browser can stream it safely
    const ext = path.extname(resolvedVideo) || ".mp4";
    const destRel = `outputs/workbench/${fallbackBaseName}${ext}`;
    const destAbs = path.join(projectDir, destRel);
    try {
        const bytes = await fs.readFile(resolvedVideo);
        await atomicWriteBytes(destAbs, bytes);
        return destRel;
    } catch {
        return normalizeRelPath(rawVideoPath);
    }
}

export async function syncCandidateJob(
    projectDir: string,
    cardId: string,
    candidateId: string,
    engineClient: EngineClient,
): Promise<{ card: VideoCard; candidate: Candidate }> {
    const card = await readCardOrThrow(projectDir, cardId);
    const idx = card.candidates.findIndex((c) => c.id === candidateId);
    if (idx === -1) {
        throw new HttpError(404, `候选版本不存在: ${candidateId}`);
    }
    const cand = card.candidates[idx];
    if (!cand.engineJobId || cand.status === "completed" || cand.status === "failed") {
        const populated = await populateMissingSlotKeys(projectDir, card);
        return { card: populated, candidate: populated.candidates[idx] };
    }

    const job = await engineClient.getJob(cand.engineJobId);
    const progress = extractProgress(job);
    const nextCand: Candidate = {
        ...cand,
        ...(progress ? { progress } : {}),
    };

    if (job.status === "done") {
        const rawVideoPath = job.results?.[0]?.video_path || job.video_path;
        if (rawVideoPath) {
            nextCand.outputRelPath = await resolveEngineOutputToProjectRelPath(
                projectDir,
                rawVideoPath,
                `${sanitizeToken(card.shotId || card.id)}_${cand.id}`,
            );
        }
        nextCand.status = "completed";
        nextCand.completedAt = nowIso();
    } else if (job.status === "failed" || job.status === "submission_uncertain") {
        const fallbackMsg =
            job.status === "submission_uncertain"
                ? "提交结果待确认，请在远端核对任务记录，避免重复计费"
                : "引擎任务执行失败";
        nextCand.status = "failed";
        nextCand.completedAt = nowIso();
        nextCand.error = job.error || fallbackMsg;
        nextCand.rawLog = job.raw_log || job.log || job.error || fallbackMsg;
    } else {
        nextCand.status = job.status === "running" ? "running" : "queued";
    }

    const nextCandidates = [...card.candidates];
    nextCandidates[idx] = nextCand;
    const saved = await saveCardAndPopulate(projectDir, {
        ...card,
        candidates: nextCandidates,
        revision: card.revision + 1,
        updatedAt: nowIso(),
    });
    return { card: saved, candidate: saved.candidates[idx] };
}

export async function completeCloudCandidate(
    projectDir: string,
    cardId: string,
    candidateId: string,
    bytes: Uint8Array,
    ext = "mp4",
): Promise<{ card: VideoCard; candidate: Candidate }> {
    const card = await readCardOrThrow(projectDir, cardId);
    const idx = card.candidates.findIndex((c) => c.id === candidateId);
    if (idx === -1) {
        throw new HttpError(404, `候选版本不存在: ${candidateId}`);
    }

    const cleanExt = ext.replace(/[^A-Za-z0-9]/g, "").toLowerCase() || "mp4";
    const relPath = `outputs/workbench/${sanitizeToken(card.id)}_${sanitizeToken(candidateId)}.${cleanExt}`;
    const absPath = resolveSafeInside(projectDir, relPath);
    await atomicWriteBytes(absPath, bytes);

    const nextCand: Candidate = {
        ...card.candidates[idx],
        status: "completed",
        completedAt: nowIso(),
        outputRelPath: relPath,
    };
    const nextCandidates = [...card.candidates];
    nextCandidates[idx] = nextCand;

    const saved = await saveCardAndPopulate(projectDir, {
        ...card,
        candidates: nextCandidates,
        revision: card.revision + 1,
        updatedAt: nowIso(),
    });
    return { card: saved, candidate: saved.candidates[idx] };
}

export async function failCloudCandidate(
    projectDir: string,
    cardId: string,
    candidateId: string,
    error: string,
    rawLog?: string,
): Promise<{ card: VideoCard; candidate: Candidate }> {
    const card = await readCardOrThrow(projectDir, cardId);
    const idx = card.candidates.findIndex((c) => c.id === candidateId);
    if (idx === -1) {
        throw new HttpError(404, `候选版本不存在: ${candidateId}`);
    }

    const nextCand: Candidate = {
        ...card.candidates[idx],
        status: "failed",
        completedAt: nowIso(),
        error: error || "云端生成失败",
        ...(rawLog !== undefined ? { rawLog } : {}),
    };
    const nextCandidates = [...card.candidates];
    nextCandidates[idx] = nextCand;

    const saved = await saveCardAndPopulate(projectDir, {
        ...card,
        candidates: nextCandidates,
        revision: card.revision + 1,
        updatedAt: nowIso(),
    });
    return { card: saved, candidate: saved.candidates[idx] };
}

export async function adoptCandidate(
    projectDir: string,
    cardId: string,
    candidateId: string,
): Promise<{ card: VideoCard }> {
    const card = await readCardOrThrow(projectDir, cardId);
    const idx = card.candidates.findIndex((c) => c.id === candidateId);
    if (idx === -1) {
        throw new HttpError(404, `候选版本不存在: ${candidateId}`);
    }
    const cand = card.candidates[idx];
    if (cand.status !== "completed") {
        throw new HttpError(409, `只有已完成的候选版本才能被采用 (当前状态: ${cand.status})`);
    }

    const nextCandidates = [...card.candidates];
    if (cand.rejected) {
        nextCandidates[idx] = { ...cand, rejected: false };
    }

    const saved = await saveCardAndPopulate(projectDir, {
        ...card,
        adoptedCandidateId: candidateId,
        candidates: nextCandidates,
        revision: card.revision + 1,
        updatedAt: nowIso(),
    });
    return { card: saved };
}

export async function rejectCandidate(
    projectDir: string,
    cardId: string,
    candidateId: string,
    rejected?: boolean,
): Promise<{ card: VideoCard }> {
    const card = await readCardOrThrow(projectDir, cardId);
    const idx = card.candidates.findIndex((c) => c.id === candidateId);
    if (idx === -1) {
        throw new HttpError(404, `候选版本不存在: ${candidateId}`);
    }

    const nextRejected = rejected === undefined ? true : Boolean(rejected);
    const nextCandidates = [...card.candidates];
    nextCandidates[idx] = { ...card.candidates[idx], rejected: nextRejected };

    const nextCard: VideoCard = {
        ...card,
        candidates: nextCandidates,
        revision: card.revision + 1,
        updatedAt: nowIso(),
    };
    if (nextRejected && nextCard.adoptedCandidateId === candidateId) {
        delete nextCard.adoptedCandidateId;
    }

    const saved = await saveCardAndPopulate(projectDir, nextCard);
    return { card: saved };
}

export async function restoreCandidateToCard(
    projectDir: string,
    cardId: string,
    candidateId: string,
): Promise<{ card: VideoCard }> {
    const card = await readCardOrThrow(projectDir, cardId);
    const cand = card.candidates.find((c) => c.id === candidateId);
    if (!cand) {
        throw new HttpError(404, `候选版本不存在: ${candidateId}`);
    }

    const restoredSlots: Record<string, string> = {};
    for (const ref of cand.frozenRun.references) {
        restoredSlots[ref.slotKey] = ref.originalRelPath;
    }

    const saved = await saveCardAndPopulate(projectDir, {
        ...card,
        profileId: cand.frozenRun.profileId,
        promptPrimary: cand.frozenRun.promptPrimary,
        promptZhNote: cand.frozenRun.promptZhNote,
        slots: restoredSlots,
        params: { ...(cand.frozenRun.params || {}) },
        revision: card.revision + 1,
        updatedAt: nowIso(),
    });
    return { card: saved };
}

export async function upscaleCandidate(
    projectDir: string,
    projectId: string,
    cardId: string,
    candidateId: string,
    engineClient: EngineClient,
    aspect?: string,
    computeTarget?: string,
): Promise<{ card: VideoCard; candidate: Candidate }> {
    const card = await readCardOrThrow(projectDir, cardId);
    const idx = card.candidates.findIndex((c) => c.id === candidateId);
    if (idx === -1) {
        throw new HttpError(404, `候选版本不存在: ${candidateId}`);
    }
    const cand = card.candidates[idx];
    if (cand.status !== "completed" || !cand.outputRelPath) {
        throw new HttpError(409, "只有已产出视频的候选版本才能触发 2K 超分");
    }

    const inputAbs = resolveSafeInside(projectDir, cand.outputRelPath);
    try {
        const st = await fs.stat(inputAbs);
        if (!st.isFile()) {
            throw new HttpError(404, `候选视频文件不存在: ${cand.outputRelPath}`);
        }
    } catch (err) {
        if (err instanceof HttpError) throw err;
        if ((err as NodeJS.ErrnoException).code === "ENOENT") {
            throw new HttpError(404, `候选视频文件不存在: ${cand.outputRelPath}`);
        }
        throw err;
    }

    const resolvedAspect =
        aspect ||
        (typeof cand.frozenRun.params?.aspect === "string" && cand.frozenRun.params.aspect
            ? cand.frozenRun.params.aspect
            : "16:9");

    const now = nowIso();
    let upscale: Candidate["upscale"];
    try {
        const res = await engineClient.triggerUpscale({
            project_id: projectId,
            shot_id: `${sanitizeToken(card.shotId || card.id)}_${cand.id}_2k`,
            input_video: inputAbs,
            output_dir: path.join(projectDir, "outputs", "workbench"),
            aspect: resolvedAspect,
            backend: "remote_http",
            ...(typeof computeTarget === "string" && computeTarget.trim() ? { compute_target: computeTarget.trim() } : {}),
        });
        upscale = {
            status: "running",
            engineBatchId: res.batchId,
            engineJobId: res.jobId,
            createdAt: now,
        };
    } catch (err) {
        upscale = {
            status: "failed",
            error: err instanceof Error ? err.message : String(err),
            createdAt: now,
            completedAt: nowIso(),
        };
    }

    const nextCandidates = [...card.candidates];
    nextCandidates[idx] = { ...cand, upscale };

    const saved = await saveCardAndPopulate(projectDir, {
        ...card,
        candidates: nextCandidates,
        revision: card.revision + 1,
        updatedAt: nowIso(),
    });
    return { card: saved, candidate: saved.candidates[idx] };
}

export async function syncUpscaleJob(
    projectDir: string,
    cardId: string,
    candidateId: string,
    engineClient: EngineClient,
): Promise<{ card: VideoCard; candidate: Candidate }> {
    const card = await readCardOrThrow(projectDir, cardId);
    const idx = card.candidates.findIndex((c) => c.id === candidateId);
    if (idx === -1) {
        throw new HttpError(404, `候选版本不存在: ${candidateId}`);
    }
    const cand = card.candidates[idx];
    if (!cand.upscale || !cand.upscale.engineJobId) {
        throw new HttpError(400, "该候选版本尚未发起 2K 超分任务");
    }
    if (cand.upscale.status === "completed" || cand.upscale.status === "failed") {
        const populated = await populateMissingSlotKeys(projectDir, card);
        return { card: populated, candidate: populated.candidates[idx] };
    }

    const job = await engineClient.getJob(cand.upscale.engineJobId);
    const nextUpscale = { ...cand.upscale };

    if (job.status === "done") {
        const rawVideoPath = job.results?.[0]?.video_path || job.video_path;
        if (rawVideoPath) {
            nextUpscale.outputRelPath = await resolveEngineOutputToProjectRelPath(
                projectDir,
                rawVideoPath,
                `${sanitizeToken(card.shotId || card.id)}_${cand.id}_2k`,
            );
        }
        nextUpscale.status = "completed";
        nextUpscale.completedAt = nowIso();
    } else if (job.status === "failed" || job.status === "submission_uncertain") {
        const fallbackMsg =
            job.status === "submission_uncertain"
                ? "2K 超分提交结果待确认，请在远端核对任务记录"
                : "2K 超分执行失败";
        nextUpscale.status = "failed";
        nextUpscale.completedAt = nowIso();
        nextUpscale.error = job.error || fallbackMsg;
    } else {
        nextUpscale.status = job.status === "running" ? "running" : "queued";
    }

    const nextCandidates = [...card.candidates];
    nextCandidates[idx] = { ...cand, upscale: nextUpscale };

    const saved = await saveCardAndPopulate(projectDir, {
        ...card,
        candidates: nextCandidates,
        revision: card.revision + 1,
        updatedAt: nowIso(),
    });
    return { card: saved, candidate: saved.candidates[idx] };
}

export async function buildShotBoard(projectDir: string): Promise<{ shots: ShotBoardItem[] }> {
    const [{ cards }, { canvases }] = await Promise.all([
        listCards(projectDir),
        listCanvases(projectDir),
    ]);

    const cardCanvasMap = new Map<string, { canvasId: string; canvasNodeId: string }>();
    for (const canvas of canvases) {
        for (const rawNode of canvas.nodes || []) {
            if (!rawNode || typeof rawNode !== "object") continue;
            const node = rawNode as { id?: unknown; metadata?: { studioCardId?: unknown } };
            const studioCardId = node.metadata?.studioCardId;
            if (typeof studioCardId === "string" && studioCardId && !cardCanvasMap.has(studioCardId)) {
                cardCanvasMap.set(studioCardId, {
                    canvasId: canvas.id,
                    canvasNodeId: typeof node.id === "string" ? node.id : "",
                });
            }
        }
    }

    const shotCards = cards.filter((c) => typeof c.shotId === "string" && c.shotId.trim().length > 0);
    shotCards.sort((a, b) => naturalCompare(a.shotId!.trim(), b.shotId!.trim()));

    const shots: ShotBoardItem[] = shotCards.map((card) => {
        const shotId = card.shotId!.trim();
        const candidates = card.candidates || [];
        const adoptedCandidate = card.adoptedCandidateId
            ? candidates.find((c) => c.id === card.adoptedCandidateId && c.status === "completed")
            : undefined;
        const latestCandidate = candidates.length > 0 ? candidates[candidates.length - 1] : undefined;
        const totalCandidates = candidates.length;
        const activeCandidates = candidates.filter((c) => !c.rejected).length;

        let status: ShotBoardItem["status"] = "pending";
        if (adoptedCandidate) {
            status = "adopted";
        } else if (candidates.some((c) => c.status === "queued" || c.status === "running")) {
            status = "running";
        } else if (candidates.some((c) => !c.rejected && c.status === "completed")) {
            status = "candidates_ready";
        }

        const link = cardCanvasMap.get(card.id);
        return {
            shotId,
            cardId: card.id,
            title: card.title,
            status,
            ...(adoptedCandidate ? { adoptedCandidate } : {}),
            ...(latestCandidate ? { latestCandidate } : {}),
            totalCandidates,
            activeCandidates,
            ...(link ? { canvasId: link.canvasId, canvasNodeId: link.canvasNodeId } : {}),
            card,
        };
    });

    return { shots };
}
