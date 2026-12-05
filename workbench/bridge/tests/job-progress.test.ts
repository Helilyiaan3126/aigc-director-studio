import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { dispatchCodexImage, getCodexImageJob } from "../src/codex-image.ts";
import { extractProgress } from "../src/engine-client.ts";

test("normalizes both engine progress formats, including zero values", () => {
    const job = { job_id: "test", status: "running" };
    const fields = { label: "采样中", stage: "sampling", percent: 35, message: "主采样器" };
    const expected = { ...fields, currentStep: 0, totalSteps: 8, nodeType: "KSampler", queuePosition: 0, elapsedSec: 2 };
    assert.deepEqual(extractProgress({ ...job, progress: expected }), expected);
    assert.deepEqual(extractProgress({ ...job, progress: {
        ...fields, current_step: 0, total_steps: 8, node_type: "KSampler", queue_position: 0, elapsed_sec: 2,
    } }), expected);
    assert.equal(extractProgress(job), undefined);
    assert.deepEqual(extractProgress({ ...job, elapsed_sec: 0 }), { elapsedSec: 0 });
});

test("exposes JSONL progress before the Codex child exits", async t => {
    const root = await mkdtemp(path.join(os.tmpdir(), "studio-live-progress-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const events = [
        { type: "thread.started" },
        { type: "turn.started" },
        { type: "item.started", item: { type: "image_generation" } },
        { type: "response.image_generation_call.partial_image" },
        { type: "response.image_generation_call.partial_image" },
        { type: "item.completed", item: { type: "image_generation_call", result: "data:image/png;base64,AQID" } },
    ];
    const bin = path.join(root, "fake.mjs");
    await writeFile(bin, `
        import { existsSync } from "node:fs";
        import { setTimeout as delay } from "node:timers/promises";
        const deadline = Date.now() + 10000;
        for (const [i, event] of ${JSON.stringify(events)}.entries()) {
            const line = JSON.stringify(event);
            process.stdout.write(line.slice(0, 5));
            await delay(10);
            process.stdout.write(line.slice(5) + "\\r\\n");
            while (!existsSync(${JSON.stringify(path.join(root, "ack"))} + i)) {
                if (Date.now() > deadline) process.exit(1);
                await delay(10);
            }
        }
    `);
    const { jobId } = await dispatchCodexImage({
        studioRoot: root, outputDir: root, projectId: null, prompt: "test", refPaths: [],
        env: { ...process.env, CODEX_BIN: bin, CODEX_IMAGE_ENABLED: "true" },
    });
    let job = await getCodexImageJob(jobId);
    assert.equal(job.progress.percent, 8);
    for (const [i, percent] of [18, 30, 55, 70, 82, 92, 100].entries()) {
        const deadline = Date.now() + 5000;
        while (job.progress.percent !== percent && Date.now() < deadline) {
            await delay(15);
            job = await getCodexImageJob(jobId);
        }
        assert.equal(job.progress.percent, percent);
        assert.equal(job.status, percent === 100 ? "done" : "running");
        assert.ok(job.progress.elapsedSec > 0);
        await writeFile(path.join(root, "ack" + i), "");
    }
});
