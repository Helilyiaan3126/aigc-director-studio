import { useEffect, useId, useMemo, useState } from "react";
import { Cpu } from "lucide-react";
import { useTranslation } from "react-i18next";

import i18n from "@/i18n";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import {
    CODEX_IMAGE_PROFILE_ID,
    extractEngineProfileId,
    getEngineImageProfiles,
    isCodexImageModel,
    isEngineImageModel,
    toEngineImageModelId,
} from "@/studio-ext/schema-helpers";
import { useEngineProfilesStore } from "@/studio-ext/stores/use-engine-profiles-store";
import { useStudioStore } from "@/studio-ext/stores/use-studio-store";
import { modelOptionLabel, modelOptionName, selectableModelsByCapability, type AiConfig, type ModelCapability } from "@/stores/use-config-store";

type ModelPickerProps = {
    config: AiConfig;
    value?: string;
    onChange: (model: string) => void;
    capability?: ModelCapability;
    className?: string;
    fullWidth?: boolean;
    placeholder?: string;
    onMissingConfig?: () => void;
    includeEngineProfiles?: boolean;
};

export function ModelPicker({ config, value, onChange, capability, className, fullWidth = false, placeholder, onMissingConfig, includeEngineProfiles = false }: ModelPickerProps) {
    const { t } = useTranslation();
    const pickerId = useId();
    const [open, setOpen] = useState(false);
    const options = useMemo(() => Array.from(new Set([...(config.channelMode === "local" && !capability ? [value] : []), ...selectableModelsByCapability(config, capability)].filter((model): model is string => Boolean(model)))), [capability, config, value]);
    const current = value || "";
    const pickerPlaceholder = placeholder || t("settingsPanels.model.select");
    const showEngine = includeEngineProfiles && capability === "image";
    const profiles = useEngineProfilesStore((state) => showEngine ? state.profiles : undefined);
    const engineHealthy = useEngineProfilesStore((state) => showEngine && state.engineHealthy);
    const loading = useEngineProfilesStore((state) => showEngine && state.loading);
    const engineUrl = useStudioStore((state) => showEngine ? state.engineUrl : "");
    const imageProfiles = profiles ? getEngineImageProfiles(profiles) : [];
    const codexProfiles = imageProfiles.filter((profile) => profile.id === CODEX_IMAGE_PROFILE_ID);
    const comfyProfiles = imageProfiles.filter((profile) => profile.id !== CODEX_IMAGE_PROFILE_ID);
    const currentProfile = imageProfiles.find((profile) => toEngineImageModelId(profile.id) === current);
    const currentIsEngine = showEngine && isEngineImageModel(current);
    const currentLabel = currentIsEngine ? currentProfile?.label || extractEngineProfileId(current) : current ? modelOptionLabel(config, current) : pickerPlaceholder;
    const cloudOptions = options.length ? options.map((model) => (
        <SelectItem key={model} value={model} textValue={modelOptionLabel(config, model)}>
            <ModelLabel config={config} model={model} />
        </SelectItem>
    )) : <SelectItem value="__empty__" disabled>{emptyModelLabel(config, capability)}</SelectItem>;

    useEffect(() => {
        const closeOtherPicker = (event: Event) => {
            if ((event as CustomEvent<string>).detail !== pickerId) setOpen(false);
        };
        window.addEventListener("model-picker-open", closeOtherPicker);
        return () => window.removeEventListener("model-picker-open", closeOtherPicker);
    }, [pickerId]);

    return (
        <Select
            open={open}
            value={current}
            onOpenChange={(nextOpen) => {
                if (nextOpen && showEngine && !profiles?.length && !loading) void useEngineProfilesStore.getState().fetchProfiles();
                if (nextOpen && !showEngine && !options.length && config.channelMode === "local") onMissingConfig?.();
                if (nextOpen) window.dispatchEvent(new CustomEvent("model-picker-open", { detail: pickerId }));
                setOpen(nextOpen);
            }}
            onValueChange={(model) => {
                if (showEngine && model === "__refresh_engine__") void useEngineProfilesStore.getState().fetchProfiles(true);
                else if (showEngine && model === "__configure_cloud__") onMissingConfig?.();
                else onChange(model);
            }}
        >
            <SelectTrigger
                className={cn(
                    "canvas-composer-model-picker h-8 w-fit max-w-full gap-2 rounded-full border border-input bg-transparent px-3 text-sm font-normal shadow-sm transition-colors",
                    fullWidth ? "w-full min-w-0 justify-start" : "min-w-[9rem] justify-start",
                    "data-[state=open]:border-ring data-[state=open]:ring-2 data-[state=open]:ring-ring/20",
                    className,
                )}
                onMouseDown={(event) => event.stopPropagation()}
                onPointerDown={(event) => event.stopPropagation()}
                title={currentLabel}
            >
                <ModelIcon model={current} />
                <span className="canvas-model-picker-text min-w-0 flex-1 truncate text-left">{currentLabel}</span>
            </SelectTrigger>
            <SelectContent
                data-canvas-no-zoom
                className="z-[1200] w-80 max-w-[calc(100vw-24px)] rounded-xl border border-border/70 bg-popover p-1 shadow-xl"
                position="popper"
                align="start"
                side="bottom"
                sideOffset={6}
                onPointerDown={(event) => event.stopPropagation()}
                onMouseDown={(event) => event.stopPropagation()}
            >
                {showEngine ? (
                    <>
                        <SelectGroup>
                            <SelectLabel>Codex 内置生图（默认优先 · 免云端显卡）</SelectLabel>
                            {codexProfiles.map((profile) => (
                                <SelectItem key={profile.id} value={toEngineImageModelId(profile.id)}>
                                    {profile.label || profile.id}
                                </SelectItem>
                            ))}
                            {!codexProfiles.length ? (
                                <SelectItem value="__codex_status__" disabled>
                                    {loading ? "正在检测本机 Codex CLI…" : "未检测到本机 Codex CLI（可用下方云端 H3 Image）"}
                                </SelectItem>
                            ) : null}
                        </SelectGroup>
                        <SelectGroup>
                            <SelectLabel>云端 ComfyUI 生图工作流（备用）</SelectLabel>
                            {comfyProfiles.map((profile) => <SelectItem key={profile.id} value={toEngineImageModelId(profile.id)}>{profile.label || profile.id}</SelectItem>)}
                            {currentIsEngine && !currentProfile ? <SelectItem value={current} disabled>{currentLabel}（当前绑定）</SelectItem> : null}
                            {!engineHealthy || !comfyProfiles.length ? (
                                <SelectItem value="__engine_status__" disabled>{loading ? "正在读取工作流…" : engineHealthy ? "暂无云端生图工作流" : `H3 引擎 (${engineUrl}) 未连接`}</SelectItem>
                            ) : null}
                            <SelectItem value="__refresh_engine__" disabled={loading}>刷新生图工作流</SelectItem>
                        </SelectGroup>
                        <SelectGroup>
                            <SelectLabel>第三方云端渠道</SelectLabel>
                            {cloudOptions}
                            {!options.length && onMissingConfig ? <SelectItem value="__configure_cloud__">配置云端渠道</SelectItem> : null}
                        </SelectGroup>
                    </>
                ) : cloudOptions}
            </SelectContent>
        </Select>
    );
}

