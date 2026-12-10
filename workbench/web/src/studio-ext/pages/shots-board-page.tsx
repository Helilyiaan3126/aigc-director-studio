import { GenerationProgressSurface } from "@/studio-ext/components/generation-progress-surface";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
    AlertTriangle,
    CheckCircle2,
    Clapperboard,
    ExternalLink,
    Film,
    Layers,
    LoaderCircle,
    MapPin,
    RefreshCw,
    Search,
    Wand2,
} from "lucide-react";
import { App, Button, Drawer, Empty, Input, Segmented, Tag, Tooltip } from "antd";

import { projectFileUrl } from "@/studio-ext/api";
import { pollJobProgress } from "@/studio-ext/job-progress";
import { CandidateStrip } from "@/studio-ext/components/video-card/candidate-strip";
import { naturalCompareShotId } from "@/studio-ext/schema-helpers";
import { useEngineProfilesStore } from "@/studio-ext/stores/use-engine-profiles-store";
import { selectActiveProject, useStudioStore } from "@/studio-ext/stores/use-studio-store";
import { useVideoCardsStore } from "@/studio-ext/stores/use-video-cards-store";
import type { ShotBoardItem } from "@/studio-ext/types";

type ShotStatusFilter = "all" | ShotBoardItem["status"];

const STATUS_LABEL: Record<ShotBoardItem["status"], string> = {
    adopted: "已采用定稿",
    candidates_ready: "有候选未定稿",
    running: "生成中",
    pending: "待拍",
};

const STATUS_BADGE_CLASS: Record<ShotBoardItem["status"], string> = {
    adopted:
        "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800/80 dark:bg-emerald-950/70 dark:text-emerald-200",
    candidates_ready:
        "border-sky-200 bg-sky-50 text-sky-900 dark:border-sky-800/80 dark:bg-sky-950/70 dark:text-sky-200",
    running:
        "border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-800/80 dark:bg-amber-950/70 dark:text-amber-200",
    pending:
        "border-stone-200 bg-stone-100 text-stone-700 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-300",
};

