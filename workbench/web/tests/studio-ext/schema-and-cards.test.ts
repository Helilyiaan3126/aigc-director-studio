import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
    CODEX_IMAGE_MODEL_ID,
    CODEX_IMAGE_PROFILE_ID,
    defaultParamsForSchema,
    pickDefaultVideoProfile,
    reconcileParamsForSchema,
    reconcileSlotsForSchema,
    ENGINE_IMAGE_PREFIX,
    extractEngineProfileId,
    getEngineImageJobTerminalError,
    getEngineImageProfiles,
    getEngineVideoProfiles,
    getEngineWorkflowStatus,
    isCodexImageModel,
    isEngineImageModel,
    naturalCompareShotId,
    partitionCardSlots,
    resolveCardSlotBindings,
    resolveDefaultImageModel,
    resolveVideoHandoffProfileId,
    snapH3Frames,
    toEngineImageModelId,
    videoHandoffProfiles,
    videoProfileAvailability,
    WORKBENCH_IMAGE_DEFAULT_PRESET_VERSION,
} from "../../src/studio-ext/schema-helpers.ts";
import type { ProfileSchema } from "../../src/studio-ext/types.ts";

it("uses distinct image model IDs and leaves video and upscale workflows in the video picker", () => {
    const image = makeProfile({ id: "local-image", kind: "image" });
    const video = makeProfile({ id: "local-video", kind: "video" });
    const upscale = makeProfile({ id: "upscale", kind: "upscale" });
    const profiles = [image, video, upscale];
    const model = toEngineImageModelId(image.id);
    assert.equal(ENGINE_IMAGE_PREFIX, "engine:");
    assert.equal(model, "engine:local-image");
    assert.equal(extractEngineProfileId(model), image.id);
    assert.equal(isEngineImageModel(model), true);
    assert.equal(isEngineImageModel("channel::local-image"), false);
    assert.equal(isEngineImageModel(undefined), false);
    assert.deepEqual(getEngineImageProfiles(profiles), [image]);
    assert.deepEqual(getEngineVideoProfiles(profiles), [video, upscale]);
});

it("selects Turbo when installed and U32 in Friend", () => {
    const image = makeProfile({ kind: "image" });
    const turbo = makeProfile({ id: "tela_w4a8_pika_480p" });
    const u32 = makeProfile({ id: "cloud_u32_768p" });
    assert.equal(pickDefaultVideoProfile([image, u32, turbo]), turbo);
    assert.equal(pickDefaultVideoProfile([makeProfile({}), u32]), u32);
    assert.equal(pickDefaultVideoProfile([image]), undefined);
});

it("prefers runnable local Turbo, then cloud-ready U32, then a runnable video only", () => {
    const turbo = makeProfile({ id: "tela_w4a8_pika_480p", backend: "tela", localReady: true, cloudReady: true, runnable: true });
    const u32 = makeProfile({ id: "cloud_u32_768p", backend: "cloud", localReady: false, cloudReady: true, runnable: true });
    const other = makeProfile({ id: "tela_fl2va_w4a8_480p", backend: "tela", localReady: true, cloudReady: false });
    assert.equal(pickDefaultVideoProfile([u32, turbo]), turbo);
    assert.equal(pickDefaultVideoProfile([{ ...turbo, localReady: false }, u32]), u32);
    assert.equal(pickDefaultVideoProfile([{ ...turbo, runnable: false }, u32, other], { features: { cloudConfigured: false } }), other);
    assert.equal(pickDefaultVideoProfile([makeProfile({ kind: "upscale" }), { ...turbo, runnable: false }, other]), other);
});

it("uses local offload badges, cloud coexistence and unavailable reasons even with a cloud default target", () => {
    const turbo = makeProfile({
        id: "tela_w4a8_pika_480p", backend: "tela", default_target: "cloud:auto", localReady: true, cloudReady: true,
    });
    const localOnly = { features: { cloudConfigured: false, localGpu: true } };
    for (const [localOffloadLevel, badge] of [
        ["none", "本机 · Tela"], ["light", "本机 · 轻Offload"], ["moderate", "本机 · 中度Offload"],
    ] as const) {
        const option = videoProfileAvailability({ ...turbo, localOffloadLevel }, localOnly);
        assert.equal(option.badge, badge);
        assert.equal(option.disabled, false);
        assert.equal(option.canCloud, false);
    }
    assert.equal(videoProfileAvailability(turbo).badge, "本机+云端");
    assert.equal(videoProfileAvailability({ ...turbo, localReady: false }).badge, "仅云端");
    const weak = { ...turbo, localReady: false, localSupported: false, localReason: "显存不足" };
    const disabled = videoProfileAvailability(weak, localOnly);
    assert.equal(disabled.disabled, true);
    assert.equal(disabled.badge, "本机配置不足");
    assert.equal(disabled.reason, weak.localReason);
    assert.equal(videoProfileAvailability({ ...turbo, localModelsMissing: [] }, localOnly).disabled, false);
    assert.equal(videoProfileAvailability({ ...turbo, localModelsMissing: ["missing.safetensors"] }, localOnly).badge, "待装本地模型");
    assert.equal(videoProfileAvailability({ ...turbo, localModelsMissing: true }, localOnly).badge, "待装本地模型");
    const cloudOnly = makeProfile({ backend: "cloud", default_target: "cloud:auto" });
    assert.equal(videoProfileAvailability(cloudOnly).disabled, false);
    assert.equal(videoProfileAvailability(cloudOnly, localOnly).badge, "需云端 Token");
    assert.equal(videoProfileAvailability(cloudOnly, localOnly).disabled, true);
    assert.equal(videoProfileAvailability(cloudOnly, { ...localOnly, computeTargets: [{ id: "local:video", online: true }] }).badge, "本机");
});