function emptyModelLabel(config: AiConfig, capability?: ModelCapability) {
    const label = capability ? i18n.t(`settingsPanels.model.capabilities.${capability}`) : "";
    if (capability && config.models.length) return i18n.t("settingsPanels.model.assign", { capability: label });
    return config.models.length ? i18n.t("settingsPanels.model.noMatch", { capability: label }) : i18n.t("settingsPanels.model.addFirst");
}

function ModelLabel({ config, model }: { config: AiConfig; model: string }) {
    return (
        <span className="flex min-w-0 items-center gap-2">
            <ModelIcon model={model} />
            <span className="truncate">{modelOptionLabel(config, model)}</span>
        </span>
    );
}

function ModelIcon({ model }: { model: string }) {
    const icon = isCodexImageModel(model) ? "/icons/openai.svg" : resolveModelIcon(modelOptionName(model));
    return icon ? <img src={icon} alt="" className="size-4 shrink-0 dark:invert" /> : <Cpu className="size-4 shrink-0 opacity-70" />;
}

function resolveModelIcon(model: string) {
    const name = model.toLowerCase();
    if (name.includes("claude") || name.includes("anthropic")) return "/icons/claude.svg";
    if (name.includes("gemini") || name.includes("google")) return "/icons/gemini.svg";
    if (name.includes("gpt") || name.includes("openai")) return "/icons/openai.svg";
    if (name.includes("grok") || name.includes("grok")) return "/icons/grok.svg";
    if (name.includes("deepseek") || name.includes("deepseek")) return "/icons/deepseek.svg";
    if (name.includes("glm") || name.includes("glm")) return "/icons/glm.svg";
    return "";
}
