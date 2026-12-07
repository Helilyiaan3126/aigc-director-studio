import { useEffect, useState } from "react";
import { AlertCircle, Check, Copy, LoaderCircle, RotateCcw, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { progressDetailParts, progressPercent } from "../job-progress";
import type { JobProgress } from "../types";
import { copyTextToClipboard } from "../utils/clipboard";
import "./generation-progress-surface.css";

type Props = {
    status: "queued" | "running" | "failed";
    progress?: JobProgress;
    error?: string;
    rawLog?: string;
    fallbackLabel?: string;
    variant?: "card" | "inline";
    onDismiss?: () => void;
    dismissLabel?: string;
    onRetry?: () => void;
    onViewLog?: () => void;
    className?: string;
};

export function GenerationProgressSurface({ status, progress, error, rawLog, fallbackLabel, variant = "card", onRetry, onViewLog, onDismiss, dismissLabel = "清除报错", className }: Props) {
    const [tick, setTick] = useState(0);
    const [copied, setCopied] = useState(false);
    const elapsed = progress?.elapsedSec;
    useEffect(() => {
        setTick(0);
        if (status !== "running" || (elapsed !== undefined && progress?.label !== "云端生图中")) return;
        const start = Date.now();
        const timer = window.setInterval(() => setTick(Math.floor((Date.now() - start) / 1000)), 1000);
        return () => window.clearInterval(timer);
    }, [status, elapsed, progress?.label]);

    const inline = variant === "inline";
    const layout = cn(
        "min-w-0 w-full rounded-xl border text-left text-xs",
        inline ? "px-2.5 py-1.5" : "flex h-full flex-col justify-center gap-2 p-4",
        className,
    );

    if (status === "failed") {
        const reason = error || rawLog || "生成失败";
        const fullError = rawLog && rawLog !== reason ? `${reason}\n\n${rawLog}` : reason;
        const handleCopyError = async () => {
            try {
                await copyTextToClipboard(fullError);
                setCopied(true);
                window.setTimeout(() => setCopied(false), 1800);
            } catch {
                // ignore clipboard failure
            }
        };
        return (
            <div
                role="alert"
                className={cn(
                    layout,
                    "border-red-200/90 bg-red-50/90 text-red-900 dark:border-red-900/70 dark:bg-red-950/75 dark:text-red-100",
                )}
            >
                <div className="flex items-start gap-1.5">
                    <AlertCircle className="mt-0.5 size-3.5 shrink-0 text-red-600 dark:text-red-400" />
                    <p className={cn("min-w-0 flex-1 whitespace-pre-wrap break-words font-medium leading-relaxed", inline ? "line-clamp-2" : "line-clamp-3")}>
                        {reason}
                    </p>
                </div>
                <div
                    className="mt-1.5 flex flex-wrap items-center gap-1.5"
                    onClick={(e) => e.stopPropagation()}
                    onMouseDown={(e) => e.stopPropagation()}
                    onPointerDown={(e) => e.stopPropagation()}
                >
                    {onRetry && (
                        <button
                            type="button"
                            onClick={onRetry}
                            className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border border-red-300 bg-white/80 px-2 text-[11px] font-medium text-red-800 transition-colors hover:bg-red-100 dark:border-red-800 dark:bg-red-950 dark:text-red-100 dark:hover:bg-red-900/70"
                        >
                            <RotateCcw className="size-3" />
                            <span>重试</span>
                        </button>
                    )}
                    {onViewLog && (
                        <button
                            type="button"
                            onClick={onViewLog}
                            className="inline-flex h-6 cursor-pointer items-center rounded-md border border-red-200 px-2 text-[11px] font-medium text-red-800 transition-colors hover:bg-red-100/80 dark:border-red-800/80 dark:text-red-200 dark:hover:bg-red-900/50"
                        >
                            查看日志
                        </button>
                    )}
                    <button
                        type="button"
                        onClick={() => void handleCopyError()}
                        className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border border-red-200 px-2 text-[11px] font-medium text-red-800 transition-colors hover:bg-red-100/80 dark:border-red-800/80 dark:text-red-200 dark:hover:bg-red-900/50"
                        aria-label="复制报错信息"
                    >
                        {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
                        <span>{copied ? "已复制" : "复制报错"}</span>
                    </button>
                    {onDismiss && (
                        <button type="button" className="inline-flex h-6 items-center gap-1 rounded-md border border-current px-2 text-[11px]"
                            onPointerDown={(event) => event.stopPropagation()}
                            onClick={(event) => { event.stopPropagation(); onDismiss(); }}>
                            <X className="size-3" />{dismissLabel}
                        </button>
                    )}
                    <details className="w-full min-w-0">
                        <summary className="cursor-pointer text-[11px] font-medium opacity-80 hover:opacity-100">展开报错详情</summary>
                        <pre className="mt-1 max-h-36 overflow-auto whitespace-pre-wrap break-all rounded-md bg-black/5 p-2 font-mono text-[11px] dark:bg-black/30">
                            {fullError}
                        </pre>
                    </details>
                </div>
            </div>
        );
    }

    const percent = progressPercent(progress);
    const label = progress?.label || progress?.stage || fallbackLabel || (status === "queued" ? "排队中" : "生成中");
    const details = progressDetailParts({ ...progress, elapsedSec: status === "running" ? (elapsed ?? 0) + tick : elapsed });
    return (
        <div
            role="status"
            aria-live="polite"
            className={cn(
                layout,
                "border-stone-200/90 bg-stone-100/95 text-stone-800 dark:border-stone-700/80 dark:bg-stone-900/90 dark:text-stone-100",
            )}
        >
            <div className="flex items-center gap-1.5">
                <LoaderCircle className="size-3.5 shrink-0 text-blue-600 motion-safe:animate-spin dark:text-blue-400" />
                <span className={cn("min-w-0 flex-1 truncate font-medium", !inline && "text-[13px]")} title={label}>
                    {label}
                </span>
                {percent !== undefined && <span className="shrink-0 font-semibold tabular-nums">{percent}%</span>}
            </div>
            <div
                role="progressbar"
                aria-label={label}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent}
                className={cn("my-1 overflow-hidden rounded-full bg-stone-300/90 dark:bg-stone-700", inline ? "h-1.5" : "h-2")}
            >
                <div
                    className={cn(
                        "h-full rounded-full bg-blue-600 dark:bg-blue-400",
                        percent === undefined ? "studio-progress-slide w-1/3" : "transition-[width] duration-300",
                    )}
                    style={percent === undefined ? undefined : { width: `${percent}%` }}
                />
            </div>
            {details.length > 0 && (
                <div className="truncate text-[11px] text-stone-600 tabular-nums dark:text-stone-300" title={details.join(" · ")}>
                    {details.join(" · ")}
                </div>
            )}
        </div>
    );
}
