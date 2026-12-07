import assert from "node:assert/strict";
import { it } from "node:test";
import type { AnnotationAnchor } from "../../src/studio-ext/types.ts";
import { buildAnnotationDispatchCommand as command, resolveAnnotationLane as resolve } from "../../src/studio-ext/utils/annotation-commands.ts";

it("routes anchors, giving video cards and slots precedence over image regions", () => {
    const rect = { rx: 0, ry: 0, rw: 1, rh: 1 };
    const node = { kind: "node", nodeId: "n", canvasId: "c" } as const;
    const cases: [AnnotationAnchor, string][] = [
        [{ kind: "card_slot", slotKey: "picture1" }, "video"],
        [{ kind: "text_selection", cardId: "v", selectedText: "对白" }, "video"],
        [{ kind: "image_region", rect, cardId: "v" }, "video"],
        [{ kind: "image_region", rect, slotKey: "last_frame" }, "video"],
        [{ kind: "image_region", rect, cardId: "", slotKey: "" }, "image"],
        [{ ...node, nodeType: "video" }, "video"],
        [{ ...node, nodeType: "config" }, "image"],
        [{ ...node, nodeType: "image" }, "image"],
        [node, "general"],
        [{ kind: "canvas_point", canvasId: "c", x: 0, y: 0 }, "general"],
        [{ kind: "asset_file", relPath: "clip.mp4.txt" }, "general"],
    ];
    for (const [anchor, lane] of cases) assert.equal(resolve({ anchor }), lane);
    for (const ext of ["mp4", "MOV", "webm", "mkv"])
        assert.equal(resolve({ anchor: { kind: "asset_file", relPath: "clip." + ext } }), "video");
    for (const ext of ["PNG", "jpg", "jpeg", "webp", "gif", "bmp"])
        assert.equal(resolve({ anchor: { kind: "asset_file", relPath: "still." + ext } }), "image");
});

it("honors all valid manual overrides", () => {
    const annotation = { anchor: { kind: "asset_file", relPath: "clip.mp4" } } as const;
    for (const lane of ["image", "general", "video"] as const) assert.equal(resolve(annotation, lane), lane);
});

it("fences single, batch and mixed selections after normalizing IDs", () => {
    for (const [lane, label, protectedTarget] of [
        ["image", "生图线", "视频镜头卡"], ["video", "生视频线", "生图节点"],
    ] as const) {
        for (const [ids, list] of [[["A1"], "#A1"], [[" #A1 ", "A2", "A1", ""], "#A1、#A2"]] as const) {
            assert.equal(command([...ids], { lane, selectedOnly: true }),
                `请仅处理以下【${label}】工作台批注（${list}），不要改动其他轨道批注或${protectedTarget}。`);
        }
    }
    for (const lane of [undefined, "general"] as const)
        assert.equal(command(["A1", "A2"], { lane, selectedOnly: true }),
            "请仅处理以下指定工作台批注（#A1、#A2），不要改动未列出的其他批注。");
    assert.match(command([], { lane: "video" }), /请勿改动任何批注/);
});

it("preserves legacy commands exactly", () => {
    assert.equal(command([]), "请处理工作台当前待处理批注");
    assert.equal(command(["#A1"]), "请处理工作台批注 #A1");
    assert.equal(command(["A1", "A2"]), "请按工作台当前待处理批注修改（#A1、#A2）");
});