export default function ShotsBoardPage() {
    const { message } = App.useApp();
    const navigate = useNavigate();

    const initialized = useStudioStore((s) => s.initialized);
    const bridgeOnline = useStudioStore((s) => s.bridgeOnline);
    const activeProjectId = useStudioStore((s) => s.activeProjectId);
    const activeProject = useStudioStore(selectActiveProject);
    const initStudio = useStudioStore((s) => s.init);
    const refreshStudio = useStudioStore((s) => s.refresh);

    const profiles = useEngineProfilesStore((s) => s.profiles);
    const fetchProfiles = useEngineProfilesStore((s) => s.fetchProfiles);

    const shots = useVideoCardsStore((s) => s.shots);
    const cards = useVideoCardsStore((s) => s.cards);
    const loadShots = useVideoCardsStore((s) => s.loadShots);
    const loadCards = useVideoCardsStore((s) => s.loadCards);
    const upscaleCandidate = useVideoCardsStore((s) => s.upscaleCandidate);
    const syncCandidate = useVideoCardsStore((s) => s.syncCandidate);
    const syncUpscale = useVideoCardsStore((s) => s.syncUpscale);
    const queueCardForCanvas = useVideoCardsStore((s) => s.queueCardForCanvas);

    const [filter, setFilter] = useState<ShotStatusFilter>("all");
    const [searchText, setSearchText] = useState("");
    const [drawerCardId, setDrawerCardId] = useState<string | null>(null);
    const [refreshing, setRefreshing] = useState(false);
    const [upscalingKey, setUpscalingKey] = useState<string | null>(null);

    const initRef = useRef(false);
    useEffect(() => {
        if (!initRef.current && !initialized) {
            initRef.current = true;
            void initStudio();
        }
        if (!profiles.length) {
            void fetchProfiles(false);
        }
    }, [fetchProfiles, initStudio, initialized, profiles.length]);

    useEffect(() => {
        if (!activeProjectId || !bridgeOnline) return;
        void loadShots(activeProjectId);
        void loadCards(activeProjectId);
    }, [activeProjectId, bridgeOnline, loadCards, loadShots]);

    const sortedShots = useMemo(
        () => [...shots].sort((a, b) => naturalCompareShotId(a.shotId, b.shotId)),
        [shots],
    );

    const stats = useMemo(() => {
        let adopted = 0;
        let candidatesReady = 0;
        let running = 0;
        let pending = 0;
        for (const item of sortedShots) {
            if (item.status === "adopted") adopted += 1;
            else if (item.status === "candidates_ready") candidatesReady += 1;
            else if (item.status === "running") running += 1;
            else pending += 1;
        }
        return {
            total: sortedShots.length,
            adopted,
            candidatesReady,
            running,
            pending,
        };
    }, [sortedShots]);

    const filteredShots = useMemo(() => {
        const q = searchText.trim().toLowerCase();
        return sortedShots.filter((item) => {
            if (filter !== "all" && item.status !== filter) return false;
            if (!q) return true;
            return item.shotId.toLowerCase().includes(q) || item.title.toLowerCase().includes(q);
        });
    }, [filter, searchText, sortedShots]);

    // Auto-poll shots while any shot is running or any target candidate upscale is running
    const hasRunning = useMemo(
        () =>
            sortedShots.some(
                (s) =>
                    s.status === "running" ||
                    s.card.candidates.some((c) => c.upscale && (c.upscale.status === "queued" || c.upscale.status === "running")),
            ),
        [sortedShots],
    );

    useEffect(() => {
        if (!activeProjectId || !bridgeOnline || !hasRunning) return;
        return pollJobProgress(async signal => {
            for (const s of sortedShots) {
                if (s.cardId === drawerCardId) continue;
                for (const c of s.card.candidates) {
                    if (signal.aborted) return;
                    if (c.dispatchMode === "local" && (c.status === "queued" || c.status === "running")) {
                        await syncCandidate(activeProjectId, s.cardId, c.id).catch(() => {});
                    } else if (c.upscale && (c.upscale.status === "queued" || c.upscale.status === "running")) {
                        await syncUpscale(activeProjectId, s.cardId, c.id).catch(() => {});
                    }
                }
            }
            if (!signal.aborted) await loadShots(activeProjectId);
        });
    }, [activeProjectId, bridgeOnline, drawerCardId, hasRunning, loadShots, sortedShots, syncCandidate, syncUpscale]);

    const reloadShots = useCallback(() => {
        if (activeProjectId) void loadShots(activeProjectId);
    }, [activeProjectId, loadShots]);

    const drawerCard = useMemo(() => {
        if (!drawerCardId) return null;
        return cards.find((c) => c.id === drawerCardId) || shots.find((s) => s.cardId === drawerCardId)?.card || null;
    }, [cards, drawerCardId, shots]);

    const drawerIndex = sortedShots.findIndex((shot) => shot.cardId === drawerCardId);
    const stepShot = useCallback((offset: number) => {
        const next = sortedShots[drawerIndex + offset];
        if (drawerIndex >= 0 && next) setDrawerCardId(next.cardId);
    }, [drawerIndex, sortedShots]);

    useEffect(() => {
        if (drawerIndex < 0) return;
        const onKey = (event: KeyboardEvent) => {
            const target = event.target;
            if (event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey ||
                (target instanceof HTMLElement && (target.isContentEditable || target.closest("input, textarea, select")))) return;
            const dialog = target instanceof Element && target.closest('[role="dialog"]');
            if (dialog && !dialog.querySelector("[data-shot-navigation]")) return;
            if (event.key !== "[" && event.key !== "]") return;
            event.preventDefault();
            stepShot(event.key === "[" ? -1 : 1);
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [drawerIndex, stepShot]);

    const handleRefresh = async () => {
        setRefreshing(true);
        try {
            await refreshStudio();
            if (activeProjectId) {
                await Promise.all([loadShots(activeProjectId), loadCards(activeProjectId)]);
            }
        } finally {
            setRefreshing(false);
        }
    };

    const handleOneClickUpscale = async (item: ShotBoardItem) => {
        if (!activeProjectId) return;
        const target =
            (item.adoptedCandidate?.status === "completed" ? item.adoptedCandidate : undefined) ||
            item.card.candidates.find((c) => !c.rejected && c.status === "completed" && c.outputRelPath);
        if (!target) {
            message.warning("该镜头暂无已完成的候选视频可超分");
            return;
        }
        setUpscalingKey(item.cardId);
        try {
            await upscaleCandidate(activeProjectId, item.cardId, target.id);
            await loadShots(activeProjectId);
            message.success(`已为 ${item.shotId} 提交 2K 超分 (RelayVSR)`);
        } catch (err) {
            message.error(err instanceof Error ? err.message : "提交 2K 超分失败");
        } finally {
            setUpscalingKey(null);
        }
    };

    const handleLocateInCanvas = (item: ShotBoardItem) => {
        if (item.canvasId && item.canvasNodeId) {
            navigate(`/canvas/${encodeURIComponent(item.canvasId)}?focusNode=${encodeURIComponent(item.canvasNodeId)}`);
            return;
        }
        queueCardForCanvas(item.cardId);
        navigate("/canvas");
    };

    if (!initialized) {
        return (
            <div className="flex h-full flex-col items-center justify-center gap-2 bg-stone-50 p-6 text-sm text-stone-600 dark:bg-stone-950 dark:text-stone-300">
                <LoaderCircle className="size-5 animate-spin" />
                <span>连接检测中…</span>
            </div>
        );
    }

    if (!bridgeOnline || !activeProjectId) {
        return (
            <div className="flex h-full flex-col items-center justify-center bg-stone-50 p-6 text-center dark:bg-stone-950">
                <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description={
                        !bridgeOnline
                            ? "Studio Bridge 未连接，无法加载项目镜头板"
                            : "尚未选择当前项目，请先在项目工作室或顶部导航选择项目"
                    }
                >
                    <div className="flex justify-center gap-2">
                        <Button icon={<RefreshCw className="size-4" />} loading={refreshing} onClick={() => void handleRefresh()}>
                            重试连接
                        </Button>
                        <Button type="primary" onClick={() => navigate("/video")}>
                            前往视频工作台
                        </Button>
                    </div>
                </Empty>
            </div>
        );
    }

    return (
        <div className="flex h-full flex-col overflow-hidden bg-stone-50 text-stone-900 dark:bg-stone-950 dark:text-stone-100">
            {/* Header & Filter Bar */}
            <div className="border-b border-stone-200 bg-card px-6 py-4 dark:border-stone-800">
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-3">
                        <Clapperboard className="size-5 shrink-0 text-stone-500 dark:text-stone-400" />
                        <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                                <h1 className="m-0 text-xl font-semibold tracking-tight text-stone-950 dark:text-stone-100">
                                    镜头产物平铺
                                </h1>
                                {activeProject ? (
                                    <span className="inline-flex items-center rounded border border-stone-200 bg-stone-100 px-2 py-0.5 text-xs font-medium text-stone-700 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200">
                                        {activeProject.title}
                                    </span>
                                ) : null}
                            </div>
                            <p className="m-0 mt-0.5 text-xs text-stone-600 dark:text-stone-400">
                                按镜头号汇总定稿预览、候选对比、2K 超分与画布定位
                            </p>
                        </div>
                    </div>

                    <Button icon={<RefreshCw className="size-4" />} loading={refreshing} onClick={() => void handleRefresh()}>
                        刷新
                    </Button>
                </div>

                <div className="mt-3.5 flex flex-wrap items-center justify-between gap-3">
                    <Segmented
                        value={filter}
                        onChange={(v) => setFilter(v as ShotStatusFilter)}
                        options={[
                            { label: `全部 (${stats.total})`, value: "all" },
                            { label: `已采用定稿 (${stats.adopted})`, value: "adopted" },
                            { label: `有候选未定稿 (${stats.candidatesReady})`, value: "candidates_ready" },
                            { label: `生成中 (${stats.running})`, value: "running" },
                            { label: `待拍 (${stats.pending})`, value: "pending" },
                        ]}
                    />

                    <Input
                        allowClear
                        prefix={<Search className="size-4 text-stone-400" />}
                        placeholder="搜索镜头号或名称..."
                        className="!w-72"
                        value={searchText}
                        onChange={(e) => setSearchText(e.target.value)}
                    />
                </div>
            </div>

            {/* Shots Grid */}
            <div className="thin-scrollbar min-h-0 flex-1 overflow-y-auto p-6">
                {filteredShots.length ? (
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                        {filteredShots.map((item) => (
                            <ShotBoardTile
                                key={`${item.shotId}-${item.cardId}`}
                                projectId={activeProjectId}
                                item={item}
                                upscaling={upscalingKey === item.cardId}
                                onOpenCandidates={() => setDrawerCardId(item.cardId)}
                                onUpscale={() => void handleOneClickUpscale(item)}
                                onLocateCanvas={() => handleLocateInCanvas(item)}
                                onGoWorkbench={() => navigate(`/video?card=${encodeURIComponent(item.cardId)}`)}
                            />
                        ))}
                    </div>
                ) : (
                    <div className="flex h-full min-h-[320px] items-center justify-center rounded-xl border border-dashed border-stone-300 dark:border-stone-700">
                        <Empty
                            image={Empty.PRESENTED_IMAGE_SIMPLE}
                            description={
                                sortedShots.length
                                    ? "当前筛选条件下没有匹配镜头"
                                    : "当前项目尚未有分配镜头号（如 S01）的视频卡，可在 /video 工作台为卡片填写镜头号"
                            }
                        >
                            {!sortedShots.length ? (
                                <Button type="primary" onClick={() => navigate("/video")}>
                                    前往 /video 创建镜头卡
                                </Button>
                            ) : null}
                        </Empty>
                    </div>
                )}
            </div>

            <Drawer
                title={
                    drawerCard ? (
                        <div className="flex items-center gap-2">
                            {drawerCard.shotId ? (
                                <Tag className="!m-0 font-mono" color="blue">
                                    {drawerCard.shotId}
                                </Tag>
                            ) : null}
                            <span>{drawerCard.title} · 候选对比</span>
                        </div>
                    ) : (
                        "候选对比"
                    )
                }
                open={Boolean(drawerCard)}
                extra={drawerIndex >= 0 && (
                    <div data-shot-navigation className="flex items-center gap-2">
                        <Button size="small" title="上一镜（[）" disabled={drawerIndex === 0} onClick={() => stepShot(-1)}>← 上一镜</Button>
                        <span className="whitespace-nowrap text-xs tabular-nums text-stone-500">{drawerIndex + 1} / {sortedShots.length}</span>
                        <Button size="small" title="下一镜（]）" disabled={drawerIndex === sortedShots.length - 1} onClick={() => stepShot(1)}>下一镜 →</Button>
                    </div>
                )}
                size="large"
                onClose={() => setDrawerCardId(null)}
                destroyOnHidden
            >
                {drawerCard && activeProjectId ? (
                    <CandidateStrip
                        key={drawerCard.id}
                        projectId={activeProjectId}
                        card={drawerCard}
                        onCardMutated={reloadShots}
                    />
                ) : null}
            </Drawer>
        </div>
    );
}

function ShotBoardTile({
    projectId,
    item,
    upscaling,
    onOpenCandidates,
    onUpscale,
    onLocateCanvas,
    onGoWorkbench,
}: {
    projectId: string;
    item: ShotBoardItem;
    upscaling: boolean;
    onOpenCandidates: () => void;
    onUpscale: () => void;
    onLocateCanvas: () => void;
    onGoWorkbench: () => void;
}) {
    const previewCandidate = useMemo(() => {
        if (item.adoptedCandidate?.status === "completed" && item.adoptedCandidate.outputRelPath) {
            return item.adoptedCandidate;
        }
        return item.card.candidates.find((c) => !c.rejected && c.status === "completed" && c.outputRelPath) || item.latestCandidate;
    }, [item]);

    const completedTarget =
        (item.adoptedCandidate?.status === "completed" && item.adoptedCandidate.outputRelPath ? item.adoptedCandidate : undefined) ||
        item.card.candidates.find((c) => !c.rejected && c.status === "completed" && c.outputRelPath);

    const upscale = completedTarget?.upscale;
    const runningCandidate = item.card.candidates.find(c => !c.rejected && (c.status === "running" || c.status === "queued"));
    const candidate = runningCandidate || item.latestCandidate;
    const upscaleBusy = upscaling || upscale?.status === "queued" || upscale?.status === "running";
    const previewRelPath =
        upscale?.status === "completed" && upscale.outputRelPath
            ? upscale.outputRelPath
            : previewCandidate?.status === "completed"
              ? previewCandidate.outputRelPath
              : undefined;

    return (
        <div className="flex flex-col overflow-hidden rounded-xl border border-stone-200 bg-card shadow-sm transition hover:border-stone-300 dark:border-stone-800 dark:hover:border-stone-700">
            <div className="flex items-center justify-between gap-2 border-b border-stone-200 px-3 py-2 dark:border-stone-800">
                <div className="flex min-w-0 items-center gap-1.5">
                    <span className="inline-flex shrink-0 items-center rounded border border-sky-200 bg-sky-50 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-sky-900 dark:border-sky-800/80 dark:bg-sky-950/70 dark:text-sky-200">
                        {item.shotId}
                    </span>
                    <Tooltip title={item.title}>
                        <span className="truncate text-sm font-semibold text-stone-950 dark:text-stone-100">{item.title}</span>
                    </Tooltip>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                    {item.card.missingSlotKeys?.length ? (
                        <Tooltip title={`上游参考缺失：${item.card.missingSlotKeys.join(", ")}`}>
                            <span className="inline-flex items-center rounded border border-red-200 bg-red-50 p-1 text-red-700 dark:border-red-800/80 dark:bg-red-950/70 dark:text-red-300">
                                <AlertTriangle className="size-3" />
                            </span>
                        </Tooltip>
                    ) : null}
                    <span
                        className={`inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${STATUS_BADGE_CLASS[item.status]}`}
                    >
                        {STATUS_LABEL[item.status]}
                    </span>
                </div>
            </div>

            {candidate && (candidate.status === "running" || candidate.status === "queued" || candidate.status === "failed") && (
                <GenerationProgressSurface key={candidate.id} variant="inline" status={candidate.status} progress={candidate.progress} error={candidate.error} />
            )}
            <div className="relative h-[260px] w-full overflow-hidden bg-stone-950 sm:h-[280px]">
                {previewRelPath ? (
                    <video
                        src={projectFileUrl(projectId, previewRelPath)}
                        controls
                        preload="metadata"
                        className="size-full bg-stone-950 object-contain"
                    />
                ) : item.status === "running" ? (
                    <div className="flex size-full flex-col items-center justify-center gap-2 bg-stone-100 text-xs text-stone-600 dark:bg-stone-900 dark:text-stone-300">
                        <LoaderCircle className="size-6 animate-spin" />
                        <span>正在生成中...</span>
                    </div>
                ) : (
                    <div className="flex size-full flex-col items-center justify-center gap-1.5 bg-stone-100 text-xs text-stone-500 dark:bg-stone-900 dark:text-stone-400">
                        <Film className="size-7" />
                        <span>{item.totalCandidates ? "暂无已完成视频" : "待拍镜头"}</span>
                    </div>
                )}

                {item.adoptedCandidate ? (
                    <span className="pointer-events-none absolute left-2 top-2 inline-flex items-center gap-1 rounded bg-emerald-700/90 px-1.5 py-0.5 text-[10px] font-medium text-white">
                        <CheckCircle2 className="size-3" />
                        定稿预览
                    </span>
                ) : null}
                {upscale?.status === "completed" ? (
                    <span className="pointer-events-none absolute right-2 top-2 rounded bg-purple-700/90 px-1.5 py-0.5 text-[10px] font-medium text-white">
                        2K
                    </span>
                ) : null}
            </div>

            <div className="flex items-center justify-between gap-2 px-3 py-2 text-xs text-stone-600 dark:text-stone-400">
                <span className="truncate font-mono text-[11px]">{item.card.profileId}</span>
                <span className="shrink-0 tabular-nums">
                    {item.activeCandidates} / {item.totalCandidates} 候选
                </span>
            </div>

            <div className="flex items-center gap-1 border-t border-stone-200 px-2.5 py-2 dark:border-stone-800">
                <Button size="small" className="shrink-0 whitespace-nowrap" icon={<Layers className="size-3.5" />} onClick={onOpenCandidates}>
                    候选
                </Button>

                <Button
                    size="small"
                    className="shrink-0 whitespace-nowrap"
                    icon={<Wand2 className="size-3.5" />}
                    disabled={!completedTarget || upscaleBusy}
                    loading={upscaleBusy}
                    onClick={onUpscale}
                >
                    {upscale?.status === "completed" ? "已 2K" : "2K"}
                </Button>

                <Button size="small" className="shrink-0 whitespace-nowrap" icon={<MapPin className="size-3.5" />} onClick={onLocateCanvas}>
                    定位
                </Button>

                <Button
                    size="small"
                    type="link"
                    className="!ml-auto shrink-0 whitespace-nowrap !px-1"
                    icon={<ExternalLink className="size-3.5" />}
                    onClick={onGoWorkbench}
                >
                    精调
                </Button>
            </div>
        </div>
    );
}
