import type { BridgeHealth, ComputeStatus, ProfileSchema, ProfileSlotSchema, VideoCard } from "./types";

export const ENGINE_IMAGE_PREFIX = "engine:";
export const CODEX_IMAGE_PROFILE_ID = "codex_builtin_image";
export const CODEX_IMAGE_MODEL_ID = `${ENGINE_IMAGE_PREFIX}${CODEX_IMAGE_PROFILE_ID}`;
export const WORKBENCH_IMAGE_DEFAULT_PRESET_KEY = "studio-image-default-preset";
export const WORKBENCH_IMAGE_DEFAULT_PRESET_VERSION = "codex-first-v1";

export function isEngineImageModel(model?: string | null): boolean {
    return Boolean(model && model.startsWith(ENGINE_IMAGE_PREFIX));
}

export function isCodexImageModel(model?: string | null): boolean {
    return model === CODEX_IMAGE_MODEL_ID;
}

export function toEngineImageModelId(profileId: string) {
    return `${ENGINE_IMAGE_PREFIX}${profileId}`;
}

export function extractEngineProfileId(model: string) {
    return model.slice(ENGINE_IMAGE_PREFIX.length);
}

export function getEngineImageProfiles(profiles: ProfileSchema[]) {
    return profiles.filter((profile) => profile.kind === "image");
}

export function getEngineVideoProfiles(profiles: ProfileSchema[]) {
    return profiles.filter((profile) => profile.kind !== "image");
}

export const DEFAULT_TURBO_VIDEO_PROFILE_ID = "tela_w4a8_pika_480p";
export const FALLBACK_VIDEO_PROFILE_ID = "cloud_u32_768p";

export function isTelaProfile(schema?: Pick<ProfileSchema, "backend" | "default_target"> | null) {
    return schema?.backend === "tela" || schema?.default_target === "local:tela";
}

type VideoCompute = ComputeStatus & Pick<BridgeHealth, "computeTargets">;

export const hasMissingModels = (value?: string[] | boolean | null) =>
    Array.isArray(value) ? value.length > 0 : Boolean(value);

export function videoProfileAvailability(profile: ProfileSchema, compute: VideoCompute = {}) {
    const { features, localHardware, localTela, computeTargets } = compute;
    const tela = isTelaProfile(profile);
    const local = computeTargets?.find(t => t.id === (tela ? "local:tela" : "local:video"));
    const legacyLocal = profile.default_target?.startsWith("local:") ?? profile.backend === "local";
    const resolution = profile.id.match(/(?:^|_)(480p|768p|1080p)(?:_|$)/)?.[1];
    const resolutionUnsupported = resolution && localHardware?.supportedResolutions?.some(r => r === resolution) === false;
    const unsupported = profile.localSupported === false || local?.supported === false
        || (tela && (localHardware?.localRunnable === false || resolutionUnsupported));
    const modelsMissing = hasMissingModels(profile.localModelsMissing) || (tela && (localTela?.modelsReady === false || local?.modelsReady === false));
    const binaryMissing = tela && (localTela?.binaryReady === false || local?.binaryReady === false);
    const localDetected = tela
        ? localHardware?.localRunnable && localTela?.binaryReady && localTela.modelsReady
        : local?.reachable || local?.online;
    const canLocal = features?.localGpu !== false && !unsupported && !modelsMissing && !binaryMissing
        && (profile.localReady ?? (localDetected || (!features && legacyLocal)));
    const canCloud = features?.cloudConfigured !== false
        && (profile.cloudReady ?? (features?.cloudConfigured === true || (!legacyLocal && profile.localReady !== true)));
    const disabled = profile.runnable === false || (!canLocal && !canCloud);
    if (disabled) {
        const badge = tela && unsupported ? "本机配置不足"
            : modelsMissing ? "待装本地模型"
            : binaryMissing ? "待装本机引擎"
            : !canCloud ? "需云端 Token" : "暂不可用";
        const reason = profile.localReason || local?.disabledReason || (tela && localHardware?.reason) || badge;
        return { disabled, canLocal, canCloud, badge, reason };
    }
    const offload = profile.localOffloadLevel ?? local?.offloadLevel ?? localHardware?.offloadLevel;
    const badge = canLocal && canCloud ? "本机+云端"
        : canCloud ? "仅云端"
        : !tela ? "本机"
        : offload === "light" ? "本机 · 轻Offload"
        : offload === "moderate" ? "本机 · 中度Offload" : "本机 · Tela";
    return { disabled, canLocal, canCloud, badge, reason: canLocal ? "" : profile.localReason };
}

