import { useMemo, useState } from "react";
import { App, Button, Drawer, Empty, Input, Segmented, Tag, Tooltip } from "antd";
import { Check, Copy, LocateFixed, MessageSquareText, Pin, RotateCcw, Trash2 } from "lucide-react";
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
        <div className="inline-flex items-center gap-1">
            {showPinToggle ? (
                <Tooltip title={pinMode ? "退出图钉模式 (Esc)" : "进入图钉模式，左键直接批注 (C)"}>
                    <button
                        type="button"
                        onClick={() => setPinMode(!pinMode)}
                        className="inline-flex h-8 items-center gap-1 rounded-lg px-2 text-xs font-medium transition hover:bg-black/5 dark:hover:bg-white/10"
                        style={{
                            color: pinMode ? "#ef4444" : theme.node.text,
                            background: pinMode ? theme.toolbar.activeBg : "transparent",
                        }}
                    >
                        <Pin className="size-3.5" />
                        <span className="hidden sm:inline">{pinMode ? "批注中" : "图钉"}</span>
                    </button>
                </Tooltip>
            ) : null}
            <button
                type="button"
                onClick={() => setDrawerOpen(true)}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-xs font-medium transition hover:bg-black/5 dark:hover:bg-white/10"
                style={{ color: theme.node.text }}
                title="查看并管理批注"
            >
                <MessageSquareText className="size-3.5" />
                <span>待处理批注</span>
                <span
                    className={`inline-flex min-w-5 items-center justify-center rounded-full px-1.5 py-0.5 text-[11px] font-semibold leading-none ${
                        activeCount > 0 ? "bg-red-500 text-white" : "opacity-60"
                    }`}
                >
                    {activeCount}
                </span>
            </button>
        </div>
    );
}

const STATUS_META: Record<WorkbenchAnnotation["status"], { color: string; label: string }> = {
    pending: { color: "red", label: "待处理" },
    in_progress: { color: "orange", label: "处理中" },
    awaiting_review: { color: "blue", label: "待验收" },
    rejected: { color: "magenta", label: "打回追评" },
    resolved: { color: "green", label: "已通过" },
};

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

    const filtered = useMemo(() => {
        if (filter === "active") {
            return annotations.filter((item) => item.status !== "resolved");
        }
        return annotations.filter((item) => item.status === filter);
    }, [annotations, filter]);

    const pendingIds = useMemo(
        () =>
            annotations
                .filter((item) => item.status === "pending" || item.status === "rejected")
                .map((item) => item.id),
        [annotations],
    );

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
                    <span>工作台批注面板</span>
                    <Button
                        size="small"
                        type="primary"
                        icon={<Copy className="size-3.5" />}
                        disabled={pendingIds.length === 0}
                        onClick={async () => {
                            await copyTextToClipboard(buildAnnotationDispatchCommand(pendingIds));
                            message.success(`已复制 ${pendingIds.length} 条待处理批注派单口令`);
                        }}
                    >
                        复制待办口令 ({pendingIds.length})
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
                        { label: "全部待办", value: "active" },
                        { label: "待验收", value: "awaiting_review" },
                        { label: "已通过", value: "resolved" },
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
                                        <div className="flex items-center gap-1.5 font-semibold">
                                            <span>#{ann.id}</span>
                                            <Tag color={statusMeta.color} className="!m-0">
                                                {statusMeta.label}
                                            </Tag>
                                            {ann.mode === "direct" ? <Tag className="!m-0">直发</Tag> : null}
                                        </div>
                                        <span className="truncate opacity-60">
                                            {describeAnnotationAnchor(ann.anchor)}
                                        </span>
                                    </div>

                                    <div className="whitespace-pre-wrap leading-relaxed">{ann.content}</div>

                                    {activeProjectId && (ann.crops?.overviewRelPath || ann.crops?.cropRelPath) ? (
                                        <div className="mt-2 grid grid-cols-2 gap-2">
                                            {ann.crops?.overviewRelPath ? (
                                                <img
                                                    src={studioApi.annotationCropUrl(activeProjectId, ann.crops.overviewRelPath)}
                                                    alt="红框总览"
                                                    className="h-24 w-full rounded-lg border object-cover"
                                                />
                                            ) : null}
                                            {ann.crops?.cropRelPath ? (
                                                <img
                                                    src={studioApi.annotationCropUrl(activeProjectId, ann.crops.cropRelPath)}
                                                    alt="局部放大"
                                                    className="h-24 w-full rounded-lg border object-cover"
                                                />
                                            ) : null}
                                        </div>
                                    ) : null}

                                    {ann.agentSummary ? (
                                        <div className="mt-2 rounded-lg bg-blue-500/10 p-2 text-[11px] text-blue-600 dark:text-blue-400">
                                            Agent：{ann.agentSummary}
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
                                        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-1.5">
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
                                                <Button
                                                    size="small"
                                                    type="text"
                                                    danger
                                                    icon={<Trash2 className="size-3" />}
                                                    onClick={async () => {
                                                        await deleteAnnotation(activeProjectId, ann.id);
                                                        message.success(`已删除 #${ann.id}`);
                                                    }}
                                                />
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
