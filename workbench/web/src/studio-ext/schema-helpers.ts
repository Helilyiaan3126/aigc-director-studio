import type { ProfileSchema, ProfileSlotSchema, VideoCard } from "./types";

export const ENGINE_IMAGE_PREFIX = "engine:";

export function isEngineImageModel(model?: string | null): boolean {
    return Boolean(model && model.startsWith(ENGINE_IMAGE_PREFIX));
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

export function defaultParamsForSchema(schema?: ProfileSchema | null): Record<string, unknown> {
    if (!schema) return {};
    const out: Record<string, unknown> = {};
    for (const param of schema.params) {
        out[param.key] = param.default;
    }
    return out;
}

export function naturalCompareShotId(a: string, b: string): number {
    return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
}
