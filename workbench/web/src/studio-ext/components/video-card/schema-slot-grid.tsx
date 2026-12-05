import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Film, FolderOpen, Image as ImageIcon, Music, Trash2, Upload } from "lucide-react";
import { App, Button, Empty, Input, Modal, Tag, Tooltip } from "antd";

import { projectFileUrl } from "@/studio-ext/api";
import { partitionCardSlots, resolveCardSlotBindings, type ResolvedCardSlot } from "@/studio-ext/schema-helpers";
import { useProjectAssetsStore } from "@/studio-ext/stores/use-project-assets-store";
import type { ProfileSchema, ProfileSlotSchema, ProjectAsset } from "@/studio-ext/types";

export type UpstreamImageAsset = { nodeId: string; title: string; relPath?: string; url: string };

type SchemaSlotGridProps = {
    upstreamImageAssets?: UpstreamImageAsset[];
    onUpstreamImported?: (nodeId: string, relPath: string) => void;
    onSyncSlotAssetToCanvas?: (relPath: string, slotLabel: string) => void;
    projectId: string;
    cardId?: string;
    schema?: ProfileSchema | null;
    slots: Record<string, string>;
    missingSlotKeys?: string[];
    isCloudMode?: boolean;
    videoMode?: string;
    onChange: (nextSlots: Record<string, string>) => void;
    compact?: boolean;
};

const MEDIA_LABEL: Record<ProfileSlotSchema["mediaType"], string> = {
    image: "图片",
    video: "视频",
    audio: "音频",
};

const MEDIA_ACCEPT: Record<ProfileSlotSchema["mediaType"], string> = {
    image: "image/*",
    video: "video/*",
    audio: "audio/*",
};

const CLOUD_FRAME_SLOTS: ProfileSlotSchema[] = [
    { key: "first_frame", label: "首帧参考", mediaType: "image", required: false, maxCount: 1 },
    { key: "last_frame", label: "尾帧参考", mediaType: "image", required: false, maxCount: 1 },
];

const CLOUD_REF_SLOTS: ProfileSlotSchema[] = [
    { key: "ref_1", label: "参考图 1", mediaType: "image", required: false, maxCount: 1 },
    { key: "ref_2", label: "参考图 2", mediaType: "image", required: false, maxCount: 1 },
    { key: "ref_3", label: "参考图 3", mediaType: "image", required: false, maxCount: 1 },
    { key: "ref_4", label: "参考图 4", mediaType: "image", required: false, maxCount: 1 },
];

