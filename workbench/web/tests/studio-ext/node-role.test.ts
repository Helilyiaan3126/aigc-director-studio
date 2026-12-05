import assert from "node:assert/strict";
import { it } from "node:test";
import { resolveCanvasNodeRole, getNodeRoleColor } from "../../src/lib/canvas/node-role.ts";
import { canvasThemes } from "../../src/lib/canvas-theme.ts";

it("resolves generator mode labels and the legacy default", () => {
    for (const [mode, label] of [["image", "生图卡"], ["video", "视频生成"], ["text", "文本生成"], ["audio", "音频生成"]] as const) {
        assert.deepEqual(resolveCanvasNodeRole({ type: "config", metadata: { generationMode: mode } }), {
            role: "generator", mode, label, accentSide: "top", isImageDraft: false,
        });
    }
    assert.equal(resolveCanvasNodeRole({ type: "config" }).mode, "image");
});

it("uses card linkage to distinguish a shot from video footage", () => {
    assert.deepEqual(resolveCanvasNodeRole({ type: "video", metadata: { studioCardId: "card-1" } }), {
        role: "shot", label: "镜头卡", accentSide: "left", isImageDraft: false,
    });
    for (const [type, label] of Object.entries({ image: "图片", text: "文本", video: "视频", audio: "音频" })) {
        assert.deepEqual(resolveCanvasNodeRole({ type, metadata: { generationMode: "video" } }), {
            role: "asset", label, accentSide: "none", isImageDraft: false,
        });
    }
});

it("recognizes empty images carrying draft text", () => {
    const draft = (metadata: { content?: string; composerContent?: string; prompt?: string }) =>
        resolveCanvasNodeRole({ type: "image", metadata }).isImageDraft;
    assert.equal(draft({}), false);
    assert.equal(draft({ content: " ", prompt: "重画远景" }), true);
    assert.equal(draft({ composerContent: "使用参考图" }), true);
    assert.equal(draft({ composerContent: "", prompt: "旧词" }), false);
    assert.equal(draft({ content: "image.png", prompt: "远景" }), false);
});

it("preserves group and plugin identities across themes", () => {
    assert.deepEqual(resolveCanvasNodeRole({ type: "group" }), { role: "group", label: "分组", accentSide: "none", isImageDraft: false });
    assert.deepEqual(resolveCanvasNodeRole({ type: "panorama:viewer" }), { role: "plugin", label: "插件", accentSide: "none", isImageDraft: false });
    for (const theme of Object.values(canvasThemes)) {
        assert.equal(getNodeRoleColor("plugin", theme), theme.role.asset);
        assert.equal(getNodeRoleColor("shot", theme), theme.role.shot);
    }
});
