import { requestImageQuestion } from "@/services/api/image";
import { useConfigStore } from "@/stores/use-config-store";
import { checkForbiddenPhrases, detectTranslationDirection, type ForbiddenPhraseMatch } from "./workbench-translate-helpers";

export { checkForbiddenPhrases, detectTranslationDirection, type ForbiddenPhraseMatch };

export async function translateTextInPlace(
    text: string,
    onDelta?: (partial: string) => void,
    signal?: AbortSignal,
): Promise<{ targetLang: "en" | "zh"; translatedText: string }> {
    const trimmed = text.trim();
    if (!trimmed) {
        throw new Error("没有可翻译的文本内容");
    }

    const store = useConfigStore.getState();
    const effectiveConfig = {
        ...store.config,
        channelMode: "local" as const,
        model: store.config.textModel || store.config.model,
    };

    if (!store.isAiConfigReady(effectiveConfig, effectiveConfig.model)) {
        store.openConfigDialog(false, "channels");
        throw new Error("请先在设置中配置文本模型与 API Key");
    }

    const targetLang = detectTranslationDirection(trimmed);
    const systemPrompt =
        targetLang === "en"
            ? "You are a concise AIGC storyboard & prompt translator. Translate the user's Chinese text into natural, production-grade English. Preserve @tags, shot IDs, numbers, and paragraph breaks. Output ONLY the translation without explanations."
            : "你是专业的 AIGC 分镜与提示词翻译助手。请将用户的英文忠实准确地译为自然简洁的中文，保留 @标签、镜头编号、数字与分段结构。只输出译文，不要附加解释。";

    let accumulated = "";
    const answer = await requestImageQuestion(
        effectiveConfig,
        [
            { role: "system", content: systemPrompt },
            { role: "user", content: trimmed },
        ],
        (delta) => {
            accumulated += delta;
            onDelta?.(accumulated);
        },
        { signal },
    );

    return {
        targetLang,
        translatedText: (answer || accumulated).trim(),
    };
}
