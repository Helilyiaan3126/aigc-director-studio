import { useEffect, useState } from "react";
import { LoaderCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import { progressDetailParts, progressPercent } from "../job-progress";
import type { JobProgress } from "../types";
import "./generation-progress-surface.css";

type Props = {
    status: "queued" | "running" | "failed";
    progress?: JobProgress;
    error?: string;
    rawLog?: string;
    fallbackLabel?: string;
    variant?: "card" | "inline";
    onRetry?: () => void;
    onViewLog?: () => void;
    className?: string;
};

export function GenerationProgressSurface({ status, progress, error, rawLog, fallbackLabel, variant = "card", onRetry, onViewLog, className }: Props) {
    const [tick, setTick] = useState(0);
    const elapsed = progress?.elapsedSec;
    useEffect(() => {
        setTick(0);
        if (status !== "running" || (elapsed !== undefined && progress?.label !== "云端生图中")) return;
        const start = Date.now();
        const timer = window.setInterval(() => setTick(Math.floor((Date.now() - start) / 1000)), 1000);
        return () => window.clearInterval(timer);
    }, [status, elapsed, progress?.label]);
    const inline = variant === "inline";
    const layout = cn("min-w-0 w-full rounded-md text-left text-xs", inline ? "px-2 py-1" : "p-3", className);
    if (status === "failed") {
        const reason = error || rawLog || "生成失败";
        return <div className={cn(layout, "bg-red-50 text-red-900 dark:bg-red-950 dark:text-red-100")}>
            <p className="line-clamp-3 whitespace-pre-wrap break-words">{reason}</p>
            <div className="flex flex-wrap gap-3 font-medium" onClick={e => e.stopPropagation()} onPointerDown={e => e.stopPropagation()}>
                <details className="min-w-0"><summary className="cursor-pointer">错误详情</summary><pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all">{rawLog || reason}</pre></details>
                {onRetry && <button type="button" onClick={onRetry}>重试</button>}
                {onViewLog && <button type="button" onClick={onViewLog}>查看日志</button>}
            </div>
        </div>;
    }
    const percent = progressPercent(progress);
    const label = progress?.label || progress?.stage || fallbackLabel || (status === "queued" ? "排队中" : "生成中");
    const details = progressDetailParts({ ...progress, elapsedSec: status === "running" ? (elapsed ?? 0) + tick : elapsed });
    return <div className={cn(layout, "bg-stone-100 text-stone-800 dark:bg-stone-800 dark:text-stone-100")}>
        <div className="flex items-center gap-1.5">
            <LoaderCircle className="size-3.5 shrink-0 motion-safe:animate-spin" />
            <span className="min-w-0 flex-1 truncate" title={label}>{label}</span>
            {percent !== undefined && <span className="tabular-nums">{percent}%</span>}
        </div>
        <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}
            className={cn("my-1 overflow-hidden rounded-full bg-stone-300 dark:bg-stone-600", inline ? "h-1" : "h-1.5")}>
            <div className={cn("h-full rounded-full bg-stone-700 dark:bg-stone-100", percent === undefined ? "studio-progress-slide w-1/3" : "transition-[width] duration-300")} style={percent === undefined ? undefined : { width: percent + "%" }} />
        </div>
        {details.length > 0 && <div className="text-[11px] tabular-nums">{details.join(" · ")}</div>}
    </div>;
}
