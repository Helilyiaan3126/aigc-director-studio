import { useMemo, useState } from "react";
import { App, Button, Drawer, Empty, Input, Popconfirm, Segmented, Tag, Tooltip } from "antd";
import { Check, ChevronDown, ChevronUp, Copy, LocateFixed, MessageSquareText, Pin, RotateCcw, Trash2 } from "lucide-react";
import { useLocation, useNavigate } from "react-router-dom";

import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import { studioApi } from "../../api";
import { useAnnotationsStore } from "../../stores/use-annotations-store";
import { useStudioStore } from "../../stores/use-studio-store";
import type { WorkbenchAnnotation } from "../../types";
import { buildAnnotationDispatchCommand, describeAnnotationAnchor } from "../../utils/annotation-commands";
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
            item.status !== "resolved" &&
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
                <span className="whitespace-nowrap">待处理批注</span>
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

const STATUS_META: Record<WorkbenchAnnotation["status"], { badgeClass: string; label: string }> = {
    pending: {
        badgeClass: "border-red-200 bg-red-50 text-red-800 dark:border-red-800/80 dark:bg-red-950/70 dark:text-red-200",
        label: "待处理",
    },
    in_progress: {
        badgeClass: "border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-800/80 dark:bg-amber-950/70 dark:text-amber-200",
        label: "处理中",
    },
    awaiting_review: {
        badgeClass: "border-sky-200 bg-sky-50 text-sky-900 dark:border-sky-800/80 dark:bg-sky-950/70 dark:text-sky-200",
        label: "待验收",
    },
    rejected: {
        badgeClass: "border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-800/80 dark:bg-rose-950/70 dark:text-rose-200",
        label: "打回追评",
    },
    resolved: {
        badgeClass: "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800/80 dark:bg-emerald-950/70 dark:text-emerald-200",
        label: "已通过",
    },
};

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
    const updateAnnotation = useAnnotationsStore((s) => s.updateAnnotation);
    const deleteAnnotation = useAnnotationsStore((s) => s.deleteAnnotation);
    const setFocusedAnnotationId = useAnnotationsStore((s) => s.setFocusedAnnotationId);
    const requestLocate = useAnnotationsStore((s) => s.requestLocate);

    const [filter, setFilter] = useState<"active" | "awaiting_review" | "resolved">("active");
    const [rejectingId, setRejectingId] = useState<string | null>(null);
    const [rejectText, setRejectText] = useState("");

    const counts = useMemo(() => {
        let active = 0;
        let awaitingReview = 0;
        let resolved = 0;
        const pendingIds: string[] = [];
        for (const item of annotations) {
            if (item.status === "resolved") {
                resolved += 1;
            } else {
                active += 1;
                if (item.status === "awaiting_review") awaitingReview += 1;
                if (item.status === "pending" || item.status === "rejected") pendingIds.push(item.id);
            }
        }
        return { active, awaitingReview, resolved, pendingIds };
    }, [annotations]);

    const filtered = useMemo(() => {
        if (filter === "active") {
            return annotations.filter((item) => item.status !== "resolved");
        }
        return annotations.filter((item) => item.status === filter);
    }, [annotations, filter]);

    const copyTooltip = useMemo(() => {
        if (counts.pendingIds.length > 0) {
            return counts.awaitingReview > 0
                ? `复制 ${counts.pendingIds.length} 条待处理/打回批注口令（不含 ${counts.awaitingReview} 条待验收）`
                : `复制 ${counts.pendingIds.length} 条待处理/打回批注口令`;
        }
        if (counts.awaitingReview > 0) {
            return `暂无待派发项（另有 ${counts.awaitingReview} 条待验收，请确认通过或打回）`;
        }
        return "暂无待处理批注";
    }, [counts.awaitingReview, counts.pendingIds.length]);

    const handleLocate = (ann: WorkbenchAnnotation) => {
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
        if (anchor.kind === "card_slot") {
            navigate("/shots");
            setDrawerOpen(false);
        }
    };

    return (
        <Drawer
            title={
                <div className="flex items-center justify-between gap-2 pr-2">
                    <span className="truncate font-semibold">工作台批注</span>
                    <Tooltip title={copyTooltip}>
                        <span className="inline-flex shrink-0">
                            <Button
                                size="small"
                                type={counts.pendingIds.length > 0 ? "primary" : "default"}
                                icon={<Copy className="size-3.5" />}
                                disabled={counts.pendingIds.length === 0}
                                className="whitespace-nowrap"
                                onClick={async () => {
                                    await copyTextToClipboard(buildAnnotationDispatchCommand(counts.pendingIds));
                                    message.success(`已复制 ${counts.pendingIds.length} 条待处理批注派单口令`);
                                }}
                            >
                                复制待办 ({counts.pendingIds.length})
                            </Button>
                        </span>
                    </Tooltip>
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
                        { label: `全部未结 (${counts.active})`, value: "active" },
                        { label: `待验收 (${counts.awaitingReview})`, value: "awaiting_review" },
                        { label: `已通过 (${counts.resolved})`, value: "resolved" },
                    ]}
                />

                {filtered.length === 0 ? (
                    <Empty description="暂无匹配批注，在画布/参考图右键或按 C 即可钉批注" />
                ) : (
                    <div className="space-y-3">
                        {filtered.map((ann) => {
                            const statusMeta = STATUS_META[ann.status];
                            return (
                                <div key={ann.id} className="rounded-xl border border-stone-200 p-3 text-xs dark:border-stone-800">
                                    <div className="mb-1.5 flex items-center justify-between gap-2">
                                        <div className="flex shrink-0 items-center gap-1.5 font-semibold">
                                            <span className="font-mono">#{ann.id}</span>
                                            <span
                                                className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${statusMeta.badgeClass}`}
                                            >
                                                {statusMeta.label}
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

                                    {rejectingId === ann.id ? (
                                        <div className="mt-2 space-y-1.5">
                                            <Input.TextArea
                                                autoFocus
                                                rows={2}
                                                value={rejectText}
                                                onChange={(e) => setRejectText(e.target.value)}
                                                placeholder="输入追评原因"
                                            />
                                            <div className="flex justify-end gap-1.5">
                                                <Button size="small" onClick={() => setRejectingId(null)}>
                                                    取消
                                                </Button>
                                                <Button
                                                    size="small"
                                                    type="primary"
                                                    danger
                                                    disabled={!rejectText.trim() || !activeProjectId}
                                                    onClick={async () => {
                                                        if (!activeProjectId) return;
                                                        await updateAnnotation(activeProjectId, ann.id, {
                                                            status: "rejected",
                                                            reply: { author: "user", message: rejectText.trim() },
                                                        });
                                                        setRejectingId(null);
                                                        setRejectText("");
                                                        message.success(`已打回批注 #${ann.id}`);
                                                    }}
                                                >
                                                    确认打回
                                                </Button>
                                            </div>
                                        </div>
                                    ) : (
                                        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-1.5 border-t border-stone-200/70 pt-2 dark:border-stone-800">
                                            <div className="flex flex-wrap items-center gap-1">
                                                <Button
                                                    size="small"
                                                    icon={<LocateFixed className="size-3" />}
                                                    onClick={() => handleLocate(ann)}
                                                >
                                                    定位
                                                </Button>
                                                <Button
                                                    size="small"
                                                    icon={<Copy className="size-3" />}
                                                    onClick={async () => {
                                                        await copyTextToClipboard(buildAnnotationDispatchCommand([ann.id]));
                                                        message.success(`已复制 #${ann.id} 口令`);
                                                    }}
                                                >
                                                    口令
                                                </Button>
                                                {ann.status !== "resolved" && activeProjectId ? (
                                                    <Button
                                                        size="small"
                                                        type="primary"
                                                        icon={<Check className="size-3" />}
                                                        onClick={async () => {
                                                            await updateAnnotation(activeProjectId, ann.id, { status: "resolved" });
                                                            message.success(`已通过 #${ann.id}`);
                                                        }}
                                                    >
                                                        通过
                                                    </Button>
                                                ) : null}
                                                {(ann.status === "awaiting_review" || ann.status === "resolved") && (
                                                    <Button
                                                        size="small"
                                                        icon={<RotateCcw className="size-3" />}
                                                        onClick={() => {
                                                            setRejectingId(ann.id);
                                                            setRejectText("");
                                                        }}
                                                    >
                                                        打回
                                                    </Button>
                                                )}
                                            </div>
                                            {activeProjectId ? (
                                                <Popconfirm
                                                    title={`确认删除批注 #${ann.id}？`}
                                                    description="删除后无法恢复。"
                                                    okText="删除"
                                                    cancelText="取消"
                                                    okButtonProps={{ danger: true }}
                                                    onConfirm={async () => {
                                                        await deleteAnnotation(activeProjectId, ann.id);
                                                        message.success(`已删除 #${ann.id}`);
                                                    }}
                                                >
                                                    <Button
                                                        size="small"
                                                        type="text"
                                                        danger
                                                        aria-label="删除批注"
                                                        title="删除批注"
                                                        icon={<Trash2 className="size-3.5" />}
                                                    />
                                                </Popconfirm>
                                            ) : null}
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                )}
            </div>
        </Drawer>
    );
}
