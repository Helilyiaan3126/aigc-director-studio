import { isAnnotationOpen } from "@/studio-ext/utils/annotation-commands";
import { useAnnotationsStore } from "@/studio-ext/stores/use-annotations-store";
import { resolveTextAnnotationRanges, splitTextWithHighlights } from "@/studio-ext/utils/text-selection-highlights";
import { studioApi } from "@/studio-ext/api";
import { pollJobProgress } from "@/studio-ext/job-progress";
import { useVideoCardsStore } from "@/studio-ext/stores/use-video-cards-store";
import { GenerationProgressSurface } from "@/studio-ext/components/generation-progress-surface";
import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { Clapperboard, ChevronRight, Copy, Download, Group, Image as ImageIcon, Music2, Puzzle, RefreshCw, Star, Trash2, Video } from "lucide-react";

import { getNodeAccentColor, resolveCanvasNodeRole } from "@/lib/canvas/node-role";
import { canvasThemes } from "@/lib/canvas-theme";
import { formatBytes } from "@/lib/image-utils";
import { pickImageSource } from "@/lib/image-thumbnail";
import { previewUrlFor, subscribeImagePreviews, getImagePreviewRevision } from "@/services/image-storage";
import { getNodeDefinition } from "@/lib/canvas/node-registry";
import { buildNodeContext } from "@/lib/canvas/plugin-node-context";
import { useThemeStore } from "@/stores/use-theme-store";
import { CanvasResourceMentionTextarea } from "./canvas-resource-mention-textarea";
import { CanvasNodeType, type CanvasNodeData, type CanvasNodeImage, type CanvasNodeText, type Position } from "@/types/canvas";
import type { CanvasNodeContext, CanvasPluginHost } from "@/types/canvas-plugin";
import type { CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import { useTranslation } from "react-i18next";

const resizeCorners = ["top-left", "top-right", "bottom-left", "bottom-right"] as const;
type ResizeCorner = (typeof resizeCorners)[number];


type CanvasNodeProps = {
    dragOffset?: { dx: number; dy: number };
    data: CanvasNodeData;
    scale: number;
    isSelected: boolean;
    isRelated: boolean;
    isFocusRelated: boolean;
    isConnectionTarget: boolean;
    isConnecting: boolean;
    referenceSelectionState?: "target" | "disabled" | "available";
    referenceCount?: number;
    hasShotOutput?: boolean;
    showPanel: boolean;
    showImageInfo: boolean;
    mentionReferences?: CanvasResourceReference[];
    pluginHost?: CanvasPluginHost;
    registryVersion?: number;
    renderPanel?: (node: CanvasNodeData) => ReactNode;
    renderNodeContent?: (node: CanvasNodeData) => ReactNode;
    groupChildCount?: number;
    isGroupDropTarget?: boolean;
    batchExpanded?: boolean;
    onMouseDown: (event: React.MouseEvent, nodeId: string) => void;
    onSelectCapture?: (event: React.MouseEvent, nodeId: string) => void;
    onHoverStart: (nodeId: string) => void;
    onHoverEnd: (nodeId: string) => void;
    onConnectStart: (event: React.MouseEvent, nodeId: string, handleType: "source" | "target") => void;
    onResizeStart: (nodeId: string) => void;
    onResize: (nodeId: string, width: number, height: number, position?: Position) => void;
    onResizeEnd: (nodeId: string) => void;
    onContentChange: (nodeId: string, content: string) => void;
    onTitleChange: (nodeId: string, title: string) => void;
    onToggleBatch?: (nodeId: string) => void;
    onSetBatchPrimary?: (nodeId: string, itemId: string) => void;
    onDuplicateBatchImage?: (node: CanvasNodeData, imageId: string) => void;
    onDownloadBatchImage?: (node: CanvasNodeData, imageId: string) => void;
    onRetryBatchImage?: (node: CanvasNodeData, imageId: string) => void;
    onDeleteBatchImage?: (nodeId: string, imageId: string) => void;
    onOpenPanel?: (nodeId: string) => void;
    onClearError?: (node: CanvasNodeData) => void;
    onRetry?: (node: CanvasNodeData) => void;
    onViewImage?: (node: CanvasNodeData, imageId?: string) => void;
    onSelectReference?: (nodeId: string) => void;
    onContextMenu: (event: React.MouseEvent, nodeId: string) => void;
};

type NodeContentRendererProps = {
    node: CanvasNodeData;
    theme: (typeof canvasThemes)[keyof typeof canvasThemes];
    isSelected: boolean;
    isEditingContent: boolean;
    textareaRef: React.RefObject<HTMLTextAreaElement | null>;
    isBatchRoot: boolean;
    batchCount: number;
    batchExpanded: boolean;
    scale: number;
    renderNodeContent?: (node: CanvasNodeData) => ReactNode;
    pluginContext?: CanvasNodeContext | null;
    onContentChange: (nodeId: string, content: string) => void;
    onStopEditing: () => void;
    mentionReferences: CanvasResourceReference[];
    onOpenPanel?: (nodeId: string) => void;
    onClearError?: (node: CanvasNodeData) => void;
    onRetry?: (node: CanvasNodeData) => void;
    onToggleBatch?: () => void;
    onSetBatchPrimary?: (itemId: string) => void;
    onDuplicateBatchImage?: (imageId: string) => void;
    onDownloadBatchImage?: (imageId: string) => void;
    onRetryBatchImage?: (imageId: string) => void;
    onDeleteBatchImage?: (imageId: string) => void;
    onViewBatchImage?: (imageId: string) => void;
    referenceCount: number;
    hasShotOutput?: boolean;
    groupChildCount: number;
};

export const CanvasNode = React.memo(function CanvasNode({
    data, dragOffset,
    scale,
    isSelected,
    isRelated,
    isFocusRelated,
    isConnectionTarget,
    isConnecting,
    referenceSelectionState,
    referenceCount = 0,
    hasShotOutput,
    showPanel,
    showImageInfo,
    mentionReferences = [],
    pluginHost,
    renderPanel,
    renderNodeContent,
    groupChildCount = 0,
    isGroupDropTarget = false,
    batchExpanded = false,
    onMouseDown,
    onSelectCapture,
    onHoverStart,
    onHoverEnd,
    onConnectStart,
    onResizeStart,
    onResize,
    onResizeEnd,
    onContentChange,
    onTitleChange,
    onToggleBatch,
    onSetBatchPrimary,
    onDuplicateBatchImage,
    onDownloadBatchImage,
    onRetryBatchImage,
    onDeleteBatchImage,
    onClearError,
    onRetry,
    onViewImage,
    onOpenPanel,
    onSelectReference,
    onContextMenu,
}: CanvasNodeProps) {
    const colorTheme = useThemeStore((state) => state.theme);
    const isDark = colorTheme === "dark";
    const theme = canvasThemes[colorTheme];
    const { t } = useTranslation();
    const [hovered, setHovered] = useState(false);
    const definition = getNodeDefinition(data.type);
    const pluginContext = useMemo<CanvasNodeContext | null>(() => (pluginHost ? buildNodeContext(pluginHost, data, theme, scale, isSelected) : null), [pluginHost, data, theme, scale, isSelected]);
    const [isEditingContent, setIsEditingContent] = useState(false);
    const [isEditingTitle, setIsEditingTitle] = useState(false);
    const [titleDraft, setTitleDraft] = useState(data.title || "");
    const hasImageContent = data.type === CanvasNodeType.Image && Boolean(data.metadata?.content?.trim());
    const hasVideoContent = data.type === CanvasNodeType.Video && Boolean(data.metadata?.content);
    const isGroup = data.type === CanvasNodeType.Group;
    const batchCount = data.type === CanvasNodeType.Image ? data.metadata?.images?.length || 0 : data.type === CanvasNodeType.Text ? data.metadata?.texts?.length || 0 : 0;
    const isBatchRoot = batchCount > 1;
    // Nodes with the interaction/move toggle ignore content pointer events in move mode and allow interaction in interactive mode.
    // forceInteractive states such as editing stay interactive, as do empty nodes so their upload and generation actions remain usable.
    const supportsInteractionToggle = Boolean(definition?.interactionToggle);
    const forceInteractive = supportsInteractionToggle ? Boolean(definition?.forceInteractive?.(data)) : false;
    const contentInteractive = !supportsInteractionToggle || forceInteractive || !data.metadata?.content ? true : Boolean(data.metadata?.interactive);
    // Transparent nodes such as SVGs blend into the canvas while retaining outlines for selected or related states.
    const transparentBg = Boolean(definition?.transparentBackground);
    const isActive = isConnectionTarget || isSelected || isFocusRelated;
    const roleInfo = resolveCanvasNodeRole(data);
    const accentColor = getNodeAccentColor(data, theme);
    const isMediaSurface = hasImageContent || (hasVideoContent && roleInfo.role !== "shot");
    const isLensCard = !isGroup && !isMediaSurface && !transparentBg;
    const idleBorder = transparentBg
        ? "transparent"
        : isGroup
          ? `color-mix(in srgb, ${accentColor} 56%, ${theme.node.stroke} 44%)`
          : `color-mix(in srgb, ${theme.node.stroke} 62%, ${accentColor} 38%)`;
    const lensBackground = isLensCard
        ? `color-mix(in srgb, ${theme.node.panel} ${isDark ? 80 : 78}%, transparent)`
        : "transparent";
    const idleBoxShadow = transparentBg
        ? undefined
        : isGroup
          ? undefined
          : isMediaSurface
            ? isDark
                ? `-2px 0 14px -5px color-mix(in srgb, ${accentColor} 45%, transparent), 0 10px 28px rgba(0,0,0,.32)`
                : `-2px 0 12px -5px color-mix(in srgb, ${accentColor} 36%, transparent), 0 8px 24px rgba(28,25,23,.09)`
            : isDark
              ? `inset 0 1px 0 rgba(255,255,255,.09), -2px 0 16px -6px color-mix(in srgb, ${accentColor} 42%, transparent), 0 12px 30px rgba(0,0,0,.30)`
              : `inset 0 1px 0 rgba(255,255,255,.72), -2px 0 14px -6px color-mix(in srgb, ${accentColor} 34%, transparent), 0 8px 26px rgba(28,25,23,.07)`;
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const titleInputRef = useRef<HTMLInputElement>(null);
    const resizeRef = useRef({
        pointerId: null as number | null,
        corner: "bottom-right" as ResizeCorner,
        startX: 0,
        startY: 0,
        startLeft: 0,
        startTop: 0,
        startWidth: 0,
        startHeight: 0,
        keepRatio: false,
        ratio: 1,
    });

    useEffect(() => {
        setTitleDraft(data.title || "");
    }, [data.title]);

    useEffect(() => {
        if (!isEditingTitle) return;
        titleInputRef.current?.focus();
        titleInputRef.current?.select();
    }, [isEditingTitle]);

    const finishTitleEditing = useCallback(() => {
        const title = titleDraft.trim() || data.title || t("canvas.node.untitled");
        setTitleDraft(title);
        setIsEditingTitle(false);
        if (title !== data.title) onTitleChange(data.id, title);
    }, [data.id, data.title, onTitleChange, t, titleDraft]);

    useEffect(() => {
        if (!isEditingTitle) return;
        const handleOutsidePointerDown = (event: PointerEvent) => {
            const target = event.target;
            if (target instanceof Node && titleInputRef.current?.contains(target)) return;
            finishTitleEditing();
        };
        window.addEventListener("pointerdown", handleOutsidePointerDown, true);
        return () => window.removeEventListener("pointerdown", handleOutsidePointerDown, true);
    }, [finishTitleEditing, isEditingTitle]);

    useEffect(() => {
        const textarea = textareaRef.current;
        if (!textarea) return;

        const handleWheel = (event: WheelEvent) => event.stopPropagation();
        textarea.addEventListener("wheel", handleWheel, { passive: false });
        return () => textarea.removeEventListener("wheel", handleWheel);
    }, [data.type, isEditingContent]);

    useEffect(() => {
        if (!isEditingContent) return;
        const textarea = textareaRef.current;
        textarea?.focus();
        textarea?.setSelectionRange(textarea.value.length, textarea.value.length);
    }, [isEditingContent]);

    useEffect(() => {
        if (!isEditingContent) return;

        const handleOutsidePointerDown = (event: PointerEvent) => {
            const target = event.target;
            if (!(target instanceof Node) || (target instanceof Element && target.closest("[data-annotation-floating]"))) return;
            if (isEditingContent && textareaRef.current?.contains(target)) return;

            setIsEditingContent(false);
        };

        window.addEventListener("pointerdown", handleOutsidePointerDown, true);
        return () => window.removeEventListener("pointerdown", handleOutsidePointerDown, true);
    }, [isEditingContent]);

    const resizeFrame = useRef<number | null>(null);
    const lastPoint = useRef({ clientX: 0, clientY: 0 });
    const commitResize = useCallback(() => {
        const event = lastPoint.current;

        const dx = (event.clientX - resizeRef.current.startX) / scale;
        const dy = (event.clientY - resizeRef.current.startY) / scale;
        const minWidth = 220;
        const minHeight = 160;
        const startRight = resizeRef.current.startLeft + resizeRef.current.startWidth;
        const startBottom = resizeRef.current.startTop + resizeRef.current.startHeight;
        const fromLeft = resizeRef.current.corner.includes("left");
        const fromTop = resizeRef.current.corner.includes("top");
        const rawWidth = Math.max(minWidth, resizeRef.current.startWidth + (fromLeft ? -dx : dx));
        const rawHeight = Math.max(minHeight, resizeRef.current.startHeight + (fromTop ? -dy : dy));
        let width = rawWidth;
        let height = rawHeight;
        if (resizeRef.current.keepRatio) {
            const ratio = resizeRef.current.ratio;
            if (Math.abs(dx) >= Math.abs(dy)) {
                height = width / ratio;
            } else {
                width = height * ratio;
            }
            if (height < minHeight) {
                height = minHeight;
                width = height * ratio;
            }
            if (width < minWidth) {
                width = minWidth;
                height = width / ratio;
            }
        }

        onResize(data.id, width, height, {
            x: fromLeft ? startRight - width : resizeRef.current.startLeft,
            y: fromTop ? startBottom - height : resizeRef.current.startTop,
        });
    }, [data.id, onResize, scale]);

    const handleResizeMove = (event: React.PointerEvent) => {
        if (event.pointerId !== resizeRef.current.pointerId) return;
        lastPoint.current = { clientX: event.clientX, clientY: event.clientY };
        if (resizeFrame.current !== null) return;
        resizeFrame.current = requestAnimationFrame(() => {
            resizeFrame.current = null;
            commitResize();
        });
    };

    const handleResizeEnd = (event: React.PointerEvent) => {
        if (event.pointerId !== resizeRef.current.pointerId) return;
        if (event.type === "pointerup") lastPoint.current = { clientX: event.clientX, clientY: event.clientY };
        if (resizeFrame.current !== null) cancelAnimationFrame(resizeFrame.current);
        resizeFrame.current = null;
        commitResize();
        resizeRef.current.pointerId = null;
        onResizeEnd(data.id);
    };

    const handleResizeDown = (event: React.PointerEvent, corner: ResizeCorner) => {
        if (event.button !== 0 || resizeRef.current.pointerId !== null) return;
        event.stopPropagation();
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        lastPoint.current = { clientX: event.clientX, clientY: event.clientY };
        onResizeStart(data.id);
        resizeRef.current = {
            pointerId: event.pointerId,
            corner,
            startX: event.clientX,
            startY: event.clientY,
            startLeft: data.position.x,
            startTop: data.position.y,
            startWidth: data.width,
            startHeight: data.height,
            keepRatio: (data.type === CanvasNodeType.Image && !data.metadata?.freeResize) || data.type === CanvasNodeType.Video || Boolean(definition?.keepAspectRatio?.(data)),
            ratio: (data.metadata?.naturalWidth || data.width) / (data.metadata?.naturalHeight || data.height || 1),
        };
    };

    useEffect(() => () => {
        if (resizeFrame.current !== null) cancelAnimationFrame(resizeFrame.current);
        if (resizeRef.current.pointerId !== null) onResizeEnd(data.id);
    }, [data.id, onResizeEnd]);

    return (
        <div
            data-node-id={data.id}
            role={referenceSelectionState === "available" ? "button" : undefined}
            tabIndex={referenceSelectionState === "available" ? 0 : undefined}
            aria-label={referenceSelectionState === "available" ? data.title || roleInfo.label : undefined}
            onKeyDown={event => {
                if (referenceSelectionState !== "available" || event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
                event.preventDefault();
                event.stopPropagation();
                if (!event.repeat) onSelectReference?.(data.id);
            }}
            className={`node-element group/node absolute flex select-none flex-col transition-shadow duration-200 ${isGroup ? "z-[5]" : isSelected ? "z-50" : "z-10"} ${referenceSelectionState === "available" ? "cursor-pointer" : referenceSelectionState ? "cursor-not-allowed" : ""}`}
            style={{
                transform: `translate(${data.position.x + (dragOffset?.dx ?? 0)}px, ${data.position.y + (dragOffset?.dy ?? 0)}px)`,
                width: data.width,
                height: data.height,
                transition: "box-shadow 200ms ease",
                contain: "layout style",
            }}
            onMouseEnter={() => {
                setHovered(true);
                onHoverStart(data.id);
            }}
            onMouseLeave={() => {
                setHovered(false);
                onHoverEnd(data.id);
            }}
            onMouseDownCapture={(event) => {
                if (!referenceSelectionState) onSelectCapture?.(event, data.id);
            }}
            onContextMenu={(event) => {
                if (referenceSelectionState) event.preventDefault();
                else onContextMenu(event, data.id);
            }}
        >
            {!referenceSelectionState && (isSelected || hovered || isEditingTitle || scale >= 0.5) && (
                <div className="absolute left-0 top-[-28px] z-[65] flex items-center gap-2 max-w-full" onMouseDown={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}>
                    <NodeRoleTag label={roleInfo.label} role={roleInfo.role} accentColor={accentColor} theme={theme} isDark={isDark} />
                    {isEditingTitle ? (
                        <input
                            ref={titleInputRef}
                            value={titleDraft}
                            maxLength={64}
                            className="h-6 max-w-full border-0 border-b border-dashed bg-transparent px-0 text-left text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-400"
                            style={{ borderColor: theme.node.muted, color: theme.node.text }}
                            onChange={(event) => setTitleDraft(event.target.value)}
                            onBlur={finishTitleEditing}
                            onKeyDown={(event) => {
                                if (event.key === "Enter") finishTitleEditing();
                                if (event.key === "Escape") {
                                    setTitleDraft(data.title || "");
                                    setIsEditingTitle(false);
                                }
                            }}
                        />
                    ) : (
                        <button
                            type="button"
                            className="block max-w-full truncate border-b border-dashed border-transparent px-0 py-0.5 text-left text-xs font-medium opacity-75 transition hover:border-current hover:opacity-100"
                            style={{ color: theme.node.text }}
                            title={t("canvas.node.renameHint")}
                            onClick={event => {
                                if (event.detail === 0) {
                                    event.stopPropagation();
                                    setIsEditingTitle(true);
                                }
                            }}
                            onDoubleClick={(event) => {
                                event.stopPropagation();
                                setIsEditingTitle(true);
                            }}
                        >
                            {data.title || t("canvas.node.untitled")}
                        </button>
                    )}
                </div>
            )}

            <div
                className={`relative h-full w-full overflow-visible rounded-[16px] border ${isLensCard ? "backdrop-blur-md" : ""}`}
                style={{
                    background: lensBackground,
                    borderColor: isGroupDropTarget || isActive ? theme.node.focusStroke : isRelated ? theme.node.muted : idleBorder,
                    borderStyle: isGroup ? "dashed" : "solid",
                    boxShadow: isGroupDropTarget
                        ? `0 0 0 2px ${theme.node.focusStroke}66, inset 0 0 0 999px ${theme.node.focusStroke}10`
                        : isActive
                          ? `0 0 0 1.5px ${theme.node.focusStroke}66${idleBoxShadow ? `, ${idleBoxShadow}` : ""}`
                          : isRelated
                            ? `0 0 0 1px ${theme.node.muted}55, 0 18px 48px rgba(0,0,0,.14)`
                            : idleBoxShadow,
                }}
                onMouseDown={(event) => {
                    if (!referenceSelectionState) onMouseDown(event, data.id);
                    else if (event.button === 0 && referenceSelectionState === "available") {
                        event.stopPropagation();
                        onSelectReference?.(data.id);
                    }
                }}
                onDoubleClick={(event) => {
                    if (referenceSelectionState) {
                        event.stopPropagation();
                        return;
                    }
                    if (data.type === "config" || data.type === "video" || roleInfo.isImageDraft) {
                        event.stopPropagation();
                        onOpenPanel?.(data.id);
                        return;
                    }
                    if (roleInfo.role === "plugin") {
                        const handled = pluginContext && definition?.onDoubleClick?.(pluginContext);
                        if (handled) event.stopPropagation();
                        else if (!definition?.hidePanel && (definition?.Panel || definition?.useBuiltinPanel)) {
                            event.stopPropagation();
                            onOpenPanel?.(data.id);
                        }
                        return;
                    }
                    if (data.type === CanvasNodeType.Image && hasImageContent) {
                        event.stopPropagation();
                        onViewImage?.(data);
                        return;
                    }
                    if (data.type !== CanvasNodeType.Text) return;
                    event.stopPropagation();
                    setIsEditingContent(true);
                }}
            >
                {!transparentBg && (
                    <NodeOpticalEdge accentColor={accentColor} isDark={isDark} isMediaSurface={isMediaSurface} isGroup={isGroup} />
                )}
                <div
                    className={`relative flex h-full w-full items-center justify-center rounded-[inherit] ${isBatchRoot ? "overflow-visible" : "overflow-hidden"}`}
                    style={
                        {
                            background: "transparent",
                            pointerEvents: contentInteractive || (data.type === CanvasNodeType.Text && isSelected) ? undefined : "none",
                        } as React.CSSProperties
                    }
                >
                    <NodeContent
                        referenceCount={referenceCount}
                        hasShotOutput={hasShotOutput}
                        node={data}
                        theme={theme}
                        isSelected={isSelected}
                        isEditingContent={isEditingContent}
                        textareaRef={textareaRef}
                        isBatchRoot={isBatchRoot}
                        batchCount={batchCount}
                        batchExpanded={batchExpanded}
                        scale={scale}
                        renderNodeContent={renderNodeContent}
                        pluginContext={pluginContext}
                        mentionReferences={mentionReferences}
                        onContentChange={onContentChange}
                        onStopEditing={() => setIsEditingContent(false)}
                        onOpenPanel={onOpenPanel}
                        onClearError={onClearError}
                        onRetry={onRetry}
                        onToggleBatch={() => onToggleBatch?.(data.id)}
                        onSetBatchPrimary={(itemId) => onSetBatchPrimary?.(data.id, itemId)}
                        onDuplicateBatchImage={(imageId) => onDuplicateBatchImage?.(data, imageId)}
                        onDownloadBatchImage={(imageId) => onDownloadBatchImage?.(data, imageId)}
                        onRetryBatchImage={(imageId) => onRetryBatchImage?.(data, imageId)}
                        onDeleteBatchImage={(imageId) => onDeleteBatchImage?.(data.id, imageId)}
                        onViewBatchImage={(imageId) => onViewImage?.(data, imageId)}
                        groupChildCount={groupChildCount}
                    />
                </div>

                {showImageInfo && hasImageContent ? <ImageInfoBar node={data} /> : null}


                {referenceSelectionState && (referenceSelectionState !== "available" || hovered) ? (
                    <div className="pointer-events-none absolute inset-0 z-[60] grid place-items-center rounded-[inherit]" style={{ background: `color-mix(in srgb, ${theme.canvas.background} ${referenceSelectionState === "target" ? 78 : referenceSelectionState === "disabled" ? 60 : 34}%, transparent)`, boxShadow: referenceSelectionState === "available" ? `inset 0 0 0 2px ${theme.node.focusStroke}` : undefined }}>
                        {referenceSelectionState !== "disabled" ? <span className="rounded-lg px-3 py-2 text-sm font-medium shadow-sm" style={{ background: theme.toolbar.panel, color: theme.node.text }}>{t(referenceSelectionState === "target" ? "canvas.references.selecting" : "canvas.references.choose")}</span> : null}
                    </div>
                ) : null}

                {!referenceSelectionState && resizeCorners.map(corner => (
                    <ResizeHandle key={corner} corner={corner} onPointerDown={handleResizeDown} onPointerMove={handleResizeMove} onPointerEnd={handleResizeEnd} />
                ))}
            </div>

            {!referenceSelectionState && !isGroup ? <ConnectionHandleDot side="left" visible={hovered || isSelected || isConnecting} onMouseDown={(event) => onConnectStart(event, data.id, "target")} /> : null}
            {!referenceSelectionState && (definition?.hasSourceHandle ?? true) && data.type !== CanvasNodeType.Config ? <ConnectionHandleDot side="right" visible={hovered || isSelected || isConnecting} onMouseDown={(event) => onConnectStart(event, data.id, "source")} /> : null}

            {/* Counter-scale the panel so its on-screen size stays constant while the canvas zooms. */}
            {showPanel && definition?.Panel && renderPanel ? (
                <div className="absolute left-1/2 top-full z-[70] w-max pt-4" style={{ transform: `translateX(-50%) scale(${1 / scale})`, transformOrigin: "top center" }} data-node-panel={data.id}>
                    {renderPanel(data)}
                </div>
            ) : null}
        </div>
    );
});

function NodeContent(props: NodeContentRendererProps) {
    if (props.node.type === CanvasNodeType.Config && props.renderNodeContent) return props.renderNodeContent(props.node);
    if (props.isBatchRoot && props.node.type === CanvasNodeType.Image) return <ImageNodeContent {...props} />;
    if (props.node.type === CanvasNodeType.Text && props.node.metadata?.texts?.length && (props.node.metadata.status !== "error" || props.node.metadata.texts.some((text) => text.content))) return <TextContent {...props} />;
    if (props.node.type === "video" && resolveCanvasNodeRole(props.node).role === "shot") return <LinkedVideoContent {...props} cardId={props.node.metadata?.studioCardId} />;
    if (props.node.metadata?.status === "loading") return <LoadingContent node={props.node} />;
    if (props.node.metadata?.status === "error") return <ErrorContent node={props.node} onRetry={props.onRetry} onClearError={props.onClearError} />;


    const Renderer = nodeContentRenderers[props.node.type as CanvasNodeType];
    if (Renderer) return <Renderer {...props} />;

    // Render plugin nodes with their registered renderer, or show the missing-plugin placeholder.
    const definition = getNodeDefinition(props.node.type);
    if (definition?.Content && props.pluginContext) {
        const PluginContent = definition.Content;
        return <PluginContent ctx={props.pluginContext} />;
    }
    return <MissingPluginContent theme={props.theme} type={props.node.type} />;
}

const nodeContentRenderers = {
    [CanvasNodeType.Text]: TextContent,
    [CanvasNodeType.Image]: ImageNodeContent,
    [CanvasNodeType.Config]: EmptyImageContent,
    [CanvasNodeType.Video]: VideoNodeContent,
    [CanvasNodeType.Audio]: AudioNodeContent,
    [CanvasNodeType.Group]: GroupNodeContent,
} satisfies Record<CanvasNodeType, (props: NodeContentRendererProps) => ReactNode>;

function GroupNodeContent({ node, theme, groupChildCount }: NodeContentRendererProps) {
    const { t } = useTranslation();
    return (
        <div className="pointer-events-none flex h-full w-full p-3">
            <div className="flex h-7 max-w-full items-center gap-2 px-1 text-xs font-medium" style={{ color: theme.node.text }}>
                <Group className="size-3.5 shrink-0" style={{ color: theme.node.muted }} />
                <span className="truncate">{node.title || t("canvas.node.group")}</span>
                <span className="shrink-0 text-[11px] font-normal" style={{ color: theme.node.muted }}>
                    {t("canvas.node.nodeCount", { count: groupChildCount })}
                </span>
            </div>
        </div>
    );
}

function LoadingContent({ node }: Pick<NodeContentRendererProps, "node">) {
    return <GenerationProgressSurface status="running" progress={node.metadata?.progress} />;
}

function ErrorContent({ node, onRetry, onClearError }: Pick<NodeContentRendererProps, "node" | "onRetry" | "onClearError">) {
    return <GenerationProgressSurface status="failed" onDismiss={onClearError ? () => onClearError(node) : undefined} dismissLabel="清除报错" error={node.metadata?.errorDetails} onRetry={onRetry && (() => onRetry(node))} />;
}

function MissingPluginContent({ theme, type }: Pick<NodeContentRendererProps, "theme"> & { type: string }) {
    const { t } = useTranslation();
    return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-4 text-center" style={{ color: theme.node.placeholder }}>
            <Puzzle className="size-7 opacity-40" />
            <span className="text-sm">{t("canvas.node.missingPlugin")}</span>
            <span className="text-[11px] opacity-70">{t("canvas.node.missingPluginDescription", { type })}</span>
        </div>
    );
}

function handleTextPreviewWheel(event: React.WheelEvent<HTMLDivElement>) {
    const { scrollHeight, clientHeight, scrollTop } = event.currentTarget;
    const limit = scrollHeight - clientHeight;
    if (limit > 1 && ((event.deltaY < 0 && scrollTop > 0) || (event.deltaY > 0 && scrollTop < limit - 1))) {
        event.stopPropagation();
    }
}

function TextContent({ node, theme, isSelected, isEditingContent, textareaRef, mentionReferences, batchExpanded, onContentChange, onStopEditing, onToggleBatch, onSetBatchPrimary, onClearError }: NodeContentRendererProps) {
    const { t } = useTranslation();
    const fontSize = node.metadata?.fontSize || 14;
    const textStyle = { fontSize: `${fontSize}px`, lineHeight: `${Math.round(fontSize * 1.65)}px`, color: theme.node.text, boxSizing: "border-box" } as React.CSSProperties;
    const dismiss = onClearError ? () => onClearError(node) : undefined;
    const texts = node.metadata?.texts || [];
    const batchCount = texts.length;
    const isBatchRoot = batchCount > 1;
    const primaryTextId = node.metadata?.primaryTextId || texts[0]?.id;
    const primaryText = texts.find((text) => text.id === primaryTextId);
    const content = primaryText?.content || node.metadata?.content || "";
    const annotations = useAnnotationsStore(s => s.annotations);
    const showResolved = useAnnotationsStore(s => s.showResolved);
    const focus = useAnnotationsStore(s => s.setFocusedAnnotationId);
    const ranges = resolveTextAnnotationRanges(content, annotations.filter(a => showResolved || isAnnotationOpen(a.status)), { nodeId: node.id, field: "content" });
    const paddingClass = isBatchRoot ? "px-4 pb-4 pt-14" : "p-4";

    return (
        <BatchFrame batchCount={batchCount} batchExpanded={batchExpanded}>
            {batchExpanded
                ? texts
                      .filter((text) => text.id !== primaryTextId)
                      .map((text, index) => <ExpandedTextCard onDismiss={dismiss} key={text.id} node={node} text={text} index={index} onSetPrimary={() => onSetBatchPrimary?.(text.id)} />)
                : null}
            <div className="flex h-full w-full flex-col overflow-hidden rounded-2xl">
                {isEditingContent ? (
                    <CanvasResourceMentionTextarea
                        ref={textareaRef}
                        className={`thin-scrollbar block h-full w-full resize-none overflow-y-auto whitespace-pre-wrap break-words border-none bg-transparent m-0 font-sans outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-400 select-text appearance-none ${paddingClass}`}
                        style={textStyle}
                        value={content}
                        references={mentionReferences}
                        highlightLabels={false}
                        onChange={(value) => onContentChange(node.id, value)}
                        data-annotation-field="content"
                        onBlur={event => {
                            if (!(event.relatedTarget instanceof Element && event.relatedTarget.closest("[data-annotation-floating]"))) onStopEditing();
                        }}
                        onKeyDown={(event) => {
                            if (event.key === "Escape") onStopEditing();
                        }}
                        onMouseDown={(event) => event.stopPropagation()}
                        onPointerDown={(event) => event.stopPropagation()}
                        onWheel={(event) => event.stopPropagation()}
                    />
                ) : content ? (
                    <div className={`thin-scrollbar block h-full w-full overflow-y-auto whitespace-pre-wrap break-words bg-transparent font-sans ${paddingClass}`} style={textStyle} onWheel={handleTextPreviewWheel}>
                        <div
                            data-text-node-content={node.id}
                            data-annotation-field="content"
                            className={isSelected ? "min-h-full select-text cursor-text" : undefined}
                            onMouseDown={event => { if (isSelected) event.stopPropagation(); }}
                        >
                            {splitTextWithHighlights(content, ranges).map(segment => segment.primaryAnnotationId ? (
                                <mark key={segment.start}
                                    className="bg-amber-200/75 text-stone-950 underline decoration-amber-600/80 decoration-2 underline-offset-2 dark:bg-amber-500/30 dark:text-amber-50 dark:decoration-amber-400 cursor-pointer rounded-sm px-0.5"
                                    onClick={event => {
                                        event.stopPropagation();
                                        if (window.getSelection()?.isCollapsed) focus(segment.primaryAnnotationId);
                                    }}>
                                    {segment.text}<span data-annotation-chip className="select-none align-super text-[9px]">#{segment.primaryAnnotationId}</span>
                                </mark>
                            ) : segment.text)}
                        </div>
                    </div>
                ) : primaryText ? (
                    <TextSlotStatus onDismiss={dismiss} text={primaryText} />
                ) : (
                    <div className="p-4 font-sans" style={{ color: theme.node.placeholder }}>
                        {t("canvas.node.editText")}
                    </div>
                )}
            </div>
            {isBatchRoot ? (
                <button
                    type="button"
                    className="absolute right-2.5 top-2.5 z-30 flex h-8 items-center justify-center gap-1.5 rounded-full border px-3 text-xs font-semibold shadow-[0_6px_18px_rgba(28,25,23,.12)] backdrop-blur-md transition hover:scale-[1.02]"
                    style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.activeText }}
                    aria-label={batchExpanded ? t("canvas.node.textBatchExpanded") : t("canvas.node.textBatchCollapsed")}
                    onClick={(event) => {
                        event.stopPropagation();
                        onToggleBatch?.();
                    }}
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                >
                    <span className="leading-none">{t("canvas.controls.texts", { count: batchCount })}</span>
                    <ChevronRight className={`size-3.5 opacity-80 transition-transform ${batchExpanded ? "rotate-90" : ""}`} />
                </button>
            ) : null}
        </BatchFrame>
    );
}

