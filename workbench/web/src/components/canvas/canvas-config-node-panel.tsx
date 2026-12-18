import { resolveCanvasNodeRole } from "@/lib/canvas/node-role";
import { GenerationProgressSurface } from "@/studio-ext/components/generation-progress-surface";
import type { ReactNode } from "react";
import { Image as ImageIcon, LoaderCircle, MessageSquare, Music2, Play, Square, Video } from "lucide-react";
import { Button, Segmented } from "antd";
import { useTranslation } from "react-i18next";

import { VideoCardModelPicker, extractCloudModelName } from "@/studio-ext/components/video-card/video-card-model-picker";
import { telaProfileId } from "@/studio-ext/canvas-video-inputs";
import { ModelPicker } from "@/components/model-picker";
import { EngineImageSettingsPopover } from "@/studio-ext/components/image/engine-image-params-popover";
import { isEngineImageModel } from "@/studio-ext/schema-helpers";
import { defaultConfig, resolveModelForCapability, useConfigStore, useEffectiveConfig, type AiConfig } from "@/stores/use-config-store";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import { CanvasImageSettingsPopover } from "./canvas-image-settings-popover";
import { CanvasAudioSettingsPopover, type CanvasAudioSettingKey } from "./canvas-audio-settings-popover";
import { CanvasVideoSettingsPopover } from "./canvas-video-settings-popover";
import { CanvasTextSettingsPopover } from "./canvas-text-settings-popover";
import type { CanvasGenerationMode, CanvasNodeData, CanvasNodeMetadata } from "@/types/canvas";

type CanvasConfigNodePanelProps = {
    children?: ReactNode;
    preview?: string;
    inspector?: boolean;
    studioVideo?: boolean;
    node: CanvasNodeData;
    isRunning: boolean;
    inputSummary: { textCount: number; imageCount: number; videoCount: number; audioCount: number };
    onConfigChange: (nodeId: string, patch: Partial<CanvasNodeMetadata>) => void;
    onClearError?: (nodeId: string) => void;
    onGenerate: (nodeId: string) => void;
    onStop: (nodeId: string) => void;
    onComposerToggle: () => void;
};

