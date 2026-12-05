import { useMemo } from "react";
import { useStudioStore } from "@/studio-ext/stores/use-studio-store";
import { targetOptions, targetStatus } from "@/studio-ext/workflows-helpers";
import { Lock } from "lucide-react";
import { Alert, Input, InputNumber, Select, Switch, Tag } from "antd";

import { VideoSettingsPanel } from "@/components/video-settings-panel";
import { canvasThemes } from "@/lib/canvas-theme";
import { isTelaProfile, snapH3Frames, validatePromptAgainstSchema } from "@/studio-ext/schema-helpers";
import type { ProfileParamSchema, ProfileSchema } from "@/studio-ext/types";
import { useEffectiveConfig, type AiConfig } from "@/stores/use-config-store";
import { useThemeStore } from "@/stores/use-theme-store";

type SchemaParamControlsProps = {
    schema?: ProfileSchema | null;
    params: Record<string, unknown>;
    promptPrimary: string;
    promptZhNote: string;
    isCloudMode?: boolean;
    onChange: (nextParams: Record<string, unknown>) => void;
    compact?: boolean;
};

export function SchemaParamControls({
    schema,
    params,
    promptPrimary,
    promptZhNote,
    isCloudMode = false,
    onChange,
    compact = false,
}: SchemaParamControlsProps) {
    const edition = useStudioStore(s => s.edition);
    const targets = useStudioStore(s => s.computeTargets);
    const showTargets = edition === "pro" || targets.some(t => t.configured && t.kind === "local");
    const refreshTargets = useStudioStore(s => s.refreshTargets);
    const theme = canvasThemes[useThemeStore((s) => s.theme)];
    const effectiveConfig = useEffectiveConfig();

    const warnings = useMemo(
        () => validatePromptAgainstSchema(promptPrimary, promptZhNote, schema),
        [promptPrimary, promptZhNote, schema],
    );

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
        <div className="space-y-3" onMouseDown={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()}>
            {warnings.length ? (
                <div className="space-y-1.5">
                    {warnings.map((msg) => (
                        <Alert key={msg} type="warning" showIcon title={msg} className="!py-1.5 !text-xs" />
                    ))}
                </div>
            ) : null}

            {schema ? (
                <>
                    {showTargets && schema.id !== "codex_builtin_image" && <label className="grid gap-1 text-xs">执行显卡
                        <Select onOpenChange={open => { if (open) void refreshTargets().catch(() => {}); }}
                            value={isTelaProfile(schema) && params.compute_target !== "local:tela" ? "auto" : String(params.compute_target ?? "auto")}
                            onChange={value => setParam("compute_target", value)}
                            options={targetOptions(schema.kind, targets, isTelaProfile(schema) ? "tela" : undefined).map(o => {
                                const status = targetStatus(targets.find(t => t.id === o.value));
                                return { ...o, label: o.value.endsWith("auto") ? o.label : <span><span style={{color:status === "在线" ? "green" : status === "忙碌" ? "orange" : "gray"}}>●</span> {o.label} · {status}</span> };
                            })}/>
                    </label>}
                    {schema.params.length ? (
                        <div className={compact ? "grid grid-cols-2 gap-2" : "grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3"}>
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
                    ) : null}

                    {frameSnapInfo ? (
                        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-stone-200 bg-stone-50/70 px-3 py-1.5 text-xs dark:border-stone-800 dark:bg-stone-900/50">
                            <span className="text-stone-500 dark:text-stone-400">H3 帧对齐 (17k+5)：</span>
                            <Tag className="!m-0" color="processing">
                                {frameSnapInfo.targetSec}s → {frameSnapInfo.frames} 帧 ({frameSnapInfo.actualSec}s @ {frameSnapInfo.fps}fps)
                            </Tag>
                        </div>
                    ) : null}
                </>
            ) : isCloudMode ? (
                <div className="rounded-lg border border-stone-200 p-3 dark:border-stone-800">
                    <VideoSettingsPanel
                        config={cloudPanelConfig}
                        theme={theme}
                        showTitle={false}
                        className="space-y-3"
                        onConfigChange={(key, value) => setParam(key, value)}
                    />
                </div>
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
    const locked = Boolean(param.locked);
    const size = compact ? "small" : "middle";

    return (
        <div className="flex min-w-0 flex-col gap-1">
            <div className="flex items-center justify-between gap-1.5">
                <span className="truncate text-xs font-medium text-stone-700 dark:text-stone-300">{param.label}</span>
                {locked ? (
                    <Tag className="!m-0 !inline-flex !items-center !gap-0.5 !px-1.5 !text-[10px]" color="default">
                        <Lock className="size-2.5" />
                        锁定
                    </Tag>
                ) : null}
            </div>

            {param.type === "select" ? (
                <Select
                    size={size}
                    disabled={locked}
                    value={value as string | number | undefined}
                    options={(param.options || []).map((opt) => ({ label: String(opt), value: opt }))}
                    getPopupContainer={(trigger) => trigger.parentElement || document.body}
                    onChange={(v) => onChange(v)}
                />
            ) : param.type === "number" ? (
                <InputNumber
                    size={size}
                    className="!w-full"
                    disabled={locked}
                    min={param.min}
                    max={param.max}
                    step={param.step ?? 1}
                    value={typeof value === "number" ? value : Number(value ?? param.default ?? 0)}
                    onChange={(v) => onChange(v ?? param.default)}
                />
            ) : param.type === "boolean" ? (
                <div className="flex h-7 items-center">
                    <Switch size={compact ? "small" : "default"} disabled={locked} checked={Boolean(value)} onChange={(v) => onChange(v)} />
                </div>
            ) : (
                <Input
                    size={size}
                    disabled={locked}
                    value={String(value ?? "")}
                    onChange={(e) => onChange(e.target.value)}
                />
            )}
        </div>
    );
}
