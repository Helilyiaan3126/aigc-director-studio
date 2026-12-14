import { hasMissingModels } from "./schema-helpers.ts";
import type { ComputeStatus, ComputeTargetInfo, WorkflowRecord } from "./types";
export const labels: Record<string, string> = {
    auto: "跟随工作流默认",
    "local:video": "本机 8188（视频）",
    "local:tela": "本机 Tela（极速直跑）",
    "local:image": "本机 8189（生图）",
    "cloud:auto": "云端 · 智能调度",
    "cloud:primary": "云端 · 主实例",
    "cloud:backup": "云端 · 备用实例",
};

type TargetContext = ComputeStatus & { schema?: WorkflowRecord };
type TargetOption = { value: string; label: string; disabled?: boolean };

export function targetDisabledReason(id: string, target: ComputeTargetInfo | undefined, context: TargetContext) {
    const { features, localHardware, localTela, schema } = context;
    if (id === "auto") return schema?.runnable === false ? "当前工作流不可用" : undefined;
    if (id.startsWith("cloud:")) {
        if (features?.cloudConfigured === false) return "未配置 Token · 无资费";
        if (schema?.cloudReady === false) return "云端不可用";
        if (target?.configured === false) return "此实例未配置";
        return;
    }
    if (!id.startsWith("local:")) return;
    if (features?.localGpu === false) return "本机算力已关闭";
    const hasReport = Boolean(features || localHardware || localTela);
    if (id === "local:tela") {
        if (target?.supported === false || localHardware?.localRunnable === false) return "配置不足 · 已灰置";
        const resolution = schema?.id.match(/(?:^|_)(480p|768p|1080p)(?:_|$)/)?.[1];
        if (resolution && localHardware?.supportedResolutions?.some(r => r === resolution) === false) return "本机不支持此分辨率";
        if (schema?.localSupported === false) return "配置不足 · 已灰置";
        if (hasReport && !localHardware?.localRunnable) return "待检测本机配置";
        if (target?.binaryReady === false || (hasReport && !localTela?.binaryReady)) return "待装本机引擎";
        if (target?.modelsReady === false || (hasReport && !localTela?.modelsReady) || hasMissingModels(schema?.localModelsMissing)) return "待装模型";
        if (schema?.localReady === false) return schema.localReason || target?.disabledReason || "本机未就绪";
    } else if (!target?.reachable && !target?.online) {
        if (schema || hasReport || target?.reachable !== undefined || target?.online !== undefined) return "本机未运行";
    }
}

export function targetOptions(
    kind?: string,
    targetsOrBackend?: ComputeTargetInfo[] | string,
    backendArg?: string,
    context: TargetContext = {},
): TargetOption[] {
    const targets = Array.isArray(targetsOrBackend) ? targetsOrBackend : undefined;
    const backend = typeof targetsOrBackend === "string" ? targetsOrBackend : backendArg;
    const available = new Map(targets?.map(t => [t.id, t]));
    const cloudIds = Array.from(available.keys()).filter(id => id.startsWith("cloud:"));
    const ids = new Set([...Object.keys(labels), ...cloudIds]);
    const showLocal = context.features?.localGpu !== false && Boolean(context.features || context.localHardware || context.localTela);
    return Array.from(ids).filter(id => {
        if (id === "auto" || id === "cloud:auto") return true;
        if (id.startsWith("cloud:")) {
            if ((backend !== "tela" || context.features?.cloudConfigured === false) && id in labels) return true;
            return !targets || available.has(id);
        }
        const target = available.get(id);
        if (targets && !target?.configured && !showLocal && target?.supported === undefined) return false;
        if (backend === "tela") return id === "local:tela";
        if (!kind) return !backend || id !== "local:tela";
        return id === (kind === "image" ? "local:image" : "local:video");
    }).map(value => {
        const target = available.get(value);
        const label = target?.label || labels[value] || value;
        const reason = targetDisabledReason(value, target, context);
        return reason ? { value, label: `${label} · ${reason}`, disabled: true } : { value, label };
    });
}
export function targetStatus(target?: ComputeTargetInfo) {
    if (target?.busy || target?.status === "busy") return "忙碌";
    if (target?.online || target?.reachable) return "在线";
    return target?.online == null && target?.reachable == null ? "待检测" : "离线";
}

export function localGpuOverview({ features, localHardware, localTela }: ComputeStatus, isZh = true) {
    if (localHardware?.localRunnable === false) {
        return {
            dot: "bg-amber-500",
            title: isZh ? "配置不足（已灰置）" : "Unsupported hardware (disabled)",
            description: localHardware.reason || localHardware.summary,
        };
    }
    if (features?.localGpu === false) {
        return { dot: "bg-stone-400", title: isZh ? "本机算力已关闭" : "Local GPU disabled", description: localHardware?.summary };
    }
    if (localTela?.binaryReady && localTela.modelsReady) {
        return { dot: "bg-emerald-500", title: isZh ? "本机可跑 · Tela W4A8" : "Ready · Tela W4A8", description: localHardware?.summary };
    }
    if (localHardware?.localRunnable) {
        const missing = [
            !localTela?.binaryReady && (isZh ? "Tela 引擎" : "Tela binary"),
            !localTela?.modelsReady && (isZh ? "模型" : "models"),
        ].filter(Boolean).join(isZh ? "和" : " and ");
        return {
            dot: "bg-amber-500",
            title: isZh ? "待装本机引擎/模型" : "Local setup required",
            description: isZh ? `缺少${missing}，请运行` : `Missing ${missing}. Run`,
            setup: "node scripts/studio.mjs setup-local",
        };
    }
    return { dot: "bg-stone-400", title: isZh ? "待检测" : "Not checked", description: localHardware?.summary };
}

export function releaseGroup(w: WorkflowRecord) {
    return w.enabled ? "好友发布版" : w.pro_enabled ? "仅超测服" : "已停用";
}