export function CanvasConfigNodePanel({ node, isRunning, inputSummary, onConfigChange, onClearError, onGenerate, onStop, onComposerToggle, inspector, studioVideo, children, preview }: CanvasConfigNodePanelProps) {
    const { t } = useTranslation();
    const globalConfig = useEffectiveConfig();
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const mode = node.metadata?.generationMode || "image";
    const config = buildNodeConfig(globalConfig, node, mode);
    const hasAnyInput = Boolean(inputSummary.textCount || inputSummary.imageCount || inputSummary.videoCount || inputSummary.audioCount);
    const hasComposerContent = Boolean((node.metadata?.composerContent ?? node.metadata?.prompt ?? "").trim());
    const canGenerate = Boolean(node.metadata?.studioCardId) || hasComposerContent || (mode === "audio" ? inputSummary.textCount > 0 : hasAnyInput);

    if (!inspector) {
        const counts = [[inputSummary.imageCount, "图"], [inputSummary.textCount, "文"], [inputSummary.videoCount, "视频"], [inputSummary.audioCount, "音频"]]
            .filter(([count]) => count).map(([count, kind]) => `${count} ${kind}`).join(" · ");
        const model = (mode === "video" && telaProfileId(node.metadata?.model)) || (config.model.includes("codex") ? "Codex" : config.model);
        return <div className="flex h-full w-full flex-col justify-between gap-2 px-5 py-3 text-sm" style={{ color: theme.node.text }}>
            <div className="flex items-center justify-between gap-2"><strong className="truncate">{resolveCanvasNodeRole(node).label} · {model}</strong>
                <Button size="small" shape="circle" aria-label={isRunning ? "停止" : "生成"} disabled={!isRunning && !canGenerate}
                    icon={isRunning ? <Square size={13} /> : <Play size={13} />}
                    onMouseDown={e => e.stopPropagation()} onClick={() => isRunning ? onStop(node.id) : onGenerate(node.id)} />
            </div>
            <p className="line-clamp-4 whitespace-pre-wrap leading-relaxed">{preview?.trim() || "双击或点击编排写提示词…"}</p>
            <div className="flex items-center justify-between text-xs"><span style={{ color: theme.node.muted }}>{counts || "无连线参考"}</span>
                <button onMouseDown={e => e.stopPropagation()} onClick={onComposerToggle}>编辑</button></div>
        </div>;
    }
    return (
        <div className="flex w-full flex-col p-3 text-sm" style={{ color: theme.node.text }} onWheel={(event) => event.stopPropagation()}>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
                <div className="shrink-0 text-sm font-semibold">{resolveCanvasNodeRole(node).label}</div>
                <div className="cursor-default" onMouseDown={(event) => event.stopPropagation()}>
                    <Segmented
                        size="small"
                        className="canvas-config-mode !rounded-md !p-0.5"
                        value={mode}
                        onChange={(value) => onConfigChange(node.id, { generationMode: value as CanvasGenerationMode })}
                        options={[
                            {
                                value: "image",
                                label: (
                                    <span className="inline-flex items-center gap-1">
                                        <ImageIcon className="size-3.5" />
                                        {t("canvas.configNode.image")}
                                    </span>
                                ),
                            },
                            {
                                value: "text",
                                label: (
                                    <span className="inline-flex items-center gap-1">
                                        <MessageSquare className="size-3.5" />
                                        {t("canvas.configNode.text")}
                                    </span>
                                ),
                            },
                            {
                                value: "video",
                                label: (
                                    <span className="inline-flex items-center gap-1">
                                        <Video className="size-3.5" />
                                        {t("canvas.configNode.video")}
                                    </span>
                                ),
                            },
                            {
                                value: "audio",
                                label: (
                                    <span className="inline-flex items-center gap-1">
                                        <Music2 className="size-3.5" />
                                        {t("canvas.configNode.audio")}
                                    </span>
                                ),
                            },
                        ]}
                    />
                </div>
            </div>

            <div className="mb-2 space-y-2">
                {mode === "video" && studioVideo ? (
                    <VideoCardModelPicker compact value={telaProfileId(node.metadata?.model) || config.model}
                        onChange={(id, schema) => onConfigChange(node.id, { model: schema ? id : extractCloudModelName(id), engineParams: undefined })} />
                ) : <ModelPicker className="canvas-compact-control h-10" config={config} value={config.model} onChange={(model) => onConfigChange(node.id, { model, engineParams: undefined })} capability={mode} includeEngineProfiles={mode === "image"} onMissingConfig={() => openConfigDialog(true)} fullWidth />}
                {mode === "video" ? (
                    <CanvasVideoSettingsPopover config={config} placement="topRight" buttonClassName="canvas-compact-control !h-10 !w-full !justify-start !rounded-lg !px-2" onConfigChange={(key, value) => onConfigChange(node.id, videoConfigPatch(key, value))} />
                ) : mode === "image" ? (
                    isEngineImageModel(config.model)
                        ? <EngineImageSettingsPopover model={config.model} params={node.metadata?.engineParams} onChange={(engineParams) => onConfigChange(node.id, { engineParams })} compact />
                        : <CanvasImageSettingsPopover config={config} placement="topRight" autoAdjustOverflow={false} buttonClassName="canvas-compact-control !h-10 !w-full !justify-start !rounded-lg !px-2" onConfigChange={(key, value) => onConfigChange(node.id, key === "count" ? { count: Number(value) || 1 } : { [key]: value })} />
                ) : mode === "audio" ? (
                    <CanvasAudioSettingsPopover config={config} placement="topRight" buttonClassName="canvas-compact-control !h-10 !w-full !justify-start !rounded-lg !px-2" onConfigChange={(key, value) => onConfigChange(node.id, audioConfigPatch(key, value))} />
                ) : (
                    <CanvasTextSettingsPopover config={config} count={node.metadata?.textCount || 1} placement="topRight" buttonClassName="canvas-compact-control !h-10 !w-full !justify-start !rounded-lg !px-2" onConfigChange={(_, value) => onConfigChange(node.id, { reasoningEffort: value })} onCountChange={(textCount) => onConfigChange(node.id, { textCount })} />
                )}
            </div>

            {children}
            {(isRunning || node.metadata?.status === "loading" || node.metadata?.status === "error") && (
                <div className="mb-2 cursor-default" onMouseDown={(event) => event.stopPropagation()}>
                    <GenerationProgressSurface
                        variant="inline"
                        status={isRunning || node.metadata?.status === "loading" ? "running" : "failed"}
                        progress={node.metadata?.progress}
                        error={node.metadata?.errorDetails}
                        onDismiss={onClearError ? () => onClearError(node.id) : undefined}
                        dismissLabel="清除报错"
                        onRetry={() => onGenerate(node.id)}
                    />
                </div>
            )}
            <Button
                type="primary"
                className="mt-auto !h-9 !w-full !cursor-pointer !rounded-lg"
                danger={isRunning}
                disabled={!isRunning && !canGenerate}
                onMouseDown={(event) => event.stopPropagation()}
                onClick={() => (isRunning ? onStop(node.id) : onGenerate(node.id))}
            >
                <span className="inline-flex items-center gap-1.5">
                    {isRunning ? (
                        <>
                            <LoaderCircle className="size-4 animate-spin" />
                            <Square className="size-3.5 fill-current" />
                            <span>{t("canvas.configNode.stop")}</span>
                        </>
                    ) : (
                        <>
                            <Play className="size-4" />
                            <span>{t("canvas.configNode.generate")}</span>
                        </>
                    )}
                </span>
            </Button>
        </div>
    );
}

