import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Empty, Input, Modal, Pagination, Segmented, Spin, Tag } from "antd";
import { Search } from "lucide-react";
import { useTranslation } from "react-i18next";

import { cn } from "@/lib/utils";
import { getImagePreviewRevision, subscribeImagePreviews } from "@/services/image-storage";
import { assetCoverUrl, useAssetStore, type Asset } from "@/stores/use-asset-store";
import { projectFileUrl } from "@/studio-ext/api";
import { useProjectAssetsStore } from "@/studio-ext/stores/use-project-assets-store";
import { useStudioStore } from "@/studio-ext/stores/use-studio-store";
import type { ProjectAsset } from "@/studio-ext/types";

export type InsertAssetPayload =
    | { kind: "text"; content: string; title: string; studioAssetRelPath?: string; mimeType?: string }
    | { kind: "image"; dataUrl: string; title: string; storageKey?: string; studioAssetRelPath?: string; mimeType?: string }
    | { kind: "video"; url: string; title: string; storageKey?: string; width?: number; height?: number; studioAssetRelPath?: string; mimeType?: string };

type Props = {
    open: boolean;
    defaultTab?: string;
    onInsert: (payload: InsertAssetPayload) => void;
    onClose: () => void;
};

type PickerScope = "project" | "global";

export function AssetPickerModal({ open, defaultTab, onInsert, onClose }: Props) {
    const { t } = useTranslation();
    const activeProjectId = useStudioStore((s) => s.activeProjectId);
    const initialized = useStudioStore((s) => s.initialized);
    const initStudio = useStudioStore((s) => s.init);
    const [scope, setScope] = useState<PickerScope>(() => (activeProjectId ? "project" : "global"));

    useEffect(() => {
        if (!open) return;
        if (!initialized) void initStudio();
        if (defaultTab === "my-assets" && !activeProjectId) {
            setScope("global");
        } else {
            setScope(activeProjectId ? "project" : "global");
        }
    }, [open, activeProjectId, defaultTab, initialized, initStudio]);

    return (
        <Modal
            title={t("canvas.assetPicker.title")}
            open={open}
            onCancel={onClose}
            footer={null}
            width={860}
            destroyOnHidden
            styles={{ body: { padding: "0 24px 24px", minHeight: 480 } }}
        >
            <div className="mb-4 flex items-center justify-between pt-2">
                <Segmented
                    value={scope}
                    options={[
                        { label: "当前项目资产", value: "project" },
                        { label: "全局公共资产", value: "global" },
                    ]}
                    onChange={(value) => setScope(value as PickerScope)}
                />
            </div>

            {scope === "project" ? <ProjectAssetsTab open={open} onInsert={onInsert} /> : <MyAssetsTab onInsert={onInsert} />}
        </Modal>
    );
}

const PAGE_SIZE = 8;

const kindOptions = ["all", "text", "image", "video"];

const MIME_BY_EXT: Record<string, string> = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".mp4": "video/mp4",
    ".mov": "video/quicktime",
    ".webm": "video/webm",
    ".md": "text/markdown",
    ".txt": "text/plain",
    ".json": "application/json",
};

function inferMimeType(ext: string): string | undefined {
    return MIME_BY_EXT[ext.toLowerCase()];
}

function PickerCard({
    title,
    kind,
    cover,
    videoSrc,
    textSnippet,
    subtitle,
    onClick,
}: {
    title: string;
    kind: string;
    cover: string;
    videoSrc?: string;
    textSnippet?: string;
    subtitle?: string;
    onClick: () => void;
}) {
    const { t } = useTranslation();
    return (
        <button
            type="button"
            className="group relative cursor-pointer overflow-hidden rounded-lg border border-stone-200 bg-white text-left transition hover:border-stone-400 hover:shadow-md dark:border-stone-700 dark:bg-stone-900 dark:hover:border-stone-500"
            onClick={onClick}
        >
            {videoSrc ? (
                <video src={videoSrc} muted playsInline preload="metadata" className="aspect-[4/3] w-full bg-black object-cover" />
            ) : cover ? (
                <img src={cover} alt={title} className="aspect-[4/3] w-full object-cover" />
            ) : (
                <div className="flex aspect-[4/3] items-center justify-center bg-stone-100 p-3 text-center text-xs leading-5 text-stone-500 dark:bg-stone-800 dark:text-stone-400">
                    <span className="line-clamp-4 whitespace-pre-wrap">{textSnippet || title}</span>
                </div>
            )}
            <div className="p-2.5">
                <div className="flex items-center justify-between gap-2">
                    <span className="line-clamp-1 text-xs font-medium text-stone-800 dark:text-stone-200">{title}</span>
                    <Tag className="m-0 shrink-0 text-[10px]">{t(`assets.kinds.${kind}`)}</Tag>
                </div>
                {subtitle ? <div className="mt-1 truncate font-mono text-[10px] text-stone-400">{subtitle}</div> : null}
            </div>
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-stone-950/0 text-sm font-medium text-white opacity-0 transition group-hover:bg-stone-950/55 group-hover:opacity-100">
                {t("canvas.assetPicker.insert")}
            </div>
        </button>
    );
}