function ExpandedTextCard({ node, text, index, onSetPrimary, onDismiss }: { onDismiss?: () => void; node: CanvasNodeData; text: CanvasNodeText; index: number; onSetPrimary: () => void }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { t } = useTranslation();
    const count = node.metadata?.texts?.length || 0;
    const columns = Math.min(count, 4);
    const rows = Math.ceil(count / columns);
    const rootSlot = (rows - 1) * columns;
    const slot = index >= rootSlot ? index + 1 : index;
    const x = (slot % columns) * (node.width + 18);
    const y = (Math.floor(slot / columns) - rows + 1) * (node.height + 18);

    return (
        <div
            className="absolute z-20 overflow-hidden rounded-2xl border shadow-[0_18px_50px_rgba(28,25,23,.14)]"
            style={
                {
                    left: x,
                    top: y,
                    width: node.width,
                    height: node.height,
                    background: theme.node.panel,
                    borderColor: theme.node.stroke,
                    "--batch-from-x": `${-x}px`,
                    "--batch-from-y": `${-y}px`,
                    "--batch-from-rotate": `${4 + index * 2}deg`,
                    animation: `canvas-batch-child-in 320ms ${index * 35}ms cubic-bezier(.2,.85,.18,1) both`,
                } as React.CSSProperties
            }
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
        >
            {text.content ? (
                <>
                    <div className="thin-scrollbar h-full overflow-y-auto whitespace-pre-wrap break-words px-4 pb-4 pt-14 font-sans text-sm leading-6" style={{ color: theme.node.text }} onWheel={handleTextPreviewWheel}>
                        {text.content}
                    </div>
                    <button type="button" className="pointer-events-none absolute right-2.5 top-2.5 flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium opacity-0 transition duration-150 hover:bg-black/5 group-hover/node:pointer-events-auto group-hover/node:opacity-100 dark:hover:bg-white/10" style={{ color: theme.node.text }} onClick={(event) => (event.stopPropagation(), onSetPrimary())}>
                        <Star className="size-3.5" style={{ color: theme.node.focusStroke }} />
                        {t("canvas.node.setPrimaryText")}
                    </button>
                </>
            ) : (
                <TextSlotStatus onDismiss={onDismiss} text={text} />
            )}
        </div>
    );
}

