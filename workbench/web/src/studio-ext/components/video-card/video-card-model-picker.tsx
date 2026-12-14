import { useEffect, useMemo, useRef } from "react";
import { RefreshCw, Settings } from "lucide-react";
import { App, Button, Select, Tag, Tooltip } from "antd";

import { getEngineVideoProfiles, getEngineWorkflowStatus, isEngineImageModel, videoProfileAvailability } from "@/studio-ext/schema-helpers";
import { useEngineProfilesStore } from "@/studio-ext/stores/use-engine-profiles-store";
import { useComputeStatus, useStudioStore } from "@/studio-ext/stores/use-studio-store";
import type { ProfileSchema } from "@/studio-ext/types";
import { modelOptionLabel, selectableModelsByCapability, useConfigStore, useEffectiveConfig } from "@/stores/use-config-store";

export const CLOUD_PROFILE_PREFIX = "cloud:";

export function isCloudModelId(profileId: string | undefined, profiles: ProfileSchema[]): boolean {
    if (!profileId) return false;
    if (profileId.startsWith(CLOUD_PROFILE_PREFIX)) return true;
    if (profiles.some((p) => p.id === profileId)) return false;
    if (profileId.includes("::")) return true;
    return profiles.length > 0;
}

export function extractCloudModelName(profileId: string): string {
    return profileId.startsWith(CLOUD_PROFILE_PREFIX) ? profileId.slice(CLOUD_PROFILE_PREFIX.length) : profileId;
}

export function toCloudProfileId(model: string): string {
    return model.startsWith(CLOUD_PROFILE_PREFIX) ? model : `${CLOUD_PROFILE_PREFIX}${model}`;
}

type VideoCardModelPickerProps = {
    value: string;
    onChange: (nextProfileId: string, schema?: ProfileSchema) => void;
    compact?: boolean;
    className?: string;
    disabled?: boolean;
};