function ProjectAssetsTab({ open, onInsert }: { open: boolean; onInsert: (payload: InsertAssetPayload) => void }) {
    const { t } = useTranslation();
    const activeProjectId = useStudioStore((s) => s.activeProjectId);
    const bridgeOnline = useStudioStore((s) => s.bridgeOnline);
    const assets = useProjectAssetsStore((s) => s.assets);
    const loading = useProjectAssetsStore((s) => s.loading);
    const revision = useProjectAssetsStore((s) => s.revision);
    const loadAssets = useProjectAssetsStore((s) => s.loadAssets);

    const [keyword, setKeyword] = useState("");
    const [kindFilter, setKindFilter] = useState("all");
    const [page, setPage] = useState(1);
    const [insertingPath, setInsertingPath] = useState<string | null>(null);

    useEffect(() => {
        if (open && activeProjectId) {
            void loadAssets(activeProjectId);
        }
    }, [open, activeProjectId, loadAssets]);

    const filtered = useMemo(() => {
        const query = keyword.trim().toLowerCase();
        return assets
            .filter((a) => a.kind === "text" || a.kind === "image" || a.kind === "video")
            .filter((a) => kindFilter === "all" || a.kind === kindFilter)
            .filter(
                (a) =>
                    !query ||
                    a.name.toLowerCase().includes(query) ||
                    a.relPath.toLowerCase().includes(query) ||
                    (a.textPreview || "").toLowerCase().includes(query),
            );
    }, [assets, keyword, kindFilter]);

    const visible = useMemo(() => filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE), [filtered, page]);

    useEffect(() => {
        const maxPage = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
        setPage((v) => Math.min(v, maxPage));
    }, [filtered.length]);

    const handleInsert = async (asset: ProjectAsset) => {
        if (!activeProjectId || insertingPath) return;
        const url = projectFileUrl(activeProjectId, asset.relPath, revision);
        const mimeType = inferMimeType(asset.ext);

        if (asset.kind === "image") {
            onInsert({ kind: "image", dataUrl: url, title: asset.name, studioAssetRelPath: asset.relPath, mimeType });
            return;
        }
        if (asset.kind === "video") {
            onInsert({ kind: "video", url, title: asset.name, studioAssetRelPath: asset.relPath, mimeType });
            return;
        }
        if (asset.kind === "text") {
            setInsertingPath(asset.relPath);
            let content = asset.textPreview || "";
            try {
                const res = await fetch(url);
                if (res.ok) content = await res.text();
            } catch {
                // Fallback to textPreview when full file fetch is unavailable
            } finally {
                setInsertingPath(null);
            }
            onInsert({ kind: "text", content, title: asset.name, studioAssetRelPath: asset.relPath, mimeType });
        }
    };

    if (!bridgeOnline || !activeProjectId) {
        return (
            <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={!bridgeOnline ? "Studio Bridge 未连接，请切换至「全局公共资产」" : "尚未激活项目，请切换至「全局公共资产」或先选择项目"}
                className="py-12"
            />
        );
    }

    return (
        <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-3">
                <Input
                    className="w-56"
                    size="small"
                    prefix={<Search className="size-3.5 text-stone-400" />}
                    placeholder="搜索当前项目资产..."
                    value={keyword}
                    allowClear
                    onChange={(e) => {
                        setPage(1);
                        setKeyword(e.target.value);
                    }}
                />
                <div className="flex gap-1.5">
                    {kindOptions.map((option) => (
                        <Tag.CheckableTag
                            key={option}
                            checked={kindFilter === option}
                            className={cn("prompt-filter-tag", kindFilter === option && "is-active")}
                            onChange={() => {
                                setPage(1);
                                setKindFilter(option);
                            }}
                        >
                            {option === "all" ? t("common.all") : t(`assets.kinds.${option}`)}
                        </Tag.CheckableTag>
                    ))}
                </div>
            </div>

            <Spin spinning={loading || Boolean(insertingPath)}>
                {visible.length ? (
                    <div className="grid grid-cols-4 gap-3">
                        {visible.map((asset) => {
                            const url = projectFileUrl(activeProjectId, asset.relPath, revision);
                            return (
                                <PickerCard
                                    key={asset.relPath}
                                    title={asset.name}
                                    subtitle={asset.relPath}
                                    kind={asset.kind}
                                    cover={asset.kind === "image" ? url : ""}
                                    videoSrc={asset.kind === "video" ? url : undefined}
                                    textSnippet={asset.kind === "text" ? asset.textPreview : undefined}
                                    onClick={() => void handleInsert(asset)}
                                />
                            );
                        })}
                    </div>
                ) : (
                    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t("canvas.assetPicker.empty")} className="py-12" />
                )}
            </Spin>

            {filtered.length > PAGE_SIZE && (
                <div className="flex justify-center">
                    <Pagination size="small" current={page} pageSize={PAGE_SIZE} total={filtered.length} onChange={setPage} showSizeChanger={false} />
                </div>
            )}
        </div>
    );
}