export function pickDefaultVideoProfile(profiles: ProfileSchema[], compute?: VideoCompute) {
    const video = profiles.filter(p => p.kind === "video");
    const runnable = video.filter(p => !videoProfileAvailability(p, compute).disabled);
    return runnable.find(p => p.id === DEFAULT_TURBO_VIDEO_PROFILE_ID && p.localReady !== false && (p.localReady || !p.cloudReady))
        ?? runnable.find(p => p.id === FALLBACK_VIDEO_PROFILE_ID && p.cloudReady !== false)
        ?? runnable[0] ?? video[0];
}

export function computeTargetForSchema(target: string, schema: ProfileSchema) {
    if (isTelaProfile(schema)) {
        return target === "auto" || target === "local:tela" || target.startsWith("cloud:") ? target : "auto";
    }
    return target === "local:tela" ? "auto" : target;
}

export function reconcileParamsForSchema(prevParams: Record<string, unknown>, nextSchema?: ProfileSchema | null) {
    if (!nextSchema) return { ...prevParams };
    const params = defaultParamsForSchema(nextSchema);
    for (const param of nextSchema.params) {
        const value = prevParams[param.key];
        if (param.locked || value === undefined) continue;
        switch (param.type) {
            case "select":
                if (param.options?.some(option => option === value)) params[param.key] = value;
                break;
            case "number": {
                const n = typeof value === "string" && value.trim() ? Number(value) : value;
                if (typeof n === "number" && Number.isFinite(n) && n >= (param.min ?? -Infinity) && n <= (param.max ?? Infinity)) params[param.key] = n;
                break;
            }
            case "boolean":
                params[param.key] = Boolean(value);
                break;
            case "text":
                if (typeof value === "string") params[param.key] = value;
                break;
        }
    }
    const target = prevParams.compute_target;
    if (typeof target === "string" && target.trim()) {
        params.compute_target = computeTargetForSchema(target, nextSchema);
    }
    return params;
}

export function reconcileSlotsForSchema(prevSlots: Record<string, string>, nextSchema?: ProfileSchema | null) {
    if (!nextSchema?.slots.length) return { slots: { ...prevSlots }, removedKeys: [] };
    const allowed = new Set(nextSchema.slots.map(slot => slot.key));
    const slots: Record<string, string> = {};
    const removedKeys: string[] = [];
    for (const [key, path] of Object.entries(prevSlots)) {
        if (allowed.has(key)) slots[key] = path;
        else if (path) removedKeys.push(key);
    }
    return { slots, removedKeys };
}

export function getEngineWorkflowStatus(profiles: ProfileSchema[], engineHealthy: boolean) {
    const hasProfiles = profiles.length > 0;
    return {
        groupLabel: engineHealthy ? "引擎工作流" : hasProfiles ? "引擎工作流（引擎离线）" : "引擎工作流（未连接）",
        hasProfiles,
        showOfflineHint: !engineHealthy && !hasProfiles,
    };
}

export function snapH3Frames(durationSec?: number, fps = 24): { frames: number; actualSec: number } {
    const raw = typeof durationSec === "number" && Number.isFinite(durationSec) ? Math.round(durationSec * fps) : 192;
    const k = Math.max(2, Math.min(21, Math.round((raw - 5) / 17)));
    const frames = 17 * k + 5;
    return {
        frames,
        actualSec: Number((frames / fps).toFixed(2)),
    };
}

export type ResolvedCardSlot = ProfileSlotSchema & {
    boundRelPath?: string;
    missingOnDisk: boolean;
};

export function resolveCardSlotBindings(card: Pick<VideoCard, "slots" | "missingSlotKeys">, schema?: ProfileSchema | null): ResolvedCardSlot[] {
    if (!schema) return [];
    const missingSet = new Set(card.missingSlotKeys || []);
    return schema.slots.map((slot) => ({
        ...slot,
        boundRelPath: card.slots[slot.key] || undefined,
        missingOnDisk: Boolean(card.slots[slot.key] && missingSet.has(slot.key)),
    }));
}

