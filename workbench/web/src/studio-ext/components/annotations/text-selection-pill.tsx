import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { AnnotationAnchor } from "../../types";
import { captureTextSelectionFromEvent, type CapturedText } from "../../utils/text-selection-capture";
import { clampMenuPosition } from "../../utils/clipboard";

type Props = {
    onAnnotate: (anchor: AnnotationAnchor, x: number, y: number) => void;
    onTranslate: (text: string, x: number, y: number) => void;
    onCheckForbidden: (text: string) => void;
};

export function TextSelectionPill({ onAnnotate, onTranslate, onCheckForbidden }: Props) {
    const [selection, setSelection] = useState<CapturedText | null>(null);
    useEffect(() => {
        const dismiss = () => setSelection(null);
        const capture = (target?: EventTarget | null) => {
            const next = captureTextSelectionFromEvent(target);
            setSelection(next && (next.nodeId || next.field) ? next : null);
        };
        const onUp = (event: MouseEvent) => {
            if (event.button === 0 && !(event.target instanceof Element && event.target.closest("[data-annotation-floating]"))) {
                capture(event.target);
            }
        };
        const onKey = (event: KeyboardEvent) => {
            if (event.key === "Escape") dismiss();
            else if (event.shiftKey || event.key.toLowerCase() === "a") capture(event.target);
        };
        const onSelectionChange = () => {
            if (!captureTextSelectionFromEvent()) dismiss();
        };
        const onDown = (event: PointerEvent) => {
            if (!(event.target instanceof Element && event.target.closest("[data-annotation-floating]"))) dismiss();
        };
        document.addEventListener("pointerdown", onDown, true);
        document.addEventListener("mouseup", onUp, true);
        document.addEventListener("keyup", onKey);
        document.addEventListener("selectionchange", onSelectionChange);
        document.addEventListener("contextmenu", dismiss, true);
        window.addEventListener("resize", dismiss);
        document.addEventListener("scroll", dismiss, true);
        return () => {
            document.removeEventListener("pointerdown", onDown, true);
            document.removeEventListener("mouseup", onUp, true);
            document.removeEventListener("keyup", onKey);
            document.removeEventListener("selectionchange", onSelectionChange);
            document.removeEventListener("contextmenu", dismiss, true);
            window.removeEventListener("resize", dismiss);
            document.removeEventListener("scroll", dismiss, true);
        };
    }, []);
    if (!selection) return null;
    const { rect, ...span } = selection;
    const pos = clampMenuPosition(rect.left, rect.top >= 44 ? rect.top - 40 : rect.bottom + 4, 230, 36);
    return createPortal(
        <div role="toolbar" aria-label="划词操作" data-annotation-floating
            className="fixed z-[1050] flex h-8 items-center gap-1 whitespace-nowrap rounded-lg bg-stone-900 px-1 text-xs text-white shadow-lg"
            style={pos} onMouseDown={event => event.preventDefault()}>
            <button type="button" className="rounded-md bg-amber-200 px-2 py-1 font-medium text-stone-950" onClick={() => {
                setSelection(null);
                onAnnotate({ kind: "text_selection", ...span }, pos.left, pos.top);
            }}>批注选中文字</button>
            <button type="button" aria-label="翻译选中文字" className="px-1.5" onClick={() => {
                setSelection(null);
                onTranslate(span.selectedText, pos.left, pos.top);
            }}>译</button>
            <button type="button" className="px-1.5" onClick={() => {
                setSelection(null);
                onCheckForbidden(span.selectedText);
            }}>查违禁</button>
        </div>, document.body);
}