function MyAssetsTab({ onInsert }: { onInsert: (payload: InsertAssetPayload) => void }) {
    const { t } = useTranslation();
    useSyncExternalStore(subscribeImagePreviews, getImagePreviewRevision);
    const assets = useAssetStore((state) => state.assets);
    const [keyword, setKeyword] = useState("");
    const [kindFilter, setKindFilter] = useState("all");
    const [page, setPage] = useState(1);

    const filtered = useMemo(() => {
        const query = keyword.trim().toLowerCase();
        return assets
            .filter((a) => a.kind === "text" || a.kind === "image" || a.kind === "video")
            .filter((a) => kindFilter === "all" || a.kind === kindFilter)
            .filter((a) => !query || [a.title, ...(a.tags || [])].join(" ").toLowerCase().includes(query));
    }, [assets, keyword, kindFilter]);

    const visible = useMemo(() => filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE), [filtered, page]);

    useEffect(() => {
        const maxPage = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
        setPage((v) => Math.min(v, maxPage));
    }, [filtered.length]);

    const handleInsert = (asset: Asset) => {
        if (asset.kind === "text") {
            onInsert({ kind: "text", content: asset.data.content, title: asset.title });
        } else {
            onInsert(
                asset.kind === "video"
                    ? { kind: "video", url: asset.data.url, storageKey: asset.data.storageKey, title: asset.title, width: asset.data.width, height: asset.data.height }
                    : { kind: "image", dataUrl: asset.data.dataUrl, storageKey: asset.data.storageKey, title: asset.title },
            );
        }
    };

    return (
        <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-3">
                <Input
                    className="w-56"
                    size="small"
                    prefix={<Search className="size-3.5 text-stone-400" />}
                    placeholder={t("canvas.assetPicker.search")}
                    value={keyword}
                    allowClear
                    onChange={(e) => {
                        setPage(1);
                        setKeyword(e.target.value);
                    }}
                />
                <div className="flex gap-1.5">
                    {kindOptions.map((option) => (
                        <Tag.CheckableTag
                            key={option}
                            checked={kindFilter === option}
                            className={cn("prompt-filter-tag", kindFilter === option && "is-active")}
                            onChange={() => {
                                setPage(1);
                                setKindFilter(option);
                            }}
                        >
                            {option === "all" ? t("common.all") : t(`assets.kinds.${option}`)}
                        </Tag.CheckableTag>
                    ))}
                </div>
            </div>

            {visible.length ? (
                <div className="grid grid-cols-4 gap-3">
                    {visible.map((asset) => (
                        <PickerCard key={asset.id} title={asset.title} kind={asset.kind} cover={assetCoverUrl(asset)} onClick={() => handleInsert(asset)} />
                    ))}
                </div>
            ) : (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t("canvas.assetPicker.empty")} className="py-12" />
            )}

            {filtered.length > PAGE_SIZE && (
                <div className="flex justify-center">
                    <Pagination size="small" current={page} pageSize={PAGE_SIZE} total={filtered.length} onChange={setPage} showSizeChanger={false} />
                </div>
            )}
        </div>
    );
}
