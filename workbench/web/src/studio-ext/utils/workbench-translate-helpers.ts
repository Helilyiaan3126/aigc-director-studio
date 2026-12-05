export function detectTranslationDirection(text: string): "en" | "zh" {
    const nonSpace = text.replace(/\s+/g, "");
    if (!nonSpace) return "en";
    const cjkMatches = nonSpace.match(/[\u4e00-\u9fff]/g);
    const cjkCount = cjkMatches ? cjkMatches.length : 0;
    return cjkCount / nonSpace.length >= 0.25 ? "en" : "zh";
}
