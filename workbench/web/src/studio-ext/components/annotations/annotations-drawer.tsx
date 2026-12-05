import { AnnotationActions } from "./annotation-actions";
import { useState } from "react";
import { App, Button, Drawer, Empty, Segmented, Tag, Tooltip } from "antd";
import { ChevronDown, ChevronUp, Copy, MessageSquareText, Pin } from "lucide-react";
import { useLocation, useNavigate } from "react-router-dom";

import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import { studioApi } from "../../api";
import { useAnnotationsStore } from "../../stores/use-annotations-store";
import { useStudioStore } from "../../stores/use-studio-store";
import type { WorkbenchAnnotation } from "../../types";
import { buildAnnotationDispatchCommand, describeAnnotationAnchor, isAnnotationDone, isAnnotationOpen } from "../../utils/annotation-commands";
import { copyTextToClipboard } from "../../utils/clipboard";

type BadgeProps = {
    canvasId?: string;
    showPinToggle?: boolean;
};

export function AnnotationsBadgeButton({ canvasId, showPinToggle = false }: BadgeProps) {
    const theme = canvasThemes[useThemeStore((s) => s.theme)];
    const bridgeOnline = useStudioStore((s) => s.bridgeOnline);
    const activeProjectId = useStudioStore((s) => s.activeProjectId);
    const annotations = useAnnotationsStore((s) => s.annotations);
    const setDrawerOpen = useAnnotationsStore((s) => s.setDrawerOpen);
    const pinMode = useAnnotationsStore((s) => s.pinMode);
    const setPinMode = useAnnotationsStore((s) => s.setPinMode);

    if (!bridgeOnline || !activeProjectId) return null;

    const activeCount = annotations.filter(
        (item) =>
            isAnnotationOpen(item.status) &&
            (!canvasId || !item.canvasId || item.canvasId === canvasId),
    ).length;

    return (
        <div className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap">
            {showPinToggle ? (
                <Tooltip title={pinMode ? "退出图钉模式 (Esc)" : "进入图钉模式，左键直接批注 (C)"}>
                    <button
                        type="button"
                        onClick={() => setPinMode(!pinMode)}
                        className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 text-xs font-medium transition hover:bg-black/5 dark:hover:bg-white/10"
                        style={{
                            color: pinMode ? "#ef4444" : theme.node.text,
                            background: pinMode ? theme.toolbar.activeBg : "transparent",
                        }}
                    >
                        <Pin className="size-3.5 shrink-0" />
                        <span className="hidden whitespace-nowrap sm:inline">{pinMode ? "批注中" : "图钉"}</span>
                    </button>
                </Tooltip>
            ) : null}
            <button
                type="button"
                onClick={() => setDrawerOpen(true)}
                className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-xs font-medium transition hover:bg-black/5 dark:hover:bg-white/10"
                style={{ color: theme.node.text }}
                title="查看并管理批注"
            >
                <MessageSquareText className="size-3.5 shrink-0" />
                <span className="whitespace-nowrap">未处理批注</span>
                <span
                    className={`inline-flex min-w-5 shrink-0 items-center justify-center rounded-full px-1.5 py-0.5 text-[11px] font-semibold leading-none tabular-nums ${
                        activeCount > 0 ? "bg-red-500 text-white" : "opacity-60"
                    }`}
                >
                    {activeCount}
                </span>
            </button>
        </div>
    );
}

function isLongText(text: string): boolean {
    if (text.length > 96) return true;
    const lineBreaks = text.match(/\n/g)?.length ?? 0;
    return lineBreaks >= 3;
}

function CollapsibleText({
    text,
    prefix,
    className,
    toggleClassName,
}: {
    text: string;
    prefix?: string;
    className?: string;
    toggleClassName?: string;
}) {
    const [expanded, setExpanded] = useState(false);
    const collapsible = isLongText(text);

    return (
        <div>
            <div className={`${className || ""} whitespace-pre-wrap break-words leading-relaxed ${collapsible && !expanded ? "line-clamp-3" : ""}`}>
                {prefix ? <span className="font-semibold">{prefix}</span> : null}
                {text}
            </div>
            {collapsible ? (
                <button
                    type="button"
                    onClick={() => setExpanded((prev) => !prev)}
                    className={`mt-1 inline-flex items-center gap-0.5 text-[11px] font-medium transition hover:underline ${
                        toggleClassName || "text-stone-600 dark:text-stone-300"
                    }`}
                >
                    {expanded ? (
                        <>
                            <span>收起</span>
                            <ChevronUp className="size-3" />
                        </>
                    ) : (
                        <>
                            <span>展开全文</span>
                            <ChevronDown className="size-3" />
                        </>
                    )}
                </button>
            ) : null}
        </div>
    );
}

