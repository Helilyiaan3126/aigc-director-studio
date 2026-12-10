import { getNodePluginId, listNodeDefinitions, useNodeRegistryVersion } from "@/lib/canvas/node-registry";
import { getNodeSpec } from "@/constant/canvas";
import { buildImageToolbarTools, type ImageToolHandlers } from "@/components/canvas/canvas-image-toolbar-tools";
import { resolveCanvasNodeRole } from "@/lib/canvas/node-role";
import type { CanvasNodeToolbarItem } from "@/types/canvas-plugin";
import { captureTextSelectionFromEvent, type CapturedText } from "../../utils/text-selection-capture";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { App } from "antd";
import {
    BetweenHorizontalStart,
    Download,
    FolderPlus,
    Info,
    Image as ImageIcon,
    PanelBottom,
    RefreshCw,
    SlidersHorizontal,
    Upload,
    Copy,
    Crop,
    Eye,
    FolderOpen,
    GalleryHorizontal,
    GalleryHorizontalEnd,
    Group,
    Languages,
    LayoutGrid,
    Pin,
    Plus,
    Trash2,
    Ungroup,
} from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { captureVideoFrame, type VideoFramePosition } from "@/lib/canvas/canvas-video-frame";
import { useThemeStore } from "@/stores/use-theme-store";
import { CanvasNodeType, type CanvasNodeData, type ContextMenuState, type Position, type CanvasGenerationMode } from "@/types/canvas";
import { useAnnotationsStore } from "../../stores/use-annotations-store";
import { useStudioStore } from "../../stores/use-studio-store";
import type { AnnotationAnchor } from "../../types";
import { clampMenuPosition, copyTextToClipboard, joinStudioAbsPath } from "../../utils/clipboard";
import { captureVideoFrameDataUrl } from "../../utils/image-region-crop";
import { ImageRegionAnnotator, type ImageRegionBaseAnchor } from "./image-region-annotator";
import { QuickAnnotationPopover } from "./quick-annotation-popover";
import { TranslateBubble } from "./translate-bubble";

export type CanvasContextMenuState =
    | ContextMenuState
    | { type: "canvas"; x: number; y: number; worldX: number; worldY: number };

type NodeAction = (node: CanvasNodeData) => void;
type NodeMenuActions = Omit<ImageToolHandlers, "onCopyPrompt"> & {
    onInfo: NodeAction;
    onRetry: NodeAction;
    onDownload: NodeAction;
    onSaveAsset: NodeAction;
    onDecreaseFont: NodeAction;
    onIncreaseFont: NodeAction;
    onGenerateImage: NodeAction;
    onCreateDraftGenerator: NodeAction;
    onToggleDialog: NodeAction;
    extraTools: CanvasNodeToolbarItem[];
    dialogOpen: boolean;
};

type WorkbenchContextMenuProps = NodeMenuActions & {
    menu: CanvasContextMenuState;
    projectId: string | null;
    studioRoot: string;
    canvasId: string;
    targetNode: CanvasNodeData | null;
    selection?: CapturedText | null;
    canCaptureVideoFrame: boolean;
    canGroup?: boolean;
    canUngroup?: boolean;
    onClose: () => void;
    onCaptureVideoFrame: (position: VideoFramePosition) => void;
    onDuplicate: () => void;
    onGroup?: () => void;
    onUngroup?: () => void;
    onDelete: () => void;
    onOpenQuickAnnotate: (anchor: AnnotationAnchor, x: number, y: number) => void;
    onOpenRegionAnnotate: (imageSrc: string, baseAnchor: ImageRegionBaseAnchor, mode: "staged" | "direct") => void;
    onTranslateText: (text: string, x: number, y: number, nodeId?: string) => void;
    onCreateAt: (type: string, position: Position, mode?: CanvasGenerationMode) => void;
    onPasteAt: (position: Position) => void;
    onImportAt: (position: Position) => void;
    onSelectAll: () => void;
    hasNodes: boolean;
    onFit: () => void;
    onArrangeStageLayout: () => void;
};

