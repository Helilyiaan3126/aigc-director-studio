import type { AnnotationAnchor, AnnotationStatus } from "../types";

export function isAnnotationDone(status: AnnotationStatus): boolean {
    return status === "resolved" || status === "awaiting_review";
}

export function isAnnotationOpen(status: AnnotationStatus): boolean {
    return !isAnnotationDone(status);
}

export type AnnotationLane = "image" | "video" | "general";

export function getAnnotationLaneMeta(lane: AnnotationLane) {
    return {
        image: { label: "生图线", className: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200" },
        video: { label: "生视频线", className: "bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-200" },
        general: { label: "通用", className: "bg-stone-100 text-stone-700 dark:bg-stone-800 dark:text-stone-200" },
    }[lane];
}

export function resolveAnnotationLane({ anchor }: { anchor: AnnotationAnchor }, overrideLane?: AnnotationLane): AnnotationLane {
    if (overrideLane === "image" || overrideLane === "video" || overrideLane === "general") return overrideLane;
    if ("cardId" in anchor && anchor.cardId) return "video";
    switch (anchor.kind) {
        case "card_slot": return "video";
        case "image_region": return anchor.slotKey ? "video" : "image";
        case "node":
            if (anchor.nodeType === "video") return "video";
            if (anchor.nodeType === "image" || anchor.nodeType === "config") return "image";
            break;
        case "asset_file":
            if (/\.(mp4|mov|webm|mkv)$/i.test(anchor.relPath)) return "video";
            if (/\.(png|jpe?g|webp|gif|bmp)$/i.test(anchor.relPath)) return "image";
    }
    return "general";
}

export function buildAnnotationDispatchCommand(ids: string[], options?: { lane?: AnnotationLane; selectedOnly?: boolean }): string {
    const cleanIds: string[] = [];
    const seen = new Set<string>();
    for (const raw of ids) {
        const id = typeof raw === "string" ? raw.trim().replace(/^#/, "") : "";
        if (!id || seen.has(id)) continue;
        seen.add(id);
        cleanIds.push(id);
    }

    const list = cleanIds.map(id => `#${id}`).join("、");
    if (options?.lane === "image" || options?.lane === "video") {
        if (!list) return "当前轨道没有指定批注，请勿改动任何批注。";
        const target = options.lane === "image" ? "视频镜头卡" : "生图节点";
        return `请仅处理以下【${getAnnotationLaneMeta(options.lane).label}】工作台批注（${list}），不要改动其他轨道批注或${target}。`;
    }
    if (options?.selectedOnly) {
        return list ? `请仅处理以下指定工作台批注（${list}），不要改动未列出的其他批注。` : "未指定工作台批注，请勿改动任何批注。";
    }
    if (cleanIds.length === 0) {
        return "请处理工作台当前待处理批注";
    }
    if (cleanIds.length === 1) {
        return `请处理工作台批注 #${cleanIds[0]}`;
    }
    return `请按工作台当前待处理批注修改（${list}）`;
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
