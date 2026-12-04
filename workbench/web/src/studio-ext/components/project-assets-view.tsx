import { useEffect, useMemo, useRef, useState } from "react";
import {
    Alert,
    App,
    Button,
    Card,
    Drawer,
    Dropdown,
    Empty,
    Image,
    Input,
    Modal,
    Segmented,
    Select,
    Space,
    Spin,
    Tag,
    Tree,
    Typography,
    type MenuProps,
    type TreeDataNode,
} from "antd";
import { Copy, FileText, FolderTree, LoaderCircle, MoreHorizontal, Music, RefreshCw, Replace, Search, Send, Trash2, Upload, Video } from "lucide-react";
import { useNavigate } from "react-router-dom";

import { useCopyText } from "@/hooks/use-copy-text";
import { formatBytes } from "@/lib/image-utils";
import { cn } from "@/lib/utils";
import { projectFileUrl } from "../api";
import { useProjectAssetsStore } from "../stores/use-project-assets-store";
import { useStudioStore } from "../stores/use-studio-store";
import type { AssetKind, AssetTreeNode, ProjectAsset } from "../types";

const KIND_FILTERS: Array<{ value: "all" | AssetKind; label: string }> = [
    { value: "all", label: "全部" },
    { value: "text", label: "文本" },
    { value: "image", label: "图片" },
    { value: "video", label: "视频" },
    { value: "audio", label: "音频" },
];

const KIND_LABELS: Record<AssetKind, string> = {
    text: "文本",
    image: "图片",
    video: "视频",
    audio: "音频",
    other: "文件",
};

const DEFAULT_UPLOAD_DIRS = ["assets/characters", "assets/scenes", "assets/props", "assets/audio", "docs", "outputs"];

function collectTreeDirs(nodes: AssetTreeNode[]): string[] {
    const dirs: string[] = [];
    const walk = (list: AssetTreeNode[]) => {
        for (const node of list) {
            if (node.relPath) dirs.push(node.relPath);
            if (node.children?.length) walk(node.children);
        }
    };
    walk(nodes);
    return dirs;
}

function toAntTreeNodes(nodes: AssetTreeNode[]): TreeDataNode[] {
    return nodes.map((node) => ({
        key: node.relPath,
        title: (
            <span className="flex items-center justify-between gap-2 text-sm">
                <span className="truncate">{node.name}</span>
                <span className="shrink-0 opacity-50">{node.fileCount}</span>
            </span>
        ),
        children: node.children?.length ? toAntTreeNodes(node.children) : undefined,
    }));
}

function matchesFolder(asset: ProjectAsset, folder: string): boolean {
    if (!folder) return true;
    return (
        asset.folderRelPath === folder ||
        asset.folderRelPath.startsWith(`${folder}/`) ||
        asset.relPath.startsWith(`${folder}/`) ||
        asset.rootDir === folder
    );
}

export type AssetsScope = "project" | "global";

type ProjectAssetsViewProps = {
    scope?: AssetsScope;
    onScopeChange?: (scope: AssetsScope) => void;
};

