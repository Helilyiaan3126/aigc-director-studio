import type { CanvasGenerationMode, CanvasNodeData } from "@/types/canvas";
import type { CanvasTheme } from "../canvas-theme";

export type CanvasNodeVisualRole = "asset" | "generator" | "shot" | "group" | "plugin";

type RoleInfo = {
    role: CanvasNodeVisualRole;
    mode?: CanvasGenerationMode;
    label: string;
    accentSide: "top" | "left" | "none";
    isImageDraft: boolean;
};

const modeLabels = { image: "生图卡", video: "视频生成", text: "文本生成", audio: "音频生成" };

export function resolveCanvasNodeRole({ type, metadata }: Pick<CanvasNodeData, "type" | "metadata">): RoleInfo {
    switch (type) {
        case "group":
            return { role: "group", label: "分组", accentSide: "none", isImageDraft: false };
        case "config": {
            const mode = metadata?.generationMode || "image";
            return { role: "generator", mode, label: modeLabels[mode], accentSide: "top", isImageDraft: false };
        }
        case "video":
            if (metadata?.studioCardId) return { role: "shot", label: "镜头卡", accentSide: "left", isImageDraft: false };
            return { role: "asset", label: "视频", accentSide: "none", isImageDraft: false };
        case "image":
            return {
                role: "asset", label: "图片", accentSide: "none",
                isImageDraft: !metadata?.content?.trim() && Boolean((metadata?.composerContent ?? metadata?.prompt ?? "").trim()),
            };
        case "text":
        case "audio":
            return { role: "asset", label: type === "text" ? "文本" : "音频", accentSide: "none", isImageDraft: false };
        default:
            return { role: "plugin", label: "插件", accentSide: "none", isImageDraft: false };
    }
}

export function getNodeRoleColor(role: CanvasNodeVisualRole, theme: CanvasTheme): string {
    return theme.role[role === "plugin" ? "asset" : role];
}
