import { it } from "node:test";
import assert from "node:assert/strict";
import { stripLegacyDefaultGrok } from "../../src/stores/legacy-default-grok.ts";

it("removes the unconfigured default video entry while preserving user channels", () => {
    const name = "grok-imagine-video";
    const model = { name, capability: "video" } as const;
    const channel = { id: "default", name: "Default", apiKey: "", apiFormat: "openai" as const, baseUrl: "", models: [model] };
    for (const selection of [name, "default::" + name]) {
        assert.deepEqual(stripLegacyDefaultGrok([channel], selection), { channels: [{ ...channel, models: [] }], videoModel: "" });
    }
    const custom = { ...channel, id: "custom" };
    assert.deepEqual(stripLegacyDefaultGrok([channel, custom], name), { channels: [{ ...channel, models: [] }, custom], videoModel: name });
    const configured = { ...channel, apiKey: "configured" };
    assert.deepEqual(stripLegacyDefaultGrok([configured], name), { channels: [configured], videoModel: name });
});