export function AnnotationsDrawer() {
    const { message } = App.useApp();
    const navigate = useNavigate();
    const { pathname } = useLocation();
    const activeProjectId = useStudioStore((s) => s.activeProjectId);
    const annotations = useAnnotationsStore((s) => s.annotations);
    const drawerOpen = useAnnotationsStore((s) => s.drawerOpen);
    const setDrawerOpen = useAnnotationsStore((s) => s.setDrawerOpen);
    const setFocusedAnnotationId = useAnnotationsStore((s) => s.setFocusedAnnotationId);
    const requestLocate = useAnnotationsStore((s) => s.requestLocate);

    const [filter, setFilter] = useState<"open" | "done">("open");
    const open = annotations.filter(item => isAnnotationOpen(item.status));
    const done = annotations.filter(item => isAnnotationDone(item.status));
    const filtered = filter === "open" ? open : done;

    const handleLocate = (ann: WorkbenchAnnotation) => {
        if (isAnnotationDone(ann.status)) useAnnotationsStore.getState().setShowResolved(true);
        setFocusedAnnotationId(ann.id);
        const anchor = ann.anchor;
        const canvasId = ann.canvasId || ("canvasId" in anchor ? anchor.canvasId : undefined);
        const nodeId = "nodeId" in anchor ? anchor.nodeId : undefined;
        const x = anchor.kind === "canvas_point" ? anchor.x : undefined;
        const y = anchor.kind === "canvas_point" ? anchor.y : undefined;

        if (canvasId) {
            requestLocate({ canvasId, nodeId, x, y });
            if (!pathname.startsWith(`/canvas/${canvasId}`)) {
                navigate(`/canvas/${canvasId}`);
            }
            setDrawerOpen(false);
            return;
        }
        if (anchor.kind === "asset_file") {
            navigate("/assets");
            setDrawerOpen(false);
            return;
        }
        if (anchor.kind === "card_slot" || (anchor.kind === "text_selection" && anchor.cardId)) {
            navigate(anchor.cardId ? `/video?card=${encodeURIComponent(anchor.cardId)}` : "/shots");
            setDrawerOpen(false);
        }
    };

    return (
        <Drawer
            title={
                <div className="flex items-center justify-between gap-2 pr-2">
                    <span className="truncate font-semibold">工作台批注</span>
                    <Button size="small" icon={<Copy size={14} />} disabled={!open.length}
                        aria-label={`复制未处理口令 (${open.length})`} className="tabular-nums"
                        onClick={async () => {
                            await copyTextToClipboard(buildAnnotationDispatchCommand(open.map(item => item.id)));
                            message.success(`已复制 ${open.length} 条批注口令`);
                        }}>
                        复制未处理口令 ({open.length})
                    </Button>
                </div>
            }
            open={drawerOpen}
            onClose={() => setDrawerOpen(false)}
            width={420}
        >
            <div className="space-y-4">
                <Segmented
                    block
                    value={filter}
                    onChange={(v) => setFilter(v as typeof filter)}
                    options={[
                        { label: `未处理 (${open.length})`, value: "open" },
                        { label: `已完成 (${done.length})`, value: "done" },
                    ]}
                />

                {filtered.length === 0 ? (
                    <Empty description="暂无匹配批注，在画布/参考图右键或按 C 即可钉批注" />
                ) : (
                    <div className="space-y-3">
                        {filtered.map((ann) => {
                            const completed = isAnnotationDone(ann.status);
                            return (
                                <div key={ann.id} className="rounded-xl border border-stone-200 p-3 text-xs dark:border-stone-800">
                                    <div className="mb-1.5 flex items-center justify-between gap-2">
                                        <div className="flex shrink-0 items-center gap-1.5 font-semibold">
                                            <span className="font-mono">#{ann.id}</span>
                                            <span
                                                className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${completed ? "border-emerald-400/50 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" : "border-red-400/50 bg-red-500/10 text-red-700 dark:text-red-300"}`}
                                            >
                                                {completed ? "已完成" : "未处理"}
                                            </span>
                                            {ann.mode === "direct" ? <Tag className="!m-0">直发</Tag> : null}
                                        </div>
                                        <span className="truncate text-stone-500 dark:text-stone-400">
                                            {describeAnnotationAnchor(ann.anchor)}
                                        </span>
                                    </div>

                                    <CollapsibleText text={ann.content} className="text-stone-800 dark:text-stone-200" />

                                    {activeProjectId && (ann.crops?.overviewRelPath || ann.crops?.cropRelPath) ? (
                                        <div className="mt-2 grid grid-cols-2 gap-2">
                                            {ann.crops?.overviewRelPath ? (
                                                <img
                                                    src={studioApi.annotationCropUrl(activeProjectId, ann.crops.overviewRelPath)}
                                                    alt="红框总览"
                                                    loading="lazy"
                                                    className="h-24 w-full rounded-lg border object-cover"
                                                />
                                            ) : null}
                                            {ann.crops?.cropRelPath ? (
                                                <img
                                                    src={studioApi.annotationCropUrl(activeProjectId, ann.crops.cropRelPath)}
                                                    alt="局部放大"
                                                    loading="lazy"
                                                    className="h-24 w-full rounded-lg border object-cover"
                                                />
                                            ) : null}
                                        </div>
                                    ) : null}

                                    {ann.agentSummary ? (
                                        <div className="mt-2 rounded-lg border border-sky-200/80 bg-sky-50/70 p-2 text-[11px] text-sky-950 dark:border-sky-800/60 dark:bg-sky-950/50 dark:text-sky-200">
                                            <CollapsibleText
                                                prefix="Agent："
                                                text={ann.agentSummary}
                                                toggleClassName="text-sky-800 dark:text-sky-300"
                                            />
                                        </div>
                                    ) : null}

                                    {activeProjectId && <AnnotationActions projectId={activeProjectId} annotation={ann} onLocate={() => handleLocate(ann)} />}
                                </div>
                            );
                        })}
                    </div>
                )}
            </div>
        </Drawer>
    );
}
