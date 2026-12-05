import type { JobProgress } from "./types";

export function progressPercent(progress?: JobProgress) {
    if (!progress) return undefined;
    const { percent, currentStep, totalSteps } = progress;
    const value = percent ?? (currentStep !== undefined && totalSteps && totalSteps > 0 ? 100 * currentStep / totalSteps : undefined);
    return value === undefined ? undefined : Math.max(0, Math.min(100, Math.round(value)));
}

export function remainingSteps(progress?: JobProgress) {
    if (progress?.currentStep === undefined || !progress.totalSteps || progress.totalSteps <= 0) return undefined;
    return Math.max(0, progress.totalSteps - progress.currentStep);
}

export function codexStageInfo(stage?: string) {
    const index = ["starting", "connected", "planning", "generating", "saving", "done"].indexOf(stage ?? "");
    return index < 0 ? undefined : { index: Math.min(5, index + 1), total: 5 };
}

export function formatElapsedCompact(elapsedSec?: number) {
    if (elapsedSec === undefined) return undefined;
    const seconds = Math.max(0, Math.floor(elapsedSec));
    return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

export function progressDetailParts(progress?: JobProgress) {
    const parts: string[] = [];
    const remaining = remainingSteps(progress);
    const stage = codexStageInfo(progress?.stage);
    if (remaining !== undefined) {
        parts.push(`步数 ${progress!.currentStep}/${progress!.totalSteps}`);
        if (remaining > 0) parts.push(`剩 ${remaining} 步`);
    } else if (stage) parts.push(`阶段 ${stage.index}/${stage.total}`);
    if (progress?.queuePosition && progress.queuePosition > 0) parts.push(`队列第 ${progress.queuePosition} 位`);
    if (progress?.elapsedSec !== undefined) parts.push(`已耗时 ${formatElapsedCompact(progress.elapsedSec)}`);
    return parts;
}

export function progressSummary(progress: JobProgress | undefined, fallback: string) {
    const label = progress?.label || progress?.stage || fallback;
    const percent = progressPercent(progress);
    return percent === undefined ? label : label + " · " + percent + "%";
}

export function pollJobProgress(sync: (signal: AbortSignal) => Promise<void>) {
    const controller = new AbortController();
    let polling = false;
    const timer = window.setInterval(async () => {
        if (polling) return;
        polling = true;
        try {
            await sync(controller.signal);
        } finally {
            polling = false;
        }
    }, 1500);
    return () => {
        controller.abort();
        window.clearInterval(timer);
    };
}
