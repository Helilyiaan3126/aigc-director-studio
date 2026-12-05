import assert from "node:assert/strict";
import { test } from "node:test";
import { remainingSteps, codexStageInfo, formatElapsedCompact, progressDetailParts, progressPercent, progressSummary } from "../../src/studio-ext/job-progress.ts";
import { targetOptions } from "../../src/studio-ext/workflows-helpers.ts";

test("uses reported percent before step ratio and preserves zero", () => {
    assert.equal(progressSummary({ percent: 0, label: "排队中", currentStep: 1, totalSteps: 4 }, ""), "排队中 · 0%");
    assert.equal(progressPercent({ currentStep: 1, totalSteps: 4 }), 25);
    assert.equal(progressPercent({ currentStep: 0, totalSteps: 0 }), undefined);
});

test("local GPU options follow live configuration and labels", () => {
    const targets = [
        { id: "local:video", configured: true, label: "剪辑机 GPU" },
        { id: "local:image", configured: false },
    ];
    assert.deepEqual(targetOptions("video", targets).filter(o => o.value.startsWith("local:")), [
        { value: "local:video", label: "剪辑机 GPU" },
    ]);
    assert.ok(!targetOptions("image", targets).some(o => o.value.startsWith("local:")));
    assert.ok(!targetOptions("video", []).some(o => o.value.startsWith("local:")));
});

test("formats reported stages, steps, queue and elapsed time", () => {
    assert.equal(remainingSteps(), undefined);
    assert.equal(remainingSteps({ currentStep: 6, totalSteps: 5 }), 0);
    assert.deepEqual(codexStageInfo("done"), { index: 5, total: 5 });
    assert.equal(codexStageInfo("unknown"), undefined);
    assert.equal(formatElapsedCompact(72), "1m 12s");
    assert.deepEqual(progressDetailParts({ stage: "planning", elapsedSec: 0 }), ["阶段 3/5", "已耗时 0s"]);
    assert.deepEqual(progressDetailParts({ currentStep: 0, totalSteps: 5, stage: "planning", queuePosition: 2 }), ["步数 0/5", "剩 5 步", "队列第 2 位"]);
});