function buildNodeConfig(globalConfig: AiConfig, node: CanvasNodeData, mode: CanvasGenerationMode): AiConfig {
    return {
        ...globalConfig,
        model: resolveModelForCapability(globalConfig, node.metadata?.model, mode),
        reasoningEffort: node.metadata?.reasoningEffort || globalConfig.reasoningEffort || defaultConfig.reasoningEffort,
        quality: node.metadata?.quality || globalConfig.quality || defaultConfig.quality,
        size: node.metadata?.size || globalConfig.size || defaultConfig.size,
        background: node.metadata?.background ?? globalConfig.background ?? defaultConfig.background,
        videoSeconds: node.metadata?.seconds || globalConfig.videoSeconds || defaultConfig.videoSeconds,
        vquality: node.metadata?.vquality || globalConfig.vquality || defaultConfig.vquality,
        videoGenerateAudio: node.metadata?.generateAudio || globalConfig.videoGenerateAudio || defaultConfig.videoGenerateAudio,
        videoWatermark: node.metadata?.watermark || globalConfig.videoWatermark || defaultConfig.videoWatermark,
        videoMode: node.metadata?.videoMode || globalConfig.videoMode || defaultConfig.videoMode,
        audioVoice: node.metadata?.audioVoice || globalConfig.audioVoice || defaultConfig.audioVoice,
        audioFormat: node.metadata?.audioFormat || globalConfig.audioFormat || defaultConfig.audioFormat,
        audioSpeed: node.metadata?.audioSpeed || globalConfig.audioSpeed || defaultConfig.audioSpeed,
        audioInstructions: node.metadata?.audioInstructions || globalConfig.audioInstructions || defaultConfig.audioInstructions,
        count: String(node.metadata?.count || (mode === "image" ? globalConfig.canvasImageCount || globalConfig.count : globalConfig.count) || defaultConfig.count),
    };
}

function videoConfigPatch(key: keyof AiConfig, value: string) {
    if (key === "videoSeconds") return { seconds: value };
    if (key === "videoGenerateAudio") return { generateAudio: value };
    if (key === "videoWatermark") return { watermark: value };
    if (key === "videoMode") return { videoMode: value };
    return { [key]: value };
}

function audioConfigPatch(key: CanvasAudioSettingKey, value: string) {
    if (key === "audioVoice") return { audioVoice: value };
    if (key === "audioFormat") return { audioFormat: value };
    if (key === "audioSpeed") return { audioSpeed: value };
    return { audioInstructions: value };
}
