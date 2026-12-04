import type { AgentModel, AgentReasoningEffort } from "../stores/use-agent-store";

export const WORKBENCH_DEFAULT_AGENT_MODEL = "gpt-6.2-astra";
export const WORKBENCH_DEFAULT_AGENT_EFFORT: AgentReasoningEffort = "medium";
export const WORKBENCH_AGENT_PRESET_KEY = "canvas-agent-default-preset";
export const WORKBENCH_AGENT_PRESET_VERSION = `${WORKBENCH_DEFAULT_AGENT_MODEL}:${WORKBENCH_DEFAULT_AGENT_EFFORT}`;

export function resolveAgentModelSelection(
    models: AgentModel[],
    options: {
        savedModel?: string;
        savedEffort?: string;
        appliedPreset?: string | null;
    } = {},
): { model: string; reasoningEffort: AgentReasoningEffort; presetVersion: string } | null {
    if (!models.length) return null;
    const presetApplied = options.appliedPreset === WORKBENCH_AGENT_PRESET_VERSION;
    const defaultModel = models.find((item) => item.model === WORKBENCH_DEFAULT_AGENT_MODEL)
        || models.find((item) => item.isDefault)
        || models[0];
    const selected = presetApplied
        ? models.find((item) => item.model === options.savedModel) || defaultModel
        : defaultModel;
    const supported = selected.supportedReasoningEfforts.map((item) => item.reasoningEffort);
    const preferredEffort = supported.includes(WORKBENCH_DEFAULT_AGENT_EFFORT)
        ? WORKBENCH_DEFAULT_AGENT_EFFORT
        : selected.defaultReasoningEffort || supported[0];
    const reasoningEffort = presetApplied && supported.includes(options.savedEffort as AgentReasoningEffort)
        ? (options.savedEffort as AgentReasoningEffort)
        : preferredEffort;
    return {
        model: selected.model,
        reasoningEffort,
        presetVersion: WORKBENCH_AGENT_PRESET_VERSION,
    };
}