it("keeps image handoff on runnable profiles that accept the selected frame slot", () => {
    const localOnly = { features: { localGpu: true, cloudConfigured: false } };
    const first = makeProfile({
        id: "tela_fl2va_w4a8_480p", backend: "tela", localReady: true, cloudReady: false,
        slots: [{ key: "first_frame", label: "首帧", mediaType: "image", required: true, maxCount: 1 }],
    });
    const high = { ...first, id: "tela_fl2va_w4a8_768p", localReady: false, cloudReady: true };
    const cloud = makeProfile({ ...high, id: "cloud_u32_768p", backend: "cloud" });
    const choices = videoHandoffProfiles([high, cloud, first], localOnly);
    assert.equal(choices.u32, undefined);
    assert.equal(choices.tela, first);
    assert.equal(choices.forCard(first.id, "first_frame"), first);
    assert.equal(choices.forCard(first.id, "last_frame"), undefined);
    assert.equal(choices.forCard(cloud.id, "first_frame"), undefined);
    assert.equal(videoHandoffProfiles([high, cloud], localOnly).tela, undefined);
    const dual = videoHandoffProfiles([first, high, cloud], { features: { localGpu: true, cloudConfigured: true } });
    assert.equal(dual.u32, cloud);
    assert.equal(dual.tela, high);
});

it("reconciles settings and reference bindings when changing video profiles", () => {
    const tela = makeProfile({ backend: "tela", default_target: "cloud:auto", params: [
        { key: "steps", label: "Steps", type: "number", locked: true, default: 4 },
        { key: "sampler", label: "Sampler", type: "text", locked: true, default: "pika" },
        { key: "ref_image_size", label: "Ref", type: "select", options: ["match"], default: "match" },
    ], slots: [{ key: "image1", label: "Reference", mediaType: "image", required: false, maxCount: 1 }] });
    assert.deepEqual(reconcileParamsForSchema({ upscale_2k: true, steps: 8, sampler: "euler",
        compute_target: "cloud:auto", ref_image_size: "1.6" }, tela),
        { steps: 4, sampler: "pika", compute_target: "cloud:auto", ref_image_size: "match" });
    for (const target of ["auto", "cloud:quality", "cloud:primary", "local:tela"]) {
        assert.equal(reconcileParamsForSchema({ compute_target: target }, tela).compute_target, target);
    }
    for (const target of ["local:video", "local:image"]) {
        assert.equal(reconcileParamsForSchema({ compute_target: target }, tela).compute_target, "auto");
    }
    assert.equal(reconcileParamsForSchema({ compute_target: "local:tela" }, makeProfile({})).compute_target, "auto");
    assert.deepEqual(reconcileSlotsForSchema({ image1: "ref.png", first_frame: "a.png", last_frame: "b.png" }, tela),
        { slots: { image1: "ref.png" }, removedKeys: ["first_frame", "last_frame"] });
});

function makeProfile(overrides: Partial<ProfileSchema>): ProfileSchema {
    return {
        id: "test_profile",
        label: "Test Profile",
        backend: "local",
        mode: "ref2va",
        kind: "video",
        steps: 8,
        sampler: "euler",
        fps: 24,
        uses_speed_slider: false,
        presets: { "16:9": "1344x768", "9:16": "768x1344" },
        summary: "Test",
        slots: [],
        params: [],
        hints: { forbiddenPhrases: [], frameGrid: "17k+5", fps: 24 },
        ...overrides,
    };
}

