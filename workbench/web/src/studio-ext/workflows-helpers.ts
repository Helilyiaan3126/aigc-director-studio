import type { ComputeTargetInfo, WorkflowRecord } from "./types";
export const labels: Record<string, string> = {
    auto: "跟随工作流默认",
    "local:video": "本机 8188（视频）",
    "local:tela": "本机 Tela（极速直跑）",
    "local:image": "本机 8189（生图）",
    "cloud:auto": "云端 · 智能调度",
    "cloud:primary": "云端 · 主实例",
    "cloud:backup": "云端 · 备用实例",
};
export function targetOptions(
    kind?: string,
    targetsOrBackend?: ComputeTargetInfo[] | string,
    backendArg?: string,
) {
    const targets = Array.isArray(targetsOrBackend) ? targetsOrBackend : undefined;
    const backend = typeof targetsOrBackend === "string" ? targetsOrBackend : backendArg;
    return Object.entries(labels)
        .filter(([id]) =>
            backend === "tela"
                ? id === "auto" || id === "local:tela"
                : !kind || !id.startsWith("local:") || id === (kind === "image" ? "local:image" : "local:video"),
        )
        .filter(([id]) => !targets || !id.startsWith("local:") || targets.some(t => t.id === id && t.configured))
        .map(([value, label]) => ({ value, label: targets?.find(t => t.id === value)?.label || label }));
}
export function targetStatus(target?: ComputeTargetInfo) {
    if (target?.busy || target?.status === "busy") return "忙碌";
    const online = target?.online ?? target?.reachable;
    if (online == null) return "待检测";
    return online ? "在线" : "离线";
}
export function releaseGroup(w: WorkflowRecord) {
    return w.enabled ? "好友发布版" : w.pro_enabled ? "仅超测服" : "已停用";
}
