import { AnnotationActions } from "./annotation-actions";
import { X } from "lucide-react";

import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import type { CanvasNodeData } from "@/types/canvas";
import { studioApi } from "../../api";
import { useAnnotationsStore } from "../../stores/use-annotations-store";
import type { WorkbenchAnnotation } from "../../types";
import { isAnnotationDone, describeAnnotationAnchor } from "../../utils/annotation-commands";

type CanvasAnnotationLayerProps = {
    projectId: string | null;
    canvasId: string;
    nodes: CanvasNodeData[];
    scale: number;
};

export function CanvasAnnotationLayer({
    projectId,
    canvasId,
    nodes,
    scale,
}: CanvasAnnotationLayerProps) {
    const theme = canvasThemes[useThemeStore((s) => s.theme)];
    const annotations = useAnnotationsStore((s) => s.annotations);
    const showResolved = useAnnotationsStore((s) => s.showResolved);
    const focusedAnnotationId = useAnnotationsStore((s) => s.focusedAnnotationId);
    const setFocusedAnnotationId = useAnnotationsStore((s) => s.setFocusedAnnotationId);
    const highlightedNodeIds = useAnnotationsStore((s) => s.highlightedNodeIds);
    const nodeMap = new Map(nodes.map((node) => [node.id, node]));
    const highlightSet = new Set(highlightedNodeIds);

    const visibleAnnotations = annotations.filter((ann) => {
        if (ann.canvasId !== canvasId) return false;
        if (!showResolved && isAnnotationDone(ann.status)) return false;
        return true;
    });

    const inverseScale = 1 / Math.max(0.2, scale);

    const pinsAtPosition = new Map<string, number>();
    const resolvePinCoords = (ann: WorkbenchAnnotation): { x: number; y: number } | null => {
        const anchor = ann.anchor;
        if (anchor.kind === "canvas_point") {
            return { x: anchor.x, y: anchor.y };
        }
        if ("nodeId" in anchor && anchor.nodeId) {
            const node = nodeMap.get(anchor.nodeId);
            if (!node) return null;
            const x = anchor.kind === "image_region" ? anchor.rect.rx * node.width : node.width - 10;
            const y = anchor.kind === "image_region" ? anchor.rect.ry * node.height : -10;
            const positionKey = `${node.id}:${x}:${y}`;
            const index = pinsAtPosition.get(positionKey) ?? 0;
            pinsAtPosition.set(positionKey, index + 1);
            return { x: node.position.x + x, y: node.position.y + y + index * 26 * inverseScale };
        }
        return null;
    };

    return (
        <>
            {nodes
                .filter((node) => highlightSet.has(node.id))
                .map((node) => (
                    <div
                        key={`agent-glow-${node.id}`}
                        className="pointer-events-none absolute z-[35] rounded-3xl border-2 border-blue-500/80"
                        style={{
                            left: node.position.x - 6,
                            top: node.position.y - 6,
                            width: node.width + 12,
                            height: node.height + 12,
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
                const badge = isAnnotationDone(ann.status) ? { bg: "#22c55e", label: "已完成" } : { bg: "#ef4444", label: "未处理" };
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

                                {projectId && <AnnotationActions projectId={projectId} annotation={ann} />}
                            </div>
                        ) : null}
                    </div>
                );
            })}
        </>
    );
}