export function SchemaSlotGrid({
    projectId,
    cardId,
    schema,
    slots,
    missingSlotKeys,
    isCloudMode = false,
    videoMode,
    onChange,
    upstreamImageAssets = [],
    onUpstreamImported,
    onSyncSlotAssetToCanvas,
    compact = false,
}: SchemaSlotGridProps) {
    const { message } = App.useApp();
    const assets = useProjectAssetsStore((s) => s.assets);
    const assetsProjectId = useProjectAssetsStore((s) => s.projectId);
    const loadAssets = useProjectAssetsStore((s) => s.loadAssets);
    const uploadAsset = useProjectAssetsStore((s) => s.uploadAsset);

    const fileInputRef = useRef<HTMLInputElement>(null);
    const [uploadTargetSlot, setUploadTargetSlot] = useState<ResolvedCardSlot | null>(null);
    const [uploadingKey, setUploadingKey] = useState<string | null>(null);
    const [pickerSlot, setPickerSlot] = useState<ResolvedCardSlot | null>(null);
    const [searchText, setSearchText] = useState("");

    useEffect(() => {
        if (projectId && assetsProjectId !== projectId) {
            void loadAssets(projectId);
        }
    }, [assetsProjectId, loadAssets, projectId]);

    const resolvedSlots: ResolvedCardSlot[] = useMemo(() => {
        if (schema) {
            return resolveCardSlotBindings({ slots, missingSlotKeys }, schema);
        }
        if (isCloudMode) {
            const missingSet = new Set(missingSlotKeys || []);
            const cloudSchemaSlots = videoMode === "reference" ? CLOUD_REF_SLOTS : CLOUD_FRAME_SLOTS;
            return cloudSchemaSlots.map((slot) => ({
                ...slot,
                boundRelPath: slots[slot.key] || undefined,
                missingOnDisk: Boolean(slots[slot.key] && missingSet.has(slot.key)),
            }));
        }
        return [];
    }, [isCloudMode, missingSlotKeys, schema, slots, videoMode]);

    const bindSlot = (slotKey: string, relPath: string) => {
        onChange({ ...slots, [slotKey]: relPath });
        const slot = resolvedSlots.find(s => s.key === slotKey);
        if (slot?.mediaType === "image") onSyncSlotAssetToCanvas?.(relPath, slot.label);
    };

    const currentBindings = useRef({ slots, resolvedSlots, onChange, projectId, cardId });
    currentBindings.current = { slots, resolvedSlots, onChange, projectId, cardId };
    const mounted = useRef(false);
    useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
    }, []);
    const [importing, setImporting] = useState(false);
    const bindUpstream = async (asset: UpstreamImageAsset, key: string) => {
        if (asset.relPath) {
            onChange({ ...slots, [key]: asset.relPath });
            return;
        }
        setImporting(true);
        try {
            const response = await fetch(asset.url);
            if (!response.ok) throw new Error("无法读取画布图片");
            const blob = await response.blob();
            const ext = blob.type.split("/")[1]?.split("+")[0] || "png";
            const imported = await uploadAsset(projectId, "assets", `canvas-${asset.nodeId}.${ext}`, blob);
            onUpstreamImported?.(asset.nodeId, imported.relPath);
            const latest = currentBindings.current;
            if (mounted.current && latest.cardId === cardId && latest.projectId === projectId &&
                latest.resolvedSlots.some(s => s.key === key && s.mediaType === "image") && latest.slots[key] === slots[key]) {
                latest.onChange({ ...latest.slots, [key]: imported.relPath });
            }
        } catch (error) {
            message.error(error instanceof Error ? error.message : "绑定画布参考失败");
        } finally {
            if (mounted.current) setImporting(false);
        }
    };
    const clearSlot = (slotKey: string) => {
        const next = { ...slots };
        delete next[slotKey];
        onChange(next);
    };

    const triggerUpload = (slot: ResolvedCardSlot) => {
        setUploadTargetSlot(slot);
        if (fileInputRef.current) {
            fileInputRef.current.accept = MEDIA_ACCEPT[slot.mediaType];
            fileInputRef.current.click();
        }
    };

    const handleFileChange = async (file?: File) => {
        if (!file || !uploadTargetSlot || !projectId) return;
        const targetKey = uploadTargetSlot.key;
        setUploadingKey(targetKey);
        try {
            const asset = await uploadAsset(projectId, "assets", file.name, file);
            bindSlot(targetKey, asset.relPath);
            message.success(`已上传并绑定：${asset.name}`);
        } catch (err) {
            message.error(err instanceof Error ? err.message : "上传失败");
        } finally {
            setUploadingKey(null);
            setUploadTargetSlot(null);
        }
    };

    const filteredPickerAssets = useMemo(() => {
        if (!pickerSlot) return [];
        const q = searchText.trim().toLowerCase();
        return assets.filter((asset) => {
            if (asset.kind !== pickerSlot.mediaType) return false;
            if (!q) return true;
            return asset.name.toLowerCase().includes(q) || asset.relPath.toLowerCase().includes(q);
        });
    }, [assets, pickerSlot, searchText]);

    if (schema && schema.slots.length === 0) {
        return (
            <div className="rounded-lg border border-dashed border-stone-300 px-3 py-2.5 text-xs text-stone-500 dark:border-stone-700 dark:text-stone-400">
                当前工作流为纯文生，无需参考槽位
            </div>
        );
    }

    if (!resolvedSlots.length) {
        return !schema && !isCloudMode ? (
            <div className="rounded-lg border border-dashed border-stone-300 px-3 py-2.5 text-xs text-stone-500 dark:border-stone-700 dark:text-stone-400">
                未获取到工作流参考槽位定义（请确认 H3 引擎已启动后点击「刷新引擎工作流」）
            </div>
        ) : null;
    }

    const { guideSlots, refSlots } = partitionCardSlots(resolvedSlots);
    const gridClassFor = (count: number) =>
        compact
            ? "grid grid-cols-2 gap-2"
            : count === 1
              ? "grid grid-cols-1 gap-3"
              : "grid grid-cols-1 gap-3 sm:grid-cols-2";

    const renderSlotCard = (slot: ResolvedCardSlot) => {
        const isGuideSlot = slot.key === "first_frame" || slot.key === "last_frame";
        return (
            <div
                key={slot.key}
                data-annotatable="card_slot"
                data-card-id={cardId || ""}
                data-slot-key={slot.key}
                data-annotatable-title={slot.label}
                data-asset-relpath={slot.boundRelPath || ""}
                data-image-src={
                    slot.boundRelPath && slot.mediaType === "image"
                        ? projectFileUrl(projectId, slot.boundRelPath)
                        : ""
                }
                className={`flex flex-col justify-between rounded-lg border p-2.5 transition-colors ${
                    slot.missingOnDisk
                        ? "border-red-400 bg-red-50/40 dark:border-red-800 dark:bg-red-950/20"
                        : isGuideSlot && guideSlots.length > 0
                          ? "border-cyan-200 bg-cyan-50/35 dark:border-cyan-900/70 dark:bg-cyan-950/20"
                          : "border-stone-200 bg-stone-50/50 dark:border-stone-800 dark:bg-stone-900/40"
                }`}
            >
                <div className="mb-2 flex items-center justify-between gap-1.5">
                    <div className="flex min-w-0 items-center gap-1.5">
                        <SlotMediaIcon mediaType={slot.mediaType} />
                        <span className="truncate text-xs font-medium">{slot.label}</span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                        {isGuideSlot && guideSlots.length > 0 ? (
                            <Tag className="!m-0 !px-1.5 !text-[10px]" color="cyan">
                                首尾帧锚定
                            </Tag>
                        ) : null}
                        <Tag className="!m-0 !px-1.5 !text-[10px]" color="default">
                            {MEDIA_LABEL[slot.mediaType]}
                        </Tag>
                        <Tag className="!m-0 !px-1.5 !text-[10px]" color={slot.required ? "orange" : "default"}>
                            {slot.required ? "必填" : "可选"}
                        </Tag>
                        {slot.missingOnDisk ? (
                            <Tag className="!m-0 !px-1.5 !text-[10px]" color="error" icon={<AlertTriangle className="inline size-2.5 mr-0.5" />}>
                                上游缺失
                            </Tag>
                        ) : null}
                    </div>
                </div>

                {slot.boundRelPath ? (
                    <div className="mb-2 flex items-center gap-2 rounded-md border border-stone-200 bg-background/80 p-1.5 dark:border-stone-800">
                        <SlotPreviewThumb projectId={projectId} relPath={slot.boundRelPath} mediaType={slot.mediaType} missing={slot.missingOnDisk} compact={compact} />
                        <div className="min-w-0 flex-1">
                            <Tooltip title={slot.boundRelPath}>
                                <div className="truncate text-xs font-medium">{slot.boundRelPath.split("/").pop()}</div>
                            </Tooltip>
                            <div className="truncate text-[10px] text-stone-500 dark:text-stone-400">{slot.boundRelPath}</div>
                        </div>
                    </div>
                ) : (
                    <div
                        className={`mb-2 flex items-center justify-center rounded-md border border-dashed border-stone-300 px-2 text-center text-xs text-stone-400 dark:border-stone-700 ${
                            compact ? "h-11" : "h-16"
                        }`}
                    >
                        {slot.description || `未绑定${MEDIA_LABEL[slot.mediaType]}`}
                    </div>
                )}

                <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                        size="small"
                        icon={<FolderOpen className="size-3" />}
                        onClick={() => {
                            setSearchText("");
                            setPickerSlot(slot);
                            if (projectId) void loadAssets(projectId);
                        }}
                    >
                        从项目选
                    </Button>
                    <Button
                        size="small"
                        icon={<Upload className="size-3" />}
                        loading={uploadingKey === slot.key}
                        onClick={() => triggerUpload(slot)}
                    >
                        上传到项目
                    </Button>
                    {slot.boundRelPath ? (
                        <Button size="small" type="text" danger icon={<Trash2 className="size-3" />} onClick={() => clearSlot(slot.key)}>
                            清空
                        </Button>
                    ) : null}
                </div>
            </div>
        );
    };

    return (
        <div className="space-y-3">
            {upstreamImageAssets.length > 0 && <div className="space-y-1 text-xs">
                <strong>画布已连入参考（{upstreamImageAssets.length}）</strong>
                <div className="flex flex-wrap gap-1">{upstreamImageAssets.map(asset =>
                    <label key={asset.nodeId} className="inline-flex max-w-full items-center gap-1 rounded border px-2 py-1">
                        <img className="size-5 rounded object-cover" src={asset.url} alt="" /><span className="max-w-24 truncate">{asset.title}</span>
                        <select value="" disabled={importing} aria-label={`将${asset.title}绑定到槽位`} onChange={e => void bindUpstream(asset, e.target.value)}>
                            <option value="" disabled>绑定到…</option>
                            {resolvedSlots.filter(s => s.mediaType === "image").map(s => <option key={s.key} value={s.key}>{s.label}</option>)}
                        </select>
                    </label>)}</div>
            </div>}
            {guideSlots.length > 0 ? (
                <div className="space-y-1.5 rounded-xl border border-cyan-200/80 bg-cyan-50/20 p-2.5 dark:border-cyan-900/50 dark:bg-cyan-950/10">
                    <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] font-medium text-cyan-800 dark:text-cyan-300">
                        <span>首尾帧锚定（可选 · 锁构图与画风，不占 &lt;Picture N&gt; 编号，留空退化为纯多参）</span>
                    </div>
                    <div className={gridClassFor(guideSlots.length)}>{guideSlots.map(renderSlotCard)}</div>
                </div>
            ) : null}

            <div className="space-y-1.5">
                {guideSlots.length > 0 ? (
                    <div className="text-[11px] font-medium text-stone-600 dark:text-stone-400">
                        多图参考槽位（&lt;Picture 1..N&gt; · 锁角色脸与设定）
                    </div>
                ) : null}
                <div className={gridClassFor(refSlots.length)}>{refSlots.map(renderSlotCard)}</div>
            </div>

            <input
                ref={fileInputRef}
                type="file"
                className="hidden"
                onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = "";
                    void handleFileChange(file);
                }}
            />

            <Modal
                title={pickerSlot ? `选择项目素材 · ${pickerSlot.label}（${MEDIA_LABEL[pickerSlot.mediaType]}）` : "选择项目素材"}
                open={Boolean(pickerSlot)}
                width={680}
                footer={null}
                onCancel={() => setPickerSlot(null)}
                destroyOnHidden
            >
                <div className="space-y-3 pt-1">
                    <Input.Search
                        placeholder="按文件名或相对路径筛选"
                        allowClear
                        value={searchText}
                        onChange={(e) => setSearchText(e.target.value)}
                    />
                    {filteredPickerAssets.length ? (
                        <div className="thin-scrollbar grid max-h-[55vh] grid-cols-2 gap-2.5 overflow-y-auto sm:grid-cols-3">
                            {filteredPickerAssets.map((asset) => (
                                <AssetPickCard
                                    key={asset.relPath}
                                    projectId={projectId}
                                    asset={asset}
                                    selected={pickerSlot ? slots[pickerSlot.key] === asset.relPath : false}
                                    onSelect={() => {
                                        if (!pickerSlot) return;
                                        bindSlot(pickerSlot.key, asset.relPath);
                                        setPickerSlot(null);
                                    }}
                                />
                            ))}
                        </div>
                    ) : (
                        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无匹配的该类型项目素材，可直接上传到项目" />
                    )}
                </div>
            </Modal>
        </div>
    );
}

