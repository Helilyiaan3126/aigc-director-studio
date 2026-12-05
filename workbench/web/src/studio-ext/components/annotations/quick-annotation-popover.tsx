import { useEffect, useRef, useState } from "react";
import { App, Button, Input } from "antd";
import { Copy, Pin, Send, X } from "lucide-react";

import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import { useAnnotationsStore } from "../../stores/use-annotations-store";
import type { AnnotationAnchor, WorkbenchAnnotation } from "../../types";
import { buildAnnotationDispatchCommand, describeAnnotationAnchor } from "../../utils/annotation-commands";
import { clampMenuPosition, copyTextToClipboard } from "../../utils/clipboard";

type QuickAnnotationPopoverProps = {
    open: boolean;
    x: number;
    y: number;
    projectId: string;
    canvasId?: string;
    anchor: AnnotationAnchor | null;
    initialMode?: "staged" | "direct";
    onClose: () => void;
    onSubmitted?: (annotation: WorkbenchAnnotation, mode: "staged" | "direct") => void;
};

export function QuickAnnotationPopover({
    open,
    x,
    y,
    projectId,
    canvasId,
    anchor,
    initialMode = "staged",
    onClose,
    onSubmitted,
}: QuickAnnotationPopoverProps) {
    const { message } = App.useApp();
    const theme = canvasThemes[useThemeStore((s) => s.theme)];
    const createAnnotation = useAnnotationsStore((s) => s.createAnnotation);
    const [content, setContent] = useState("");
    const [submitting, setSubmitting] = useState(false);
    const containerRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!open) return;
        setContent("");
    }, [open, anchor]);

    useEffect(() => {
        if (!open) return;
        const onPointerDown = (event: PointerEvent) => {
            if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
                onClose();
            }
        };
        window.addEventListener("pointerdown", onPointerDown);
        return () => window.removeEventListener("pointerdown", onPointerDown);
    }, [onClose, open]);

    if (!open || !anchor) return null;

    const pos = clampMenuPosition(x, y, 320, 210);

    const submit = async (mode: "staged" | "direct") => {
        const trimmed = content.trim();
        if (!trimmed || submitting) return;
        setSubmitting(true);
        try {
            const created = await createAnnotation(projectId, {
                canvasId,
                anchor,
                content: trimmed,
                mode,
            });
            if (mode === "direct") {
                const cmd = buildAnnotationDispatchCommand([created.id]);
                await copyTextToClipboard(cmd);
                message.success(`已创建批注 #${created.id} 并复制派单口令`);
            } else {
                message.success(`已暂存批注 #${created.id}`);
            }
            onSubmitted?.(created, mode);
            onClose();
        } catch (err) {
            message.error(err instanceof Error ? err.message : "创建批注失败");
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <div
            data-annotation-floating
            ref={containerRef}
            className="fixed z-[110] w-80 rounded-2xl border p-3 shadow-2xl"
            style={{
                left: pos.left,
                top: pos.top,
                background: theme.toolbar.panel,
                borderColor: theme.toolbar.border,
                color: theme.node.text,
            }}
            onPointerDown={(e) => e.stopPropagation()}
            onContextMenu={(e) => e.stopPropagation()}
        >
            <div className="mb-2 flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5 text-xs font-medium opacity-80">
                    <Pin className="size-3.5 shrink-0" />
                    <span className="truncate">{describeAnnotationAnchor(anchor)}</span>
                </div>
                <button
                    type="button"
                    onClick={onClose}
                    className="grid size-6 place-items-center rounded-md transition hover:bg-black/5 dark:hover:bg-white/10"
                    aria-label="关闭批注输入框"
                >
                    <X className="size-3.5" />
                </button>
            </div>
            {anchor.kind === "text_selection" && (
                <blockquote className="mb-2 line-clamp-3 whitespace-pre-wrap break-words border-l-2 border-amber-500 pl-2 text-xs">{anchor.selectedText}</blockquote>
            )}
            <Input.TextArea
                autoFocus
                rows={3}
                value={content}
                onChange={(e) => setContent(e.target.value)}
                placeholder={
                    initialMode === "direct"
                        ? "输入批注内容，回车提交（Ctrl+Enter 直接复制派单口令）"
                        : "输入批注内容，Enter 暂存，Ctrl+Enter 存并复制口令"
                }
                onKeyDown={(e) => {
                    if (e.key === "Escape") {
                        e.preventDefault();
                        onClose();
                        return;
                    }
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
            <div className="mt-2.5 flex items-center justify-end gap-2">
                <Button
                    size="small"
                    type={initialMode === "staged" ? "primary" : "default"}
                    loading={submitting}
                    disabled={!content.trim()}
                    onClick={() => void submit("staged")}
                >
                    暂存批注
                </Button>
                <Button
                    size="small"
                    type={initialMode === "direct" ? "primary" : "default"}
                    icon={initialMode === "direct" ? <Copy className="size-3" /> : <Send className="size-3" />}
                    loading={submitting}
                    disabled={!content.trim()}
                    onClick={() => void submit("direct")}
                >
                    存并复制口令
                </Button>
            </div>
        </div>
    );
}
