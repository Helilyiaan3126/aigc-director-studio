import { it } from "node:test";
import assert from "node:assert/strict";
import { defaultEditionForBranch, unmountedBranches } from "../../src/studio-ext/branch-helpers.ts";

it("defaults release branches to friend and offers only unmounted local branches", () => {
    assert.equal(defaultEditionForBranch("main"), "friend");
    assert.equal(defaultEditionForBranch("release/v2"), "friend");
    assert.equal(defaultEditionForBranch("release-candidate"), "pro");
    assert.deepEqual(unmountedBranches(["dev", "main"], [{ branch: "dev" }]), ["main"]);
});
import { releaseGroup, targetOptions, targetStatus } from "../../src/studio-ext/workflows-helpers.ts";

it("offers the matching local GPU alongside every cloud destination", () => {
    const tela = { value: "local:tela", label: "本机 Tela（极速直跑）" };
    assert.deepEqual(targetOptions("video", "tela"), [{ value: "auto", label: "跟随工作流默认" }, tela]);
    assert.deepEqual(targetOptions(undefined).find(option => option.value === tela.value), tela);
    for (const kind of ["image", "video", "upscale"]) {
        const values = targetOptions(kind).map((o) => o.value);
        assert.deepEqual(values, ["auto", kind === "image" ? "local:image" : "local:video", "cloud:auto", "cloud:primary", "cloud:backup"]);
    }
    assert.equal(targetStatus(undefined), "待检测");
    assert.equal(targetStatus({ id: "local:image", reachable: false }), "离线");
    assert.equal(targetStatus({ id: "local:image", online: true, busy: true }), "忙碌");
});

it("groups workflows by their independent release switches", () => {
    for (const pro_enabled of [true, false]) assert.equal(releaseGroup({ id: "w", enabled: true, pro_enabled }), "好友发布版");
    assert.equal(releaseGroup({ id: "w", enabled: false, pro_enabled: true }), "仅超测服");
    assert.equal(releaseGroup({ id: "w", enabled: false, pro_enabled: false }), "已停用");
});
