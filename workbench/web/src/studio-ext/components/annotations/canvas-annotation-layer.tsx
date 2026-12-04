import { useState } from "react";
import { App, Button, Input } from "antd";
import { Check, Copy, RotateCcw, Trash2, X } from "lucide-react";

import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import type { CanvasNodeData } from "@/types/canvas";
import { studioApi } from "../../api";
import { useAnnotationsStore } from "../../stores/use-annotations-store";
import type { WorkbenchAnnotation } from "../../types";
import { buildAnnotationDispatchCommand, describeAnnotationAnchor } from "../../utils/annotation-commands";
import { copyTextToClipboard } from "../../utils/clipboard";

type CanvasAnnotationLayerProps = {
    projectId: string | null;
    canvasId: string;
    nodes: CanvasNodeData[];
    scale: number;
};

const STATUS_COLORS: Record<WorkbenchAnnotation["status"], { bg: string; label: string }> = {
    pending: { bg: "#ef4444", label: "待处理" },
    in_progress: { bg: "#f59e0b", label: "处理中" },
    awaiting_review: { bg: "#3b82f6", label: "待验收" },
    rejected: { bg: "#e11d48", label: "打回追评" },
    resolved: { bg: "#22c55e", label: "已通过" },
};

export function CanvasAnnotationLayer({
    projectId,
    canvasId,
    nodes,
    scale,
}: CanvasAnnotationLayerProps) {
    const { message } = App.useApp();
    const theme = canvasThemes[useThemeStore((s) => s.theme)];
    const annotations = useAnnotationsStore((s) => s.annotations);
    const showResolved = useAnnotationsStore((s) => s.showResolved);
    const focusedAnnotationId = useAnnotationsStore((s) => s.focusedAnnotationId);
    const setFocusedAnnotationId = useAnnotationsStore((s) => s.setFocusedAnnotationId);
    const highlightedNodeIds = useAnnotationsStore((s) => s.highlightedNodeIds);
    const updateAnnotation = useAnnotationsStore((s) => s.updateAnnotation);
    const deleteAnnotation = useAnnotationsStore((s) => s.deleteAnnotation);

    const [rejectingId, setRejectingId] = useState<string | null>(null);
    const [rejectMessage, setRejectMessage] = useState("");
    const [busyId, setBusyId] = useState<string | null>(null);

    const nodeMap = new Map(nodes.map((node) => [node.id, node]));
    const highlightSet = new Set(highlightedNodeIds);

    const visibleAnnotations = annotations.filter((ann) => {
        if (ann.canvasId !== canvasId) return false;
        if (!showResolved && ann.status === "resolved") return false;
        return true;
    });

    const inverseScale = 1 / Math.max(0.2, scale);

    const resolvePinCoords = (ann: WorkbenchAnnotation): { x: number; y: number } | null => {
        const anchor = ann.anchor;
        if (anchor.kind === "canvas_point") {
            return { x: anchor.x, y: anchor.y };
        }
        if ("nodeId" in anchor && anchor.nodeId) {
            const node = nodeMap.get(anchor.nodeId);
            if (!node) return null;
            if (anchor.kind === "image_region") {
                return {
                    x: node.position.x + anchor.rect.rx * node.width,
                    y: node.position.y + anchor.rect.ry * node.height,
                };
            }
            return {
                x: node.position.x + node.width - 10,
                y: node.position.y - 10,
            };
        }
        return null;
    };

    return (
        <>
            {/* Soft highlight glow around Agent-modified nodes */}
            {nodes
                .filter((node) => highlightSet.has(node.id))
                .map((node) => (
                    <div
                        key={`agent-glow-${node.id}`}
                        className="pointer-events-none absolute z-[35] rounded-3xl border-2 border-blue-500 animate-pulse"
                        style={{
                            left: node.position.x - 6,
                            top: node.position.y - 6,
                            width: node.width + 12,
                            height: node.height + 12,
                            boxShadow: "0 0 0 4px rgba(59,130,246,0.22)",
                        }}
                    />
                ))}

            {/* Image-region red bounding boxes in canvas world coordinates */}
            {visibleAnnotations.map((ann) => {
                if (ann.anchor.kind !== "image_region" || !ann.anchor.nodeId) return null;
                const node = nodeMap.get(ann.anchor.nodeId);
                if (!node) return null;
                const r = ann.anchor.rect;
                return (
                    <div
                        key={`region-box-${ann.id}`}
                        className="pointer-events-none absolute z-[38] rounded border-2 border-dashed border-red-500 bg-red-500/10"
                        style={{
                            left: node.position.x + r.rx * node.width,
                            top: node.position.y + r.ry * node.height,
                            width: Math.max(8, r.rw * node.width),
                            height: Math.max(8, r.rh * node.height),
                        }}
                    />
                );
            })}

            {/* Counter-scaled pins + inline review popovers */}
            {visibleAnnotations.map((ann) => {
                const coords = resolvePinCoords(ann);
                if (!coords) return null;
                const badge = STATUS_COLORS[ann.status];
                const isOpen = focusedAnnotationId === ann.id;
                const hasCrops = Boolean(projectId && (ann.crops?.overviewRelPath || ann.crops?.cropRelPath));

                return (
                    <div
                        key={`pin-${ann.id}`}
                        className="absolute"
                        style={{
                            left: coords.x,
                            top: coords.y,
                            zIndex: isOpen ? 90 : 45,
                            transform: `scale(${inverseScale})`,
                            transformOrigin: "top left",
                        }}
                        onMouseDown={(e) => e.stopPropagation()}
                        onPointerDown={(e) => e.stopPropagation()}
                    >
                        <button
                            type="button"
                            onClick={() => setFocusedAnnotationId(isOpen ? null : ann.id)}
                            className="inline-flex h-6 items-center gap-1 rounded-full px-2 text-[11px] font-semibold text-white shadow-md transition hover:scale-105"
                            style={{ background: badge.bg }}
                            title={`${ann.id} · ${ann.content}`}
                        >
                            <span>#{ann.id}</span>
                        </button>

                        {isOpen ? (
                            <div
                                className="mt-1.5 w-72 rounded-2xl border p-3 text-xs shadow-2xl"
                                style={{
                                    background: theme.toolbar.panel,
                                    borderColor: theme.toolbar.border,
                                    color: theme.node.text,
                                }}
                            >
                                <div className="mb-1.5 flex items-center justify-between gap-2">
                                    <div className="flex items-center gap-1.5 font-semibold">
                                        <span>#{ann.id}</span>
                                        <span
                                            className="rounded px-1.5 py-0.5 text-[10px] text-white"
                                            style={{ background: badge.bg }}
                                        >
                                            {badge.label}
                                        </span>
                                    </div>
                                    <button
                                        type="button"
                                        onClick={() => setFocusedAnnotationId(null)}
                                        className="grid size-5 place-items-center rounded hover:bg-black/5 dark:hover:bg-white/10"
                                    >
                                        <X className="size-3" />
                                    </button>
                                </div>

                                <div className="mb-1 text-[11px] opacity-65">
                                    {describeAnnotationAnchor(ann.anchor)}
                                </div>
                                <div className="whitespace-pre-wrap rounded-lg border p-2 leading-relaxed" style={{ borderColor: theme.toolbar.border }}>
                                    {ann.content}
                                </div>

                                {hasCrops && projectId ? (
                                    <div className="mt-2 grid grid-cols-2 gap-1.5">
                                        {ann.crops?.overviewRelPath ? (
                                            <img
                                                src={studioApi.annotationCropUrl(projectId, ann.crops.overviewRelPath)}
                                                alt="红框总览"
                                                className="h-20 w-full rounded border object-cover"
                                                style={{ borderColor: theme.toolbar.border }}
                                            />
                                        ) : null}
                                        {ann.crops?.cropRelPath ? (
                                            <img
                                                src={studioApi.annotationCropUrl(projectId, ann.crops.cropRelPath)}
                                                alt="局部放大"
                                                className="h-20 w-full rounded border object-cover"
                                                style={{ borderColor: theme.toolbar.border }}
                                            />
                                        ) : null}
                                    </div>
                                ) : null}

                                {ann.agentSummary ? (
                                    <div className="mt-2 rounded-lg border border-blue-500/30 bg-blue-500/10 p-2 text-[11px]">
                                        <div className="font-semibold text-blue-500">Agent 处理说明</div>
                                        <div className="mt-0.5 whitespace-pre-wrap">{ann.agentSummary}</div>
                                    </div>
                                ) : null}

                                {ann.replies?.length ? (
                                    <div className="mt-2 max-h-24 space-y-1 overflow-y-auto text-[11px]">
                                        {ann.replies.map((r) => (
                                            <div key={r.id} className="rounded px-2 py-1 opacity-85" style={{ background: theme.node.fill }}>
                                                <span className="font-semibold">{r.author === "user" ? "我：" : "Agent："}</span>
                                                <span>{r.message}</span>
                                            </div>
                                        ))}
                                    </div>
                                ) : null}

                                {rejectingId === ann.id ? (
                                    <div className="mt-2 space-y-1.5">
                                        <Input.TextArea
                                            autoFocus
                                            rows={2}
                                            value={rejectMessage}
                                            onChange={(e) => setRejectMessage(e.target.value)}
                                            placeholder="说明哪里还不够好，打回给 Agent 追改"
                                        />
                                        <div className="flex justify-end gap-1.5">
                                            <Button size="small" onClick={() => setRejectingId(null)}>
                                                取消
                                            </Button>
                                            <Button
                                                size="small"
                                                type="primary"
                                                danger
                                                loading={busyId === ann.id}
                                                disabled={!rejectMessage.trim() || !projectId}
                                                onClick={async () => {
                                                    if (!projectId) return;
                                                    setBusyId(ann.id);
                                                    try {
                                                        await updateAnnotation(projectId, ann.id, {
                                                            status: "rejected",
                                                            reply: { author: "user", message: rejectMessage.trim() },
                                                        });
                                                        setRejectingId(null);
                                                        setRejectMessage("");
                                                        message.success(`已打回批注 #${ann.id}`);
                                                    } finally {
                                                        setBusyId(null);
                                                    }
                                                }}
                                            >
                                                确认打回
                                            </Button>
                                        </div>
                                    </div>
                                ) : (
                                    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-1.5">
                                        <div className="flex items-center gap-1">
                                            <Button
                                                size="small"
                                                icon={<Copy className="size-3" />}
                                                onClick={async () => {
                                                    await copyTextToClipboard(buildAnnotationDispatchCommand([ann.id]));
                                                    message.success(`已复制批注 #${ann.id} 派单口令`);
                                                }}
                                            >
                                                口令
                                            </Button>
                                            {ann.status !== "resolved" && projectId ? (
                                                <Button
                                                    size="small"
                                                    type="primary"
                                                    icon={<Check className="size-3" />}
                                                    loading={busyId === ann.id}
                                                    onClick={async () => {
                                                        setBusyId(ann.id);
                                                        try {
                                                            await updateAnnotation(projectId, ann.id, { status: "resolved" });
                                                            message.success(`批注 #${ann.id} 已验收通过`);
                                                        } finally {
                                                            setBusyId(null);
                                                        }
                                                    }}
                                                >
                                                    通过
                                                </Button>
                                            ) : null}
                                            {ann.status === "awaiting_review" || ann.status === "resolved" ? (
                                                <Button
                                                    size="small"
                                                    icon={<RotateCcw className="size-3" />}
                                                    onClick={() => {
                                                        setRejectingId(ann.id);
                                                        setRejectMessage("");
                                                    }}
                                                >
                                                    打回
                                                </Button>
                                            ) : null}
                                        </div>
                                        {projectId ? (
                                            <Button
                                                size="small"
                                                type="text"
                                                danger
                                                icon={<Trash2 className="size-3" />}
                                                loading={busyId === ann.id}
                                                onClick={async () => {
                                                    setBusyId(ann.id);
                                                    try {
                                                        await deleteAnnotation(projectId, ann.id);
                                                        message.success(`已删除批注 #${ann.id}`);
                                                    } finally {
                                                        setBusyId(null);
                                                    }
                                                }}
                                            />
                                        ) : null}
                                    </div>
                                )}
                            </div>
                        ) : null}
                    </div>
                );
            })}
        </>
    );
}
