import assert from "node:assert/strict";
import { it } from "node:test";
import { resolveCanvasNodeRole, getNodeRoleColor, getNodeAccentColor, findShotOutput, findSlotImage } from "../../src/lib/canvas/node-role.ts";
import { canvasThemes } from "../../src/lib/canvas-theme.ts";

it("resolves generator mode labels and the legacy default", () => {
    for (const [mode, label] of [["image", "生图卡"], ["video", "生视频卡"], ["text", "文本生成"], ["audio", "音频生成"]] as const) {
        assert.deepEqual(resolveCanvasNodeRole({ type: "config", metadata: { generationMode: mode } }), {
            role: mode === "video" ? "shot" : "generator", mode, label, accentSide: "left", isImageDraft: false,
        });
    }
    assert.equal(resolveCanvasNodeRole({ type: "config" }).mode, "image");
});

it("uses card linkage to distinguish a shot from video footage", () => {
    assert.deepEqual(resolveCanvasNodeRole({ type: "video", metadata: { studioCardId: "card-1" } }), {
        role: "shot", label: "生视频卡", accentSide: "left", isImageDraft: false,
    });
    assert.equal(resolveCanvasNodeRole({ type: "video", metadata: { generationMode: "video" } }).role, "shot");
    assert.equal(resolveCanvasNodeRole({ type: "video", metadata: { studioCardId: "old", content: "legacy.mp4" } }).role, "shot");
    for (const [type, label] of Object.entries({ image: "图片", text: "文本", video: "视频", audio: "音频" })) {
        assert.deepEqual(resolveCanvasNodeRole({ type, metadata: { generationMode: "video", content: "asset" } }), {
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
        assert.equal(getNodeAccentColor({ type: "image" }, theme), theme.role.image);
        assert.equal(getNodeAccentColor({ type: "video", metadata: { content: "clip.mp4" } }, theme), theme.role.video);
        assert.equal(getNodeAccentColor({ type: "video", metadata: { studioCardId: "c1" } }, theme), theme.role.shot);
        assert.equal(getNodeAccentColor({ type: "text" }, theme), theme.role.text);
        assert.equal(getNodeAccentColor({ type: "audio" }, theme), theme.role.audio);
        assert.equal(getNodeAccentColor({ type: "config", metadata: { generationMode: "image" } }, theme), theme.role.generator);
        assert.equal(getNodeAccentColor({ type: "group" }, theme), theme.role.group);
        assert.equal(getNodeAccentColor({ type: "panorama:viewer" }, theme), theme.role.plugin);
    }
});


it("reuses the marked output before legacy outgoing footage and never overwrites another shot", () => {
    const base = { type: "video", title: "", width: 420, height: 236, position: { x: 0, y: 0 } };
    const legacy = { ...base, id: "legacy", metadata: { content: "take.mp4" } };
    const foreign = { ...base, id: "foreign", metadata: { sourceShotNodeId: "other" } };
    const shot = { ...base, id: "shot2", metadata: { studioCardId: "bound" } };
    const marked = { ...base, id: "output", metadata: { sourceShotNodeId: "shot" } };
    const edges = [foreign, shot, legacy].map(n => ({ id: n.id, fromNodeId: "shot", toNodeId: n.id }));
    assert.equal(findShotOutput("shot", [foreign, shot, legacy, marked], edges), marked);
    assert.equal(findShotOutput("shot", [foreign, shot, legacy], edges), legacy);
    assert.equal(findShotOutput("shot", [foreign, shot], edges), undefined);
});

it("reuses the project image even when a different project has the same relative path", () => {
    const foreign = { id: "foreign", type: "image", title: "", width: 1, height: 1, position: { x: 0, y: 0 },
        metadata: { studioProjectId: "other", studioAssetRelPath: "assets/ref.png" } };
    const own = { ...foreign, id: "own", metadata: { ...foreign.metadata, studioProjectId: "project" } };
    assert.equal(findSlotImage("project", "assets/ref.png", [foreign, own]), own);
    assert.equal(findSlotImage("project", "assets/missing.png", [own]), undefined);
});
