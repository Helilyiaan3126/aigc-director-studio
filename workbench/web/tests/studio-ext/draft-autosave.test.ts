import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { DraftAutoSaveController, type DraftSaveStatus } from "../../src/studio-ext/components/video-card/draft-autosave.ts";

type Deferred<T> = {
    promise: Promise<T>;
    resolve: (value: T) => void;
    reject: (reason?: unknown) => void;
};

function createDeferred<T>(): Deferred<T> {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

describe("DraftAutoSaveController", () => {
    it("keeps dirty=true and immediately runs follow-up save when B is typed while A is in-flight", async () => {
        const calls: Array<{ cardId: string; draft: string; submittedVersion: number; deferred: Deferred<string> }> = [];
        const statusLog: DraftSaveStatus[] = [];
        let activeSaves = 0;
        let maxConcurrency = 0;

        const controller = new DraftAutoSaveController<string, string>({
            debounceMs: 50,
            save: (cardId, draft, submittedVersion) => {
                activeSaves += 1;
                maxConcurrency = Math.max(maxConcurrency, activeSaves);
                const deferred = createDeferred<string>();
                calls.push({ cardId, draft, submittedVersion, deferred });
                return deferred.promise.finally(() => {
                    activeSaves -= 1;
                });
            },
            onStateChange: (_cardId, status) => {
                statusLog.push({ ...status });
            },
        });

        // Edit A and immediately start saving A
        const vA = controller.recordEdit("card-1", "prompt-A", { immediate: true });
        assert.equal(vA, 1);
        assert.equal(calls.length, 1);
        assert.equal(calls[0].draft, "prompt-A");
        assert.equal(calls[0].submittedVersion, 1);
        assert.equal(controller.getStatus("card-1").saving, true);

        // While A is in-flight, user types B
        const vB = controller.recordEdit("card-1", "prompt-B");
        assert.equal(vB, 2);
        // Must serialize per cardId: B does not fire concurrently with A
        assert.equal(calls.length, 1);
        assert.equal(controller.getStatus("card-1").dirty, true);

        // Resolve A: B must NOT be marked saved and must immediately trigger follow-up save
        calls[0].deferred.resolve("saved-A");
        await new Promise<void>((resolve) => setTimeout(resolve, 0));

        assert.equal(calls.length, 2, "follow-up save for B should start immediately after A resolves");
        assert.equal(calls[1].draft, "prompt-B");
        assert.equal(calls[1].submittedVersion, 2);
        assert.equal(controller.getStatus("card-1").dirty, true, "B must remain dirty until B save resolves");
        assert.equal(controller.getStatus("card-1").savedVersion, 1);
        assert.equal(maxConcurrency, 1, "saves for the same cardId must never overlap");

        // Resolve B: now dirty becomes false
        calls[1].deferred.resolve("saved-B");
        await controller.flush("card-1");

        const finalStatus = controller.getStatus("card-1");
        assert.equal(finalStatus.dirty, false);
        assert.equal(finalStatus.saving, false);
        assert.equal(finalStatus.draftVersion, 2);
        assert.equal(finalStatus.savedVersion, 2);
        assert.equal(finalStatus.error, null);
        assert.ok(
            statusLog.some((s) => s.savedVersion === 1 && s.draftVersion === 2 && s.dirty === true),
            "observer should see dirty=true right after A resolves while B is newer",
        );
    });

    it("flushes pending debounced drafts on card switch and unmount without dropping edits", async () => {
        const saved: Array<{ cardId: string; draft: string; version: number }> = [];

        const controller = new DraftAutoSaveController<string, string>({
            debounceMs: 60_000, // Long debounce so it would never fire on its own during test
            save: async (cardId, draft, version) => {
                saved.push({ cardId, draft, version });
                return `${cardId}:${draft}`;
            },
        });

        // User edits card-1, then switches to card-2 before debounce fires
        controller.recordEdit("card-1", "unsaved-before-switch");
        assert.equal(controller.isDirty("card-1"), true);
        assert.equal(saved.length, 0);

        await controller.flushInBackground("card-1");
        assert.equal(saved.length, 1);
        assert.deepEqual(saved[0], { cardId: "card-1", draft: "unsaved-before-switch", version: 1 });
        assert.equal(controller.isDirty("card-1"), false);

        // User edits card-2 and unmounts before debounce fires
        controller.recordEdit("card-2", "unsaved-before-unmount");
        assert.equal(controller.isDirty("card-2"), true);
        await controller.flushAllPending();

        assert.equal(saved.length, 2);
        assert.deepEqual(saved[1], { cardId: "card-2", draft: "unsaved-before-unmount", version: 1 });
        assert.equal(controller.isDirty("card-2"), false);
    });

    it("preserves draft and dirty=true on save error and succeeds on retry", async () => {
        let shouldFail = true;
        const attempts: string[] = [];

        const controller = new DraftAutoSaveController<{ prompt: string }, { ok: boolean }>({
            debounceMs: 50,
            save: async (_cardId, draft) => {
                attempts.push(draft.prompt);
                if (shouldFail) {
                    throw new Error("Bridge 暂时离线");
                }
                return { ok: true };
            },
        });

        controller.recordEdit("card-err", { prompt: "important director note" });
        await assert.rejects(() => controller.flush("card-err"), /Bridge 暂时离线/);

        const errStatus = controller.getStatus("card-err");
        assert.equal(errStatus.dirty, true);
        assert.equal(errStatus.saving, false);
        assert.equal(errStatus.error, "Bridge 暂时离线");
        assert.deepEqual(controller.getLatestDraft("card-err"), { prompt: "important director note" });
        assert.deepEqual(attempts, ["important director note"]);

        // Now Bridge recovers and user clicks retry
        shouldFail = false;
        const res = await controller.retry("card-err");
        assert.deepEqual(res, { ok: true });

        const okStatus = controller.getStatus("card-err");
        assert.equal(okStatus.dirty, false);
        assert.equal(okStatus.saving, false);
        assert.equal(okStatus.error, null);
        assert.equal(okStatus.savedVersion, 1);
        assert.deepEqual(attempts, ["important director note", "important director note"]);
    });
});
