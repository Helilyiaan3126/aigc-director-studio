import type { ProfileSchema, ProfileSlotSchema, VideoCard } from "./types";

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

export function validatePromptAgainstSchema(promptPrimary: string, promptZhNote: string, schema?: ProfileSchema | null): string[] {
    if (!schema) return [];
    const warnings: string[] = [];
    const phrases = schema.hints?.forbiddenPhrases || [];
    if (phrases.length) {
        const combined = `${promptPrimary}\n${promptZhNote}`.toLowerCase();
        const hits = phrases.filter((phrase) => combined.includes(phrase.toLowerCase()));
        if (hits.length) {
            warnings.push(`当前工作流 (${schema.id}) 启用了速度控制，禁止出现慢动作词：${hits.join("、")}`);
        }
    }
    return warnings;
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