const KEYFRAME_GUIDE_KEYS = new Set(["first_frame", "last_frame"]);

export function partitionCardSlots(slots: ResolvedCardSlot[]): {
    guideSlots: ResolvedCardSlot[];
    refSlots: ResolvedCardSlot[];
} {
    const guideSlots = slots.filter((slot) => KEYFRAME_GUIDE_KEYS.has(slot.key));
    const refSlots = slots.filter((slot) => !KEYFRAME_GUIDE_KEYS.has(slot.key));
    if (guideSlots.length > 0 && refSlots.length > 0) {
        return { guideSlots, refSlots };
    }
    return { guideSlots: [], refSlots: slots };
}

export function resolveVideoHandoffProfileId(
    existingProfileId: string,
    targetSlot: "first_frame" | "last_frame",
    profiles: ProfileSchema[],
    fallbackProfileId: string,
): string {
    if (existingProfileId === fallbackProfileId) return existingProfileId;
    const schema = profiles.find((p) => p.id === existingProfileId);
    if (schema?.slots.some((slot) => slot.key === targetSlot)) {
        return existingProfileId;
    }
    return fallbackProfileId;
}

export function videoHandoffProfiles(profiles: ProfileSchema[], compute: VideoCompute) {
    const runnable = profiles.filter(p => p.kind === "video" && !videoProfileAvailability(p, compute).disabled);
    const firstFrame = runnable.filter(p => p.slots.some(slot => slot.key === "first_frame"));
    const preferred = (family: string) => firstFrame.find(p => p.id === family + "768p")
        ?? firstFrame.find(p => p.id.startsWith(family));
    const tela = preferred("tela_fl2va_w4a8_");
    return {
        u32: preferred("cloud_u32_"),
        tela,
        forCard(profileId: string, slot: "first_frame" | "last_frame") {
            const compatible = runnable.filter(p => p.slots.some(s => s.key === slot));
            const fallback = compatible.find(p => p === tela) ?? compatible.find(p => p.id === "fl2va_8step") ?? compatible[0];
            if (!fallback) return undefined;
            const id = resolveVideoHandoffProfileId(profileId, slot, profiles, fallback.id);
            return compatible.find(p => p.id === id);
        },
    };
}

export function defaultParamsForSchema(schema?: ProfileSchema | null): Record<string, unknown> {
    if (!schema) return {};
    const out: Record<string, unknown> = {};
    for (const param of schema.params) {
        out[param.key] = param.default;
    }
    return out;
}

export function getEngineImageJobTerminalError(job: { status?: string | null; error?: string | null }): string | null {
    if (job.status === "submission_uncertain") {
        return job.error || "提交结果待确认，请在远端核对任务记录，以免重复计费";
    }
    if (job.status === "failed") {
        return job.error || "引擎生图失败";
    }
    return null;
}

export function naturalCompareShotId(a: string, b: string): number {
    return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
}

export function resolveDefaultImageModel(options: {
    currentModel?: string;
    hasConfiguredChannel: boolean;
    profiles: ProfileSchema[];
    appliedPreset?: string | null;
}): { model: string; presetVersion: string } | null {
    const hasCodex = options.profiles.some((p) => p.id === CODEX_IMAGE_PROFILE_ID);
    const hasH3Image = options.profiles.some((p) => p.id === "h3_image_t2i");
    if (options.currentModel === CODEX_IMAGE_MODEL_ID && !hasCodex) {
        return hasH3Image
            ? { model: toEngineImageModelId("h3_image_t2i"), presetVersion: WORKBENCH_IMAGE_DEFAULT_PRESET_VERSION }
            : null;
    }
    if (options.appliedPreset === WORKBENCH_IMAGE_DEFAULT_PRESET_VERSION) {
        return null;
    }
    if (options.hasConfiguredChannel && options.currentModel && !isEngineImageModel(options.currentModel)) {
        return null;
    }
    if (hasCodex) {
        return { model: CODEX_IMAGE_MODEL_ID, presetVersion: WORKBENCH_IMAGE_DEFAULT_PRESET_VERSION };
    }
    if (hasH3Image && (!options.currentModel || !options.hasConfiguredChannel)) {
        return { model: toEngineImageModelId("h3_image_t2i"), presetVersion: WORKBENCH_IMAGE_DEFAULT_PRESET_VERSION };
    }
    return null;
}
