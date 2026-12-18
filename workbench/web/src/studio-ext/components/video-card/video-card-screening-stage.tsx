import { useEffect, useMemo, useRef, useState } from "react";
import {
    Archive,
    CheckCircle2,
    ChevronDown,
    ChevronRight,
    MoreHorizontal,
    Film,
    LoaderCircle,
    RefreshCw,
    Undo2,
    Wand2,
} from "lucide-react";
import { App, Button, Dropdown, Modal, Segmented, Tooltip } from "antd";

import { projectFileUrl } from "@/studio-ext/api";
import { GenerationProgressSurface } from "@/studio-ext/components/generation-progress-surface";
import { pollJobProgress, progressPercent } from "@/studio-ext/job-progress";
import { useVideoCardsStore } from "@/studio-ext/stores/use-video-cards-store";
import type { Candidate, VideoCard } from "@/studio-ext/types";
import { FrozenRunDrawer } from "./frozen-run-drawer";

export type VideoCardScreeningStageProps = {
    projectId: string;
    card: VideoCard;
    selectedCandidateId: string | null;
    onSelectCandidateId: (candidateId: string) => void;
    compact?: boolean;
    fillHeight?: boolean;
    showFullActions?: boolean;
    dispatching?: boolean;
    onRerollCandidate?: (candidate: Candidate) => Promise<void> | void;
    onCandidateAdopted?: (card: VideoCard, candidate: Candidate) => void;
    onCardMutated?: (card: VideoCard) => void;
};

