import assert from "node:assert/strict";
import { test } from "node:test";
import { progressPercent, progressSummary } from "../../src/studio-ext/job-progress.ts";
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
