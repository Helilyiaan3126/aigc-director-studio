import type { JobProgress } from "./types";

export function progressPercent(progress?: JobProgress) {
    if (!progress) return undefined;
    const { percent, currentStep, totalSteps } = progress;
    const value = percent ?? (currentStep !== undefined && totalSteps && totalSteps > 0 ? 100 * currentStep / totalSteps : undefined);
    return value === undefined ? undefined : Math.max(0, Math.min(100, Math.round(value)));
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
