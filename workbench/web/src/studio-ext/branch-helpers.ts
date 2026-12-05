import type { BranchSandboxInfo, StudioEdition } from "./types";

export function defaultEditionForBranch(branch: string): StudioEdition {
    return branch === "main" || branch.startsWith("release/") ? "friend" : "pro";
}

export function unmountedBranches(available: string[], sandboxes: Pick<BranchSandboxInfo, "branch">[]) {
    const mounted = new Set(sandboxes.map(s => s.branch));
    return available.filter(branch => !mounted.has(branch));
}