function SlotMediaIcon({ mediaType }: { mediaType: ProfileSlotSchema["mediaType"] }) {
    if (mediaType === "video") return <Film className="size-3.5 shrink-0 text-stone-500" />;
    if (mediaType === "audio") return <Music className="size-3.5 shrink-0 text-stone-500" />;
    return <ImageIcon className="size-3.5 shrink-0 text-stone-500" />;
}

function SlotPreviewThumb({
    projectId,
    relPath,
    mediaType,
    missing,
    compact,
}: {
    projectId: string;
    relPath: string;
    mediaType: ProfileSlotSchema["mediaType"];
    missing: boolean;
    compact: boolean;
}) {
    const sizeCls = compact ? "size-9" : "size-12";
    if (missing) {
        return (
            <div className={`flex ${sizeCls} shrink-0 items-center justify-center rounded border border-red-300 bg-red-50 text-red-500 dark:border-red-800 dark:bg-red-950/30`}>
                <AlertTriangle className="size-4" />
            </div>
        );
    }
    const url = projectFileUrl(projectId, relPath);
    if (mediaType === "image") {
        return <img src={url} alt={relPath} className={`${sizeCls} shrink-0 rounded object-cover`} />;
    }
    if (mediaType === "video") {
        return <video src={url} muted className={`${sizeCls} shrink-0 rounded bg-black object-cover`} />;
    }
    return (
        <div className={`flex ${sizeCls} shrink-0 items-center justify-center rounded border border-stone-200 dark:border-stone-700`}>
            <Music className="size-4 text-stone-500" />
        </div>
    );
}