export function VideoCardScreeningStage({
    projectId,
    card,
    selectedCandidateId,
    onSelectCandidateId,
    compact = false,
    fillHeight = false,
    showFullActions = false,
    dispatching = false,
    onRerollCandidate,
    onCandidateAdopted,
    onCardMutated,
}: VideoCardScreeningStageProps) {
    const { message } = App.useApp();
    const adoptCandidate = useVideoCardsStore((s) => s.adoptCandidate);
    const rejectCandidate = useVideoCardsStore((s) => s.rejectCandidate);
    const restoreCandidate = useVideoCardsStore((s) => s.restoreCandidate);
    const dispatchCard = useVideoCardsStore((s) => s.dispatchCard);
    const syncCandidate = useVideoCardsStore((s) => s.syncCandidate);
    const upscaleCandidate = useVideoCardsStore((s) => s.upscaleCandidate);
    const syncUpscale = useVideoCardsStore((s) => s.syncUpscale);

    const [showRejected, setShowRejected] = useState(false);
    const [view2k, setView2k] = useState(false);
    const [compare, setCompare] = useState(false);
    const [comparisonId, setComparisonId] = useState("");
    const primary = useRef<HTMLVideoElement>(null);
    const secondary = useRef<HTMLVideoElement>(null);
    const stage = useRef<HTMLDivElement>(null);
    const [busyAction, setBusyAction] = useState<string | null>(null);
    const [frozenCandidate, setFrozenCandidate] = useState<Candidate | null>(null);
    const [logCandidate, setLogCandidate] = useState<Candidate | null>(null);

    const activeCandidates = useMemo(() => card.candidates.filter(c => !c.rejected)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)), [card.candidates]);
    const rejectedCandidates = useMemo(() => card.candidates.filter((c) => c.rejected), [card.candidates]);

    const activeCandidate = useMemo(() => {
        const direct = selectedCandidateId ? card.candidates.find((c) => c.id === selectedCandidateId) : undefined;
        if (direct && (!direct.rejected || showRejected)) return direct;
        return (
            activeCandidates.find((c) => c.id === card.adoptedCandidateId) ||
            activeCandidates.find(c => c.status === "completed" || c.status === "running" || c.status === "queued") ||
            activeCandidates[0]
        );
    }, [activeCandidates, card.adoptedCandidateId, card.candidates, selectedCandidateId, showRejected]);

    const pollingKey = useMemo(() => {
        const localIds = card.candidates
            .filter((c) => c.dispatchMode === "local" && (c.status === "queued" || c.status === "running"))
            .map((c) => `c:${c.id}`);
        const upscaleIds = card.candidates
            .filter((c) => c.upscale && (c.upscale.status === "queued" || c.upscale.status === "running"))
            .map((c) => `u:${c.id}`);
        return [...localIds, ...upscaleIds].join(",");
    }, [card.candidates]);

    useEffect(() => {
        if (!pollingKey || !projectId) return;
        return pollJobProgress(async (signal) => {
            const tokens = pollingKey.split(",").filter(Boolean);
            for (const token of tokens) {
                if (signal.aborted) return;
                const [kind, cid] = token.split(":");
                try {
                    if (kind === "c") {
                        const res = await syncCandidate(projectId, card.id, cid);
                        if (res.candidate.status === "completed" || res.candidate.status === "failed") {
                            onCardMutated?.(res.card);
                        }
                    } else if (kind === "u") {
                        const res = await syncUpscale(projectId, card.id, cid);
                        if (res.candidate.upscale?.status === "completed" || res.candidate.upscale?.status === "failed") {
                            onCardMutated?.(res.card);
                        }
                    }
                } catch {
                    // Ignore transient poll errors; next tick retries.
                }
            }
        });
    }, [card.id, onCardMutated, pollingKey, projectId, syncCandidate, syncUpscale]);

    const upscale = activeCandidate?.upscale;
    const has2k = upscale?.status === "completed" && Boolean(upscale.outputRelPath);
    const isUpscaling = upscale?.status === "queued" || upscale?.status === "running";
    const upscalePercent = progressPercent(upscale?.progress);
    const activeRelPath =
        view2k && has2k && upscale?.outputRelPath ? upscale.outputRelPath : activeCandidate?.outputRelPath;
    const videoUrl = activeRelPath ? projectFileUrl(projectId, activeRelPath) : "";
    const isAdopted = Boolean(activeCandidate && card.adoptedCandidateId === activeCandidate.id);
    const visibleCandidates = showRejected ? [...activeCandidates, ...rejectedCandidates] : activeCandidates;
    const playable = visibleCandidates.filter(c => c.status === "completed" && c.outputRelPath);
    const alternatives = playable.filter(c => c.id !== activeCandidate?.id);
    const playableIndex = playable.findIndex(c => c.id === activeCandidate?.id);
    const comparison = alternatives.find(c => c.id === comparisonId)
        ?? alternatives.find(c => c.id === card.adoptedCandidateId)
        ?? playable[(playableIndex - 1 + playable.length) % playable.length];
    const comparisonPath = compare && playableIndex >= 0 && alternatives.length ? comparison?.outputRelPath : undefined;
    const adoptable = activeCandidate?.status === "completed" && Boolean(activeCandidate.outputRelPath) && !activeCandidate.rejected && !isAdopted;

    function syncTime(maxDrift: number) {
        const a = primary.current;
        const b = secondary.current;
        if (!a || !b || !Number.isFinite(b.duration) || b.seeking || b.readyState < 2) return;
        const time = Math.min(a.currentTime, b.duration);
        if (Math.abs(time - b.currentTime) > maxDrift) b.currentTime = time;
    }

    function syncPlayback(maxDrift = 0.08) {
        const a = primary.current;
        const b = secondary.current;
        if (!a || !b) return;
        syncTime(maxDrift);
        b.playbackRate = a.playbackRate;
        if (a.paused || a.ended) b.pause();
        else if (b.paused && a.currentTime < b.duration) void b.play().catch(() => {});
    }

    useEffect(() => {
        if (!has2k && view2k) setView2k(false);
    }, [has2k, view2k]);

    const handleAdopt = async (candidate: Candidate) => {
        setBusyAction(`adopt:${candidate.id}`);
        try {
            const updated = await adoptCandidate(projectId, card.id, candidate.id);
            onCandidateAdopted?.(updated, candidate);
            onCardMutated?.(updated);
            message.success("已设为本卡定稿");
        } catch (err) {
            message.error(err instanceof Error ? err.message : "采纳失败");
        } finally {
            setBusyAction(null);
        }
    };

    const handleReject = async (candidate: Candidate, rejected: boolean) => {
        setBusyAction(`reject:${candidate.id}`);
        try {
            const updated = await rejectCandidate(projectId, card.id, candidate.id, rejected);
            if (rejected) setShowRejected(false);
            onCardMutated?.(updated);
            message.success(rejected ? "已移入已淘汰候选" : "已恢复到候选列表");
        } catch (err) {
            message.error(err instanceof Error ? err.message : "操作失败");
        } finally {
            setBusyAction(null);
        }
    };

    const handleRestore = async (candidate: Candidate) => {
        setBusyAction(`restore:${candidate.id}`);
        try {
            const updated = await restoreCandidate(projectId, card.id, candidate.id);
            onCardMutated?.(updated);
            message.success("已将该版参数与提示词恢复为当前草稿");
        } catch (err) {
            message.error(err instanceof Error ? err.message : "恢复草稿失败");
        } finally {
            setBusyAction(null);
        }
    };

    const handleReroll = async (candidate: Candidate) => {
        setBusyAction(`reroll:${candidate.id}`);
        try {
            if (onRerollCandidate) {
                await onRerollCandidate(candidate);
            } else {
                const res = await dispatchCard(projectId, card.id, { rerollFromCandidateId: candidate.id });
                onSelectCandidateId(res.candidate.id);
                onCardMutated?.(res.card);
                message.success("已换种子重开");
            }
        } catch (err) {
            message.error(err instanceof Error ? err.message : "重开失败");
        } finally {
            setBusyAction(null);
        }
    };

    const handleUpscale = async (candidate: Candidate) => {
        setBusyAction(`upscale:${candidate.id}`);
        try {
            const res = await upscaleCandidate(projectId, card.id, candidate.id);
            onCardMutated?.(res.card);
            message.success("已提交 2K 超分 (RelayVSR) 任务");
        } catch (err) {
            message.error(err instanceof Error ? err.message : "提交 2K 超分失败");
        } finally {
            setBusyAction(null);
        }
    };

    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            const target = event.target;
            if (!activeCandidate || frozenCandidate || logCandidate || event.defaultPrevented || event.isComposing ||
                event.metaKey || event.ctrlKey || event.altKey || !(target instanceof HTMLElement) ||
                target.isContentEditable || target.closest("input, textarea, select, [role='menu']")) return;
            const dialog = target.closest("dialog, [role='dialog']");
            if (dialog && !dialog.contains(stage.current)) return;
            const key = event.key.toLowerCase();
            if (key === " " && primary.current) {
                event.preventDefault();
                if (event.repeat) return;
                if (primary.current.paused) void primary.current.play().catch(() => {});
                else primary.current.pause();
            } else if (key === "arrowleft" || key === "arrowright") {
                event.preventDefault();
                const index = visibleCandidates.findIndex(c => c.id === activeCandidate.id);
                const next = visibleCandidates[index + (key === "arrowleft" ? -1 : 1)];
                if (next) onSelectCandidateId(next.id);
            } else if (key === "enter" && !target.closest("button, a, [role='button']") && adoptable && !busyAction && !event.repeat) {
                event.preventDefault();
                void handleAdopt(activeCandidate);
            } else if (key === "x" && !activeCandidate.rejected && !busyAction && !event.repeat) {
                event.preventDefault();
                void handleReject(activeCandidate, true);
            } else if (key === "v" && has2k && !event.repeat) {
                event.preventDefault();
                setView2k(v => !v);
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    });

    return (
        <div ref={stage} className={fillHeight ? "flex h-full min-h-0 flex-col gap-2.5" : "space-y-2.5"}>
            {playable.length >= 2 && (
                <div className="flex items-center gap-2 text-xs">
                    <button type="button" aria-pressed={compare} className="rounded border px-2 py-1 aria-pressed:bg-foreground aria-pressed:text-background"
                        onClick={() => {
                            if (!compare && playableIndex < 0) onSelectCandidateId(playable[0].id);
                            setComparisonId("");
                            setCompare(!compare);
                        }}>A/B 对比</button>
                    {comparisonPath && <label className="flex items-center gap-1">B
                        <select className="rounded border bg-background" value={comparison?.id} onChange={e => setComparisonId(e.target.value)}>
                            {alternatives.map(c => <option key={c.id} value={c.id}>{c.rejected ? "淘汰" : "候选"} #{(c.rejected ? rejectedCandidates : activeCandidates).indexOf(c) + 1}</option>)}
                        </select>
                    </label>}
                </div>
            )}
            {/* Cinema Screening Monitor */}
            <div
                className={`relative w-full overflow-hidden rounded-xl border border-stone-300/70 bg-stone-950 shadow-inner dark:border-stone-700/80 ${
                    fillHeight ? "min-h-[150px] flex-1" : compact ? "aspect-video max-h-[216px]" : "aspect-video"
                }`}
            >
                {activeCandidate?.status === "completed" && videoUrl ? (
                    <>
                        <div className={comparisonPath ? "grid size-full grid-cols-2 gap-px" : "size-full"}>
                        <video
                            ref={primary}
                            aria-label="当前候选 A"
                            key={videoUrl}
                            src={videoUrl}
                            controls
                            onPlay={() => syncPlayback()} onPause={() => syncPlayback()} onRateChange={() => syncPlayback()}
                            onTimeUpdate={() => syncPlayback(0.25)} onSeeked={() => syncPlayback()} onLoadedMetadata={() => syncPlayback()}
                            className="size-full bg-black object-contain"
                        />
                        {comparisonPath && <video key={comparisonPath} ref={secondary} muted playsInline
                            aria-label="对比候选 B" src={projectFileUrl(projectId, comparisonPath)} preload="auto"
                            onLoadedData={() => syncPlayback()} className="size-full bg-black object-contain" />}
                        </div>
                        {has2k ? (
                            <div className="absolute right-2.5 top-2.5">
                                <Segmented
                                    size="small"
                                    value={view2k ? "2k" : "raw"}
                                    options={[
                                        { label: "原片", value: "raw" },
                                        { label: "2K", value: "2k" },
                                    ]}
                                    onChange={(v) => setView2k(v === "2k")}
                                />
                            </div>
                        ) : null}
                    </>
                ) : activeCandidate ? (
                    <div className="flex size-full items-center justify-center p-3">
                        <GenerationProgressSurface
                            key={activeCandidate.id}
                            status={activeCandidate.status === "completed" ? "failed" : activeCandidate.status}
                            progress={activeCandidate.progress}
                            error={activeCandidate.error}
                            rawLog={activeCandidate.rawLog}
                            onDismiss={activeCandidate.status === "failed" && !activeCandidate.rejected ? () => void handleReject(activeCandidate, true) : undefined}
                            dismissLabel="忽略报错"
                            onRetry={() => void handleReroll(activeCandidate)}
                            onViewLog={() => setLogCandidate(activeCandidate)}
                        />
                    </div>
                ) : (
                    /* Stable empty screening monitor placeholder (拉片台占位舞台) */
                    <div className="relative flex size-full flex-col items-center justify-center gap-2 px-6 text-center text-stone-400">
                        <Film className="size-5" />
                        <span className="text-xs">暂无成片，点击「立即生成」开始拉片</span>
                    </div>
                )}
            </div>

            {/* Candidate Filmstrip & Actions */}
            <div className="shrink-0 space-y-2 border-t pt-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                        <span title="空格 播放/暂停 · ← → 切换候选 · Enter 采纳 · X 淘汰 · V 原片/2K" className="shrink-0 font-medium text-stone-600 dark:text-stone-300">
                            候选 ({activeCandidates.length}
                            {rejectedCandidates.length ? `/${card.candidates.length}` : ""})
                        </span>
                        {activeCandidates.length ? (
                            activeCandidates.map((c, idx) => {
                                const selected = activeCandidate?.id === c.id;
                                const adopted = card.adoptedCandidateId === c.id;
                                const running = c.status === "queued" || c.status === "running";
                                const failed = c.status === "failed";
                                return (
                                    <button
                                        key={c.id}
                                        type="button"
                                        onClick={() => onSelectCandidateId(c.id)}
                                        aria-pressed={selected}
                                        aria-label={`候选 #${idx + 1}，${adopted ? "已定稿" : failed ? "生成失败" : c.status === "running" ? "生成中" : c.status === "queued" ? "排队中" : "已完成"}`}
                                        className={`inline-flex h-6 items-center gap-1 rounded-md border px-2 text-[11px] font-medium focus-visible:outline-none focus-visible:ring-2 ${selected ? "bg-foreground text-background" : "bg-background text-foreground"}`}
                                    >
                                        {running ? (
                                            <LoaderCircle className="size-2.5 animate-spin text-amber-500" />
                                        ) : adopted ? (
                                            <CheckCircle2 className="size-2.5 text-emerald-500" />
                                        ) : failed ? (
                                            <span className="size-1.5 rounded-full bg-red-500" />
                                        ) : null}
                                        <span>#{idx + 1}</span>
                                    </button>
                                );
                            })
                        ) : (
                            <span className="text-[11px] text-stone-400">暂无有效候选</span>
                        )}
                    </div>

                    {rejectedCandidates.length ? (
                        <button
                            type="button"
                            aria-expanded={showRejected}
                            onClick={() => setShowRejected((v) => !v)}
                            className="inline-flex shrink-0 items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] text-stone-500 transition hover:bg-black/5 dark:text-stone-400 dark:hover:bg-white/10"
                        >
                            {showRejected ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
                            <span>已淘汰 ({rejectedCandidates.length})</span>
                        </button>
                    ) : null}
                </div>

                {showRejected && rejectedCandidates.length ? (
                    <div className="flex flex-wrap items-center gap-1.5 border-t border-dashed border-stone-200 pt-2 dark:border-stone-800">
                        <Archive className="size-3 shrink-0 text-stone-400" />
                        {rejectedCandidates.map((c, idx) => {
                            const selected = activeCandidate?.id === c.id;
                            return (
                                <button
                                    key={c.id}
                                    type="button"
                                    onClick={() => onSelectCandidateId(c.id)}
                                    aria-pressed={selected}
                                    aria-label={`候选 #${idx + 1}，已淘汰`}
                                    className={`inline-flex h-6 items-center gap-1 rounded-md border px-2 text-[11px] font-medium focus-visible:outline-none focus-visible:ring-2 ${selected ? "bg-foreground text-background" : "bg-background text-foreground"}`}
                                >
                                    <span>淘汰 #{idx + 1}</span>
                                </button>
                            );
                        })}
                    </div>
                ) : null}

                {activeCandidate?.compileWarnings?.map((warning, i) => (
                    <div key={i} className="text-xs text-amber-700 dark:text-amber-300">{warning}</div>
                ))}
                {activeCandidate ? (
                    <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-stone-200/80 pt-2 dark:border-stone-800">
                        <div className="flex flex-wrap items-center gap-1">
                            <Button
                                size="small"
                                type={isAdopted ? "primary" : "default"}
                                loading={busyAction === `adopt:${activeCandidate.id}`}
                                disabled={!adoptable}
                                icon={<CheckCircle2 className="size-3" />}
                                onClick={() => void handleAdopt(activeCandidate)}
                            >
                                {isAdopted ? "已定稿" : "采纳定稿"}
                            </Button>
                            <Button
                                size="small"
                                type="text"
                                loading={busyAction === `reject:${activeCandidate.id}`}
                                icon={activeCandidate.rejected ? <Undo2 className="size-3" /> : <Archive className="size-3" />}
                                onClick={() => void handleReject(activeCandidate, !activeCandidate.rejected)}
                            >
                                {activeCandidate.rejected ? "恢复" : "淘汰"}
                            </Button>
                            <Tooltip title="保留该版提示词与参考，换新随机种子重开">
                                <Button
                                    size="small"
                                    type="text"
                                    icon={<RefreshCw className="size-3" />}
                                    loading={dispatching || busyAction === `reroll:${activeCandidate.id}`}
                                    onClick={() => void handleReroll(activeCandidate)}
                                >
                                    重开
                                </Button>
                            </Tooltip>
                            {showFullActions && activeCandidate.status === "completed" && activeCandidate.outputRelPath && (
                                <Button size="small" icon={<Wand2 className="size-3" />}
                                    title={upscale?.error} disabled={isUpscaling} loading={busyAction === `upscale:${activeCandidate.id}`}
                                    onClick={() => void handleUpscale(activeCandidate)}>
                                    {isUpscaling ? `2K ${upscale.status === "queued" ? "排队" : "超分"}${upscalePercent === undefined ? "" : ` ${upscalePercent}%`}` : upscale?.status === "failed" ? "重试 2K 超分" : "2K 超分"}
                                </Button>
                            )}
                        </div>
                        <Dropdown trigger={["click"]} menu={{ items: [
                            { key: "source", label: "溯源", onClick: () => setFrozenCandidate(activeCandidate) },
                            ...(showFullActions ? [{ key: "restore", label: "恢复为草稿", onClick: () => void handleRestore(activeCandidate) }] : []),
                            ...(videoUrl ? [{ key: "download", label: <a href={videoUrl} download>下载当前视频</a> }] : []),
                            ...(has2k && upscale?.outputRelPath ? [{ key: "2k", label: <a href={projectFileUrl(projectId, upscale.outputRelPath)} download>下载 2K</a> }] : []),
                        ] }}>
                            <Button size="small" type="text" aria-label="更多候选操作" icon={<MoreHorizontal className="size-4" />} />
                        </Dropdown>
                    </div>
                ) : null}
            </div>

            <FrozenRunDrawer
                projectId={projectId}
                candidate={frozenCandidate}
                open={Boolean(frozenCandidate)}
                onClose={() => setFrozenCandidate(null)}
            />

            <Modal
                title={`执行日志 · ${logCandidate?.id || ""}`}
                open={Boolean(logCandidate)}
                width={680}
                footer={null}
                onCancel={() => setLogCandidate(null)}
                destroyOnHidden
            >
                {logCandidate ? (
                    <div className="space-y-3">
                        {logCandidate.error ? (
                            <div className="rounded-md border border-red-200 bg-red-50 p-3 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300">
                                {logCandidate.error}
                            </div>
                        ) : null}
                        <pre className="thin-scrollbar max-h-[50vh] overflow-auto rounded-md border border-stone-200 bg-stone-50 p-3 font-mono text-xs dark:border-stone-800 dark:bg-stone-900">
                            {logCandidate.rawLog || logCandidate.error || "无详细日志"}
                        </pre>
                    </div>
                ) : null}
            </Modal>
        </div>
    );
}
