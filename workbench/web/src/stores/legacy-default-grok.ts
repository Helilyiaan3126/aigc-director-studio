import type { ModelChannel } from "./use-config-store";

const legacyModel = "grok-imagine-video";

export function stripLegacyDefaultGrok(channels: ModelChannel[], videoModel: string) {
    const cleaned = channels.map(channel => channel.id === "default" && !channel.apiKey.trim()
        ? { ...channel, models: channel.models.filter(model => model.name !== legacyModel) }
        : channel);
    const qualified = videoModel === "default::" + legacyModel;
    if (qualified || videoModel === legacyModel) {
        const available = cleaned.some(channel => (!qualified || channel.id === "default")
            && channel.models.some(model => model.name === legacyModel));
        if (!available) videoModel = "";
    }
    return { channels: cleaned, videoModel };
}