function TextSlotStatus({ text, onDismiss }: { text: CanvasNodeText; onDismiss?: () => void }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { t } = useTranslation();
    if (text.status === "error") {
        return <GenerationProgressSurface status="failed" error={text.errorDetails} onDismiss={onDismiss} dismissLabel="清除报错" />;
    }
    const loading = text.status === "loading";
    return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-3 px-6 text-center" style={{ background: theme.node.fill, color: theme.node.activeStroke }}>
            {loading ? <div className="size-10 animate-spin rounded-full border-2" style={{ borderColor: theme.node.stroke, borderTopColor: theme.node.activeStroke }} /> : <span className="text-xs">{t("apiErrors.noContent")}</span>}
            {loading ? <span className="text-[10px] tracking-[0.2em]">{t("canvas.node.generating")}</span> : null}
        </div>
    );
}

function ImageNodeContent(props: NodeContentRendererProps) {
    if (!props.node.metadata?.content?.trim() && !props.isBatchRoot) return <EmptyImageContent {...props} />;

    return (
        <ImageContent
            onDismiss={props.onClearError ? () => props.onClearError?.(props.node) : undefined}
            node={props.node}
            batchExpanded={props.batchExpanded}
            scale={props.scale}
            onToggleBatch={props.onToggleBatch}
            onSetBatchPrimary={props.onSetBatchPrimary}
            onDuplicateBatchImage={props.onDuplicateBatchImage}
            onDownloadBatchImage={props.onDownloadBatchImage}
            onRetryBatchImage={props.onRetryBatchImage}
            onDeleteBatchImage={props.onDeleteBatchImage}
            onViewBatchImage={props.onViewBatchImage}
        />
    );
}

