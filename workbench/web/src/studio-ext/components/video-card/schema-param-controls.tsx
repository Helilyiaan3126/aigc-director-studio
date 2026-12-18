import { useId, useMemo } from "react";
import { useComputeStatus, useStudioStore } from "@/studio-ext/stores/use-studio-store";
import { targetOptions, targetStatus } from "@/studio-ext/workflows-helpers";
import { Lock } from "lucide-react";
import { Input, InputNumber, Select, Switch, Tooltip } from "antd";

import { VideoSettingsPanel } from "@/components/video-settings-panel";
import { canvasThemes } from "@/lib/canvas-theme";
import { computeTargetForSchema, isTelaProfile, snapH3Frames } from "@/studio-ext/schema-helpers";
import type { ProfileParamSchema, ProfileSchema } from "@/studio-ext/types";
import { useEffectiveConfig, type AiConfig } from "@/stores/use-config-store";
import { useThemeStore } from "@/stores/use-theme-store";

type SchemaParamControlsProps = {
    schema?: ProfileSchema | null;
    params: Record<string, unknown>;
    isCloudMode?: boolean;
    onChange: (nextParams: Record<string, unknown>) => void;
    compact?: boolean;
};

export function SchemaParamControls({
    schema,
    params,
    isCloudMode = false,
    onChange,
    compact = false,
}: SchemaParamControlsProps) {
    const targetLabel = useId();
    const edition = useStudioStore(s => s.edition);
    const { features, localHardware, localTela, computeTargets: targets } = useComputeStatus();
    const showTargets = edition === "pro" || features?.localGpu !== false || targets.length > 0;
    const refreshTargets = useStudioStore(s => s.refreshTargets);
    const theme = canvasThemes[useThemeStore((s) => s.theme)];
    const effectiveConfig = useEffectiveConfig();

    const frameSnapInfo = useMemo(() => {
        if (!schema || schema.hints?.frameGrid !== "17k+5") return null;
        const fps = schema.hints?.fps || schema.fps || 24;
        const rawDuration = params.duration_sec ?? params.duration ?? params.seconds ?? schema.default_duration_sec ?? 8;
        const durationSec = typeof rawDuration === "number" ? rawDuration : Number(rawDuration);
        const targetSec = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 8;
        const snapped = snapH3Frames(targetSec, fps);
        return { targetSec, fps, ...snapped };
    }, [params.duration, params.duration_sec, params.seconds, schema]);

    const cloudPanelConfig: AiConfig = useMemo(
        () => ({
            ...effectiveConfig,
            vquality: typeof params.vquality === "string" && params.vquality ? params.vquality : effectiveConfig.vquality,
            size: typeof params.size === "string" && params.size ? params.size : effectiveConfig.size,
            videoSeconds: typeof params.videoSeconds === "string" && params.videoSeconds ? params.videoSeconds : effectiveConfig.videoSeconds,
            videoGenerateAudio:
                typeof params.videoGenerateAudio === "string" && params.videoGenerateAudio
                    ? params.videoGenerateAudio
                    : effectiveConfig.videoGenerateAudio,
            videoWatermark:
                typeof params.videoWatermark === "string" && params.videoWatermark
                    ? params.videoWatermark
                    : effectiveConfig.videoWatermark,
            videoMode: typeof params.videoMode === "string" && params.videoMode ? params.videoMode : effectiveConfig.videoMode,
        }),
        [effectiveConfig, params],
    );

    const setParam = (key: string, value: unknown) => {
        onChange({ ...params, [key]: value });
    };

    return (
        <div className="@container space-y-3" onMouseDown={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()}>

            {schema ? (
                <>
                    <div className="grid grid-cols-1 gap-3 @[420px]:grid-cols-2 @[640px]:grid-cols-3">
                        {showTargets && schema.id !== "codex_builtin_image" && (
                            <div className="flex min-w-0 flex-col gap-1">
                                <span id={targetLabel} className="text-xs font-medium text-stone-700 dark:text-stone-300">执行显卡</span>
                                <Select aria-labelledby={targetLabel} size={compact ? "small" : "middle"} onOpenChange={open => { if (open) void refreshTargets().catch(() => {}); }}
                                    value={computeTargetForSchema(String(params.compute_target ?? "auto"), schema)}
                                    onChange={value => setParam("compute_target", value)}
                                    popupMatchSelectWidth={false}
                                    options={targetOptions(schema.kind, targets, isTelaProfile(schema) ? "tela" : undefined, {
                                        features, localHardware, localTela, schema,
                                    }).map(o => {
                                        if (o.disabled || o.value.endsWith("auto")) return o;
                                        const status = targetStatus(targets.find(t => t.id === o.value));
                                        return { ...o, label: <span><span className={status === "在线" ? "text-emerald-500" : status === "忙碌" ? "text-amber-500" : "text-stone-400"}>●</span> {o.label} · {status}</span> };
                                    })}/>
                            </div>
                        )}
                        {schema.params.map((param) => (
                            <ParamField
                                key={param.key}
                                param={param}
                                value={params[param.key] ?? param.default}
                                compact={compact}
                                onChange={(val) => setParam(param.key, val)}
                            />
                        ))}
                    </div>

                    {schema.id.startsWith("tela_hybrid_") && (
                        <div className="text-xs text-muted-foreground">
                            {String(params.pins ?? "").trim() ? "已填 pins，自动禁用 Pika，使用无 LoRA 原生 20 步，避免立体声失相干。"
                                : params.no_lora || (Array.isArray(params.loras) && !params.loras.length)
                                ? "原生 20 步 · res_multistep · 9/3 · DNA"
                                : "极速 Pika 6 步 · 仅限零 pins"}
                            <div>pins 每张参考图填一项，写 none 或非负整数，不计视频和首尾帧。</div>
                        </div>
                    )}
                    {frameSnapInfo ? (
                        <div className="flex flex-wrap gap-1 text-[11px] tabular-nums text-muted-foreground">
                            <span className="text-stone-500 dark:text-stone-400">H3 帧对齐 (17k+5)：</span>
                            <span>
                                {frameSnapInfo.targetSec}s → {frameSnapInfo.frames} 帧 ({frameSnapInfo.actualSec}s @ {frameSnapInfo.fps}fps)
                            </span>
                        </div>
                    ) : null}
                </>
            ) : isCloudMode ? (
                <VideoSettingsPanel
                    config={cloudPanelConfig}
                    theme={theme}
                    showTitle={false}
                    className="space-y-3"
                    onConfigChange={(key, value) => setParam(key, value)}
                />
            ) : (
                <div className="text-xs text-stone-500 dark:text-stone-400">未匹配到工作流参数 Schema（引擎离线或自定义模型）</div>
            )}
        </div>
    );
}