function ContextMenuShell({
    x,
    y,
    children,
    onClose,
}: {
    x: number;
    y: number;
    children: ReactNode;
    onClose: () => void;
}) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];

    useEffect(() => {
        const close = (event: PointerEvent) => {
            const target = event.target;
            if (target instanceof Element && target.closest(".ant-popover")) return;
            onClose();
        };
        const onKey = (event: KeyboardEvent) => {
            if (event.key === "Escape") onClose();
        };
        window.addEventListener("pointerdown", close);
        window.addEventListener("keydown", onKey);
        return () => {
            window.removeEventListener("pointerdown", close);
            window.removeEventListener("keydown", onKey);
        };
    }, [onClose]);

    const shellRef = useRef<HTMLDivElement>(null);
    const [pos, setPos] = useState({ left: x, top: y });
    useLayoutEffect(() => {
        const shell = shellRef.current;
        if (!shell) return;
        const reposition = () => setPos(clampMenuPosition(x, y, shell.offsetWidth, shell.offsetHeight));
        reposition();
        const observer = new ResizeObserver(reposition);
        observer.observe(shell);
        window.addEventListener("resize", reposition);
        return () => {
            observer.disconnect();
            window.removeEventListener("resize", reposition);
        };
    }, [x, y]);

    return (
        <div
            ref={shellRef}
            data-annotation-floating
            className="fixed z-[105] min-w-52 max-h-[80vh] overflow-y-auto thin-scrollbar rounded-xl border py-1 shadow-2xl"
            style={{
                left: pos.left,
                top: pos.top,
                background: theme.toolbar.panel,
                borderColor: theme.toolbar.border,
                color: theme.node.text,
            }}
            onPointerDown={(event) => event.stopPropagation()}
            onContextMenu={(event) => event.preventDefault()}
        >
            {children}
        </div>
    );
}

function MenuButton({
    icon,
    label,
    onClick,
    disabled,
    danger = false,
}: {
    icon: ReactNode;
    label: string;
    onClick?: () => void;
    disabled?: boolean;
    danger?: boolean;
}) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];

    return (
        <button
            type="button"
            disabled={disabled}
            className="flex w-full disabled:opacity-40 items-center gap-2 px-3 py-1.5 text-left text-xs transition-colors hover:bg-black/5 dark:hover:bg-white/10"
            style={{ color: danger ? "#f87171" : theme.node.text }}
            onClick={onClick}
        >
            {icon}
            <span>{label}</span>
        </button>
    );
}

function MenuDivider() {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    return <div className="my-1 border-t" style={{ borderColor: theme.toolbar.border }} />;
}

