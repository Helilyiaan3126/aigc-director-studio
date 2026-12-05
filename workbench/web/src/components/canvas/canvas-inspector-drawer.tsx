import { useEffect, type ReactNode } from "react";
import { Maximize2, Minimize2, X } from "lucide-react";

import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";

export function CanvasInspectorDrawer({ title, children, wide, onToggleWidth, onClose }: { wide: boolean; onToggleWidth: () => void; title: string; children: ReactNode; onClose: () => void }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    useEffect(() => {
        const escape = (event: KeyboardEvent) => {
            if (event.key === "Escape" && !event.defaultPrevented) onClose();
        };
        window.addEventListener("keydown", escape);
        return () => window.removeEventListener("keydown", escape);
    }, [onClose]);
    return (
        <aside
            aria-label="节点检查器"
            data-canvas-no-zoom
            data-canvas-shortcuts-ignore
            className="absolute right-3 top-14 bottom-4 z-[85] flex max-w-[calc(100%-24px)] flex-col overflow-hidden rounded-2xl border shadow-2xl backdrop-blur transition-[width] duration-150 motion-reduce:transition-none"
            style={{
                width: wide ? 760 : 480,
                background: theme.toolbar.panel,
                borderColor: theme.toolbar.border,
                color: theme.node.text,
            }}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            onWheel={(event) => event.stopPropagation()}
        >
            <header className="flex items-center gap-2 border-b px-4 py-3" style={{ borderColor: theme.toolbar.border }}>
                <strong className="mr-auto truncate text-sm font-semibold">{title}</strong>
                <button
                    type="button"
                    aria-label={wide ? "收回 480px" : "加宽到 760px"}
                    title={wide ? "收回 480px" : "加宽到 760px"}
                    className="grid size-7 shrink-0 place-items-center rounded-lg transition-colors hover:bg-black/5 dark:hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2"
                    onClick={onToggleWidth}
                >
                    {wide ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
                </button>
                <button
                    type="button"
                    aria-label="关闭检查器"
                    title="关闭检查器 (Esc)"
                    className="grid size-7 shrink-0 place-items-center rounded-lg transition-colors hover:bg-black/5 dark:hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2"
                    onClick={onClose}
                >
                    <X size={16} />
                </button>
            </header>
            <div className="thin-scrollbar min-h-0 flex-1 overflow-y-auto overscroll-contain">{children}</div>
        </aside>
    );
}
