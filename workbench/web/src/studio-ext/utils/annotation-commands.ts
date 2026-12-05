import type { AnnotationAnchor, AnnotationStatus } from "../types";

export function isAnnotationDone(status: AnnotationStatus): boolean {
    return status === "resolved" || status === "awaiting_review";
}

export function isAnnotationOpen(status: AnnotationStatus): boolean {
    return !isAnnotationDone(status);
}

export function buildAnnotationDispatchCommand(ids: string[]): string {
    const cleanIds: string[] = [];
    const seen = new Set<string>();
    for (const raw of ids) {
        const id = typeof raw === "string" ? raw.trim().replace(/^#/, "") : "";
        if (!id || seen.has(id)) continue;
        seen.add(id);
        cleanIds.push(id);
    }

    if (cleanIds.length === 0) {
        return "请处理工作台当前待处理批注";
    }
    if (cleanIds.length === 1) {
        return `请处理工作台批注 #${cleanIds[0]}`;
    }
    return `请按工作台当前待处理批注修改（${cleanIds.map((id) => `#${id}`).join("、")}）`;
}

export function describeAnnotationAnchor(anchor: AnnotationAnchor): string {
    switch (anchor.kind) {
        case "canvas_point":
            return `画布坐标 (${Math.round(anchor.x)}, ${Math.round(anchor.y)})`;
        case "node":
            return `节点 · ${anchor.nodeTitle || anchor.nodeId}`;
        case "image_region":
            if (anchor.slotKey) return `局部框选 · 槽位 ${anchor.slotKey}`;
            if (anchor.assetRelPath) return `局部框选 · ${anchor.assetRelPath.split("/").pop() || anchor.assetRelPath}`;
            return "图片局部框选";
        case "card_slot":
            return `参考槽 · ${anchor.slotKey}`;
        case "asset_file":
            return `资产 · ${anchor.relPath}`;
        case "text_selection": {
            const snippet = anchor.selectedText.trim().replace(/\s+/g, " ");
            return `划选文本 · 「${snippet.length > 24 ? `${snippet.slice(0, 24)}…` : snippet}」`;
        }
        default:
            return "工作台批注";
    }
}