function NodeActions({ node, actions, onClose }: { node: CanvasNodeData; actions: NodeMenuActions; onClose: () => void }) {
    const [editingTools, setEditingTools] = useState(false);
    const { message } = App.useApp();
    const { type, metadata } = node;
    const role = resolveCanvasNodeRole(node);
    const hasMedia = Boolean(metadata?.content?.trim());
    const pendingVideo = type === "video" && metadata?.videoTaskId && !hasMedia;
    const imageTools = type === "image" && hasMedia ? buildImageToolbarTools(node, {
        ...actions,
        onCopyPrompt: async () => {
            if (await copyTextToClipboard(metadata?.prompt || "")) message.success("已复制提示词");
            else message.error("复制提示词失败");
        },
    }) : [];
    const finish = (callback: () => void) => () => { onClose(); callback(); };
    const item = (label: string, Icon: typeof Info, action: NodeAction) =>
        <MenuButton label={label} icon={<Icon className="size-4" />} onClick={finish(() => action(node))} />;
    const fontSize = metadata?.fontSize || 14;
    return <>
        <MenuDivider />
        {item("节点信息", Info, actions.onInfo)}
        {pendingVideo && metadata?.status !== "loading" && item("查询视频进度", RefreshCw, actions.onRetry)}
        {!pendingVideo && metadata?.status === "error" && item("重试生成", RefreshCw, actions.onRetry)}
        {type === "config" && item(actions.dialogOpen ? "收起编排" : "打开编排", PanelBottom, actions.onToggleDialog)}
        {type === "video" && item(actions.dialogOpen ? "收起视频卡" : "展开视频卡", PanelBottom, actions.onToggleDialog)}
        {(role.isImageDraft || type === "text") && item("从此草稿创建生成卡", ImageIcon, actions.onCreateDraftGenerator)}
        {role.isImageDraft && item("继续编辑草稿", PanelBottom, actions.onToggleDialog)}
        {type === "text" && <>
            <div className="flex items-center gap-2 px-3 py-1 text-xs">
                <span className="mr-auto">字号</span>
                <button type="button" aria-label="减小字号" disabled={fontSize <= 10} className="px-2" onClick={() => actions.onDecreaseFont(node)}>−</button>
                {fontSize}px
                <button type="button" aria-label="增大字号" disabled={fontSize >= 32} className="px-2" onClick={() => actions.onIncreaseFont(node)}>+</button>
            </div>
            {item("从文本生成图片", ImageIcon, actions.onGenerateImage)}
        </>}
        {(type === "audio" || type === "video" || type === "image") && <>
            {item((hasMedia ? "替换" : "上传") + (type === "video" ? "视频" : role.label), Upload, actions.onUpload)}
            {hasMedia && item("下载" + (type === "video" ? "视频" : role.label), Download, actions.onDownload)}
        </>}
        {(type === "text" || (hasMedia && (type === "video" || type === "image"))) && item("存入素材库", FolderPlus, actions.onSaveAsset)}
        {imageTools.length > 0 && <>
            {item("查看大图", Eye, actions.onViewImage)}
            {metadata?.prompt?.trim() && imageTools.filter(tool => tool.id === "copyPrompt").map(tool =>
                <MenuButton key={tool.id} {...tool} onClick={finish(tool.onClick)} />)}
            <MenuDivider />
            <MenuButton icon={<SlidersHorizontal className="size-4" />} label={editingTools ? "图片编辑工具 ▾" : "图片编辑工具 ▸"} onClick={() => setEditingTools(!editingTools)} />
            {editingTools && imageTools.filter(tool => !["copyPrompt", "view", "replace"].includes(tool.id)).map(tool =>
                <MenuButton key={tool.id} {...tool} onClick={finish(tool.onClick)} />)}
        </>}
        {actions.extraTools.length > 0 && <MenuDivider />}
        {actions.extraTools.map(tool => <MenuButton key={tool.id} {...tool} label={tool.label || tool.title} onClick={finish(tool.onClick)} />)}
    </>;
}

