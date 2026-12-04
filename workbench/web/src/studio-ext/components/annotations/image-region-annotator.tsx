import { useEffect, useRef, useState } from "react";
import { App, Button, Input, Modal } from "antd";
import { Copy, Crop, Pin } from "lucide-react";

import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import { useAnnotationsStore } from "../../stores/use-annotations-store";
import type { WorkbenchAnnotation } from "../../types";
import { buildAnnotationDispatchCommand } from "../../utils/annotation-commands";
import { copyTextToClipboard } from "../../utils/clipboard";
import { captureImageRegionCrops, type NormalizedCropRect } from "../../utils/image-region-crop";

export type ImageRegionBaseAnchor = {
    canvasId?: string;
    nodeId?: string;
    cardId?: string;
    slotKey?: string;
    assetRelPath?: string;
    title?: string;
};

type ImageRegionAnnotatorProps = {
    open: boolean;
    projectId: string;
    canvasId?: string;
    imageSrc: string;
    baseAnchor: ImageRegionBaseAnchor | null;
    initialMode?: "staged" | "direct";
    onClose: () => void;
    onSubmitted?: (annotation: WorkbenchAnnotation, mode: "staged" | "direct") => void;
};

const DEFAULT_RECT: NormalizedCropRect = { rx: 0.35, ry: 0.35, rw: 0.3, rh: 0.3 };

