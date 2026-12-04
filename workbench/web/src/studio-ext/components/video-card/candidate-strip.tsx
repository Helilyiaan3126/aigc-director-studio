import { useEffect, useMemo, useState } from "react";
import {
    AlertCircle,
    Archive,
    CheckCircle2,
    ChevronDown,
    ChevronRight,
    Download,
    Eye,
    FileText,
    LoaderCircle,
    RotateCcw,
    Sparkles,
    Undo2,
    Wand2,
} from "lucide-react";
import { App, Button, Dropdown, Empty, Modal, Progress, Segmented, Tag, Tooltip } from "antd";

import { projectFileUrl } from "@/studio-ext/api";
import { useVideoCardsStore } from "@/studio-ext/stores/use-video-cards-store";
import type { Candidate, VideoCard } from "@/studio-ext/types";
import { FrozenRunDrawer } from "./frozen-run-drawer";

type CandidateStripProps = {
    projectId: string;
    card: VideoCard;
    onRerollCandidate?: (candidate: Candidate) => Promise<void>;
    onCardMutated?: (card: VideoCard) => void;
    compact?: boolean;
};

export function CandidateStrip({
    projectId,
    card,
    onRerollCandidate,
    onCardMutated,
    compact = false,
}: CandidateStripProps) {
    const { message } = App.useApp();
    const adoptCandidate = useVideoCardsStore((s) => s.adoptCandidate);
    const rejectCandidate = useVideoCardsStore((s) => s.rejectCandidate);
    const restoreCandidate = useVideoCardsStore((s) => s.restoreCandidate);
    const dispatchCard = useVideoCardsStore((s) => s.dispatchCard);
    const syncCandidate = useVideoCardsStore((s) => s.syncCandidate);
    const upscaleCandidate = useVideoCardsStore((s) => s.upscaleCandidate);
    const syncUpscale = useVideoCardsStore((s) => s.syncUpscale);

    const [showRejected, setShowRejected] = useState(false);
    const [frozenCandidate, setFrozenCandidate] = useState<Candidate | null>(null);
    const [logCandidate, setLogCandidate] = useState<Candidate | null>(null);
    const [busyAction, setBusyAction] = useState<string | null>(null);

    const activeCandidates = useMemo(() => card.candidates.filter((c) => !c.rejected), [card.candidates]);
    const rejectedCandidates = useMemo(() => card.candidates.filter((c) => c.rejected), [card.candidates]);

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
        let cancelled = false;
        const pollOnce = async () => {
            const tokens = pollingKey.split(",").filter(Boolean);
            for (const token of tokens) {
                if (cancelled) return;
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
                    // Ignore transient poll error; next tick retries
                }
            }
        };

        const timer = window.setInterval(() => {
            void pollOnce();
        }, 2000);
        return () => {
            cancelled = true;
            window.clearInterval(timer);
        };
    }, [card.id, onCardMutated, pollingKey, projectId, syncCandidate, syncUpscale]);

    const handleAdopt = async (candidate: Candidate) => {
        setBusyAction(`adopt:${candidate.id}`);
        try {
            const next = await adoptCandidate(projectId, card.id, candidate.id);
            onCardMutated?.(next);
            message.success("已设为本卡定稿");
        } catch (err) {
            message.error(err instanceof Error ? err.message : "采用定稿失败");
        } finally {
            setBusyAction(null);
        }
    };

    const handleReject = async (candidate: Candidate, rejected: boolean) => {
        setBusyAction(`reject:${candidate.id}`);
        try {
            const next = await rejectCandidate(projectId, card.id, candidate.id, rejected);
            onCardMutated?.(next);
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
            const next = await restoreCandidate(projectId, card.id, candidate.id);
            onCardMutated?.(next);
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
                onCardMutated?.(res.card);
                message.success("已基于该版换新种子重新生成");
            }
        } catch (err) {
            message.error(err instanceof Error ? err.message : "重开生成失败");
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

    return (
        <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold">候选版本</span>
                    <Tag className="!m-0">{activeCandidates.length} 个有效</Tag>
                    {card.adoptedCandidateId ? (
                        <Tag className="!m-0" color="success">
                            已定稿
                        </Tag>
                    ) : null}
                </div>
                {rejectedCandidates.length ? (
                    <Button
                        size="small"
                        type="text"
                        icon={showRejected ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
                        onClick={() => setShowRejected((v) => !v)}
                    >
                        已淘汰候选 ({rejectedCandidates.length})
                    </Button>
                ) : null}
            </div>

            {activeCandidates.length ? (
                <div className={compact ? "space-y-2.5" : "grid grid-cols-1 gap-3 lg:grid-cols-2"}>
                    {activeCandidates.map((candidate) => (
                        <CandidateTile
                            key={candidate.id}
                            projectId={projectId}
                            candidate={candidate}
                            isAdopted={card.adoptedCandidateId === candidate.id}
                            busyAction={busyAction}
                            compact={compact}
                            onAdopt={() => void handleAdopt(candidate)}
                            onReject={() => void handleReject(candidate, true)}
                            onRestore={() => void handleRestore(candidate)}
                            onReroll={() => void handleReroll(candidate)}
                            onUpscale={() => void handleUpscale(candidate)}
                            onOpenFrozen={() => setFrozenCandidate(candidate)}
                            onOpenLog={() => setLogCandidate(candidate)}
                        />
                    ))}
                </div>
            ) : (
                <div className="rounded-lg border border-dashed border-stone-300 py-6 dark:border-stone-700">
                    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无有效候选，点击「立即生成」开始出片" />
                </div>
            )}

            {showRejected && rejectedCandidates.length ? (
                <div className="space-y-2 rounded-lg border border-dashed border-stone-300 p-3 dark:border-stone-700">
                    <div className="flex items-center gap-1.5 text-xs font-medium text-stone-500">
                        <Archive className="size-3.5" />
                        <span>已淘汰候选（仅折叠隐藏，本地视频文件完整保留）</span>
                    </div>
                    <div className={compact ? "space-y-2" : "grid grid-cols-1 gap-3 lg:grid-cols-2"}>
                        {rejectedCandidates.map((candidate) => (
                            <CandidateTile
                                key={candidate.id}
                                projectId={projectId}
                                candidate={candidate}
                                isAdopted={card.adoptedCandidateId === candidate.id}
                                busyAction={busyAction}
                                compact={compact}
                                onAdopt={() => void handleAdopt(candidate)}
                                onReject={() => void handleReject(candidate, false)}
                                onRestore={() => void handleRestore(candidate)}
                                onReroll={() => void handleReroll(candidate)}
                                onUpscale={() => void handleUpscale(candidate)}
                                onOpenFrozen={() => setFrozenCandidate(candidate)}
                                onOpenLog={() => setLogCandidate(candidate)}
                            />
                        ))}
                    </div>
                </div>
            ) : null}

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

function CandidateTile({
    projectId,
    candidate,
    isAdopted,
    busyAction,
    compact,
    onAdopt,
    onReject,
    onRestore,
    onReroll,
    onUpscale,
    onOpenFrozen,
    onOpenLog,
}: {
    projectId: string;
    candidate: Candidate;
    isAdopted: boolean;
    busyAction: string | null;
    compact: boolean;
    onAdopt: () => void;
    onReject: () => void;
    onRestore: () => void;
    onReroll: () => void;
    onUpscale: () => void;
    onOpenFrozen: () => void;
    onOpenLog: () => void;
}) {
    const [view2k, setView2k] = useState(false);

    const upscale = candidate.upscale;
    const has2k = upscale?.status === "completed" && Boolean(upscale.outputRelPath);
    const activeRelPath = view2k && has2k && upscale?.outputRelPath ? upscale.outputRelPath : candidate.outputRelPath;
    const videoUrl = activeRelPath ? projectFileUrl(projectId, activeRelPath) : "";

    const isRunning = candidate.status === "queued" || candidate.status === "running";
    const isUpscaling = upscale?.status === "queued" || upscale?.status === "running";
    const progressPct = useMemo(() => {
        const cur = candidate.progress?.currentStep;
        const tot = candidate.progress?.totalSteps;
        if (typeof cur === "number" && typeof tot === "number" && tot > 0) {
            return Math.min(99, Math.max(5, Math.round((cur / tot) * 100)));
        }
        return undefined;
    }, [candidate.progress]);

    return (
        <div
            className={`flex flex-col overflow-hidden rounded-xl border transition ${
                isAdopted
                    ? "border-emerald-500/80 ring-1 ring-emerald-500/30 dark:border-emerald-500/60"
                    : candidate.rejected
                      ? "border-stone-200 opacity-75 dark:border-stone-800"
                      : "border-stone-200 dark:border-stone-800"
            } bg-background`}
        >
            <div className="flex items-center justify-between gap-2 border-b border-stone-200 px-3 py-2 text-xs dark:border-stone-800">
                <div className="flex min-w-0 items-center gap-1.5">
                    {isAdopted ? (
                        <Tag className="!m-0" color="success" icon={<CheckCircle2 className="inline size-3 mr-0.5" />}>
                            已定稿
                        </Tag>
                    ) : null}
                    <Tag className="!m-0" color={candidate.dispatchMode === "cloud" ? "cyan" : "default"}>
                        {candidate.frozenRun.profileId}
                    </Tag>
                    <span className="truncate font-mono text-[11px] text-stone-500 dark:text-stone-400">
                        seed:{candidate.frozenRun.seed}
                    </span>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                    {has2k ? (
                        <Segmented
                            size="small"
                            value={view2k ? "2k" : "raw"}
                            options={[
                                { label: "原片", value: "raw" },
                                { label: "2K", value: "2k" },
                            ]}
                            onChange={(v) => setView2k(v === "2k")}
                        />
                    ) : null}
                    <StatusBadge candidate={candidate} />
                </div>
            </div>

            <div className="relative bg-black/95">
                {candidate.status === "completed" && videoUrl ? (
                    <video
                        key={videoUrl}
                        src={videoUrl}
                        controls
                        className={`${compact ? "aspect-video max-h-48" : "aspect-video"} w-full bg-black object-contain`}
                    />
                ) : isRunning ? (
                    <div className="flex aspect-video flex-col items-center justify-center gap-2 bg-stone-100 p-4 text-center text-xs text-stone-600 dark:bg-stone-900 dark:text-stone-300">
                        <LoaderCircle className="size-6 animate-spin" />
                        <div className="font-medium">
                            {candidate.progress?.stage || (candidate.status === "queued" ? "排队中..." : "生成中...")}
                        </div>
                        {progressPct !== undefined ? (
                            <div className="w-48">
                                <Progress percent={progressPct} size="small" status="active" />
                            </div>
                        ) : null}
                        <div className="flex items-center gap-2 text-[11px] text-stone-500">
                            {candidate.progress?.currentStep !== undefined && candidate.progress?.totalSteps ? (
                                <span>
                                    步数 {candidate.progress.currentStep}/{candidate.progress.totalSteps}
                                </span>
                            ) : null}
                            {candidate.progress?.elapsedSec !== undefined ? <span>已耗时 {candidate.progress.elapsedSec}s</span> : null}
                        </div>
                    </div>
                ) : (
                    <div className="flex aspect-video flex-col items-center justify-center gap-2 bg-red-50/70 p-4 text-center text-xs text-red-600 dark:bg-red-950/20 dark:text-red-300">
                        <AlertCircle className="size-6" />
                        <div className="line-clamp-2 max-w-full font-medium">{candidate.error || "生成失败"}</div>
                        <Button size="small" icon={<FileText className="size-3.5" />} onClick={onOpenLog}>
                            查看日志
                        </Button>
                    </div>
                )}
            </div>

            {upscale ? (
                <div className="flex items-center justify-between gap-2 border-t border-stone-200 bg-stone-50/70 px-3 py-1.5 text-xs dark:border-stone-800 dark:bg-stone-900/40">
                    <div className="flex items-center gap-1.5">
                        <Wand2 className="size-3.5 text-purple-500" />
                        <span>RelayVSR 2K 超分：</span>
                        {upscale.status === "completed" ? (
                            <Tag className="!m-0" color="purple">
                                已完成
                            </Tag>
                        ) : upscale.status === "failed" ? (
                            <Tooltip title={upscale.error || "超分失败"}>
                                <Tag className="!m-0" color="error">
                                    失败
                                </Tag>
                            </Tooltip>
                        ) : (
                            <Tag className="!m-0" color="processing">
                                {upscale.status === "queued" ? "排队中" : "处理中"}
                            </Tag>
                        )}
                    </div>
                    {has2k && upscale.outputRelPath ? (
                        <a
                            href={projectFileUrl(projectId, upscale.outputRelPath)}
                            download
                            className="inline-flex items-center gap-1 text-xs font-medium text-purple-600 hover:underline dark:text-purple-400"
                        >
                            <Download className="size-3" />
                            下载 2K
                        </a>
                    ) : null}
                </div>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-stone-200 px-3 py-2 dark:border-stone-800">
                <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                        size="small"
                        type={isAdopted ? "primary" : "default"}
                        disabled={candidate.status !== "completed" || candidate.rejected || isAdopted}
                        loading={busyAction === `adopt:${candidate.id}`}
                        icon={<CheckCircle2 className="size-3.5" />}
                        onClick={onAdopt}
                    >
                        {isAdopted ? "已定稿" : "采用定稿"}
                    </Button>

                    <Button
                        size="small"
                        icon={candidate.rejected ? <Undo2 className="size-3.5" /> : <Archive className="size-3.5" />}
                        loading={busyAction === `reject:${candidate.id}`}
                        onClick={onReject}
                    >
                        {candidate.rejected ? "取消淘汰" : "淘汰"}
                    </Button>

                    <Button size="small" icon={<Eye className="size-3.5" />} onClick={onOpenFrozen}>
                        本次输入
                    </Button>

                    <Dropdown
                        trigger={["click"]}
                        menu={{
                            items: [
                                {
                                    key: "restore",
                                    label: "恢复为草稿",
                                    icon: <RotateCcw className="size-3.5" />,
                                    onClick: onRestore,
                                },
                                {
                                    key: "reroll",
                                    label: "换新种子重开",
                                    icon: <Sparkles className="size-3.5" />,
                                    onClick: onReroll,
                                },
                            ],
                        }}
                    >
                        <Button size="small" loading={busyAction === `restore:${candidate.id}` || busyAction === `reroll:${candidate.id}`}>
                            基于此版重开
                        </Button>
                    </Dropdown>
                </div>

                {candidate.status === "completed" && candidate.outputRelPath ? (
                    <div className="flex items-center gap-1.5">
                        <Button
                            size="small"
                            icon={<Wand2 className="size-3.5" />}
                            loading={isUpscaling || busyAction === `upscale:${candidate.id}`}
                            disabled={isUpscaling}
                            onClick={onUpscale}
                        >
                            2K 超分 (RelayVSR)
                        </Button>
                        <a
                            href={videoUrl}
                            download
                            className="inline-flex h-6 items-center gap-1 rounded border border-stone-200 px-2 text-xs hover:bg-stone-100 dark:border-stone-700 dark:hover:bg-stone-800"
                        >
                            <Download className="size-3" />
                        </a>
                    </div>
                ) : null}
            </div>
        </div>
    );
}

function StatusBadge({ candidate }: { candidate: Candidate }) {
    if (candidate.status === "completed") {
        return (
            <Tag className="!m-0" color="green">
                已完成
            </Tag>
        );
    }
    if (candidate.status === "failed") {
        return (
            <Tag className="!m-0" color="error">
                失败
            </Tag>
        );
    }
    return (
        <Tag className="!m-0" color="processing">
            {candidate.status === "queued" ? "排队中" : "生成中"}
        </Tag>
    );
}
