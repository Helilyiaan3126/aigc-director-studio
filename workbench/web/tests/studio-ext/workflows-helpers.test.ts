import { it } from "node:test";
import assert from "node:assert/strict";
import { defaultEditionForBranch, unmountedBranches } from "../../src/studio-ext/branch-helpers.ts";

it("defaults release branches to friend and offers only unmounted local branches", () => {
    assert.equal(defaultEditionForBranch("main"), "friend");
    assert.equal(defaultEditionForBranch("release/v2"), "friend");
    assert.equal(defaultEditionForBranch("release-candidate"), "pro");
    assert.deepEqual(unmountedBranches(["dev", "main"], [{ branch: "dev" }]), ["main"]);
});
import { localGpuOverview, releaseGroup, targetOptions, targetStatus } from "../../src/studio-ext/workflows-helpers.ts";
import type { LocalHardwareReport, LocalTelaStatus } from "../../src/studio-ext/types.ts";

const localHardware: LocalHardwareReport = {
    probed: true, platform: "win32", gpuVendor: "NVIDIA", gpuName: "Test GPU", vramTotalMb: 8192, vramFreeMb: null,
    computeCap: 8.6, ramTotalGb: 32, ramAvailGb: 24, tier: "tier_480p_offload", localRunnable: true,
    offloadLevel: "moderate", recommendedVramBudget: "8gb", maxResolution: "480p", supportedResolutions: ["480p"],
    summary: "8 GB · 480p", reason: "",
};
const localTela: LocalTelaStatus = {
    binaryReady: true, binaryPath: "tela", modelsDir: "models", modelsReady: true, missingModels: [], presentModels: ["model"],
};
const localOnly = { features: { localGpu: true, cloudConfigured: false }, localHardware, localTela };

it("keeps weak hardware visible, explains missing setup and shows ready hardware in the overview", () => {
    const weak = { ...localOnly, localHardware: { ...localHardware, localRunnable: false, reason: "显存不足" } };
    assert.equal(localGpuOverview(weak).title, "配置不足（已灰置）");
    assert.equal(localGpuOverview(weak).description, "显存不足");
    const target = targetOptions("video", [{ id: "local:tela", configured: false }], "tela", weak).find(o => o.value === "local:tela");
    assert.equal(target?.disabled, true);
    assert.match(target?.label ?? "", /配置不足 · 已灰置/);
    for (const key of ["binaryReady", "modelsReady"]) {
        const missing = { ...localOnly, localTela: { ...localTela, [key]: false } };
        const overview = localGpuOverview(missing);
        assert.equal(overview.title, "待装本机引擎/模型");
        assert.equal(overview.setup, "node scripts/studio.mjs setup-local");
        const option = targetOptions("video", [], "tela", missing).find(o => o.value === "local:tela");
        assert.equal(option?.disabled, true);
        assert.match(option?.label ?? "", key === "binaryReady" ? /待装本机引擎/ : /待装模型/);
    }
    assert.equal(localGpuOverview(localOnly).title, "本机可跑 · Tela W4A8");
    assert.equal(localGpuOverview(localOnly).description, localHardware.summary);
});

it("disables every cloud slot without a token and enforces the selected Tela resolution", () => {
    const targets = [{ id: "local:tela", configured: true }, { id: "cloud:extra", configured: true }];
    for (const resolution of ["480p", "768p", "1080p"]) {
        const options = targetOptions("video", targets, "tela", {
            ...localOnly, schema: { id: "tela_fl2va_w4a8_" + resolution },
        });
        const local = options.find(o => o.value === "local:tela");
        assert.ok(local);
        assert.equal(Boolean(local.disabled), resolution !== "480p");
        if (local.disabled) assert.match(local.label, /本机不支持此分辨率/);
        const cloud = options.filter(o => o.value.startsWith("cloud:"));
        assert.deepEqual(cloud.map(o => o.value), ["cloud:auto", "cloud:primary", "cloud:backup", "cloud:extra"]);
        for (const option of cloud) {
            assert.equal(option.disabled, true);
            assert.match(option.label, /未配置 Token · 无资费/);
        }
    }
    const unsupported = targetOptions("video", [{ id: "local:tela", supported: false }], "tela", localOnly);
    assert.equal(unsupported.find(o => o.value === "local:tela")?.disabled, true);
});