function DraftContent({ icon, title, status, prompt, action, onOpen }: {
    icon: ReactNode; title: ReactNode; status?: string; prompt?: string; action: string; onOpen: () => void;
}) {
    return <div className="flex h-full w-full flex-col items-start justify-center gap-2 overflow-hidden px-6 text-sm">
        {icon}<strong className="max-w-full truncate">{title}</strong>
        {status && <span className="text-xs opacity-70">{status}</span>}
        {prompt && <p className="line-clamp-2 text-xs opacity-75">{prompt}</p>}
        <button type="button" className="rounded-md border px-2 py-1 text-xs" onMouseDown={event => event.stopPropagation()} onClick={onOpen}>{action}</button>
    </div>;
}

function EmptyImageContent({ theme, node, onOpenPanel }: NodeContentRendererProps) {
    const { t } = useTranslation();
    if (resolveCanvasNodeRole(node).isImageDraft) return <DraftContent icon={<ImageIcon className="size-5" />} title="图片草稿"
        prompt={(node.metadata?.composerContent ?? node.metadata?.prompt ?? "").trim()} action="继续编辑" onOpen={() => onOpenPanel?.(node.id)} />;
    return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-3" style={{ color: theme.node.placeholder }}>
            <div className="flex size-14 items-center justify-center rounded-2xl" style={{ background: theme.toolbar.activeBg }}>
                <ImageIcon className="size-6 opacity-30" />
            </div>
            <span className="text-[10px] tracking-[0.18em] opacity-50">{t("canvas.node.emptyImage")}</span>
        </div>
    );
}

