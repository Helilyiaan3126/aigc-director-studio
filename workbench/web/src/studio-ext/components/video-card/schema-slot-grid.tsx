import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Film, HelpCircle, Image as ImageIcon, Music, Trash2, Upload } from "lucide-react";
import { App, Button, Empty, Input, Modal, Select, Tooltip } from "antd";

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

const isVideoRef = (slot: ResolvedCardSlot) => slot.mediaType === "video" && /^video[1-3]$/.test(slot.key);
const videoRefFile = /\.(mp4|mov|webm|mkv)$/i;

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
    const uploadSeqRef = useRef(new Map<string, number>());
    const [pendingUploads, setPendingUploads] = useState<Record<string, number>>({});
    const [visibleCount, setVisibleCount] = useState(60);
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

    const currentBindings = useRef({ slots, resolvedSlots, onChange, projectId, cardId, onSyncSlotAssetToCanvas });
    currentBindings.current = { slots, resolvedSlots, onChange, projectId, cardId, onSyncSlotAssetToCanvas };
    function nextSequence(key: string) {
        const seq = (uploadSeqRef.current.get(key) ?? 0) + 1;
        uploadSeqRef.current.set(key, seq);
        return seq;
    }
    function bindSlot(key: string, path: string, syncCanvas = true) {
        nextSequence(key);
        const latest = currentBindings.current;
        latest.slots = { ...latest.slots, [key]: path };
        latest.onChange(latest.slots);
        const slot = latest.resolvedSlots.find(s => s.key === key);
        if (syncCanvas && slot?.mediaType === "image") latest.onSyncSlotAssetToCanvas?.(path, slot.label);
    }
    const mounted = useRef(false);
    useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
    }, []);
    const [importing, setImporting] = useState(false);
    const bindUpstream = async (asset: UpstreamImageAsset, key: string) => {
        if (asset.relPath) {
            bindSlot(key, asset.relPath, false);
            return;
        }
        const sequence = nextSequence(key);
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
                latest.resolvedSlots.some(s => s.key === key && s.mediaType === "image") && latest.slots[key] === slots[key] && uploadSeqRef.current.get(key) === sequence) {
                bindSlot(key, imported.relPath, false);
            }
        } catch (error) {
            message.error(error instanceof Error ? error.message : "绑定画布参考失败");
        } finally {
            if (mounted.current) setImporting(false);
        }
    };
    const clearSlot = (slotKey: string) => {
        nextSequence(slotKey);
        const next = { ...currentBindings.current.slots };
        delete next[slotKey];
        currentBindings.current.slots = next;
        onChange(next);
    };

    const triggerUpload = (slot: ResolvedCardSlot) => {
        setUploadTargetSlot(slot);
        if (fileInputRef.current) {
            fileInputRef.current.accept = isVideoRef(slot) ? ".mp4,.mov,.webm,.mkv" : MEDIA_ACCEPT[slot.mediaType];
            fileInputRef.current.click();
        }
    };

    const handleFileChange = async (file?: File) => {
        if (!file || !uploadTargetSlot || !projectId) return;
        if (isVideoRef(uploadTargetSlot) && !videoRefFile.test(file.name)) {
            message.error("参考视频仅支持 MP4、MOV、WebM、MKV");
            return;
        }
        const targetKey = uploadTargetSlot.key;
        const seq = nextSequence(targetKey);
        const originalPath = currentBindings.current.slots[targetKey];
        setUploadTargetSlot(null);
        setPendingUploads(prev => ({ ...prev, [targetKey]: seq }));
        function stillCurrent() {
            const latest = currentBindings.current;
            return mounted.current && latest.projectId === projectId && latest.cardId === cardId
                && uploadSeqRef.current.get(targetKey) === seq && latest.slots[targetKey] === originalPath
                && latest.resolvedSlots.some(slot => slot.key === targetKey && slot.mediaType === uploadTargetSlot?.mediaType);
        }
        try {
            const asset = await uploadAsset(projectId, "assets", file.name, file);
            if (!stillCurrent()) return;
            const latest = currentBindings.current;
            latest.slots = { ...latest.slots, [targetKey]: asset.relPath };
            latest.onChange(latest.slots);
            if (uploadTargetSlot.mediaType === "image") latest.onSyncSlotAssetToCanvas?.(asset.relPath, uploadTargetSlot.label);
            message.success(`已上传并绑定：${asset.name}`);
        } catch (err) {
            if (stillCurrent()) message.error(err instanceof Error ? err.message : "上传失败");
        } finally {
            if (mounted.current) setPendingUploads(prev => {
                if (prev[targetKey] !== seq) return prev;
                const next = { ...prev };
                delete next[targetKey];
                return next;
            });
        }
    };

    const filteredPickerAssets = useMemo(() => {
        if (!pickerSlot) return [];
        const q = searchText.trim().toLowerCase();
        return assets.filter((asset) => {
            if (asset.kind !== pickerSlot.mediaType) return false;
            if (isVideoRef(pickerSlot) && !videoRefFile.test(asset.relPath)) return false;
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

    const videoRefs = resolvedSlots.filter(isVideoRef);
    const { guideSlots, refSlots } = partitionCardSlots(resolvedSlots.filter(slot => !isVideoRef(slot)));
    const gridClassFor = (count: number) =>
        count === 1 ? "grid grid-cols-1 gap-2" : "grid grid-cols-1 gap-2 @[500px]:grid-cols-2";

    const renderSlotCard = (slot: ResolvedCardSlot) => {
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
                className={`flex min-w-0 items-center gap-1 rounded-md border pr-1 ${slot.boundRelPath ? "border-solid" : "border-dashed"} ${slot.missingOnDisk ? "border-red-400/80" : "border-border"}`}
            >
                <button type="button" aria-label={`从项目选：${slot.label}`}
                    className="flex min-w-0 flex-1 items-center gap-2 self-stretch p-2 text-left hover:bg-muted"
                    onClick={() => { setVisibleCount(60); setSearchText(""); setPickerSlot(slot); void loadAssets(projectId); }}>
                    {slot.boundRelPath ? <SlotPreviewThumb projectId={projectId} relPath={slot.boundRelPath} mediaType={slot.mediaType} missing={slot.missingOnDisk} compact={compact} /> : <SlotMediaIcon mediaType={slot.mediaType} />}
                    <span className="min-w-0 text-xs">
                        <span className="font-medium">{slot.label}{slot.required && <span className="text-red-500"> *</span>}</span>
                        {slot.missingOnDisk && <span className="ml-1 text-red-500">缺失</span>}
                        {slot.boundRelPath ? <Tooltip title={slot.boundRelPath}><span className="block truncate text-muted-foreground">{slot.boundRelPath.split("/").pop()}</span></Tooltip>
                            : <span className="block text-muted-foreground">从项目选</span>}
                    </span>
                </button>
                <div className="flex shrink-0 items-center">
                    <Tooltip title="上传替换"><Button type="text" size="small" aria-label={`上传替换：${slot.label}`} icon={<Upload className="size-3.5" />} loading={Boolean(pendingUploads[slot.key])} onClick={() => triggerUpload(slot)} /></Tooltip>
                    {slot.boundRelPath && <Tooltip title="清空"><Button type="text" size="small" aria-label={`清空：${slot.label}`} icon={<Trash2 className="size-3.5" />} onClick={() => clearSlot(slot.key)} /></Tooltip>}
                </div>
            </div>
        );
    };

    return (
        <div className="@container space-y-3">
            {upstreamImageAssets.length > 0 && <div className="space-y-1 text-xs">
                <strong>画布已连入参考（{upstreamImageAssets.length}）</strong>
                {upstreamImageAssets.map(asset => (
                    <div key={asset.nodeId} className="flex items-center gap-2">
                        <img className="size-6 rounded object-cover" src={asset.url} alt="" />
                        <span className="min-w-0 flex-1 truncate">{asset.title}</span>
                        <Select size="small" placeholder="绑定到…" value={null} disabled={importing}
                            aria-label={`将${asset.title}绑定到槽位`} onChange={(key: string) => void bindUpstream(asset, key)}
                            options={resolvedSlots.filter(s => s.mediaType === "image").map(s => ({ value: s.key, label: s.label }))} />
                    </div>
                ))}
            </div>}
            {guideSlots.length > 0 && <section className="space-y-1.5 border-t pt-2">
                <div className="flex items-center gap-1 text-xs font-medium">首尾帧锚定（可选）
                    <Tooltip title="锁构图与画风，不占 Picture 编号，留空使用纯多参。"><button type="button" aria-label="首尾帧规则"><HelpCircle className="size-3" /></button></Tooltip>
                </div>
                <div className={gridClassFor(guideSlots.length)}>{guideSlots.map(renderSlotCard)}</div>
            </section>}
            {refSlots.length > 0 && <section className="space-y-1.5 border-t pt-2">
                {(guideSlots.length > 0 || refSlots.every(slot => slot.key.startsWith("ref_") && slot.mediaType === "image")) && <div className="flex items-center gap-1 text-xs font-medium">参考图（Picture 1..N）
                    <Tooltip title="参考图按顺序编号，用于固定角色外观与设定。"><button type="button" aria-label="参考图规则"><HelpCircle className="size-3" /></button></Tooltip>
                </div>}
                <div className={gridClassFor(refSlots.length)}>{refSlots.map(renderSlotCard)}</div>
            </section>}

            {videoRefs.length > 0 && <section className="space-y-1.5 border-t pt-2">
                <div className="text-xs font-medium">参考视频（Video 1..3）</div>
                <p className="text-xs text-muted-foreground">从 1 开始连续绑定，仅引用画面。建议 24 fps，2–15 秒。</p>
                <div className={gridClassFor(videoRefs.length)}>{videoRefs.map(renderSlotCard)}</div>
            </section>}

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
                        onChange={(e) => { setSearchText(e.target.value); setVisibleCount(60); }}
                    />
                    {filteredPickerAssets.length ? (
                        <div className="thin-scrollbar grid max-h-[55vh] grid-cols-2 gap-2.5 overflow-y-auto sm:grid-cols-3">
                            {filteredPickerAssets.slice(0, visibleCount).map((asset) => (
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
                            {filteredPickerAssets.length > visibleCount && <Button className="col-span-full" onClick={() => setVisibleCount(n => n + 60)}>显示更多</Button>}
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
            <div className={`flex ${sizeCls} shrink-0 items-center justify-center rounded bg-red-50 text-red-500 dark:border-red-800 dark:bg-red-950/30`}>
                <AlertTriangle className="size-4" />
            </div>
        );
    }
    const url = projectFileUrl(projectId, relPath);
    if (mediaType === "image") {
        return <img loading="lazy" decoding="async" src={url} alt={relPath} className={`${sizeCls} shrink-0 rounded object-cover`} />;
    }
    if (mediaType === "video") {
        return <video preload="metadata" src={url} muted className={`${sizeCls} shrink-0 rounded bg-black object-cover`} />;
    }
    return (
        <div className={`flex ${sizeCls} shrink-0 items-center justify-center rounded bg-muted`}>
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
                    <img loading="lazy" decoding="async" src={url} alt={asset.name} className="size-full object-cover transition group-hover:scale-105" />
                ) : asset.kind === "video" ? (
                    <video preload="metadata" src={url} muted className="size-full bg-black object-cover" />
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