export function ImageRegionAnnotator({
    open,
    projectId,
    canvasId,
    imageSrc,
    baseAnchor,
    initialMode = "staged",
    onClose,
    onSubmitted,
}: ImageRegionAnnotatorProps) {
    const { message } = App.useApp();
    const theme = canvasThemes[useThemeStore((s) => s.theme)];
    const createAnnotation = useAnnotationsStore((s) => s.createAnnotation);

    const [rect, setRect] = useState<NormalizedCropRect>(DEFAULT_RECT);
    const [content, setContent] = useState("");
    const [submitting, setSubmitting] = useState(false);
    const [dragging, setDragging] = useState(false);

    const stageRef = useRef<HTMLDivElement>(null);
    const dragStartRef = useRef<{ x: number; y: number } | null>(null);

    useEffect(() => {
        if (!open) return;
        setRect(DEFAULT_RECT);
        setContent("");
        setDragging(false);
    }, [open, imageSrc]);

    const toNormPoint = (clientX: number, clientY: number) => {
        const el = stageRef.current;
        if (!el) return { x: 0.5, y: 0.5 };
        const box = el.getBoundingClientRect();
        const x = Math.min(1, Math.max(0, (clientX - box.left) / Math.max(1, box.width)));
        const y = Math.min(1, Math.max(0, (clientY - box.top) / Math.max(1, box.height)));
        return { x, y };
    };

    const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        const pt = toNormPoint(e.clientX, e.clientY);
        dragStartRef.current = pt;
        setDragging(true);
        setRect({ rx: pt.x, ry: pt.y, rw: 0.01, rh: 0.01 });
    };

    const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
        if (!dragging || !dragStartRef.current) return;
        const pt = toNormPoint(e.clientX, e.clientY);
        const sx = dragStartRef.current.x;
        const sy = dragStartRef.current.y;
        setRect({
            rx: Math.min(sx, pt.x),
            ry: Math.min(sy, pt.y),
            rw: Math.max(0.01, Math.abs(pt.x - sx)),
            rh: Math.max(0.01, Math.abs(pt.y - sy)),
        });
    };

    const handlePointerUp = () => {
        if (!dragging || !dragStartRef.current) return;
        const sx = dragStartRef.current.x;
        const sy = dragStartRef.current.y;
        dragStartRef.current = null;
        setDragging(false);
        setRect((prev) => {
            if (prev.rw < 0.025 && prev.rh < 0.025) {
                const size = 0.16;
                const rx = Math.min(1 - size, Math.max(0, sx - size / 2));
                const ry = Math.min(1 - size, Math.max(0, sy - size / 2));
                return { rx, ry, rw: size, rh: size };
            }
            return prev;
        });
    };

    const submit = async (mode: "staged" | "direct") => {
        const trimmed = content.trim();
        if (!trimmed || !baseAnchor || submitting) return;
        setSubmitting(true);
        try {
            let cropData: {
                overviewPngBase64?: string;
                cropPngBase64?: string;
                naturalWidth?: number;
                naturalHeight?: number;
                pixelBox?: { x: number; y: number; w: number; h: number };
            } = {};
            try {
                cropData = await captureImageRegionCrops({
                    imageSrc,
                    rect,
                    label: baseAnchor.title || baseAnchor.slotKey || "局部批注",
                });
            } catch {
                message.warning("跨域限制未能导出局部放大图，已保存归一化框选坐标");
            }

            const created = await createAnnotation(projectId, {
                canvasId: canvasId || baseAnchor.canvasId,
                anchor: {
                    kind: "image_region",
                    ...(baseAnchor.canvasId || canvasId ? { canvasId: baseAnchor.canvasId || canvasId } : {}),
                    ...(baseAnchor.nodeId ? { nodeId: baseAnchor.nodeId } : {}),
                    ...(baseAnchor.cardId ? { cardId: baseAnchor.cardId } : {}),
                    ...(baseAnchor.slotKey ? { slotKey: baseAnchor.slotKey } : {}),
                    ...(baseAnchor.assetRelPath ? { assetRelPath: baseAnchor.assetRelPath } : {}),
                    rect,
                },
                content: trimmed,
                mode,
                ...cropData,
            });

            if (mode === "direct") {
                const cmd = buildAnnotationDispatchCommand([created.id]);
                await copyTextToClipboard(cmd);
                message.success(`已生成局部裁图批注 #${created.id} 并复制派单口令`);
            } else {
                message.success(`已暂存局部裁图批注 #${created.id}`);
            }
            onSubmitted?.(created, mode);
            onClose();
        } catch (err) {
            message.error(err instanceof Error ? err.message : "提交局部批注失败");
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <Modal
            open={open}
            onCancel={onClose}
            footer={null}
            centered
            width={720}
            title={
                <div className="flex items-center gap-2 text-sm font-medium">
                    <Crop className="size-4 text-red-500" />
                    <span>框选图片局部并批注{baseAnchor?.title ? ` · ${baseAnchor.title}` : ""}</span>
                </div>
            }
        >
            <div className="space-y-3 pt-1">
                <div className="flex items-center justify-between text-xs opacity-70">
                    <span>在图片上左键拖拽画红框（或单击自动定位），保存后将自动导出红框总览图与局部放大图供 AI 识图</span>
                    <span>
                        {Math.round(rect.rw * 100)}% × {Math.round(rect.rh * 100)}%
                    </span>
                </div>

                <div
                    className="flex items-center justify-center overflow-hidden rounded-xl border p-2"
                    style={{ borderColor: theme.toolbar.border, background: theme.canvas.background }}
                >
                    <div
                        ref={stageRef}
                        className="relative inline-block cursor-crosshair select-none overflow-hidden rounded"
                        onPointerDown={handlePointerDown}
                        onPointerMove={handlePointerMove}
                        onPointerUp={handlePointerUp}
                    >
                        <img
                            src={imageSrc}
                            alt={baseAnchor?.title || "局部批注目标"}
                            draggable={false}
                            className="block max-h-[52vh] max-w-full object-contain"
                        />
                        <div
                            className="pointer-events-none absolute border-2 border-red-500 bg-red-500/10"
                            style={{
                                left: `${rect.rx * 100}%`,
                                top: `${rect.ry * 100}%`,
                                width: `${rect.rw * 100}%`,
                                height: `${rect.rh * 100}%`,
                            }}
                        >
                            <span className="absolute -top-5 left-0 rounded bg-red-500 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-white">
                                批注区
                            </span>
                        </div>
                    </div>
                </div>

                <Input.TextArea
                    autoFocus
                    rows={3}
                    value={content}
                    onChange={(e) => setContent(e.target.value)}
                    placeholder="描述框内需要调整的细节（例如：人物右手多了一根手指、窗框透视歪斜）"
                    onKeyDown={(e) => {
                        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                            e.preventDefault();
                            void submit("direct");
                            return;
                        }
                        if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                            e.preventDefault();
                            void submit(initialMode);
                        }
                    }}
                />

                <div className="flex items-center justify-end gap-2">
                    <Button onClick={onClose}>取消</Button>
                    <Button
                        type={initialMode === "staged" ? "primary" : "default"}
                        icon={<Pin className="size-3.5" />}
                        loading={submitting}
                        disabled={!content.trim()}
                        onClick={() => void submit("staged")}
                    >
                        暂存局部批注
                    </Button>
                    <Button
                        type={initialMode === "direct" ? "primary" : "default"}
                        icon={<Copy className="size-3.5" />}
                        loading={submitting}
                        disabled={!content.trim()}
                        onClick={() => void submit("direct")}
                    >
                        框选并复制派单口令
                    </Button>
                </div>
            </div>
        </Modal>
    );
}