function LinkedVideoContent(props: NodeContentRendererProps & { cardId?: string }) {
    const { node, cardId } = props;
    const projectId = node.metadata?.studioProjectId;
    const [loadFailed, setLoadFailed] = useState(false);
    const card = useVideoCardsStore(s => s.cards.find(c => c.id === cardId && (!projectId || c.projectId === projectId)));
    useEffect(() => {
        if (!projectId || !cardId || card) return;
        let active = true;
        setLoadFailed(false);
        void studioApi.getCard(projectId, cardId).then(({ card }) => {
            if (active) useVideoCardsStore.getState().upsertCardLocal(card);
        }).catch(() => { if (active) setLoadFailed(true); });
        return () => { active = false; };
    }, [card, cardId, projectId]);
    const candidate = card?.candidates.find(c => !c.rejected && (c.status === "queued" || c.status === "running")) || card?.candidates.find(c => !c.rejected);
    const pollId = candidate?.dispatchMode === "local" && (candidate.status === "queued" || candidate.status === "running") ? candidate.id : undefined;
    const ownerId = card?.projectId;
    useEffect(() => {
        if (!pollId || !ownerId || !cardId) return;
        return pollJobProgress(async () => { await useVideoCardsStore.getState().syncCandidate(ownerId, cardId, pollId).catch(() => {}); });
    }, [ownerId, cardId, pollId]);
    const count = card?.candidates.filter(c => !c.rejected).length || 0;
    const status = loadFailed ? "读取失败" : pollId || candidate?.status === "running" || candidate?.status === "queued" ? "生成中" :
        card?.adoptedCandidateId || node.metadata?.adoptedCandidateId ? "已采纳" : count ? `${count} 条候选` : "草稿";
    return <div className="flex h-full w-full flex-col justify-between gap-2 px-5 py-3 text-sm" style={{color: props.theme.node.text}}>
        <div className="flex items-center gap-2"><Clapperboard size={15}/>{card?.shotId && <span className="rounded border px-1 text-xs">{card.shotId}</span>}
            <strong className="truncate">{card?.title || node.title}</strong><span className="ml-auto shrink-0 text-xs">{status}</span></div>
        <p className="line-clamp-4 whitespace-pre-wrap">{card?.promptPrimary || node.metadata?.prompt || "双击填写镜头提示词…"}</p>
        <div className="flex items-center gap-2 text-xs">
            {props.referenceCount > 0 && <span>{props.referenceCount} 个连入参考</span>}
            {node.metadata?.content && !props.hasShotOutput && <a href={node.metadata.content} target="_blank" rel="noreferrer" onMouseDown={e => e.stopPropagation()}>播放预览</a>}
        </div>
    </div>;
}

