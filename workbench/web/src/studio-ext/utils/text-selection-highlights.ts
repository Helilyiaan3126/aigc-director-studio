import type { AnnotationStatus, WorkbenchAnnotation } from "../types";

type Highlight = { annotationId: string; start: number; end: number; status: AnnotationStatus };

export function resolveTextAnnotationRanges(
    text: string, annotations: WorkbenchAnnotation[], target: { nodeId?: string; field?: string },
): Highlight[] {
    const ranges: Highlight[] = [];
    const occupied = new Set<string>();
    const pending = annotations.flatMap(({ id, anchor, status }) => {
        if (anchor.kind !== "text_selection" || !anchor.selectedText?.trim() ||
            (target.nodeId && anchor.nodeId !== target.nodeId) ||
            (target.field && anchor.field && target.field !== anchor.field)) return [];
        return [{ id, anchor, status }];
    });
    // Reserve explicit locations before placing older anchors without offsets.
    for (const pass of ["offset", "context", "snippet"] as const) {
        for (const item of pending) {
            const { id, anchor, status } = item;
            if (ranges.some(r => r.annotationId === id)) continue;
            const { selectedText, contextBefore, contextAfter, startOffset, endOffset } = anchor;
            let start = -1;
            if (pass === "offset") {
                if (startOffset === undefined || endOffset === undefined || startOffset < 0 ||
                    endOffset !== startOffset + selectedText.length ||
                    text.slice(startOffset, endOffset) !== selectedText) continue;
                start = startOffset;
            } else {
                if (pass === "context" && !contextBefore && !contextAfter) continue;
                for (let pos = text.indexOf(selectedText); pos >= 0; pos = text.indexOf(selectedText, pos + 1)) {
                    if (pass === "context" && ((contextBefore && !text.slice(0, pos).endsWith(contextBefore)) ||
                        (contextAfter && !text.startsWith(contextAfter, pos + selectedText.length)))) continue;
                    if (start < 0) start = pos;
                    if (!occupied.has(pos + ":" + selectedText.length)) { start = pos; break; }
                }
            }
            if (start < 0) continue;
            occupied.add(start + ":" + selectedText.length);
            ranges.push({ annotationId: id, start, end: start + selectedText.length, status });
        }
    }
    return ranges.sort((a, b) => a.start - b.start || a.end - b.end);
}

export function splitTextWithHighlights(text: string, ranges: Highlight[]) {
    const boundaries = [...new Set([0, text.length, ...ranges.flatMap(r => [r.start, r.end])])]
        .filter(pos => pos >= 0 && pos <= text.length).sort((a, b) => a - b);
    return boundaries.slice(1).map((end, index) => {
        const start = boundaries[index];
        const annotationIds = ranges.filter(r => r.start <= start && end <= r.end).map(r => r.annotationId);
        return { text: text.slice(start, end), start, end, annotationIds, primaryAnnotationId: annotationIds[0] };
    });
}
