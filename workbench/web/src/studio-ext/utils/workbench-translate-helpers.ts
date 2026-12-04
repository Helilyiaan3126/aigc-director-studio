import type { ProfileSchema } from "../types";

export type ForbiddenPhraseMatch = {
    phrase: string;
    profileId: string;
    profileLabel: string;
};

export function detectTranslationDirection(text: string): "en" | "zh" {
    const nonSpace = text.replace(/\s+/g, "");
    if (!nonSpace) return "en";
    const cjkMatches = nonSpace.match(/[\u4e00-\u9fff]/g);
    const cjkCount = cjkMatches ? cjkMatches.length : 0;
    return cjkCount / nonSpace.length >= 0.25 ? "en" : "zh";
}

export function checkForbiddenPhrases(
    text: string,
    profiles: ProfileSchema[],
): ForbiddenPhraseMatch[] {
    const normalized = text.trim().toLowerCase();
    if (!normalized) return [];

    const matches: ForbiddenPhraseMatch[] = [];
    const seen = new Set<string>();

    for (const profile of profiles) {
        const phrases = profile.hints?.forbiddenPhrases || [];
        for (const rawPhrase of phrases) {
            const phrase = typeof rawPhrase === "string" ? rawPhrase.trim() : "";
            if (!phrase) continue;
            if (normalized.includes(phrase.toLowerCase())) {
                const key = `${profile.id}::${phrase.toLowerCase()}`;
                if (seen.has(key)) continue;
                seen.add(key);
                matches.push({
                    phrase,
                    profileId: profile.id,
                    profileLabel: profile.label || profile.id,
                });
            }
        }
    }

    return matches;
}
