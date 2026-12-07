import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";

type ScreeningDeskSplitProps = {
    storageKeyPrefix?: string;
    defaultLeftPercent?: number;
    defaultTopLeftPercent?: number;
    topLeft: ReactNode;
    bottomLeft: ReactNode;
    right: ReactNode;
};

function readStoredPercent(key: string, fallback: number, min: number, max: number): number {
    try {
        const raw = Number(window.localStorage.getItem(key));
        if (Number.isFinite(raw) && raw >= min && raw <= max) return raw;
    } catch {
        // ignore storage errors
    }
    return fallback;
}

function writeStoredPercent(key: string, value: number) {
    try {
        window.localStorage.setItem(key, String(Math.round(value * 10) / 10));
    } catch {
        // ignore storage errors
    }
}

export function ScreeningDeskSplit({
    storageKeyPrefix = "studio-screening-desk",
    defaultLeftPercent = 50,
    defaultTopLeftPercent = 54,
    topLeft,
    bottomLeft,
    right,
}: ScreeningDeskSplitProps) {
    const rootRef = useRef<HTMLDivElement>(null);
    const leftColRef = useRef<HTMLDivElement>(null);

    const leftKey = `${storageKeyPrefix}:left`;
    const topKey = `${storageKeyPrefix}:top`;

    const [leftPercent, setLeftPercent] = useState(() => readStoredPercent(leftKey, defaultLeftPercent, 32, 68));
    const [topPercent, setTopPercent] = useState(() => readStoredPercent(topKey, defaultTopLeftPercent, 32, 76));
    const [draggingAxis, setDraggingAxis] = useState<"col" | "row" | null>(null);

    const dragCleanup = useRef<(() => void) | null>(null);
    useEffect(() => () => dragCleanup.current?.(), []);

    useEffect(() => {
        if (!draggingAxis) return;
        const prevCursor = document.body.style.cursor;
        const prevSelect = document.body.style.userSelect;
        document.body.style.cursor = draggingAxis === "col" ? "col-resize" : "row-resize";
        document.body.style.userSelect = "none";
        return () => {
            document.body.style.cursor = prevCursor;
            document.body.style.userSelect = prevSelect;
        };
    }, [draggingAxis]);

    function separator(axis: "col" | "row") {
        const column = axis === "col";
        const value = column ? leftPercent : topPercent;
        const max = column ? 68 : 76;
        const initial = column ? defaultLeftPercent : defaultTopLeftPercent;
        const setValue = column ? setLeftPercent : setTopPercent;
        const key = column ? leftKey : topKey;
        const clamp = (n: number) => Math.max(32, Math.min(max, n));
        function commit(n: number) {
            setValue(n);
            writeStoredPercent(key, n);
        }
        function onKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
            let next = value;
            const step = event.shiftKey ? 5 : 2;
            if (event.key === (column ? "ArrowLeft" : "ArrowUp")) next -= step;
            else if (event.key === (column ? "ArrowRight" : "ArrowDown")) next += step;
            else if (event.key === "Home") next = 32;
            else if (event.key === "End") next = max;
            else if (event.key === "Enter" || event.key === "0") next = initial;
            else return;
            event.preventDefault();
            event.stopPropagation();
            commit(clamp(next));
        }
        function onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
            const rect = (column ? rootRef : leftColRef).current?.getBoundingClientRect();
            if (event.button !== 0 || !rect || dragCleanup.current) return;
            event.preventDefault();
            event.stopPropagation();
            const handle = event.currentTarget;
            const id = event.pointerId;
            handle.setPointerCapture(id);
            setDraggingAxis(axis);
            let latest = value;
            let frame: number | undefined;
            function update(e: PointerEvent) {
                if (id !== e.pointerId || !rect) return;
                const size = column ? rect.width : rect.height;
                if (size > 0) latest = clamp(100 * (column ? e.clientX - rect.left : e.clientY - rect.top) / size);
            }
            function move(e: PointerEvent) {
                if (id !== e.pointerId) return;
                update(e);
                frame ??= requestAnimationFrame(() => { frame = undefined; setValue(latest); });
            }
            function cleanup() {
                if (frame !== undefined) cancelAnimationFrame(frame);
                handle.removeEventListener("pointermove", move);
                handle.removeEventListener("pointerup", finish);
                handle.removeEventListener("pointercancel", finish);
                dragCleanup.current = null;
            }
            function finish(e: PointerEvent) {
                if (id !== e.pointerId) return;
                if (e.type === "pointerup") update(e);
                cleanup();
                commit(latest);
                setDraggingAxis(null);
            }
            dragCleanup.current = cleanup;
            handle.addEventListener("pointermove", move);
            handle.addEventListener("pointerup", finish);
            handle.addEventListener("pointercancel", finish);
        }
        return (
            <div role="separator" tabIndex={0} aria-label={column ? "拉片区宽度" : "监看窗高度"}
                aria-orientation={column ? "vertical" : "horizontal"}
                aria-valuemin={32} aria-valuemax={max} aria-valuenow={Math.round(value)}
                onKeyDown={onKeyDown} onDoubleClick={() => commit(initial)} onPointerDown={onPointerDown}
                className={`group relative z-10 hidden shrink-0 touch-none select-none items-center justify-center focus-visible:outline-none focus-visible:ring-2 lg:flex ${column ? "-mx-[4.5px] w-[10px] cursor-col-resize" : "-my-[4.5px] h-[10px] cursor-row-resize"}`}>
                <span className={`absolute bg-border ${column ? "h-full w-px" : "h-px w-full"}`} />
                <span className={`relative rounded-full bg-current group-hover:opacity-60 group-focus-visible:opacity-60 ${column ? "h-10 w-1" : "h-1 w-10"} ${draggingAxis === axis ? "opacity-60" : "opacity-0"}`} />
            </div>
        );
    }

    const splitVars = {
        "--desk-left": `${leftPercent}%`,
        "--desk-top": `${topPercent}%`,
    } as CSSProperties;

    return (
        <div
            ref={rootRef}
            style={splitVars}
            className="flex min-h-0 flex-1 flex-col gap-3 lg:h-full lg:flex-row lg:gap-0 lg:overflow-hidden"
        >
            {/* Left Column: Fixed Top Screening Monitor + Draggable Splitter + Scrollable Bottom Reference Slots */}
            <div
                ref={leftColRef}
                className="flex min-h-0 min-w-0 flex-col gap-3 lg:h-full lg:w-[var(--desk-left)] lg:shrink-0 lg:gap-0 lg:overflow-hidden"
            >
                <div className="thin-scrollbar min-h-0 overflow-y-auto p-3 lg:h-[var(--desk-top)] lg:shrink-0">
                    {topLeft}
                </div>

                {separator("row")}

                <div className="thin-scrollbar min-h-0 flex-1 overflow-y-auto overscroll-contain p-3.5">
                    {bottomLeft}
                </div>
            </div>

            {separator("col")}

            {/* Right Column: Prompt Editor + Model + Params (independently scrollable) */}
            <div className="min-h-0 min-w-0 flex-1 lg:h-full lg:overflow-hidden">
                {right}
            </div>
        </div>
    );
}