export function WorkbenchContextMenu({
    menu,
    projectId,
    studioRoot,
    canvasId,
    targetNode,
    selection,
    canCaptureVideoFrame,
    canGroup,
    canUngroup,
    onClose,
    onCaptureVideoFrame,
    onDuplicate,
    onGroup,
    onUngroup,
    onDelete,
    onOpenQuickAnnotate,
    onOpenRegionAnnotate,
    onTranslateText,
    onCreateAt, onPasteAt, onImportAt, onSelectAll, hasNodes, onFit,
    onArrangeStageLayout,
    ...nodeActions
}: WorkbenchContextMenuProps) {
    const { message } = App.useApp();
    const { t } = useTranslation();
    const [more, setMore] = useState(false);
    useNodeRegistryVersion();
    const showResolved = useAnnotationsStore((s) => s.showResolved);
    const setShowResolved = useAnnotationsStore((s) => s.setShowResolved);

    const selectedText = selection?.selectedText;
    const buildDefaultAnchor = (): AnnotationAnchor => {
        if (menu.type === "node" && targetNode) {
            return {
                kind: "node",
                canvasId,
                nodeId: targetNode.id,
                nodeTitle: targetNode.title,
                nodeType: targetNode.type,
            };
        }
        if (menu.type === "canvas") {
            return {
                kind: "canvas_point",
                canvasId,
                x: menu.worldX,
                y: menu.worldY,
            };
        }
        return { kind: "canvas_point", canvasId, x: 0, y: 0 };
    };

    const imageSrc =
        menu.type === "node" && targetNode?.type === CanvasNodeType.Image
            ? targetNode.metadata?.content || ""
            : "";
    const videoSrc =
        menu.type === "node" && targetNode?.type === CanvasNodeType.Video
            ? targetNode.metadata?.content || ""
            : "";
    const assetRelPath =
        menu.type === "node" ? targetNode?.metadata?.studioAssetRelPath : undefined;

    const textCandidate =
        selectedText?.trim() ||
        (menu.type === "node" && targetNode?.type === CanvasNodeType.Text
            ? (targetNode.metadata?.content || targetNode.metadata?.prompt || "").trim()
            : menu.type === "node" && targetNode?.metadata?.prompt
              ? targetNode.metadata.prompt.trim()
              : "");

    const openVideoFrameAnnotate = async (mode: "staged" | "direct") => {
        if (!targetNode) return;
        try {
            const videoEl = document.querySelector<HTMLVideoElement>(
                `[data-node-id="${targetNode.id}"] video`,
            );
            let frameUrl = "";
            if (videoEl && videoEl.videoWidth > 0) {
                frameUrl = captureVideoFrameDataUrl(videoEl);
            } else if (videoSrc) {
                const blob = await captureVideoFrame(videoSrc, "current", 0);
                frameUrl = await new Promise<string>((resolve, reject) => {
                    const reader = new FileReader();
                    reader.onload = () => resolve(String(reader.result || ""));
                    reader.onerror = () => reject(new Error("读取视频帧失败"));
                    reader.readAsDataURL(blob);
                });
            }
            if (!frameUrl) {
                message.warning("视频帧尚未就绪，请先播放加载后再截取批注");
                return;
            }
            onClose();
            onOpenRegionAnnotate(
                frameUrl,
                {
                    canvasId,
                    nodeId: targetNode.id,
                    cardId: targetNode.metadata?.studioCardId,
                    assetRelPath: targetNode.metadata?.studioAssetRelPath,
                    title: `${targetNode.title || "视频"} (当前帧)`,
                },
                mode,
            );
        } catch (err) {
            message.error(err instanceof Error ? err.message : "抓取当前视频帧失败");
        }
    };

    if (menu.type === "canvas") {
        const point = { x: menu.worldX, y: menu.worldY };
        const action = (label: string, run: () => void, icon?: ReactNode) =>
            <MenuButton key={label} label={label} icon={icon} onClick={() => { onClose(); run(); }} />;
        const create = (label: string, type: string, mode?: CanvasGenerationMode) => action(label, () => onCreateAt(type, point, mode));
        const heading = (title: string) => <div className="px-3 py-1 text-[11px] opacity-60">{title}</div>;
        return <ContextMenuShell x={menu.x} y={menu.y} onClose={onClose}>
            {heading("在此新建")}
            {create("新建文本", "text")}{create("新建生图卡", "config", "image")}{create("新建镜头卡", "video", "video")}
            {action("导入本地素材…", () => onImportAt(point))}
            <MenuButton label={more ? "更多节点 ▾" : "更多节点 ▸"} icon={null} onClick={() => setMore(!more)} />
            {more && <div className="ml-3 max-h-44 overflow-y-auto border-l">
                {create("图片位", "image")}{create("视频素材位", "video")}{create("音频位", "audio")}{create("分组框", "group")}
                {create("文本生成", "config", "text")}{create("音频生成", "config", "audio")}
                {listNodeDefinitions().filter(d => d.showInCreateMenu !== false && getNodePluginId(d.type) !== "builtin").map(d => create(getNodeSpec(d.type).title, d.type))}
            </div>}
            <MenuDivider />{heading("剪贴板与选择")}{action("粘贴到此处", () => onPasteAt(point))}
            <MenuButton label="全选节点" disabled={!hasNodes} icon={null} onClick={() => { onClose(); onSelectAll(); }} />
            {projectId && <><MenuDivider />{heading("审片批注")}
                {action("此处钉批注", () => onOpenQuickAnnotate(buildDefaultAnchor(), menu.x, menu.y))}
                {action(showResolved ? "隐藏已完成批注" : "显示已完成批注", () => setShowResolved(!showResolved))}
            </>}
            <MenuDivider />{heading("视图与排版")}
            {projectId && action("自动分阶段摆盘", onArrangeStageLayout)}{action("居中适配全图", onFit)}
        </ContextMenuShell>;
    }
    return (
        <ContextMenuShell x={menu.x} y={menu.y} onClose={onClose}>
            {projectId && menu.type !== "connection" ? (
                <>
                    {selection && menu.type === "node" && (
                        <MenuButton icon={<Pin className="size-4" />} label="批注选中文字" onClick={() => {
                            const { rect: _rect, ...span } = selection;
                            onClose();
                            onOpenQuickAnnotate({ ...span, kind: "text_selection", canvasId, nodeId: menu.nodeId,
                                nodeTitle: targetNode?.title, cardId: span.cardId ?? targetNode?.metadata?.studioCardId }, menu.x, menu.y);
                        }} />
                    )}
                    <MenuButton
                        icon={<Pin className="size-4" />}
                        label={menu.type === "node" ? "批注整个节点" : "此处钉批注"}
                        onClick={() => {
                            const anchor = buildDefaultAnchor();
                            onClose();
                            onOpenQuickAnnotate(anchor, menu.x, menu.y);
                        }}
                    />
                </>
            ) : null}

            {projectId && imageSrc ? (
                <MenuButton
                    icon={<Crop className="size-4 text-red-500" />}
                    label="框选局部批注（自动裁图）"
                    onClick={() => {
                        onClose();
                        onOpenRegionAnnotate(
                            imageSrc,
                            {
                                canvasId,
                                nodeId: targetNode?.id,
                                cardId: targetNode?.metadata?.studioCardId,
                                assetRelPath,
                                title: targetNode?.title,
                            },
                            "staged",
                        );
                    }}
                />
            ) : null}

            {projectId && videoSrc ? (
                <MenuButton
                    icon={<Crop className="size-4 text-red-500" />}
                    label="截当前帧框选批注"
                    onClick={() => void openVideoFrameAnnotate("staged")}
                />
            ) : null}

            {projectId && assetRelPath ? (
                <MenuButton
                    icon={<FolderOpen className="size-4" />}
                    label="复制文件绝对路径"
                    onClick={async () => {
                        const abs = joinStudioAbsPath(studioRoot, projectId, assetRelPath);
                        await copyTextToClipboard(abs);
                        message.success("已复制文件绝对路径");
                        onClose();
                    }}
                />
            ) : null}

            {textCandidate ? (
                <>
                    <MenuDivider />
                    <MenuButton
                        icon={<Languages className="size-4" />}
                        label="中↔英原地翻译"
                        onClick={() => {
                            const replaceNodeId =
                                !selectedText?.trim() && targetNode?.type === CanvasNodeType.Text
                                    ? targetNode.id
                                    : undefined;
                            onClose();
                            onTranslateText(textCandidate, menu.x, menu.y, replaceNodeId);
                        }}
                    />

                </>
            ) : null}

            {targetNode && menu.type === "node" && <NodeActions key={targetNode.id} node={targetNode} actions={nodeActions} onClose={onClose} />}

            <MenuDivider />
            {canCaptureVideoFrame ? (
                <>
                    <MenuButton
                        icon={<BetweenHorizontalStart className="size-4" />}
                        label={t("canvas.videoFrames.first")}
                        onClick={() => onCaptureVideoFrame("first")}
                    />
                    <MenuButton
                        icon={<GalleryHorizontalEnd className="size-4" />}
                        label={t("canvas.videoFrames.last")}
                        onClick={() => onCaptureVideoFrame("last")}
                    />
                    <MenuButton
                        icon={<GalleryHorizontal className="size-4" />}
                        label={t("canvas.videoFrames.current")}
                        onClick={() => onCaptureVideoFrame("current")}
                    />
                    <MenuDivider />
                </>
            ) : null}
            {menu.type === "node" && canGroup ? (
                <MenuButton
                    icon={<Group className="size-4" />}
                    label={t("canvas.nodeToolbar.group")}
                    onClick={onGroup}
                />
            ) : null}
            {menu.type === "node" && canUngroup ? (
                <MenuButton
                    icon={<Ungroup className="size-4" />}
                    label={t("canvas.nodeToolbar.ungroup")}
                    onClick={onUngroup}
                />
            ) : null}
            {menu.type === "node" ? (
                <MenuButton
                    icon={<Plus className="size-4" />}
                    label={t("canvas.controls.duplicate")}
                    onClick={onDuplicate}
                />
            ) : null}
            <MenuButton
                icon={<Trash2 className="size-4" />}
                label={t("canvas.controls.delete")}
                onClick={onDelete}
                danger
            />
        </ContextMenuShell>
    );
}

