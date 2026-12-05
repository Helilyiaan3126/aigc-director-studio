import assert from "node:assert/strict";
import { it } from "node:test";
import type { AnnotationAnchor, WorkbenchAnnotation } from "../../src/studio-ext/types.ts";
import { resolveTextAnnotationRanges, splitTextWithHighlights } from "../../src/studio-ext/utils/text-selection-highlights.ts";

function annotation(id: string, span: Partial<Extract<AnnotationAnchor, { kind: "text_selection" }>> = {}): WorkbenchAnnotation {
    return { id, projectId: "project", content: "", mode: "staged", status: "pending", replies: [],
        createdAt: "", updatedAt: "", anchor: { kind: "text_selection", nodeId: "n", selectedText: "aa", ...span } };
}
const target = { nodeId: "n" };

it("reserves exact offsets before assigning legacy snippets", () => {
    const ranges = resolveTextAnnotationRanges("aa aa", [annotation("old"), annotation("exact", { startOffset: 0, endOffset: 2 })], target);
    assert.deepEqual(ranges.map(r => [r.annotationId, r.start]), [["exact", 0], ["old", 3]]);
});

it("relocates a shifted repeat using context around the selection", () => {
    const [range] = resolveTextAnnotationRanges("aa,aa!", [annotation("a", { startOffset: 1, endOffset: 3, contextBefore: ",", contextAfter: "!" })], target);
    assert.equal(range.start, 3);
});

it("splits overlapping anchors without losing or duplicating text", () => {
    const ranges = resolveTextAnnotationRanges("zaab!", [annotation("a"), annotation("b", { selectedText: "ab" })], target);
    assert.deepEqual(splitTextWithHighlights("zaab!", ranges).map(s => [s.text, s.annotationIds]),
        [["z", []], ["a", ["a"]], ["a", ["a", "b"]], ["b", ["b"]], ["!", []]]);
});

it("ignores empty, missing and foreign selections", () => {
    assert.deepEqual(resolveTextAnnotationRanges("bb", [annotation("a"), annotation("b", { selectedText: "" }),
        annotation("c", { nodeId: "other", selectedText: "bb" })], target), []);
    assert.deepEqual(splitTextWithHighlights("", []), []);
});