function AssetPickCard({
    projectId,
    asset,
    selected,
    onSelect,
}: {
    projectId: string;
    asset: ProjectAsset;
    selected: boolean;
    onSelect: () => void;
}) {
    const url = projectFileUrl(projectId, asset.relPath);
    return (
        <button
            type="button"
            onClick={onSelect}
            className={`group flex flex-col overflow-hidden rounded-lg border text-left transition ${
                selected
                    ? "border-stone-900 ring-1 ring-stone-900 dark:border-stone-100 dark:ring-stone-100"
                    : "border-stone-200 hover:border-stone-400 dark:border-stone-800 dark:hover:border-stone-600"
            }`}
        >
            <div className="flex h-28 w-full items-center justify-center overflow-hidden bg-stone-100 dark:bg-stone-900">
                {asset.kind === "image" ? (
                    <img src={url} alt={asset.name} className="size-full object-cover transition group-hover:scale-105" />
                ) : asset.kind === "video" ? (
                    <video src={url} muted className="size-full bg-black object-cover" />
                ) : (
                    <Music className="size-7 text-stone-400" />
                )}
            </div>
            <div className="p-2">
                <div className="truncate text-xs font-medium">{asset.name}</div>
                <div className="truncate text-[10px] text-stone-500 dark:text-stone-400">{asset.relPath}</div>
            </div>
        </button>
    );
}