function VideoNodeContent({ node, theme }: NodeContentRendererProps) {
    const { t } = useTranslation();
    if (!node.metadata?.content)
        return (
            <div className="flex h-full w-full flex-col items-center justify-center gap-3" style={{ color: theme.node.placeholder }}>
                <Video className="size-7 opacity-35" />
                <span className="text-sm">{t("canvas.node.emptyVideo")}</span>
            </div>
        );
    return <video preload="metadata" src={node.metadata.content} controls className="h-full w-full rounded-[15px] bg-black object-contain" data-canvas-video={node.id} data-canvas-no-zoom />;
}

function AudioNodeContent({ node, theme }: NodeContentRendererProps) {
    const { t } = useTranslation();
    if (!node.metadata?.content)
        return (
            <div className="flex h-full w-full flex-col items-center justify-center gap-2" style={{ color: theme.node.placeholder }}>
                <Music2 className="size-7 opacity-35" />
                <span className="text-sm">{t("canvas.node.emptyAudio")}</span>
            </div>
        );
    return (
        <div className="flex h-full w-full flex-col justify-center gap-3 px-4" style={{ background: theme.node.fill, color: theme.node.text }}>
            <div className="flex min-w-0 items-center gap-2 text-sm opacity-70">
                <Music2 className="size-4 shrink-0" />
                <span className="truncate">{t("canvas.node.audio")}</span>
            </div>
            <audio src={node.metadata.content} controls className="w-full" data-canvas-no-zoom />
        </div>
    );
}

