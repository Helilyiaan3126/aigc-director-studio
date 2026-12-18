import type { CanvasConnection, CanvasGenerationMode, CanvasNodeData } from "@/types/canvas";
import type { CanvasTheme } from "../canvas-theme";

export type CanvasNodeVisualRole = "asset" | "generator" | "shot" | "group" | "plugin";

type RoleInfo = {
    role: CanvasNodeVisualRole;
    mode?: CanvasGenerationMode;
    label: string;
    accentSide: "top" | "left" | "none";
    isImageDraft: boolean;
};

const modeLabels = { image: "生图卡", video: "生视频卡", text: "文本生成", audio: "音频生成" };

export function resolveCanvasNodeRole({ type, metadata }: Pick<CanvasNodeData, "type" | "metadata">): RoleInfo {
    switch (type) {
        case "group":
            return { role: "group", label: "分组", accentSide: "none", isImageDraft: false };
        case "config": {
            const mode = metadata?.generationMode || "image";
            return { role: mode === "video" ? "shot" : "generator", mode, label: modeLabels[mode], accentSide: "left", isImageDraft: false };
        }
        case "video":
            if (metadata?.studioCardId || (metadata?.generationMode === "video" && !metadata.content?.trim() && !metadata.studioAssetRelPath && !metadata.storageKey && !metadata.sourceShotNodeId)) return { role: "shot", label: "生视频卡", accentSide: "left", isImageDraft: false };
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

export function getNodeAccentColor(node: Pick<CanvasNodeData, "type" | "metadata">, theme: CanvasTheme): string {
    const info = resolveCanvasNodeRole(node);
    if (info.role === "shot") return theme.role.shot;
    if (info.role === "generator") return theme.role.generator;
    if (info.role === "group") return theme.role.group;
    if (info.role === "plugin") return theme.role.plugin;
    if (node.type === "image") return theme.role.image;
    if (node.type === "video") return theme.role.video;
    if (node.type === "text") return theme.role.text;
    if (node.type === "audio") return theme.role.audio;
    return theme.role.asset;
}

export function findShotOutput(shotId: string, nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    const videos = nodes.filter(node => node.type === "video" && resolveCanvasNodeRole(node).role === "asset");
    const marked = videos.find(node => node.metadata?.sourceShotNodeId === shotId);
    if (marked) return marked;
    const targets = new Set(connections.filter(edge => edge.fromNodeId === shotId).map(edge => edge.toNodeId));
    return videos.find(node => !node.metadata?.sourceShotNodeId && targets.has(node.id));
}

export function findSlotImage(projectId: string, relPath: string, nodes: CanvasNodeData[], mediaType: "image" | "video" = "image") {
    return nodes.find(node => node.type === mediaType && node.metadata?.studioAssetRelPath === relPath &&
        (!node.metadata.studioProjectId || node.metadata.studioProjectId === projectId));
}
