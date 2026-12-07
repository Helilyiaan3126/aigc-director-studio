import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, Expand, PanelRight, X } from "lucide-react";

import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";

export type CanvasInspectorMode = "drawer" | "stage";

type HeaderSlots = {
    metaTarget: HTMLDivElement | null;
    actionsTarget: HTMLDivElement | null;
};

const HeaderSlotsContext = createContext<HeaderSlots>({ metaTarget: null, actionsTarget: null });

export function useCanvasInspectorHeaderSlots(): HeaderSlots {
    return useContext(HeaderSlotsContext);
}

export function CanvasInspectorDrawer({
    title,
    children,
    mode,
    onModeChange,
    onClose,
}: {
    mode: CanvasInspectorMode;
    onModeChange: (next: CanvasInspectorMode) => void;
    title: string;
    children: ReactNode;
    onClose: () => void;
}) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const isStage = mode === "stage";

    const [metaTarget, setMetaTarget] = useState<HTMLDivElement | null>(null);
    const [actionsTarget, setActionsTarget] = useState<HTMLDivElement | null>(null);
    const modeButton = useRef<HTMLButtonElement>(null);

    useLayoutEffect(() => {
        const trigger = document.activeElement;
        return () => {
            if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
        };
    }, []);

    useLayoutEffect(() => {
        if (isStage) modeButton.current?.focus({ preventScroll: true });
    }, [isStage]);

    useEffect(() => {
        const escape = (event: KeyboardEvent) => {
            if (event.key === "Escape" && !event.defaultPrevented) {
                if (document.querySelector(".ant-modal-wrap:not([style*='display: none']), .ant-popover:not(.ant-popover-hidden):not([style*='display: none'])")) return;
                event.preventDefault();
                event.stopImmediatePropagation();
                if (isStage) onModeChange("drawer");
                else onClose();
            }
        };
        window.addEventListener("keydown", escape);
        return () => window.removeEventListener("keydown", escape);
    }, [isStage, onClose, onModeChange]);

    return (
        <aside
            aria-label={isStage ? "画布内拉片台" : "节点检查器"}
            data-canvas-inspector
            data-canvas-no-zoom
            data-canvas-shortcuts-ignore
            className={`absolute flex flex-col overflow-hidden rounded-2xl border shadow-2xl backdrop-blur-xl transition-[width,inset] duration-150 motion-reduce:transition-none ${
                isStage
                    ? "inset-3 z-[88]"
                    : "bottom-4 right-3 top-14 z-[85] max-w-[calc(100%-24px)]"
            }`}
            style={{
                width: isStage ? undefined : "clamp(380px, 36vw, 460px)",
                background: theme.toolbar.panel,
                borderColor: theme.toolbar.border,
                color: theme.node.text,
            }}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            onWheel={(event) => event.stopPropagation()}
        >
            <header className="flex h-11 shrink-0 items-center gap-2 border-b px-3" style={{ borderColor: theme.toolbar.border }}>
                {isStage ? (
                    <>
                        <button
                            type="button"
                            onClick={onClose}
                            className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border px-2.5 text-xs font-medium transition hover:bg-black/5 dark:hover:bg-white/10"
                            style={{ borderColor: theme.toolbar.border, color: theme.node.text }}
                        >
                            <ArrowLeft size={14} />
                            <span>返回画布</span>
                        </button>
                        <span className="h-4 w-px shrink-0 opacity-50" style={{ background: theme.toolbar.border }} />
                    </>
                ) : null}

                <strong className="min-w-0 truncate text-sm font-semibold">{title}</strong>
                <div ref={setMetaTarget} className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden" />
                <div ref={setActionsTarget} className="flex shrink-0 items-center gap-1 empty:hidden" />

                {isStage ? (
                    <button
                        type="button"
                        ref={modeButton}
                        aria-label="收起为右侧栏"
                        title="收起为右侧栏 (Esc)"
                        className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg px-2 text-xs transition-colors hover:bg-black/5 dark:hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2"
                        onClick={() => onModeChange("drawer")}
                    >
                        <PanelRight size={14} />
                        <span>收起侧栏</span>
                    </button>
                ) : (
                    <button
                        type="button"
                        aria-label="展开拉片台大屏"
                        title="画布内展开拉片台大屏"
                        className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border px-2 text-xs font-medium transition-colors hover:bg-black/5 dark:hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2"
                        style={{ borderColor: theme.toolbar.border, color: theme.node.text }}
                        onClick={() => onModeChange("stage")}
                    >
                        <Expand size={13} />
                        <span>拉片台</span>
                    </button>
                )}

                <button
                    type="button"
                    aria-label="关闭检查器"
                    title="关闭 (Esc)"
                    className="grid size-7 shrink-0 place-items-center rounded-lg transition-colors hover:bg-black/5 dark:hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2"
                    onClick={onClose}
                >
                    <X size={16} />
                </button>
            </header>
            <div className={isStage ? "min-h-0 flex-1 overflow-y-auto lg:overflow-hidden" : "thin-scrollbar min-h-0 flex-1 overflow-y-auto overscroll-contain"}>
                <HeaderSlotsContext.Provider value={{ metaTarget, actionsTarget }}>{children}</HeaderSlotsContext.Provider>
            </div>
        </aside>
    );
}