function ImageContent({
    onDismiss,
    node,
    batchExpanded,
    scale,
    onToggleBatch,
    onSetBatchPrimary,
    onDuplicateBatchImage,
    onDownloadBatchImage,
    onRetryBatchImage,
    onDeleteBatchImage,
    onViewBatchImage,
}: {
    onDismiss?: () => void;
    node: CanvasNodeData;
    batchExpanded: boolean;
    scale: number;
    onToggleBatch?: () => void;
    onSetBatchPrimary?: (imageId: string) => void;
    onDuplicateBatchImage?: (imageId: string) => void;
    onDownloadBatchImage?: (imageId: string) => void;
    onRetryBatchImage?: (imageId: string) => void;
    onDeleteBatchImage?: (imageId: string) => void;
    onViewBatchImage?: (imageId: string) => void;
}) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { t } = useTranslation();
    useSyncExternalStore(subscribeImagePreviews, getImagePreviewRevision);
    const images = node.metadata?.images || [];
    const batchCount = images.length;
    const isBatchRoot = batchCount > 1;
    const primaryImageId = node.metadata?.primaryImageId || images[0]?.id;
    const primaryImage = images.find((image) => image.id === primaryImageId);
    const primaryContent = primaryImage?.content || node.metadata?.content;
    const primaryPreviewUrl = previewUrlFor(primaryImage?.storageKey || node.metadata?.storageKey);
    const primarySource = primaryContent
        ? pickImageSource({
              previewUrl: primaryPreviewUrl,
              originalUrl: primaryContent,
              naturalWidth: primaryImage?.naturalWidth || node.metadata?.naturalWidth,
              naturalHeight: primaryImage?.naturalHeight || node.metadata?.naturalHeight,
              renderedWidth: node.width,
              renderedHeight: node.height,
              scale,
          })
        : undefined;

    return (
        <BatchFrame batchCount={batchCount} batchExpanded={batchExpanded}>
            {batchExpanded
                ? images
                      .filter((image) => image.id !== primaryImageId)
                      .map((image, index) => <ExpandedImageCard onDismiss={onDismiss} key={image.id} node={node} image={image} index={index} scale={scale} onView={() => onViewBatchImage?.(image.id)} onSetPrimary={() => onSetBatchPrimary?.(image.id)} onDuplicate={() => onDuplicateBatchImage?.(image.id)} onDownload={() => onDownloadBatchImage?.(image.id)} onRetry={() => onRetryBatchImage?.(image.id)} onDelete={() => onDeleteBatchImage?.(image.id)} />)
                : null}
            <div className="h-full w-full overflow-hidden rounded-[15px]">
                {primaryContent ? (
                    <img loading="lazy" decoding="async"
                        src={primarySource}
                        alt={node.title}
                        draggable={false}
                        onDragStart={(event) => event.preventDefault()}
                        className={`pointer-events-none block h-full w-full select-none ${node.metadata?.freeResize ? "object-fill" : "object-contain"}`}
                    />
                ) : (
                    <ImageSlotStatus onDismiss={onDismiss} image={primaryImage} onRetry={() => primaryImage && onRetryBatchImage?.(primaryImage.id)} />
                )}
            </div>
            {primaryImage?.status === "error" ? <BatchImageFailureActions placement="left" onRetry={() => onRetryBatchImage?.(primaryImage.id)} onDelete={() => onDeleteBatchImage?.(primaryImage.id)} /> : null}
            {isBatchRoot ? (
                <button
                    type="button"
                    className="absolute right-2.5 top-2.5 z-30 flex h-8 items-center justify-center gap-1.5 rounded-full border px-3 text-xs font-semibold shadow-[0_6px_18px_rgba(28,25,23,.16)] backdrop-blur-md transition hover:scale-[1.02]"
                    style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.activeText }}
                    aria-label={batchExpanded ? t("canvas.node.batchExpanded") : t("canvas.node.batchCollapsed")}
                    onClick={(event) => {
                        event.stopPropagation();
                        onToggleBatch?.();
                    }}
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                >
                    <span className="leading-none">{t("canvas.controls.images", { count: batchCount })}</span>
                    <ChevronRight className={`size-3.5 opacity-80 transition-transform ${batchExpanded ? "rotate-90" : ""}`} />
                </button>
            ) : null}
        </BatchFrame>
    );
}

function ExpandedImageCard({ node, image, index, scale, onView, onSetPrimary, onDuplicate, onDownload, onRetry, onDelete, onDismiss }: { onDismiss?: () => void; node: CanvasNodeData; image: CanvasNodeImage; index: number; scale: number; onView: () => void; onSetPrimary: () => void; onDuplicate: () => void; onDownload: () => void; onRetry: () => void; onDelete: () => void }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { t } = useTranslation();
    useSyncExternalStore(subscribeImagePreviews, getImagePreviewRevision);
    const count = node.metadata?.images?.length || 0;
    const columns = Math.min(count, 4);
    const rows = Math.ceil(count / columns);
    const rootSlot = (rows - 1) * columns;
    const slot = index >= rootSlot ? index + 1 : index;
    const column = slot % columns;
    const row = Math.floor(slot / columns);
    const x = column * (node.width + 18);
    const y = (row - rows + 1) * (node.height + 18);
    const source = image.content
        ? pickImageSource({
              previewUrl: previewUrlFor(image.storageKey),
              originalUrl: image.content,
              naturalWidth: image.naturalWidth,
              naturalHeight: image.naturalHeight,
              renderedWidth: node.width,
              renderedHeight: node.height,
              scale,
          })
        : undefined;

    return (
        <div
            className={`absolute z-20 overflow-hidden rounded-2xl ${image.content ? "" : "border shadow-[0_18px_50px_rgba(28,25,23,.18)]"}`}
            style={
                {
                    left: x,
                    top: y,
                    width: node.width,
                    height: node.height,
                    background: "transparent",
                    borderColor: theme.node.stroke,
                    "--batch-from-x": `${-x}px`,
                    "--batch-from-y": `${-y}px`,
                    "--batch-from-rotate": `${4 + index * 2}deg`,
                    animation: `canvas-batch-child-in 320ms ${index * 35}ms cubic-bezier(.2,.85,.18,1) both`,
                } as React.CSSProperties
            }
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            onDoubleClick={(event) => {
                if (!image.content || (event.target instanceof Element && event.target.closest("button"))) return;
                event.stopPropagation();
                onView();
            }}
        >
            {image.content ? <img loading="lazy" decoding="async" src={source} alt={node.title} draggable={false} className="pointer-events-none h-full w-full select-none object-contain" /> : <ImageSlotStatus onDismiss={onDismiss} image={image} onRetry={onRetry} />}
            {image.content ? (
                <div className="pointer-events-none absolute inset-x-2 top-2 flex items-center gap-1 opacity-0 transition-opacity duration-150 group-hover/node:pointer-events-auto group-hover/node:opacity-100">
                    <button type="button" className="flex h-8 min-w-0 flex-1 items-center justify-center gap-1 rounded-lg border px-1.5 text-[10px] font-medium shadow-[0_6px_18px_rgba(15,23,42,.16)] backdrop-blur-md transition hover:scale-[1.02]" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.activeText }} title={t("common.download")} onClick={(event) => (event.stopPropagation(), onDownload())}>
                        <Download className="size-3 shrink-0" />
                        <span className="truncate">{t("common.download")}</span>
                    </button>
                    <button type="button" className="flex h-8 min-w-0 flex-1 items-center justify-center gap-1 rounded-lg border px-1.5 text-[10px] font-medium shadow-[0_6px_18px_rgba(15,23,42,.16)] backdrop-blur-md transition hover:scale-[1.02]" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.activeText }} title={t("canvas.node.createCopy")} onClick={(event) => (event.stopPropagation(), onDuplicate())}>
                        <Copy className="size-3 shrink-0" />
                        <span className="truncate">{t("canvas.node.createCopy")}</span>
                    </button>
                    <button type="button" className="flex h-8 min-w-0 flex-1 items-center justify-center gap-1 rounded-lg border px-1.5 text-[10px] font-medium shadow-[0_6px_18px_rgba(15,23,42,.16)] backdrop-blur-md transition hover:scale-[1.02]" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.activeText }} title={t("canvas.node.setPrimary")} onClick={(event) => (event.stopPropagation(), onSetPrimary())}>
                        <Star className="size-3 shrink-0" style={{ color: theme.node.focusStroke }} />
                        <span className="truncate">{t("canvas.node.setPrimary")}</span>
                    </button>
                </div>
            ) : null}
            {image.status === "error" ? <BatchImageFailureActions placement="right" onRetry={onRetry} onDelete={onDelete} /> : null}
        </div>
    );
}

