import type { AnnotationAnchor } from "../types";

type SelectionAnchor = Extract<AnnotationAnchor, { kind: "text_selection" }>;
export type CapturedText = Omit<SelectionAnchor, "kind"> & {
    rect: Pick<DOMRect, "left" | "top" | "right" | "bottom" | "width" | "height">;
};

function textWithoutChips(range: Range) {
    const fragment = range.cloneContents();
    fragment.querySelectorAll("[data-annotation-chip]").forEach(chip => chip.remove());
    return fragment.textContent || "";
}

export function captureTextSelectionFromEvent(target?: EventTarget | null): CapturedText | null {
    const element = target instanceof Element ? target : document.activeElement;
    let owner: Element;
    let text: string;
    let start: number;
    let end: number;
    let rect: DOMRect;
    if (element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement) {
        if (element instanceof HTMLInputElement && element.type === "password") return null;
        start = element.selectionStart ?? 0;
        end = element.selectionEnd ?? 0;
        text = element.value;
        rect = element.getBoundingClientRect();
        owner = element;
    } else {
        const selection = window.getSelection();
        if (!selection?.rangeCount || selection.isCollapsed) return null;
        const range = selection.getRangeAt(0);
        const parent = range.commonAncestorContainer;
        const container = (parent instanceof Element ? parent : parent.parentElement)?.closest("[data-text-node-content]");
        if (!container || (target instanceof Element && !container.contains(target))) return null;
        const prefix = range.cloneRange();
        prefix.selectNodeContents(container);
        prefix.setEnd(range.startContainer, range.startOffset);
        start = textWithoutChips(prefix).length;
        prefix.setEnd(range.endContainer, range.endOffset);
        end = textWithoutChips(prefix).length;
        prefix.selectNodeContents(container);
        text = textWithoutChips(prefix);
        rect = range.getBoundingClientRect();
        owner = container;
    }
    const selectedText = text.slice(start, end);
    if (!selectedText.trim()) return null;
    return {
        selectedText, startOffset: start, endOffset: end,
        contextBefore: text.slice(Math.max(0, start - 32), start), contextAfter: text.slice(end, end + 32),
        rect, nodeId: owner.closest<HTMLElement>("[data-node-id]")?.dataset.nodeId,
        cardId: owner.closest<HTMLElement>("[data-card-id]")?.dataset.cardId,
        canvasId: owner.closest<HTMLElement>("[data-annotation-canvas]")?.dataset.annotationCanvas,
        field: owner.closest<HTMLElement>("[data-annotation-field]")?.dataset.annotationField,
    };
}