type GlobalMenuState = {
    x: number;
    y: number;
    anchor: AnnotationAnchor | null;
    imageSrc?: string;
    regionBase?: ImageRegionBaseAnchor;
    assetRelPath?: string;
    selectedText?: string;
};

function readSelectedTextFromEvent(target: HTMLElement | null): string {
    if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) {
        const start = target.selectionStart ?? 0;
        const end = target.selectionEnd ?? 0;
        if (end > start) {
            return target.value.slice(start, end).trim();
        }
        return "";
    }
    return window.getSelection()?.toString().trim() || "";
}

export function GlobalWorkbenchContextMenu() {
    const { message } = App.useApp();
    const bridgeOnline = useStudioStore((s) => s.bridgeOnline);
    const activeProjectId = useStudioStore((s) => s.activeProjectId);
    const studioRoot = useStudioStore((s) => s.studioRoot);

    const [menu, setMenu] = useState<GlobalMenuState | null>(null);
    const [quickAnnotate, setQuickAnnotate] = useState<{
        open: boolean;
        x: number;
        y: number;
        anchor: AnnotationAnchor | null;
    }>({ open: false, x: 0, y: 0, anchor: null });
    const [regionAnnotate, setRegionAnnotate] = useState<{
        open: boolean;
        imageSrc: string;
        baseAnchor: ImageRegionBaseAnchor | null;
        mode: "staged" | "direct";
    }>({ open: false, imageSrc: "", baseAnchor: null, mode: "staged" });
    const [translateState, setTranslateState] = useState<{
        open: boolean;
        x: number;
        y: number;
        text: string;
    }>({ open: false, x: 0, y: 0, text: "" });

    useEffect(() => {
        const handleContextMenu = (event: MouseEvent) => {
            if (event.shiftKey || event.defaultPrevented) return;
            const target = event.target as HTMLElement | null;
            const selection = captureTextSelectionFromEvent(target);
            if (target instanceof HTMLInputElement && target.type === "password") return;
            const selectedText = selection?.selectedText || readSelectedTextFromEvent(target);

            const isEditable = Boolean(
                target?.closest("input, textarea, [contenteditable='true']"),
            );
            if (isEditable && !selectedText) return;

            const annotatable = target?.closest<HTMLElement>("[data-annotatable]") || null;
            if (!annotatable && !selectedText) return;

            let anchor: AnnotationAnchor | null = null;
            let imageSrc: string | undefined;
            let regionBase: ImageRegionBaseAnchor | undefined;
            let assetRelPath: string | undefined;

            if (annotatable && bridgeOnline && activeProjectId) {
                const kind = annotatable.dataset.annotatable;
                assetRelPath = annotatable.dataset.assetRelpath || undefined;
                const rawImageSrc = annotatable.dataset.imageSrc || undefined;
                const slotKey = annotatable.dataset.slotKey || undefined;
                const cardId = annotatable.dataset.cardId || undefined;
                const title = annotatable.dataset.annotatableTitle || undefined;
                const assetKind = annotatable.dataset.assetKind || undefined;

                if (kind === "card_slot" && slotKey) {
                    anchor = {
                        kind: "card_slot",
                        slotKey,
                        ...(cardId ? { cardId } : {}),
                        ...(assetRelPath ? { assetRelPath } : {}),
                    };
                    if (rawImageSrc) {
                        imageSrc = rawImageSrc;
                        regionBase = {
                            cardId,
                            slotKey,
                            assetRelPath,
                            title: title || slotKey,
                        };
                    }
                } else if (kind === "asset_file" && assetRelPath) {
                    anchor = {
                        kind: "asset_file",
                        relPath: assetRelPath,
                    };
                    if (rawImageSrc && (!assetKind || assetKind === "image")) {
                        imageSrc = rawImageSrc;
                        regionBase = {
                            assetRelPath,
                            title: title || assetRelPath.split("/").pop(),
                        };
                    }
                }
            }

            if (selectedText && bridgeOnline && activeProjectId) {
                const { rect: _rect, ...span } = selection || {};
                anchor = {
                    kind: "text_selection",
                    ...span, selectedText,
                };
            }

            if (!anchor && !selectedText) return;

            event.preventDefault();
            setMenu({
                x: event.clientX,
                y: event.clientY,
                anchor,
                imageSrc,
                regionBase,
                assetRelPath,
                selectedText,
            });
        };

        window.addEventListener("contextmenu", handleContextMenu);
        return () => window.removeEventListener("contextmenu", handleContextMenu);
    }, [activeProjectId, bridgeOnline]);

    return (
        <>
            {menu ? (
                <ContextMenuShell x={menu.x} y={menu.y} onClose={() => setMenu(null)}>
                    {bridgeOnline && activeProjectId && menu.anchor ? (
                        <>
                            <MenuButton
                                icon={<Pin className="size-4" />}
                                label={menu.anchor.kind === "text_selection" ? "批注选中文字" : "钉批注"}
                                onClick={() => {
                                    const current = menu;
                                    setMenu(null);
                                    setQuickAnnotate({
                                        open: true,
                                        x: current.x,
                                        y: current.y,
                                        anchor: current.anchor,
                                    });
                                }}
                            />
                        </>
                    ) : null}

                    {bridgeOnline && activeProjectId && menu.imageSrc && menu.regionBase ? (
                        <MenuButton
                            icon={<Crop className="size-4 text-red-500" />}
                            label="框选局部批注（自动裁图）"
                            onClick={() => {
                                const current = menu;
                                setMenu(null);
                                setRegionAnnotate({
                                    open: true,
                                    imageSrc: current.imageSrc!,
                                    baseAnchor: current.regionBase!,
                                    mode: "staged",
                                });
                            }}
                        />
                    ) : null}

                    {bridgeOnline && activeProjectId && menu.assetRelPath ? (
                        <MenuButton
                            icon={<FolderOpen className="size-4" />}
                            label="复制文件绝对路径"
                            onClick={async () => {
                                const abs = joinStudioAbsPath(studioRoot, activeProjectId, menu.assetRelPath!);
                                await copyTextToClipboard(abs);
                                message.success("已复制文件绝对路径");
                                setMenu(null);
                            }}
                        />
                    ) : null}

                    {menu.selectedText ? (
                        <>
                            {menu.anchor ? <MenuDivider /> : null}
                            <MenuButton
                                icon={<Languages className="size-4" />}
                                label="中↔英原地翻译"
                                onClick={() => {
                                    const current = menu;
                                    setMenu(null);
                                    setTranslateState({
                                        open: true,
                                        x: current.x,
                                        y: current.y,
                                        text: current.selectedText!,
                                    });
                                }}
                            />

                        </>
                    ) : null}
                </ContextMenuShell>
            ) : null}

            {activeProjectId ? (
                <>
                    <QuickAnnotationPopover
                        open={quickAnnotate.open}
                        x={quickAnnotate.x}
                        y={quickAnnotate.y}
                        projectId={activeProjectId}
                        anchor={quickAnnotate.anchor}
                        onClose={() => setQuickAnnotate((s) => ({ ...s, open: false }))}
                    />
                    <ImageRegionAnnotator
                        open={regionAnnotate.open}
                        projectId={activeProjectId}
                        imageSrc={regionAnnotate.imageSrc}
                        baseAnchor={regionAnnotate.baseAnchor}
                        initialMode={regionAnnotate.mode}
                        onClose={() => setRegionAnnotate((s) => ({ ...s, open: false }))}
                    />
                </>
            ) : null}

            <TranslateBubble
                open={translateState.open}
                x={translateState.x}
                y={translateState.y}
                sourceText={translateState.text}
                onClose={() => setTranslateState((s) => ({ ...s, open: false }))}
            />
        </>
    );
}
