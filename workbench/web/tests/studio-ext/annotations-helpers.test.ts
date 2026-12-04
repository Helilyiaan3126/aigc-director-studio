import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildAnnotationDispatchCommand, describeAnnotationAnchor } from "../../src/studio-ext/utils/annotation-commands.ts";
import { computePixelCropBox } from "../../src/studio-ext/utils/image-region-crop.ts";
import { checkForbiddenPhrases, detectTranslationDirection } from "../../src/studio-ext/utils/workbench-translate-helpers.ts";
import type { ProfileSchema } from "../../src/studio-ext/types.ts";

describe("annotations & translate helpers", () => {
    it("computes clamped pixel crop boxes from normalized coordinates", () => {
        assert.deepEqual(computePixelCropBox(1000, 2000, { rx: 0.1, ry: 0.25, rw: 0.3, rh: 0.5 }), {
            x: 100,
            y: 500,
            w: 300,
            h: 1000,
        });
        assert.deepEqual(computePixelCropBox(800, 600, { rx: -0.5, ry: 0.9, rw: 2, rh: 0.5 }), {
            x: 0,
            y: 540,
            w: 800,
            h: 60,
        });
    });

    it("detects CJK vs English translation direction and checks forbidden phrases", () => {
        assert.equal(detectTranslationDirection("角色快速转身跑入暗巷"), "en");
        assert.equal(detectTranslationDirection("Fast handheld tracking shot into the dark alley"), "zh");

        const profiles: ProfileSchema[] = [
            {
                id: "local_cobijada_768p",
                label: "H3 本地 768p",
                backend: "local",
                mode: "ref2va",
                kind: "video",
                steps: 8,
                sampler: "euler",
                fps: 24,
                uses_speed_slider: true,
                presets: {},
                summary: "",
                slots: [],
                params: [],
                hints: {
                    forbiddenPhrases: ["慢动作", "slow motion"],
                    frameGrid: "17k+5",
                    fps: 24,
                },
            },
        ];
        const hits = checkForbiddenPhrases("这里不要出现慢动作，改为全速推进", profiles);
        assert.equal(hits.length, 1);
        assert.equal(hits[0].phrase, "慢动作");
        assert.equal(checkForbiddenPhrases("真实1x全速推进，动作干净利落", profiles).length, 0);
    });

    it("builds dispatch commands and readable anchor descriptions", () => {
        assert.equal(buildAnnotationDispatchCommand([]), "请处理工作台当前待处理批注");
        assert.equal(buildAnnotationDispatchCommand(["#A07"]), "请处理工作台批注 #A07");
        assert.equal(buildAnnotationDispatchCommand(["A01", "A02", "A01"]), "请按工作台当前待处理批注修改（#A01、#A02）");

        assert.equal(describeAnnotationAnchor({ kind: "canvas_point", canvasId: "c1", x: 120.4, y: 88.6 }), "画布坐标 (120, 89)");
        assert.equal(describeAnnotationAnchor({ kind: "card_slot", slotKey: "picture1" }), "参考槽 · picture1");
        assert.equal(describeAnnotationAnchor({ kind: "asset_file", relPath: "style_refs/a.png" }), "资产 · style_refs/a.png");
    });
});