function BatchImageFailureActions({ placement, onRetry, onDelete }: { placement: "left" | "right"; onRetry: () => void; onDelete: () => void }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { t } = useTranslation();
    return (
        <div className={`absolute top-3 z-30 flex items-center gap-1.5 ${placement === "left" ? "left-3" : "right-3"}`}>
            <button type="button" className="flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium shadow-sm transition hover:scale-[1.02]" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }} onClick={(event) => (event.stopPropagation(), onRetry())}>
                <RefreshCw className="size-3.5" />
                {t("canvas.node.retry")}
            </button>
            <button type="button" className="grid size-8 place-items-center rounded-lg border shadow-sm transition hover:scale-[1.02]" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }} onClick={(event) => (event.stopPropagation(), onDelete())} aria-label={t("common.delete")} title={t("common.delete")}>
                <Trash2 className="size-3.5" />
            </button>
        </div>
    );
}

function ImageSlotStatus({ image, onRetry, onDismiss }: { onDismiss?: () => void; image?: CanvasNodeImage; onRetry?: () => void }) {
    return <GenerationProgressSurface onDismiss={image?.status === "error" ? onDismiss : undefined} dismissLabel="清除报错" status={image?.status === "error" ? "failed" : "running"} progress={image?.progress} error={image?.errorDetails} onRetry={onRetry} />;
}

function ImageInfoBar({ node }: { node: CanvasNodeData }) {
    const width = Math.round(node.metadata?.naturalWidth || node.width);
    const height = Math.round(node.metadata?.naturalHeight || node.height);
    const size = formatBytes(node.metadata?.bytes || 0);
    return (
        <div className="pointer-events-none absolute bottom-3 right-3 z-40 max-w-[calc(100%-24px)]">
            <span className="max-w-full truncate rounded-md bg-black/55 px-2 py-1 text-[11px] font-medium leading-none text-white backdrop-blur-sm">
                {width} x {height}
                {size ? ` · ${size}` : ""}
            </span>
        </div>
    );
}

function BatchFrame({ batchCount, batchExpanded, children }: { batchCount: number; batchExpanded: boolean; children: ReactNode }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const isBatchRoot = batchCount > 1;
    return (
        <div className="group/batch relative h-full w-full overflow-visible">
            {isBatchRoot ? (
                <div className="pointer-events-none absolute inset-0 overflow-visible">
                    {Array.from({ length: Math.min(batchCount - 1, 3) }).map((_, index) => (
                        <div
                            key={index}
                            className="absolute rounded-[inherit] border shadow-[0_10px_24px_rgba(68,64,60,.12)] transition-transform duration-300 group-hover/batch:translate-x-1"
                            style={{
                                inset: 0,
                                background: `linear-gradient(135deg, ${theme.node.panel}, ${theme.node.fill})`,
                                borderColor: theme.node.stroke,
                                opacity: batchExpanded ? 0 : 1,
                                transform: `translate(${10 + index * 6}px, ${4 + index * 3}px) rotate(${1.5 + index}deg)`,
                                zIndex: -index - 1,
                            }}
                        />
                    ))}
                </div>
            ) : null}
            {children}
        </div>
    );
}
function ResizeHandle({ corner, onPointerDown, onPointerMove, onPointerEnd }: {
    corner: ResizeCorner;
    onPointerDown: (event: React.PointerEvent, corner: ResizeCorner) => void;
    onPointerMove: (event: React.PointerEvent) => void;
    onPointerEnd: (event: React.PointerEvent) => void;
}) {
    const positionClass = {
        "top-left": "-left-[14px] -top-[14px] cursor-nwse-resize",
        "top-right": "-right-[14px] -top-[14px] cursor-nesw-resize",
        "bottom-left": "-bottom-[14px] -left-[14px] cursor-nesw-resize",
        "bottom-right": "-bottom-[14px] -right-[14px] cursor-nwse-resize",
    }[corner];

    return <div className={`absolute z-50 size-7 touch-none ${positionClass}`} onPointerDown={event => onPointerDown(event, corner)} onPointerMove={onPointerMove} onPointerUp={onPointerEnd} onPointerCancel={onPointerEnd} onLostPointerCapture={onPointerEnd} />;
}

function NodeRoleTag({
    label,
    role,
    accentColor,
    theme,
    isDark,
}: {
    label: string;
    role: string;
    accentColor: string;
    theme: (typeof canvasThemes)[keyof typeof canvasThemes];
    isDark: boolean;
}) {
    const glassBase = isDark ? "rgba(26,24,22,0.74)" : "rgba(255,255,255,0.76)";
    return (
        <span
            data-node-role-tag={role}
            className="inline-flex h-[22px] shrink-0 items-center rounded-[7px] border pl-[9px] pr-2 text-[10.5px] font-medium tracking-[0.02em] backdrop-blur-md"
            style={{
                color: theme.node.text,
                background: `linear-gradient(90deg, color-mix(in srgb, ${accentColor} ${isDark ? 16 : 12}%, ${glassBase}) 0%, ${glassBase} 45%, ${glassBase} 100%)`,
                borderColor: isDark
                    ? `color-mix(in srgb, ${accentColor} 34%, rgba(255,255,255,0.14))`
                    : `color-mix(in srgb, ${accentColor} 28%, rgba(28,25,23,0.12))`,
                boxShadow: isDark
                    ? `inset 2.5px 0 0 0 ${accentColor}, inset 0 1px 0 0 rgba(255,255,255,0.12), 0 2px 8px rgba(0,0,0,0.28)`
                    : `inset 2.5px 0 0 0 ${accentColor}, inset 0 1px 0 0 rgba(255,255,255,0.82), 0 2px 8px rgba(28,25,23,0.07)`,
            }}
        >
            <span className="leading-none">{label}</span>
        </span>
    );
}

function NodeOpticalEdge({
    accentColor,
    isDark,
    isMediaSurface,
    isGroup,
}: {
    accentColor: string;
    isDark: boolean;
    isMediaSurface: boolean;
    isGroup: boolean;
}) {
    if (isGroup) {
        return (
            <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 z-20 rounded-[15px]"
                style={{
                    boxShadow: `inset 2.5px 0 0 0 color-mix(in srgb, ${accentColor} 72%, transparent)`,
                }}
            />
        );
    }
    const topSpecular = isMediaSurface
        ? "rgba(255,255,255,0.18)"
        : isDark
          ? "rgba(255,255,255,0.10)"
          : "rgba(255,255,255,0.72)";
    const shadows = [
        `inset 3px 0 0 0 ${accentColor}`,
        `inset 0 1px 0 0 ${topSpecular}`,
    ];
    if (!isMediaSurface) {
        shadows.push(
            `inset 22px 0 24px -18px color-mix(in srgb, ${accentColor} ${isDark ? 36 : 24}%, transparent)`,
        );
    }
    return (
        <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 z-20 rounded-[15px]"
            style={{ boxShadow: shadows.join(", ") }}
        />
    );
}

function ConnectionHandleDot({ side, visible, onMouseDown }: { side: "left" | "right"; visible: boolean; onMouseDown: (event: React.MouseEvent) => void }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];

    return (
        <div
            className={`absolute top-1/2 z-30 flex size-12 -translate-y-1/2 cursor-crosshair items-center justify-center transition-opacity duration-150 ${
                side === "left" ? "-left-6" : "-right-6"
            } ${visible ? "pointer-events-auto opacity-100" : "pointer-events-none opacity-0"}`}
            onMouseDown={onMouseDown}
        >
            <div className="size-3 rounded-full border-2 transition-transform hover:scale-125" style={{ background: theme.node.panel, borderColor: theme.node.muted }} />
        </div>
    );
}