describe("schema-helpers", () => {
    it("labels online and offline engine workflows while keeping cached profiles visible", () => {
        const profiles = [makeProfile({})];
        assert.deepEqual(getEngineWorkflowStatus(profiles, true), {
            groupLabel: "引擎工作流",
            hasProfiles: true,
            showOfflineHint: false,
        });
        assert.deepEqual(getEngineWorkflowStatus([], false), {
            groupLabel: "引擎工作流（未连接）",
            hasProfiles: false,
            showOfflineHint: true,
        });
        assert.deepEqual(getEngineWorkflowStatus(profiles, false), {
            groupLabel: "引擎工作流（引擎离线）",
            hasProfiles: true,
            showOfflineHint: false,
        });
    });

    it("snaps duration seconds to MiniMax H3 17k+5 frame grid", () => {
        assert.deepEqual(snapH3Frames(8, 24), { frames: 192, actualSec: 8 });
        assert.deepEqual(snapH3Frames(5, 24), { frames: 124, actualSec: 5.17 });
        assert.deepEqual(snapH3Frames(0.5, 24), { frames: 39, actualSec: 1.63 });
    });

    it("resolves 0, 1, 4, and video slot bindings with missing-on-disk flags", () => {
        const t2v = makeProfile({ id: "t2v", mode: "t2v", slots: [] });
        assert.deepEqual(resolveCardSlotBindings({ slots: {}, missingSlotKeys: [] }, t2v), []);

        const i2va = makeProfile({
            id: "fl2va_8step",
            mode: "i2va",
            slots: [{ key: "first_frame", label: "首帧", mediaType: "image", required: true, maxCount: 1 }],
        });
        const i2vaResolved = resolveCardSlotBindings(
            { slots: { first_frame: "assets/scenes/scene_01.png" }, missingSlotKeys: ["first_frame"] },
            i2va,
        );
        assert.equal(i2vaResolved.length, 1);
        assert.equal(i2vaResolved[0].missingOnDisk, true);

        const ref2va = makeProfile({
            id: "local_cobijada_768p",
            mode: "ref2va",
            slots: [
                { key: "image1", label: "图1", mediaType: "image", required: true, maxCount: 1 },
                { key: "image2", label: "图2", mediaType: "image", required: false, maxCount: 1 },
                { key: "image3", label: "图3", mediaType: "image", required: false, maxCount: 1 },
                { key: "image4", label: "图4", mediaType: "image", required: false, maxCount: 1 },
            ],
        });
        const refResolved = resolveCardSlotBindings(
            { slots: { image1: "assets/characters/yiyi.png", image3: "assets/scenes/room.png" }, missingSlotKeys: [] },
            ref2va,
        );
        assert.equal(refResolved.length, 4);
        assert.equal(refResolved[0].boundRelPath, "assets/characters/yiyi.png");
        assert.equal(refResolved[1].boundRelPath, undefined);
        assert.equal(refResolved[2].boundRelPath, "assets/scenes/room.png");

        const upscale = makeProfile({
            id: "relayvsr_2k",
            kind: "upscale",
            mode: "upscale",
            slots: [{ key: "input_video", label: "输入视频", mediaType: "video", required: true, maxCount: 1 }],
        });
        const upResolved = resolveCardSlotBindings({ slots: { input_video: "outputs/s01.mp4" }, missingSlotKeys: [] }, upscale);
        assert.equal(upResolved.length, 1);
        assert.equal(upResolved[0].mediaType, "video");
    });

    it("extracts default params from schema and sorts shot IDs naturally", () => {
        const schema = makeProfile({
            params: [
                { key: "aspect", label: "画幅", type: "select", options: ["9:16", "16:9"], default: "9:16" },
                { key: "duration_sec", label: "时长", type: "number", min: 2, max: 15, default: 8 },
            ],
        });
        assert.deepEqual(defaultParamsForSchema(schema), { aspect: "9:16", duration_sec: 8 });
        assert.deepEqual(["S10", "S02", "S1", "S20", "S03"].sort(naturalCompareShotId), ["S1", "S02", "S03", "S10", "S20"]);
    });

    it("treats failed and submission_uncertain image jobs as terminal errors", () => {
        assert.equal(getEngineImageJobTerminalError({ status: "running" }), null);
        assert.equal(getEngineImageJobTerminalError({ status: "done" }), null);
        assert.match(getEngineImageJobTerminalError({ status: "failed" }) || "", /失败/);
        assert.match(getEngineImageJobTerminalError({ status: "submission_uncertain" }) || "", /待确认/);
        assert.equal(getEngineImageJobTerminalError({ status: "submission_uncertain", error: "自定义错误" }), "自定义错误");
    });

    it("prefers Codex built-in image generation by default while respecting explicit choices and fallbacks", () => {
        const codexProfile = makeProfile({ id: CODEX_IMAGE_PROFILE_ID, kind: "image", mode: "t2i" });
        const h3Profile = makeProfile({ id: "h3_image_t2i", kind: "image", mode: "t2i" });

        assert.equal(isCodexImageModel(CODEX_IMAGE_MODEL_ID), true);
        assert.equal(isCodexImageModel("engine:h3_image_t2i"), false);

        // Picks Codex first when available and no third-party channel is configured
        assert.deepEqual(
            resolveDefaultImageModel({
                currentModel: "default::gpt-image-2",
                hasConfiguredChannel: false,
                profiles: [codexProfile, h3Profile],
                appliedPreset: null,
            }),
            { model: CODEX_IMAGE_MODEL_ID, presetVersion: WORKBENCH_IMAGE_DEFAULT_PRESET_VERSION },
        );

        // Respects explicit user override after Codex-first preset was already applied
        assert.equal(
            resolveDefaultImageModel({
                currentModel: "engine:h3_image_t2i",
                hasConfiguredChannel: false,
                profiles: [codexProfile, h3Profile],
                appliedPreset: WORKBENCH_IMAGE_DEFAULT_PRESET_VERSION,
            }),
            null,
        );

        // Falls back to h3_image_t2i if Codex becomes unavailable while bound to Codex
        assert.deepEqual(
            resolveDefaultImageModel({
                currentModel: CODEX_IMAGE_MODEL_ID,
                hasConfiguredChannel: false,
                profiles: [h3Profile],
                appliedPreset: WORKBENCH_IMAGE_DEFAULT_PRESET_VERSION,
            }),
            { model: "engine:h3_image_t2i", presetVersion: WORKBENCH_IMAGE_DEFAULT_PRESET_VERSION },
        );

        // Does not hijack an already-configured third-party image channel
        assert.equal(
            resolveDefaultImageModel({
                currentModel: "custom::my-image-model",
                hasConfiguredChannel: true,
                profiles: [codexProfile, h3Profile],
                appliedPreset: null,
            }),
            null,
        );
    });

    it("partitions mixed keyframe/multi-ref slots cleanly and keeps U32 profiles on frame handoff", () => {
        const u32Schema = makeProfile({
            id: "cloud_u32_768p",
            mode: "ref2va",
            supports_keyframe_guides: true,
            slots: [
                { key: "first_frame", label: "首帧", mediaType: "image", required: false, maxCount: 1 },
                { key: "last_frame", label: "尾帧", mediaType: "image", required: false, maxCount: 1 },
                { key: "image1", label: "参考图 1", mediaType: "image", required: false, maxCount: 1 },
                { key: "image2", label: "参考图 2", mediaType: "image", required: false, maxCount: 1 },
            ],
        });
        const fl2vaSchema = makeProfile({
            id: "fl2va_8step",
            mode: "i2va",
            slots: [
                { key: "first_frame", label: "首帧", mediaType: "image", required: true, maxCount: 1 },
                { key: "last_frame", label: "尾帧", mediaType: "image", required: false, maxCount: 1 },
            ],
        });
        const legacyRefSchema = makeProfile({
            id: "local_cobijada_768p",
            mode: "ref2va",
            slots: [{ key: "image1", label: "主参考图", mediaType: "image", required: true, maxCount: 1 }],
        });

        const u32Resolved = resolveCardSlotBindings(
            { slots: { first_frame: "assets/ff.png", image1: "assets/char.png" }, missingSlotKeys: [] },
            u32Schema,
        );
        const u32Parts = partitionCardSlots(u32Resolved);
        assert.deepEqual(
            u32Parts.guideSlots.map((s) => s.key),
            ["first_frame", "last_frame"],
        );
        assert.deepEqual(
            u32Parts.refSlots.map((s) => s.key),
            ["image1", "image2"],
        );

        const flResolved = resolveCardSlotBindings({ slots: {}, missingSlotKeys: [] }, fl2vaSchema);
        const flParts = partitionCardSlots(flResolved);
        assert.deepEqual(flParts.guideSlots, []);
        assert.deepEqual(
            flParts.refSlots.map((s) => s.key),
            ["first_frame", "last_frame"],
        );

        const profiles = [u32Schema, fl2vaSchema, legacyRefSchema];
        assert.equal(resolveVideoHandoffProfileId("cloud_u32_768p", "first_frame", profiles, "fl2va_8step"), "cloud_u32_768p");
        assert.equal(resolveVideoHandoffProfileId("cloud_u32_768p", "last_frame", profiles, "fl2va_8step"), "cloud_u32_768p");
        assert.equal(resolveVideoHandoffProfileId("fl2va_8step", "last_frame", profiles, "fl2va_8step"), "fl2va_8step");
        assert.equal(resolveVideoHandoffProfileId("local_cobijada_768p", "first_frame", profiles, "fl2va_8step"), "fl2va_8step");
    });
});