it("allows ready local and cloud targets together, and disables stopped ComfyUI lanes", () => {
    const dual = { ...localOnly, features: { localGpu: true, cloudConfigured: true } };
    const options = targetOptions("video", [
        { id: "local:tela", configured: true }, { id: "cloud:primary", configured: true },
    ], "tela", dual);
    assert.deepEqual(options.filter(o => !o.disabled).map(o => o.value), ["auto", "local:tela", "cloud:auto", "cloud:primary"]);
    for (const kind of ["video", "image"]) {
        const id = "local:" + kind;
        const off = targetOptions(kind, [{ id, configured: true, reachable: false }], "remote_http", dual);
        assert.equal(off.find(o => o.value === id)?.disabled, true);
        assert.match(off.find(o => o.value === id)?.label ?? "", /本机未运行/);
        const on = targetOptions(kind, [{ id, online: true }], "remote_http", localOnly);
        assert.ok(on.some(o => o.value === id && !o.disabled));
    }
});

it("offers the matching local GPU alongside every cloud destination", () => {
    const tela = { value: "local:tela", label: "本机 Tela（极速直跑）" };
    assert.deepEqual(targetOptions("video", "tela").map(o => o.value),
        ["auto", "local:tela", "cloud:auto", "cloud:primary", "cloud:backup"]);
    assert.deepEqual(targetOptions(undefined).find(option => option.value === tela.value), tela);
    for (const kind of ["image", "video", "upscale"]) {
        const values = targetOptions(kind).map((o) => o.value);
        assert.deepEqual(values, ["auto", kind === "image" ? "local:image" : "local:video", "cloud:auto", "cloud:primary", "cloud:backup"]);
    }
    assert.equal(targetStatus(undefined), "待检测");
    assert.equal(targetStatus({ id: "local:image", reachable: false }), "离线");
    assert.equal(targetStatus({ id: "local:image", online: true, busy: true }), "忙碌");
});

it("uses discovered cloud slots for both backends and configured local lanes only", () => {
    const targets = [
        { id: "cloud:primary", configured: true },
        { id: "cloud:quality", label: "北京B · PRO6000 96G", configured: true },
        { id: "local:video", configured: true },
        { id: "local:image", configured: true },
        { id: "local:tela", configured: true },
    ];
    const tela = targetOptions("video", targets, "tela");
    assert.deepEqual(tela.map(o => o.value), ["auto", "local:tela", "cloud:auto", "cloud:primary", "cloud:quality"]);
    assert.equal(tela.find(o => o.value === "cloud:quality")?.label, "北京B · PRO6000 96G");
    assert.ok(!targetOptions("video", targets.map(t => ({ ...t, configured: false })), "tela")
        .some(o => o.value.startsWith("local:")));
    for (const kind of ["image", "video"]) {
        assert.deepEqual(targetOptions(kind, targets, "remote_http").map(o => o.value),
            ["auto", `local:${kind}`, "cloud:auto", "cloud:primary", "cloud:backup", "cloud:quality"]);
    }
});

it("groups workflows by their independent release switches", () => {
    for (const pro_enabled of [true, false]) assert.equal(releaseGroup({ id: "w", enabled: true, pro_enabled }), "好友发布版");
    assert.equal(releaseGroup({ id: "w", enabled: false, pro_enabled: true }), "仅超测服");
    assert.equal(releaseGroup({ id: "w", enabled: false, pro_enabled: false }), "已停用");
});
