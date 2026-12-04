import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
    resolveAgentModelSelection,
    WORKBENCH_AGENT_PRESET_VERSION,
    WORKBENCH_DEFAULT_AGENT_EFFORT,
    WORKBENCH_DEFAULT_AGENT_MODEL,
} from "../../src/studio-ext/agent-defaults.ts";
import type { AgentModel } from "../../src/stores/use-agent-store.ts";

const sampleModels: AgentModel[] = [
    {
        id: "gpt-6.2-sol",
        model: "gpt-6.2-sol",
        displayName: "GPT-6.2-Sol",
        isDefault: true,
        defaultReasoningEffort: "low",
        supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "medium" }, { reasoningEffort: "high" }],
    },
    {
        id: "gpt-6.2-astra",
        model: "gpt-6.2-astra",
        displayName: "GPT-6.2-Astra",
        isDefault: false,
        defaultReasoningEffort: "low",
        supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "medium" }, { reasoningEffort: "high" }],
    },
];

describe("agent-defaults", () => {
    it("migrates stale saved model/effort to gpt-6.2-astra medium on first preset application", () => {
        const result = resolveAgentModelSelection(sampleModels, {
            savedModel: "gpt-5.6-sol",
            savedEffort: "low",
            appliedPreset: null,
        });
        assert.deepEqual(result, {
            model: WORKBENCH_DEFAULT_AGENT_MODEL,
            reasoningEffort: WORKBENCH_DEFAULT_AGENT_EFFORT,
            presetVersion: WORKBENCH_AGENT_PRESET_VERSION,
        });
    });

    it("preserves explicit manual choices once preset has been applied", () => {
        const result = resolveAgentModelSelection(sampleModels, {
            savedModel: "gpt-6.2-sol",
            savedEffort: "high",
            appliedPreset: WORKBENCH_AGENT_PRESET_VERSION,
        });
        assert.deepEqual(result, {
            model: "gpt-6.2-sol",
            reasoningEffort: "high",
            presetVersion: WORKBENCH_AGENT_PRESET_VERSION,
        });
    });

    it("falls back to isDefault then first model when gpt-6.2-astra is absent", () => {
        const withoutAstra = [
            {
                id: "other",
                model: "other",
                displayName: "Other",
                isDefault: false,
                defaultReasoningEffort: "low" as const,
                supportedReasoningEfforts: [{ reasoningEffort: "low" as const }],
            },
            {
                ...sampleModels[0],
                supportedReasoningEfforts: [{ reasoningEffort: "low" as const }, { reasoningEffort: "high" as const }],
            },
        ];
        assert.deepEqual(resolveAgentModelSelection(withoutAstra, {}), {
            model: "gpt-6.2-sol",
            reasoningEffort: "low",
            presetVersion: WORKBENCH_AGENT_PRESET_VERSION,
        });
        assert.deepEqual(resolveAgentModelSelection([withoutAstra[0]], {}), {
            model: "other",
            reasoningEffort: "low",
            presetVersion: WORKBENCH_AGENT_PRESET_VERSION,
        });
        assert.equal(resolveAgentModelSelection([], {}), null);
    });
});
