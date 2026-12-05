import assert from "node:assert/strict";
import { it } from "node:test";
import { isAnnotationDone, isAnnotationOpen } from "../../src/studio-ext/utils/annotation-commands.ts";

it("maps Bridge and MCP statuses to the two workbench states", () => {
    for (const status of ["awaiting_review", "resolved"] as const) {
        assert.ok(isAnnotationDone(status));
        assert.equal(isAnnotationOpen(status), false);
    }
    for (const status of ["pending", "in_progress", "rejected"] as const) {
        assert.ok(isAnnotationOpen(status));
        assert.equal(isAnnotationDone(status), false);
    }
});