export function VideoCardModelPicker({ value, onChange, compact = false, className, disabled = false }: VideoCardModelPickerProps) {
    const { message } = App.useApp();
    const engineUrl = useStudioStore((s) => s.engineUrl);
    const compute = useComputeStatus();
    const allProfiles = useEngineProfilesStore((s) => s.profiles);
    const profiles = useMemo(() => getEngineVideoProfiles(allProfiles), [allProfiles]);
    const loading = useEngineProfilesStore((s) => s.loading);
    const engineHealthy = useEngineProfilesStore((s) => s.engineHealthy);
    const fetchProfiles = useEngineProfilesStore((s) => s.fetchProfiles);

    const effectiveConfig = useEffectiveConfig();
    const isAiConfigReady = useConfigStore((s) => s.isAiConfigReady);
    const openConfigDialog = useConfigStore((s) => s.openConfigDialog);

    const fetchedOnceRef = useRef(false);
    useEffect(() => {
        if (!fetchedOnceRef.current && !allProfiles.length && !loading) {
            fetchedOnceRef.current = true;
            void fetchProfiles(false);
        }
    }, [fetchProfiles, loading, allProfiles.length]);

    const cloudModels = useMemo(() => selectableModelsByCapability(effectiveConfig, "video"), [effectiveConfig]);

    const normalizedSelectValue = useMemo(() => {
        if (!value || isEngineImageModel(value)) return undefined;
        if (allProfiles.some((p) => p.id === value && p.kind === "image")) return undefined;
        if (profiles.some((p) => p.id === value)) return value;
        if (value.startsWith(CLOUD_PROFILE_PREFIX)) return value;
        const asCloud = toCloudProfileId(value);
        if (cloudModels.includes(value)) return asCloud;
        return value;
    }, [allProfiles, cloudModels, profiles, value]);

    const options = useMemo(() => {
        const engineOpts = profiles.map((p) => {
            const { badge, canLocal, disabled, reason } = videoProfileAvailability(p, compute);
            return {
                value: p.id,
                disabled,
                label: (
                    <Tooltip title={reason}>
                        <div className="flex items-center justify-between gap-2">
                            <span className="truncate">{p.label || p.id}</span>
                            <Tag className="!m-0 shrink-0 !text-[10px]" color={disabled ? "default" : canLocal ? "green" : "blue"}>
                                {badge}
                            </Tag>
                        </div>
                    </Tooltip>
                ),
                searchText: `${p.id} ${p.label} ${p.summary} ${badge}`,
            };
        });

        const cloudOpts = cloudModels.map((model) => ({
            value: toCloudProfileId(model),
            label: (
                <div className="flex items-center justify-between gap-2">
                    <span className="truncate">{modelOptionLabel(effectiveConfig, model)}</span>
                    <Tag className="!m-0 shrink-0 !text-[10px]" color="cyan">
                        云端渠道
                    </Tag>
                </div>
            ),
            searchText: `${model} ${modelOptionLabel(effectiveConfig, model)}`,
        }));

        const status = getEngineWorkflowStatus(profiles, engineHealthy);
        const groups: Array<{ label: string; options: Array<{ value: string; label: React.ReactNode; searchText: string; disabled?: boolean }> }> = [];
        if (status.hasProfiles) {
            groups.push({ label: status.groupLabel, options: engineOpts });
        }
        if (status.showOfflineHint) {
            groups.push({
                label: status.groupLabel,
                options: [{
                    value: "__engine_offline__",
                    disabled: true,
                    label: (
                        <div className="flex items-center justify-between gap-2">
                            <span className="truncate" title={`H3 引擎 (${engineUrl}) 未连接，暂无法读取工作流`}>
                                H3 引擎 ({engineUrl}) 未连接，暂无法读取工作流
                            </span>
                            <Tag className="!m-0 shrink-0 !text-[10px]" color="warning">离线</Tag>
                        </div>
                    ),
                    searchText: "引擎离线 H3",
                }],
            });
        }
        if (cloudOpts.length) {
            groups.push({ label: "第三方云端视频渠道", options: cloudOpts });
        }

        const allKnownValues = new Set([...engineOpts.map((o) => o.value), ...cloudOpts.map((o) => o.value)]);
        if (normalizedSelectValue && !allKnownValues.has(normalizedSelectValue)) {
            groups.unshift({
                label: "当前绑定",
                options: [
                    {
                        value: normalizedSelectValue,
                        label: <span className="truncate">{extractCloudModelName(normalizedSelectValue)}</span>,
                        searchText: normalizedSelectValue,
                    },
                ],
            });
        }
        return groups;
    }, [cloudModels, compute, effectiveConfig, engineHealthy, engineUrl, normalizedSelectValue, profiles]);

    const isCloud = isCloudModelId(normalizedSelectValue, profiles);
    const cloudName = normalizedSelectValue ? extractCloudModelName(normalizedSelectValue) : "";
    const cloudReady = !isCloud || !cloudName || isAiConfigReady(effectiveConfig, cloudName);

    return (
        <div
            className={`flex min-w-0 flex-wrap items-center gap-1.5 ${className || ""}`}
            onMouseDown={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
        >
            <Select
                size={compact ? "small" : "middle"}
                className={compact ? "min-w-[160px] flex-1" : "min-w-[230px] flex-1"}
                showSearch
                optionFilterProp="searchText"
                disabled={disabled}
                placeholder="选择工作流或云端模型"
                value={normalizedSelectValue}
                options={options}
                getPopupContainer={(trigger) => trigger.parentElement || document.body}
                onChange={(nextVal) => {
                    const matchedProfile = profiles.find((p) => p.id === nextVal);
                    onChange(nextVal, matchedProfile);
                }}
            />

            <Tooltip title="刷新引擎工作流">
                <Button
                    size={compact ? "small" : "middle"}
                    icon={<RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />}
                    loading={loading}
                    onClick={async () => {
                        const result = await fetchProfiles(true);
                        if (result.engineHealthy) {
                            message.success(`已刷新引擎工作流（${result.profiles.length} 个）`);
                        } else {
                            message.warning(`H3 引擎 (${engineUrl}) 未连接，请先启动 H3 引擎`);
                        }
                    }}
                >
                    {compact ? null : "刷新引擎工作流"}
                </Button>
            </Tooltip>

            {!compact && !isCloud && !engineHealthy ? <Tag className="!m-0" color="warning">H3 引擎离线</Tag> : null}

            {!cloudReady ? (
                <Tooltip title="当前云端模型未配置 API Key 或地址">
                    <Button
                        size={compact ? "small" : "middle"}
                        type="dashed"
                        danger
                        icon={<Settings className="size-3.5" />}
                        onClick={() => openConfigDialog(false, "channels")}
                    >
                        {compact ? "配置" : "配置渠道"}
                    </Button>
                </Tooltip>
            ) : null}
        </div>
    );
}