function ParamField({
    param,
    value,
    compact,
    onChange,
}: {
    param: ProfileParamSchema;
    value: unknown;
    compact: boolean;
    onChange: (value: unknown) => void;
}) {
    const labelId = useId();
    const locked = Boolean(param.locked);
    const size = compact ? "small" : "middle";

    return (
        <div className="flex min-w-0 flex-col gap-1">
            <div className="flex items-center gap-1.5">
                <span id={labelId} className="text-xs font-medium text-stone-700 dark:text-stone-300">{param.label}</span>
                {locked ? (
                    <Tooltip title="该参数由工作流锁定"><span aria-label="已锁定"><Lock className="size-3 text-muted-foreground" /></span></Tooltip>
                ) : null}
            </div>

            {param.type === "select" ? (
                <Select
                    aria-labelledby={labelId}
                    size={size}
                    disabled={locked}
                    value={value as string | number | undefined}
                    options={(param.options || []).map((opt) => ({ label: String(opt), value: opt }))}
                    getPopupContainer={(trigger) => trigger.parentElement || document.body}
                    onChange={(v) => onChange(v)}
                />
            ) : param.type === "number" ? (
                <InputNumber
                    aria-labelledby={labelId}
                    size={size}
                    className="!w-full"
                    disabled={locked}
                    min={param.min}
                    max={param.max}
                    step={param.step ?? 1}
                    value={value == null ? null : Number(value)}
                    onChange={(v) => onChange(v ?? param.default)}
                />
            ) : param.type === "boolean" ? (
                <div className="flex h-7 items-center">
                    <Switch aria-labelledby={labelId} size={compact ? "small" : "default"} disabled={locked} checked={Boolean(value)} onChange={(v) => onChange(v)} />
                </div>
            ) : (
                <Input
                    aria-labelledby={labelId}
                    size={size}
                    disabled={locked}
                    value={String(value ?? "")}
                    onChange={(e) => onChange(e.target.value)}
                />
            )}
        </div>
    );
}
