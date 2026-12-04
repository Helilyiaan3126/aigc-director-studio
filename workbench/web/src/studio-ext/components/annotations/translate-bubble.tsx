import { useEffect, useRef, useState } from "react";
import { App, Button, Spin } from "antd";
import { Check, Copy, Languages, X } from "lucide-react";

import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import { clampMenuPosition, copyTextToClipboard } from "../../utils/clipboard";
import { detectTranslationDirection, translateTextInPlace } from "../../utils/workbench-translate";

type TranslateBubbleProps = {
    open: boolean;
    x: number;
    y: number;
    sourceText: string;
    onClose: () => void;
    onReplace?: (translatedText: string) => void;
};

export function TranslateBubble({
    open,
    x,
    y,
    sourceText,
    onClose,
    onReplace,
}: TranslateBubbleProps) {
    const { message } = App.useApp();
    const theme = canvasThemes[useThemeStore((s) => s.theme)];
    const [loading, setLoading] = useState(false);
    const [translated, setTranslated] = useState("");
    const [error, setError] = useState("");
    const containerRef = useRef<HTMLDivElement>(null);

    const targetLang = detectTranslationDirection(sourceText);

    useEffect(() => {
        if (!open || !sourceText.trim()) return;
        const controller = new AbortController();
        setLoading(true);
        setTranslated("");
        setError("");

        void translateTextInPlace(
            sourceText,
            (partial) => {
                if (!controller.signal.aborted) {
                    setTranslated(partial);
                }
            },
            controller.signal,
        )
            .then((res) => {
                if (!controller.signal.aborted) {
                    setTranslated(res.translatedText);
                }
            })
            .catch((err) => {
                if (!controller.signal.aborted) {
                    setError(err instanceof Error ? err.message : "翻译失败");
                }
            })
            .finally(() => {
                if (!controller.signal.aborted) {
                    setLoading(false);
                }
            });

        return () => controller.abort();
    }, [open, sourceText]);

    useEffect(() => {
        if (!open) return;
        const onPointerDown = (event: PointerEvent) => {
            if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
                onClose();
            }
        };
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape") onClose();
        };
        window.addEventListener("pointerdown", onPointerDown);
        window.addEventListener("keydown", onKeyDown);
        return () => {
            window.removeEventListener("pointerdown", onPointerDown);
            window.removeEventListener("keydown", onKeyDown);
        };
    }, [onClose, open]);

    if (!open) return null;

    const pos = clampMenuPosition(x, y, 360, 240);

    return (
        <div
            ref={containerRef}
            className="fixed z-[115] w-[360px] rounded-2xl border p-3 shadow-2xl"
            style={{
                left: pos.left,
                top: pos.top,
                background: theme.toolbar.panel,
                borderColor: theme.toolbar.border,
                color: theme.node.text,
            }}
            onPointerDown={(e) => e.stopPropagation()}
        >
            <div className="mb-2 flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-medium">
                    <Languages className="size-3.5" />
                    <span>{targetLang === "en" ? "原地翻译 → 英文" : "原地翻译 → 中文"}</span>
                    {loading ? <Spin size="small" /> : null}
                </div>
                <button
                    type="button"
                    onClick={onClose}
                    className="grid size-6 place-items-center rounded-md transition hover:bg-black/5 dark:hover:bg-white/10"
                    aria-label="关闭翻译气泡"
                >
                    <X className="size-3.5" />
                </button>
            </div>

            {error ? (
                <div className="rounded-lg border border-red-500/30 bg-red-500/10 p-2.5 text-xs text-red-500">
                    {error}
                </div>
            ) : (
                <div
                    className="max-h-48 overflow-y-auto whitespace-pre-wrap rounded-xl border p-2.5 text-xs leading-relaxed select-text"
                    style={{ borderColor: theme.toolbar.border }}
                >
                    {translated || (loading ? "正在翻译…" : "")}
                </div>
            )}

            <div className="mt-2.5 flex items-center justify-end gap-2">
                <Button
                    size="small"
                    icon={<Copy className="size-3" />}
                    disabled={!translated.trim()}
                    onClick={async () => {
                        await copyTextToClipboard(translated);
                        message.success("已复制译文");
                    }}
                >
                    复制译文
                </Button>
                {onReplace ? (
                    <Button
                        size="small"
                        type="primary"
                        icon={<Check className="size-3" />}
                        disabled={loading || !translated.trim()}
                        onClick={() => {
                            onReplace(translated);
                            message.success("已替换节点文本");
                            onClose();
                        }}
                    >
                        替换原文
                    </Button>
                ) : null}
            </div>
        </div>
    );
}