export function ProjectAssetsView({ scope = "project", onScopeChange }: ProjectAssetsViewProps) {
    const { message } = App.useApp();
    const navigate = useNavigate();
    const copyText = useCopyText();

    const uploadInputRef = useRef<HTMLInputElement>(null);
    const replaceInputRef = useRef<HTMLInputElement>(null);
    const replacingAssetRef = useRef<ProjectAsset | null>(null);

    const initialized = useStudioStore((s) => s.initialized);
    const bridgeOnline = useStudioStore((s) => s.bridgeOnline);
    const activeProjectId = useStudioStore((s) => s.activeProjectId);
    const initStudio = useStudioStore((s) => s.init);
    const refreshStudio = useStudioStore((s) => s.refresh);

    const loading = useProjectAssetsStore((s) => s.loading);
    const error = useProjectAssetsStore((s) => s.error);
    const assets = useProjectAssetsStore((s) => s.assets);
    const tree = useProjectAssetsStore((s) => s.tree);
    const revision = useProjectAssetsStore((s) => s.revision);
    const loadAssets = useProjectAssetsStore((s) => s.loadAssets);
    const uploadAsset = useProjectAssetsStore((s) => s.uploadAsset);
    const replaceAsset = useProjectAssetsStore((s) => s.replaceAsset);
    const deleteAsset = useProjectAssetsStore((s) => s.deleteAsset);
    const queueAssetForCanvas = useProjectAssetsStore((s) => s.queueAssetForCanvas);

    const [selectedFolder, setSelectedFolder] = useState("");
    const [keyword, setKeyword] = useState("");
    const [kindFilter, setKindFilter] = useState<"all" | AssetKind>("all");
    const [uploadDir, setUploadDir] = useState("assets/characters");
    const [uploading, setUploading] = useState(false);
    const [mutatingPath, setMutatingPath] = useState<string | null>(null);
    const [previewAsset, setPreviewAsset] = useState<ProjectAsset | null>(null);
    const [previewText, setPreviewText] = useState("");
    const [previewTextLoading, setPreviewTextLoading] = useState(false);
    const [deletingAsset, setDeletingAsset] = useState<ProjectAsset | null>(null);

    useEffect(() => {
        if (!initialized) {
            void initStudio();
        }
    }, [initialized, initStudio]);

    useEffect(() => {
        setSelectedFolder("");
        void loadAssets(activeProjectId);
    }, [activeProjectId, loadAssets]);

    useEffect(() => {
        if (!previewAsset || previewAsset.kind !== "text" || !activeProjectId) {
            setPreviewText("");
            setPreviewTextLoading(false);
            return;
        }
        let cancelled = false;
        setPreviewTextLoading(true);
        setPreviewText(previewAsset.textPreview || "");
        void fetch(projectFileUrl(activeProjectId, previewAsset.relPath, revision))
            .then((res) => (res.ok ? res.text() : Promise.reject(new Error("读取文本失败"))))
            .then((text) => {
                if (!cancelled) setPreviewText(text);
            })
            .catch(() => {
                if (!cancelled) setPreviewText(previewAsset.textPreview || "");
            })
            .finally(() => {
                if (!cancelled) setPreviewTextLoading(false);
            });
        return () => {
            cancelled = true;
        };
    }, [previewAsset, activeProjectId, revision]);

    const uploadDirOptions = useMemo(() => {
        const merged = Array.from(new Set([...DEFAULT_UPLOAD_DIRS, ...collectTreeDirs(tree)]));
        return merged.map((dir) => ({ label: dir, value: dir }));
    }, [tree]);

    const treeData = useMemo<TreeDataNode[]>(() => {
        const rootChildren = tree.length
            ? toAntTreeNodes(tree)
            : (["assets", "docs", "outputs"] as const).map((dir) => ({
                  key: dir,
                  title: dir,
              }));
        return [
            {
                key: "",
                title: (
                    <span className="flex items-center justify-between gap-2 text-sm font-medium">
                        <span>全部目录</span>
                        <span className="opacity-50">{assets.length}</span>
                    </span>
                ),
                children: rootChildren,
            },
        ];
    }, [tree, assets.length]);

    const filteredAssets = useMemo(() => {
        const q = keyword.trim().toLowerCase();
        return assets.filter((asset) => {
            if (!matchesFolder(asset, selectedFolder)) return false;
            if (kindFilter !== "all" && asset.kind !== kindFilter) return false;
            if (!q) return true;
            return (
                asset.name.toLowerCase().includes(q) ||
                asset.relPath.toLowerCase().includes(q) ||
                (asset.textPreview || "").toLowerCase().includes(q)
            );
        });
    }, [assets, selectedFolder, kindFilter, keyword]);

    const handleSelectFolder = (keys: React.Key[]) => {
        const next = String(keys[0] ?? "");
        setSelectedFolder(next);
        if (next && /^(assets|docs|outputs)(\/|$)/.test(next)) {
            setUploadDir(next);
        }
    };

    const handleUploadFiles = async (files: FileList | null) => {
        if (!files?.length || !activeProjectId) return;
        setUploading(true);
        try {
            for (const file of Array.from(files)) {
                await uploadAsset(activeProjectId, uploadDir, file.name, file);
            }
            message.success(`已上传 ${files.length} 个文件到 ${uploadDir}`);
        } catch (err) {
            message.error(err instanceof Error ? err.message : "上传失败");
        } finally {
            setUploading(false);
            if (uploadInputRef.current) uploadInputRef.current.value = "";
        }
    };

    const triggerReplace = (asset: ProjectAsset) => {
        replacingAssetRef.current = asset;
        replaceInputRef.current?.click();
    };

    const handleReplaceFile = async (file?: File) => {
        const target = replacingAssetRef.current;
        replacingAssetRef.current = null;
        if (!file || !target || !activeProjectId) return;
        setMutatingPath(target.relPath);
        try {
            const res = await replaceAsset(activeProjectId, target.relPath, file);
            const affected = res.affectedCardIds.length;
            message.success(
                affected > 0
                    ? `已原位替换文件（影响 ${affected} 张卡）；历史冻结溯源不受影响`
                    : "已原位替换文件；历史冻结溯源不受影响",
            );
            if (previewAsset?.relPath === target.relPath) {
                setPreviewAsset(res.asset);
            }
        } catch (err) {
            message.error(err instanceof Error ? err.message : "原位替换失败");
        } finally {
            setMutatingPath(null);
            if (replaceInputRef.current) replaceInputRef.current.value = "";
        }
    };

    const handleConfirmDelete = async () => {
        if (!deletingAsset || !activeProjectId) return;
        const target = deletingAsset;
        setMutatingPath(target.relPath);
        try {
            const res = await deleteAsset(activeProjectId, target.relPath);
            message.success(
                res.affectedCardIds.length > 0
                    ? `已删除「${target.name}」，${res.affectedCardIds.length} 张关联卡将提示上游缺失`
                    : `已删除「${target.name}」`,
            );
            if (previewAsset?.relPath === target.relPath) {
                setPreviewAsset(null);
            }
            setDeletingAsset(null);
        } catch (err) {
            message.error(err instanceof Error ? err.message : "删除失败");
        } finally {
            setMutatingPath(null);
        }
    };

    const handleSendToCanvas = (asset: ProjectAsset) => {
        if (!activeProjectId) return;
        queueAssetForCanvas(activeProjectId, asset);
        message.success(`已排队「${asset.name}」，正在前往画布`);
        navigate("/canvas");
    };

    if (!initialized) {
        return (
            <div className="flex min-h-[280px] flex-col items-center justify-center gap-2 text-sm text-stone-600 dark:text-stone-300">
                <LoaderCircle className="size-5 animate-spin" />
                <span>连接检测中…</span>
            </div>
        );
    }

    if (!bridgeOnline) {
        return (
            <div className="mx-auto max-w-4xl py-8">
                <Alert
                    type="warning"
                    showIcon
                    message="Studio Bridge 未连接"
                    description="当前无法访问本地项目磁盘资产库。请启动 Studio Bridge 后重试，或切换至「全局公共」查看浏览器本地资产。"
                    action={
                        <Space>
                            {onScopeChange ? (
                                <Button size="small" onClick={() => onScopeChange("global")}>
                                    切换到全局公共
                                </Button>
                            ) : null}
                            <Button size="small" type="primary" onClick={() => void refreshStudio()}>
                                重新检测
                            </Button>
                        </Space>
                    }
                />
            </div>
        );
    }

    if (!activeProjectId) {
        return (
            <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description="尚未选择当前项目，请先在项目管理页激活或新建项目"
                className="py-20"
            >
                <Space>
                    {onScopeChange ? (
                        <Button onClick={() => onScopeChange("global")}>查看全局公共资产</Button>
                    ) : null}
                    <Button type="primary" onClick={() => navigate("/projects")}>
                        前往项目管理
                    </Button>
                </Space>
            </Empty>
        );
    }

    return (
        <div className="mx-auto flex max-w-[1680px] flex-col gap-5">
            {/* Compact unified toolbar row (no redundant project-name header bar) */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-stone-200/80 bg-background/85 px-4 py-3 dark:border-stone-800">
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2.5">
                    <Input
                        allowClear
                        className="w-full sm:w-64 md:w-72"
                        prefix={<Search className="size-4 text-stone-400" />}
                        placeholder="搜索文件名、路径或文本片段..."
                        value={keyword}
                        onChange={(e) => setKeyword(e.target.value)}
                    />
                    <div className="flex flex-wrap items-center gap-1">
                        {KIND_FILTERS.map((item) => (
                            <Tag.CheckableTag
                                key={item.value}
                                checked={kindFilter === item.value}
                                className={cn("prompt-filter-tag", kindFilter === item.value && "is-active")}
                                onChange={() => setKindFilter(item.value)}
                            >
                                {item.label}
                            </Tag.CheckableTag>
                        ))}
                    </div>
                    {selectedFolder ? (
                        <Tag closable onClose={() => setSelectedFolder("")} className="m-0 font-mono text-xs">
                            {selectedFolder}
                        </Tag>
                    ) : null}
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-2">
                    <Select
                        className="w-48"
                        value={uploadDir}
                        options={uploadDirOptions}
                        onChange={setUploadDir}
                        placeholder="上传目标目录"
                    />
                    <Button
                        type="primary"
                        icon={<Upload className="size-4" />}
                        loading={uploading}
                        onClick={() => uploadInputRef.current?.click()}
                    >
                        上传资产
                    </Button>
                    <Button
                        icon={<RefreshCw className="size-4" />}
                        loading={loading}
                        onClick={() => void loadAssets(activeProjectId)}
                    >
                        刷新
                    </Button>
                </div>
            </div>

            {error ? <Alert type="error" showIcon message={error} /> : null}

            <div className="grid gap-5 lg:grid-cols-[260px_minmax(0,1fr)]">
                <aside className="flex flex-col gap-3 rounded-xl border border-stone-200/80 bg-background/85 p-3.5 dark:border-stone-800">
                    {onScopeChange ? (
                        <div className="border-b border-stone-200/80 pb-3 dark:border-stone-800">
                            <Segmented
                                block
                                size="small"
                                value={scope}
                                options={[
                                    { label: "当前项目", value: "project" },
                                    { label: "全局公共", value: "global" },
                                ]}
                                onChange={(value) => onScopeChange(value as AssetsScope)}
                            />
                        </div>
                    ) : null}
                    <div>
                        <div className="mb-2 flex items-center justify-between px-1 text-xs font-medium text-stone-600 dark:text-stone-400">
                            <span className="inline-flex items-center gap-1.5">
                                <FolderTree className="size-3.5" />
                                <span>项目目录</span>
                            </span>
                            <span className="tabular-nums text-stone-500 dark:text-stone-400">{filteredAssets.length} 项</span>
                        </div>
                        <Tree
                            blockNode
                            defaultExpandAll
                            selectedKeys={[selectedFolder]}
                            treeData={treeData}
                            onSelect={handleSelectFolder}
                        />
                    </div>
                </aside>

                <section className="min-w-0">
                    <Spin spinning={loading}>
                        {filteredAssets.length ? (
                            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
                                {filteredAssets.map((asset) => (
                                    <ProjectAssetCard
                                        key={asset.relPath}
                                        projectId={activeProjectId}
                                        revision={revision}
                                        asset={asset}
                                        busy={mutatingPath === asset.relPath}
                                        onPreview={() => setPreviewAsset(asset)}
                                        onSendToCanvas={() => handleSendToCanvas(asset)}
                                        onReplace={() => triggerReplace(asset)}
                                        onDelete={() => setDeletingAsset(asset)}
                                    />
                                ))}
                            </div>
                        ) : (
                            <Empty
                                image={Empty.PRESENTED_IMAGE_SIMPLE}
                                description={loading ? "正在加载项目资产..." : "当前筛选条件下暂无磁盘资产"}
                                className="py-16"
                            />
                        )}
                    </Spin>
                </section>
            </div>

            <input
                ref={uploadInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => void handleUploadFiles(e.target.files)}
            />
            <input
                ref={replaceInputRef}
                type="file"
                className="hidden"
                onChange={(e) => void handleReplaceFile(e.target.files?.[0])}
            />

            <Drawer
                title={previewAsset ? previewAsset.name : "资产详情"}
                open={Boolean(previewAsset)}
                size="large"
                onClose={() => setPreviewAsset(null)}
            >
                {previewAsset ? (
                    <div className="space-y-4">
                        <div className="flex flex-wrap items-center gap-2">
                            <Tag>{KIND_LABELS[previewAsset.kind]}</Tag>
                            <Tag color={previewAsset.referencedByCardIds.length > 0 ? "blue" : "default"}>
                                引用 {previewAsset.referencedByCardIds.length} 张卡
                            </Tag>
                            <Typography.Text type="secondary" className="text-xs">
                                {formatBytes(previewAsset.sizeBytes) || `${previewAsset.sizeBytes} B`}
                            </Typography.Text>
                        </div>

                        <Typography.Text type="secondary" copyable className="block font-mono text-xs">
                            {previewAsset.relPath}
                        </Typography.Text>

                        {previewAsset.kind === "image" ? (
                            <Image
                                src={projectFileUrl(activeProjectId, previewAsset.relPath, revision)}
                                alt={previewAsset.name}
                                className="max-h-[460px] rounded-lg object-contain"
                            />
                        ) : previewAsset.kind === "video" ? (
                            <video
                                src={projectFileUrl(activeProjectId, previewAsset.relPath, revision)}
                                controls
                                className="aspect-video w-full rounded-lg bg-black"
                            />
                        ) : previewAsset.kind === "audio" ? (
                            <div className="rounded-lg border border-stone-200 p-4 dark:border-stone-800">
                                <audio
                                    src={projectFileUrl(activeProjectId, previewAsset.relPath, revision)}
                                    controls
                                    className="w-full"
                                />
                            </div>
                        ) : previewAsset.kind === "text" ? (
                            <div className="rounded-lg border border-stone-200 p-4 dark:border-stone-800">
                                <div className="mb-2 flex items-center justify-between">
                                    <Typography.Text type="secondary" className="text-xs">
                                        文件内容预览
                                    </Typography.Text>
                                    <Button
                                        size="small"
                                        icon={<Copy className="size-3.5" />}
                                        onClick={() => copyText(previewText, "已复制文件内容")}
                                    >
                                        复制内容
                                    </Button>
                                </div>
                                <Spin spinning={previewTextLoading}>
                                    <pre className="max-h-[420px] overflow-auto whitespace-pre-wrap break-words font-mono text-xs leading-6 text-stone-800 dark:text-stone-200">
                                        {previewText || "（空文件）"}
                                    </pre>
                                </Spin>
                            </div>
                        ) : (
                            <div className="rounded-lg border border-stone-200 p-6 text-center text-xs text-stone-500 dark:border-stone-800 dark:text-stone-400">
                                暂不支持该文件格式在线预览
                            </div>
                        )}

                        {previewAsset.referencedByCardIds.length > 0 ? (
                            <div className="space-y-1.5 rounded-lg border border-stone-200 p-3 dark:border-stone-800">
                                <Typography.Text type="secondary" className="block text-xs">
                                    关联实时视频卡（{previewAsset.referencedByCardIds.length}）
                                </Typography.Text>
                                <div className="flex flex-wrap gap-1.5">
                                    {previewAsset.referencedByCardIds.map((cardId) => (
                                        <Tag key={cardId} className="m-0 font-mono text-[11px]">
                                            {cardId}
                                        </Tag>
                                    ))}
                                </div>
                            </div>
                        ) : null}

                        <Space wrap>
                            <Button type="primary" icon={<Send className="size-4" />} onClick={() => handleSendToCanvas(previewAsset)}>
                                发送到画布
                            </Button>
                            <Button icon={<Replace className="size-4" />} onClick={() => triggerReplace(previewAsset)}>
                                原位替换
                            </Button>
                        </Space>
                    </div>
                ) : null}
            </Drawer>

            <Modal
                title="确认删除项目文件"
                open={Boolean(deletingAsset)}
                onCancel={() => setDeletingAsset(null)}
                onOk={() => void handleConfirmDelete()}
                confirmLoading={Boolean(deletingAsset && mutatingPath === deletingAsset.relPath)}
                okText="确认删除"
                okButtonProps={{ danger: true }}
                cancelText="取消"
            >
                {deletingAsset ? (
                    <div className="space-y-2 text-sm">
                        {deletingAsset.referencedByCardIds.length > 0 ? (
                            <Alert
                                type="warning"
                                showIcon
                                message={`当前有 ${deletingAsset.referencedByCardIds.length} 张实时视频卡正在引用该文件`}
                                description="删除后，相关实时视频卡槽位将显示「上游缺失」；已生成的历史冻结溯源（Frozen Runs）不受影响，仍可完整回溯。"
                            />
                        ) : null}
                        <p>
                            确定要从磁盘删除 <span className="font-mono font-medium">{deletingAsset.relPath}</span> 吗？
                        </p>
                    </div>
                ) : null}
            </Modal>
        </div>
    );
}

function ProjectAssetCard({
    projectId,
    revision,
    asset,
    busy,
    onPreview,
    onSendToCanvas,
    onReplace,
    onDelete,
}: {
    projectId: string;
    revision: number;
    asset: ProjectAsset;
    busy: boolean;
    onPreview: () => void;
    onSendToCanvas: () => void;
    onReplace: () => void;
    onDelete: () => void;
}) {
    const fileUrl = projectFileUrl(projectId, asset.relPath, revision);
    const refCount = asset.referencedByCardIds.length;

    const moreMenuItems: MenuProps["items"] = [
        {
            key: "replace",
            label: "原位替换",
            icon: <Replace className="size-3.5" />,
            disabled: busy,
            onClick: () => onReplace(),
        },
        { type: "divider" },
        {
            key: "delete",
            label: "删除",
            icon: <Trash2 className="size-3.5" />,
            danger: true,
            disabled: busy,
            onClick: () => onDelete(),
        },
    ];

    return (
        <div
            data-annotatable="asset_file"
            data-asset-relpath={asset.relPath}
            data-asset-kind={asset.kind}
            data-annotatable-title={asset.name}
            data-image-src={asset.kind === "image" ? fileUrl : ""}
        >
        <Card
            hoverable
            className="overflow-hidden"
            styles={{ body: { padding: 0 } }}
            cover={
                <button type="button" className="block w-full cursor-pointer text-left" onClick={onPreview}>
                    {asset.kind === "image" ? (
                        <img
                            src={fileUrl}
                            alt={asset.name}
                            loading="lazy"
                            decoding="async"
                            className="aspect-[4/3] w-full object-cover"
                        />
                    ) : asset.kind === "video" ? (
                        <div className="relative aspect-[4/3] w-full bg-stone-950">
                            <video
                                src={fileUrl}
                                muted
                                playsInline
                                preload="none"
                                onMouseEnter={(e) => {
                                    if (e.currentTarget.preload === "none") {
                                        e.currentTarget.preload = "metadata";
                                    }
                                }}
                                className="h-full w-full object-cover"
                            />
                            <span className="absolute right-2 top-2 inline-flex items-center gap-1 rounded bg-black/70 px-1.5 py-0.5 text-[11px] font-medium text-white">
                                <Video className="size-3" />
                                视频
                            </span>
                        </div>
                    ) : asset.kind === "audio" ? (
                        <div className="flex aspect-[4/3] flex-col items-center justify-center gap-2 border-b border-stone-200/70 p-4 text-stone-500 dark:border-stone-800 dark:text-stone-400">
                            <Music className="size-8" />
                            <span className="text-xs">音频文件</span>
                        </div>
                    ) : (
                        <div className="flex aspect-[4/3] flex-col justify-between border-b border-stone-200/70 p-4 text-stone-600 dark:border-stone-800 dark:text-stone-300">
                            <div className="flex items-center gap-1.5 text-xs text-stone-500 dark:text-stone-400">
                                <FileText className="size-3.5" />
                                <span>{KIND_LABELS[asset.kind]}</span>
                            </div>
                            <p className="line-clamp-4 whitespace-pre-wrap text-xs leading-5">
                                {asset.textPreview || asset.name}
                            </p>
                        </div>
                    )}
                </button>
            }
        >
            <div className="space-y-2.5 p-3.5">
                <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                        <h3 className="truncate text-sm font-semibold text-stone-950 dark:text-stone-100" title={asset.name}>
                            {asset.name}
                        </h3>
                        <Typography.Text type="secondary" className="mt-0.5 block truncate font-mono text-xs" title={asset.relPath}>
                            {asset.relPath}
                        </Typography.Text>
                    </div>
                    <Tag className="m-0 shrink-0 text-xs">{KIND_LABELS[asset.kind]}</Tag>
                </div>

                <div className="flex items-center justify-between gap-2 text-xs">
                    <Typography.Text type="secondary" className="text-xs tabular-nums">
                        {formatBytes(asset.sizeBytes) || `${asset.sizeBytes} B`}
                    </Typography.Text>
                    <span
                        className={
                            refCount > 0
                                ? "inline-flex items-center rounded border border-sky-200 bg-sky-50 px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-sky-900 dark:border-sky-800/80 dark:bg-sky-950/70 dark:text-sky-200"
                                : "inline-flex items-center rounded border border-stone-200 bg-stone-100 px-1.5 py-0.5 text-[11px] tabular-nums text-stone-600 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-300"
                        }
                    >
                        引用 {refCount} 张卡
                    </span>
                </div>

                <div className="flex flex-nowrap items-center gap-1.5 border-t border-stone-200/80 pt-2.5 dark:border-stone-800">
                    <Button
                        size="small"
                        type="primary"
                        className="min-w-0 flex-1 whitespace-nowrap"
                        icon={<Send className="size-3" />}
                        onClick={onSendToCanvas}
                    >
                        发送到画布
                    </Button>
                    <Button size="small" className="shrink-0 whitespace-nowrap" onClick={onPreview}>
                        查看
                    </Button>
                    <Dropdown menu={{ items: moreMenuItems }} trigger={["click"]} placement="bottomRight">
                        <Button
                            size="small"
                            className="shrink-0"
                            loading={busy}
                            icon={<MoreHorizontal className="size-4" />}
                            aria-label="更多操作"
                        />
                    </Dropdown>
                </div>
            </div>
        </Card>
        </div>
    );
}
