import type { CanvasConnection, CanvasNodeData } from "../types/canvas";
import type { ProfileSchema } from "./types";

export type UpstreamAsset = {
    nodeId: string;
    title: string;
    mediaType: "image" | "video";
    relPath?: string;
    url: string;
    slot?: string;
};

export function telaProfileId(model?: string) {
    const id = model?.replace(/^engine:/, "");
    return id?.startsWith("tela_") ? id : undefined;
}

export function canvasVideoAssets(
    owner: string, target: string, nodes: CanvasNodeData[], connections: CanvasConnection[],
    fileUrl: (owner: string, path: string) => string,
): UpstreamAsset[] {
    const byId = new Map(nodes.map(node => [node.id, node]));
    return connections.flatMap<UpstreamAsset>(edge => {
        if (edge.toNodeId !== target) return [];
        const node = byId.get(edge.fromNodeId);
        const meta = node?.metadata;
        if (!node || (node.type !== "image" && node.type !== "video") || !meta ||
            (meta.studioProjectId && meta.studioProjectId !== owner)) return [];
        const relPath = meta.studioAssetRelPath;
        const url = relPath ? fileUrl(owner, relPath) : meta.content;
        if (!url) return [];
        return [{ nodeId: node.id, title: node.title, relPath, url, mediaType: node.type === "video" ? "video" : "image",
            slot: edge.slot || edge.targetHandle }];
    });
}

/** Reserve explicit handles first, then fill free numbered references in connection order. */
export function bindCanvasSlots(schema: ProfileSchema | undefined, assets: UpstreamAsset[] = [],
    previous: Record<string, string> = {}) {
    const slots = { ...previous };
    if (!schema?.id.startsWith("tela_hybrid_")) return slots;
    const reserved = new Set<string>();
    for (const { slot, relPath, mediaType, title } of assets) {
        if (!slot) continue;
        if (!schema.slots.some(s => s.key === slot && s.mediaType === mediaType)) {
            throw new Error(`素材「${title}」与槽位 ${slot} 不匹配`);
        }
        if (!relPath) throw new Error(`请先将「${title}」导入项目再绑定 ${slot}`);
        if (reserved.has(slot)) throw new Error(`槽位 ${slot} 重复连线`);
        reserved.add(slot);
        for (const [oldKey, oldPath] of Object.entries(previous)) {
            if (oldPath === relPath && !reserved.has(oldKey) && slots[oldKey] === relPath) delete slots[oldKey];
        }
        slots[slot] = relPath;
    }
    for (const { slot, relPath, mediaType, title } of assets) {
        if (slot || !relPath || Object.values(slots).includes(relPath)) continue;
        const free = schema.slots.find(s => s.mediaType === mediaType && s.key.startsWith(mediaType) && !slots[s.key]);
        if (!free) throw new Error(`「${title}」没有可用的参考槽，请指定槽位或断开多余连线`);
        slots[free.key] = relPath;
    }
    return slots;
}
