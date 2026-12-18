import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { bindCanvasSlots, canvasVideoAssets, telaProfileId } from "../../src/studio-ext/canvas-video-inputs.ts";
import { defaultParamsForSchema } from "../../src/studio-ext/schema-helpers.ts";

for (const id of ["tela_hybrid_w4a8_480p", "tela_hybrid_int8_768p", "tela_hybrid_int8_1080p"]) {
    const schema = JSON.parse(readFileSync(new URL("../../../../engine/profiles/" + id + ".profile.json", import.meta.url), "utf8"));
    test(id + " connects a panorama, first/last frames and all nine pictures", () => {
        assert.equal(telaProfileId("engine:" + id), id);
        const nodes = ["orbit", "actor", "first", "last", "other", ...Array.from({ length: 8 }, (_, i) => "c" + i)].map(id => ({
            id, title: id, type: id === "orbit" ? "video" : "image",
            position: { x: 0, y: 0 }, width: 1, height: 1,
            metadata: { studioProjectId: id === "other" ? "other" : "p", studioAssetRelPath: id === "orbit" ? "room_360_ref_22f.mp4" : id + ".png" },
        }));
        const edges = nodes.map(({ id }) => ({ id, fromNodeId: id, toNodeId: "shot",
            slot: id === "first" ? "first_frame" : id === "c0" ? "image1" : undefined,
            targetHandle: id === "last" ? "last_frame" : undefined }));
        const assets = canvasVideoAssets("p", "shot", nodes, edges, (p, rel) => p + "/" + rel);
        const slots = bindCanvasSlots(schema, assets);
        assert.equal(slots.video1, "room_360_ref_22f.mp4");
        assert.equal(slots.image1, "c0.png");
        assert.equal(slots.image2, "actor.png");
        assert.equal(slots.image9, "c7.png");
        assert.equal(slots.first_frame, "first.png");
        const moved = bindCanvasSlots(schema, [{ ...assets[1], slot: "first_frame" }], { image1: "actor.png" });
        assert.deepEqual(moved, { first_frame: "actor.png" });
        assert.equal(slots.last_frame, "last.png");
        assert.deepEqual(bindCanvasSlots(schema, assets, slots), slots);
        assert.throws(() => bindCanvasSlots(schema, [{ ...assets[0], slot: "image1" }]), /不匹配/);
        assert.throws(() => bindCanvasSlots(schema, [...assets, { ...assets[0], relPath: "x.mp4" }]), /没有可用/);
        assert.equal(bindCanvasSlots(schema, [{ ...assets[0], slot: "video1" }]).video1, slots.video1);
        const defaults = defaultParamsForSchema(schema);
        assert.equal(defaults.ref_image_size, "match");
        assert.equal(defaults.no_lora, false);
        assert.ok(!("steps" in defaults || "sampler" in defaults));
        const duration = schema.params.find((p: { key: string }) => p.key === "duration_sec");
        assert.deepEqual([duration.min, duration.max], [2, 15]);
    });
}
