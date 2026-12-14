import { useEffect, useMemo, useRef } from "react";
import { Button } from "antd";
import {
    ArrowRight,
    Clapperboard,
    FolderKanban,
    ImagePlus,
    Images,
    Maximize2,
    MessageSquareText,
    Plus,
    Power,
    RefreshCw,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate } from "react-router-dom";

import { labels, localGpuOverview, targetStatus } from "@/studio-ext/workflows-helpers";
import { secondaryNavigationTools } from "@/constant/navigation-tools";
import { cn } from "@/lib/utils";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { useAnnotationsStore } from "@/studio-ext/stores/use-annotations-store";
import { selectActiveProject, useComputeStatus, useStudioStore } from "@/studio-ext/stores/use-studio-store";
import type { AnnotationStatus, WorkbenchAnnotation } from "@/studio-ext/types";

function formatShortTime(value: string | undefined, locale: string): string {
    if (!value) return "—";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "—";
    try {
        return new Intl.DateTimeFormat(locale || "zh-CN", {
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
        }).format(date);
    } catch {
        return value.slice(0, 16).replace("T", " ");
    }
}

function annotationStatusLabel(status: AnnotationStatus, isZh: boolean): string {
    if (status === "awaiting_review") return isZh ? "待验收" : "Awaiting review";
    if (status === "in_progress") return isZh ? "处理中" : "In progress";
    return isZh ? "待处理" : "Pending";
}

export default function IndexPage() {
    const { i18n, t } = useTranslation();
    const navigate = useNavigate();
    const locale = i18n.resolvedLanguage || "zh-CN";
    const isZh = locale.startsWith("zh");

    const initialized = useStudioStore((s) => s.initialized);
    const studioLoading = useStudioStore((s) => s.loading);
    const bridgeOnline = useStudioStore((s) => s.bridgeOnline);
    const engineHealthy = useStudioStore((s) => s.engineHealthy);
    const codexImageAvailable = useStudioStore((s) => s.codexImageAvailable);
    const remoteComfy = useStudioStore((s) => s.remoteComfy);
    const cloudConfigured = useStudioStore((s) => s.features?.cloudConfigured);
    const probingRemote = useStudioStore((s) => s.probingRemote);
    const probeRemote = useStudioStore((s) => s.probeRemote);
    const cloudPower = useStudioStore((s) => s.cloudPower);
    const wakingCloud = useStudioStore((s) => s.wakingCloud);
    const sleepingCloud = useStudioStore((s) => s.sleepingCloud);
    const cloudActionError = useStudioStore((s) => s.cloudActionError);
    const wakeCloud = useStudioStore((s) => s.wakeCloud);
    const sleepCloud = useStudioStore((s) => s.sleepCloud);
    const updateStatus = useStudioStore((s) => s.updateStatus);
    const checkingUpdate = useStudioStore((s) => s.checkingUpdate);
    const updatingStudio = useStudioStore((s) => s.updatingStudio);
    const checkUpdate = useStudioStore((s) => s.checkUpdate);
    const startUpdate = useStudioStore((s) => s.startUpdate);
    const activeProjectId = useStudioStore((s) => s.activeProjectId);
    const activeProject = useStudioStore(selectActiveProject);
    const refreshStudio = useStudioStore((s) => s.refresh);
    const autoProbedRef = useRef(false);

    useEffect(() => {
        if (!initialized || !bridgeOnline || cloudConfigured === false || autoProbedRef.current) return;
        const primary = remoteComfy?.primary;
        const backup = remoteComfy?.backup;
        const anyConfigured = Boolean(primary?.configured || backup?.configured);
        const anyUnprobed = Boolean((primary?.configured && primary.reachable == null) || (backup?.configured && backup.reachable == null));
        if (anyConfigured && anyUnprobed) {
            autoProbedRef.current = true;
            void probeRemote();
        }
    }, [bridgeOnline, cloudConfigured, initialized, probeRemote, remoteComfy]);

    const canvasesHydrated = useCanvasStore((s) => s.hydrated);
    const canvasStudioProjectId = useCanvasStore((s) => s.studioProjectId);
    const canvases = useCanvasStore((s) => s.projects);
    const loadForStudioProject = useCanvasStore((s) => s.loadForStudioProject);
    const createCanvas = useCanvasStore((s) => s.createProject);

    const annotations = useAnnotationsStore((s) => s.annotations);
    const annotationsProjectId = useAnnotationsStore((s) => s.projectId);
    const loadAnnotations = useAnnotationsStore((s) => s.loadAnnotations);
    const setDrawerOpen = useAnnotationsStore((s) => s.setDrawerOpen);
    const setFocusedAnnotationId = useAnnotationsStore((s) => s.setFocusedAnnotationId);
    const requestLocate = useAnnotationsStore((s) => s.requestLocate);

    useEffect(() => {
        if (!initialized) return;
        const targetProjectId = bridgeOnline ? activeProjectId : null;
        if (canvasStudioProjectId !== targetProjectId) {
            void loadForStudioProject(targetProjectId);
        }
    }, [activeProjectId, bridgeOnline, canvasStudioProjectId, initialized, loadForStudioProject]);

    useEffect(() => {
        if (!initialized || !bridgeOnline || !activeProjectId) return;
        if (annotationsProjectId !== activeProjectId) {
            void loadAnnotations(activeProjectId);
        }
    }, [activeProjectId, annotationsProjectId, bridgeOnline, initialized, loadAnnotations]);

    const recentCanvases = useMemo(
        () =>
            [...canvases]
                .sort((a, b) => new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime())
                .slice(0, 6),
        [canvases],
    );

    const activeAnnotations = useMemo(
        () =>
            annotations
                .filter((item) => item.status === "awaiting_review" || item.status === "pending" || item.status === "in_progress")
                .sort((a, b) => {
                    const weight = (s: AnnotationStatus) => (s === "awaiting_review" ? 0 : s === "in_progress" ? 1 : 2);
                    const diff = weight(a.status) - weight(b.status);
                    if (diff !== 0) return diff;
                    return new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime();
                }),
        [annotations],
    );

    const awaitingReviewCount = useMemo(
        () => activeAnnotations.filter((item) => item.status === "awaiting_review").length,
        [activeAnnotations],
    );
    const pendingReviewCount = activeAnnotations.length - awaitingReviewCount;

    const canvasCount = canvasesHydrated ? canvases.length : (activeProject?.canvasCount ?? 0);
    const shotCount = activeProject?.shotCount ?? 0;
    const adoptedShotCount = activeProject?.adoptedShotCount ?? 0;
    const cardCount = activeProject?.cardCount ?? 0;
    const assetCount = activeProject?.assetCount ?? 0;

    const handleEnterCanvas = () => {
        if (recentCanvases[0]) {
            navigate(`/canvas/${recentCanvases[0].id}`);
            return;
        }
        navigate("/canvas");
    };

    const handleCreateCanvas = () => {
        const id = createCanvas(t("canvas.defaultTitle", { count: canvases.length + 1 }));
        navigate(`/canvas/${id}`);
    };

    const handleOpenAnnotation = (annotation: WorkbenchAnnotation) => {
        setFocusedAnnotationId(annotation.id);
        setDrawerOpen(true);
        const targetCanvasId = annotation.canvasId || ("canvasId" in annotation.anchor ? annotation.anchor.canvasId : undefined);
        if (targetCanvasId) {
            const nodeId = "nodeId" in annotation.anchor ? annotation.anchor.nodeId : undefined;
            requestLocate({
                canvasId: targetCanvasId,
                ...(nodeId ? { nodeId } : {}),
                ...(annotation.anchor.kind === "canvas_point" ? { x: annotation.anchor.x, y: annotation.anchor.y } : {}),
            });
            navigate(`/canvas/${targetCanvasId}`);
        }
    };

    const statusText = !bridgeOnline
        ? t("home.bridgeOffline")
        : engineHealthy
          ? t("home.bridgeOnlineEngineReady")
          : t("home.bridgeOnlineEngineOffline");

    const statusDotClass = !bridgeOnline
        ? "bg-stone-400 dark:bg-stone-500"
        : engineHealthy
          ? "bg-emerald-500"
          : "bg-amber-500";

    return (
        <main className="h-full overflow-y-auto bg-background text-stone-950 dark:text-stone-100">
            <div className="mx-auto max-w-[1200px] px-6 py-10 lg:px-10 lg:py-12">
                {!initialized && studioLoading ? (
                    <div className="flex min-h-[260px] items-center justify-center text-sm text-stone-500 dark:text-stone-400">
                        {t("home.loadingStudio")}
                    </div>
                ) : (
                    <>
                        {initialized && !bridgeOnline ? (
                            <div className="mb-8 flex flex-wrap items-center justify-between gap-3 border-b border-stone-200 pb-4 text-sm text-stone-600 dark:border-stone-800 dark:text-stone-300">
                                <div className="flex min-w-0 items-center gap-2.5">
                                    <span className="size-2 shrink-0 rounded-full bg-stone-400 dark:bg-stone-500" />
                                    <span>{t("home.bridgeOfflineHint")}</span>
                                </div>
                                <Button
                                    size="small"
                                    icon={<RefreshCw className="size-3.5" />}
                                    onClick={() => void refreshStudio()}
                                >
                                    {t("home.retryConnection")}
                                </Button>
                            </div>
                        ) : null}

                        <header className="pb-9">
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-stone-500 dark:text-stone-400">
                                <span className="inline-flex items-center gap-1.5 font-medium text-stone-700 dark:text-stone-300">
                                    <span className={cn("inline-block size-2 rounded-full", statusDotClass)} />
                                    {statusText}
                                </span>
                                {activeProject ? (
                                    <>
                                        <span className="opacity-40">/</span>
                                        <span className="font-mono">{activeProject.id}</span>
                                        {activeProject.aspect ? (
                                            <>
                                                <span className="opacity-40">/</span>
                                                <span className="font-mono">{activeProject.aspect}</span>
                                            </>
                                        ) : null}
                                    </>
                                ) : null}
                            </div>

                            <div className="mt-4 flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between">
                                <div className="min-w-0 max-w-2xl">
                                    <h1 className="text-3xl font-semibold tracking-tight text-stone-950 sm:text-4xl dark:text-stone-50">
                                        {activeProject ? activeProject.title || activeProject.id : t("meta.title")}
                                    </h1>
                                    <p className="mt-2.5 text-sm leading-6 text-stone-500 sm:text-[15px] dark:text-stone-400">
                                        {activeProject
                                            ? activeProject.summary || t("home.studioSubtitle")
                                            : bridgeOnline
                                              ? t("home.noActiveProjectDescription")
                                              : t("home.studioSubtitle")}
                                    </p>
                                </div>

                                <div className="flex shrink-0 flex-wrap items-center gap-2">
                                    <Button
                                        type="primary"
                                        size="middle"
                                        icon={<Maximize2 className="size-4" />}
                                        onClick={handleEnterCanvas}
                                    >
                                        {t("home.enterCanvas")}
                                    </Button>
                                    <Button
                                        size="middle"
                                        icon={<ImagePlus className="size-4" />}
                                        onClick={() => navigate("/image")}
                                    >
                                        {isZh ? "去生图" : "Images"}
                                    </Button>
                                    <Button
                                        size="middle"
                                        icon={<Clapperboard className="size-4" />}
                                        onClick={() => navigate("/shots")}
                                    >
                                        {t("home.shotBoard")}
                                    </Button>
                                    <Button
                                        size="middle"
                                        icon={<Images className="size-4" />}
                                        onClick={() => navigate("/assets")}
                                    >
                                        {t("home.projectAssets")}
                                    </Button>
                                    <Button
                                        size="middle"
                                        icon={<FolderKanban className="size-4" />}
                                        onClick={() => navigate("/projects")}
                                    >
                                        {t("home.projectManagement")}
                                    </Button>
                                </div>
                            </div>
                        </header>

                        <StudioStatusOverviewCard
                            isZh={isZh}
                            bridgeOnline={bridgeOnline}
                            engineHealthy={engineHealthy}
                            codexImageAvailable={codexImageAvailable}
                            remoteComfy={remoteComfy}
                            probingRemote={probingRemote}
                            cloudPower={cloudPower}
                            wakingCloud={wakingCloud}
                            sleepingCloud={sleepingCloud}
                            cloudActionError={cloudActionError}
                            updateStatus={updateStatus}
                            checkingUpdate={checkingUpdate}
                            updatingStudio={updatingStudio}
                            onProbeRemote={() => void probeRemote()}
                            onWakeCloud={() => void wakeCloud()}
                            onSleepCloud={() => void sleepCloud()}
                            onCheckUpdate={() => void checkUpdate(true)}
                            onStartUpdate={() => void startUpdate()}
                        />

                        <section
                            aria-label="Studio metrics"
                            className="grid grid-cols-2 divide-y divide-stone-200 border-y border-stone-200 sm:grid-cols-5 sm:divide-x sm:divide-y-0 dark:divide-stone-800 dark:border-stone-800"
                        >
                            <MetricCell
                                label={t("home.metricsCanvases")}
                                value={canvasCount}
                                onClick={() => navigate("/canvas")}
                            />
                            <MetricCell
                                label={t("home.metricsShots")}
                                value={shotCount}
                                subtext={adoptedShotCount > 0 ? t("home.metricsAdopted", { count: adoptedShotCount }) : undefined}
                                onClick={() => navigate("/shots")}
                            />
                            <MetricCell
                                label={t("home.metricsCards")}
                                value={cardCount}
                                onClick={() => navigate("/shots")}
                            />
                            <MetricCell
                                label={t("home.metricsAssets")}
                                value={assetCount}
                                onClick={() => navigate("/assets")}
                            />
                            <MetricCell
                                label={t("home.metricsReviews")}
                                value={activeAnnotations.length}
                                accent={awaitingReviewCount > 0}
                                subtext={
                                    awaitingReviewCount > 0
                                        ? t("home.awaitingReviewCount", { count: awaitingReviewCount })
                                        : pendingReviewCount > 0
                                          ? t("home.pendingReviewCount", { count: pendingReviewCount })
                                          : undefined
                                }
                                onClick={() => setDrawerOpen(true)}
                            />
                        </section>

                        <div className="grid grid-cols-1 gap-10 pt-10 lg:grid-cols-12">
                            <section className="lg:col-span-7">
                                <div className="mb-3 flex items-center justify-between gap-3">
                                    <h2 className="text-sm font-semibold tracking-tight text-stone-900 dark:text-stone-100">
                                        {t("home.recentCanvases")}
                                    </h2>
                                    <div className="flex items-center gap-3">
                                        <button
                                            type="button"
                                            onClick={handleCreateCanvas}
                                            className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-stone-600 transition hover:text-stone-950 dark:text-stone-400 dark:hover:text-stone-100"
                                        >
                                            <Plus className="size-3.5" />
                                            <span>{t("home.newCanvas")}</span>
                                        </button>
                                        <Link
                                            to="/canvas"
                                            className="inline-flex items-center gap-1 text-xs font-medium text-stone-500 transition hover:text-stone-950 dark:text-stone-400 dark:hover:text-stone-100"
                                        >
                                            <span>{t("home.viewAllCanvases")}</span>
                                            <ArrowRight className="size-3.5" />
                                        </Link>
                                    </div>
                                </div>

                                {!canvasesHydrated ? (
                                    <div className="border-t border-stone-200 py-8 text-sm text-stone-500 dark:border-stone-800 dark:text-stone-400">
                                        {t("canvas.loading")}
                                    </div>
                                ) : recentCanvases.length === 0 ? (
                                    <div className="border-t border-stone-200 py-8 dark:border-stone-800">
                                        <p className="text-sm font-medium text-stone-800 dark:text-stone-200">
                                            {activeProject || !bridgeOnline ? t("home.noCanvases") : t("home.noActiveProject")}
                                        </p>
                                        <p className="mt-1 text-xs leading-5 text-stone-500 dark:text-stone-400">
                                            {activeProject || !bridgeOnline
                                                ? t("home.noCanvasesDescription")
                                                : t("home.noActiveProjectDescription")}
                                        </p>
                                        <div className="mt-4">
                                            {activeProject || !bridgeOnline ? (
                                                <Button size="small" type="primary" icon={<Plus className="size-3.5" />} onClick={handleCreateCanvas}>
                                                    {t("home.createFirstCanvas")}
                                                </Button>
                                            ) : (
                                                <Button size="small" type="primary" icon={<FolderKanban className="size-3.5" />} onClick={() => navigate("/projects")}>
                                                    {t("home.projectManagement")}
                                                </Button>
                                            )}
                                        </div>
                                    </div>
                                ) : (
                                    <ul className="divide-y divide-stone-200/80 border-y border-stone-200 dark:divide-stone-800/80 dark:border-stone-800">
                                        {recentCanvases.map((canvas) => (
                                            <li key={canvas.id}>
                                                <Link
                                                    to={`/canvas/${canvas.id}`}
                                                    className="group flex items-center justify-between gap-4 py-3.5 transition hover:bg-stone-100/60 dark:hover:bg-stone-900/60 -mx-2 px-2 rounded-md"
                                                >
                                                    <div className="min-w-0 flex-1">
                                                        <div className="truncate text-sm font-medium text-stone-900 dark:text-stone-100">
                                                            {canvas.title || t("canvas.project.untitled")}
                                                        </div>
                                                        <div className="mt-0.5 text-xs tabular-nums text-stone-500 dark:text-stone-400">
                                                            {t("canvas.project.stats", {
                                                                nodes: canvas.nodes.length,
                                                                connections: canvas.connections.length,
                                                            })}
                                                        </div>
                                                    </div>
                                                    <div className="flex shrink-0 items-center gap-3 text-xs tabular-nums text-stone-400 dark:text-stone-500">
                                                        <span>{formatShortTime(canvas.updatedAt, locale)}</span>
                                                        <ArrowRight className="size-3.5 opacity-0 transition group-hover:translate-x-0.5 group-hover:opacity-100" />
                                                    </div>
                                                </Link>
                                            </li>
                                        ))}
                                    </ul>
                                )}
                            </section>

                            <aside className="space-y-8 lg:col-span-5">
                                <section>
                                    <div className="mb-3 flex items-center justify-between gap-3">
                                        <h2 className="text-sm font-semibold tracking-tight text-stone-900 dark:text-stone-100">
                                            {t("home.reviewQueue")}
                                        </h2>
                                        <button
                                            type="button"
                                            onClick={() => setDrawerOpen(true)}
                                            className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-stone-500 transition hover:text-stone-950 dark:text-stone-400 dark:hover:text-stone-100"
                                        >
                                            <MessageSquareText className="size-3.5" />
                                            <span>{t("home.openReviewDrawer")}</span>
                                        </button>
                                    </div>

                                    {activeAnnotations.length === 0 ? (
                                        <div className="border-t border-stone-200 py-6 text-xs leading-5 text-stone-500 dark:border-stone-800 dark:text-stone-400">
                                            {t("home.noActiveAnnotations")}
                                        </div>
                                    ) : (
                                        <ul className="divide-y divide-stone-200/80 border-y border-stone-200 dark:divide-stone-800/80 dark:border-stone-800">
                                            {activeAnnotations.slice(0, 4).map((item) => (
                                                <li key={item.id}>
                                                    <button
                                                        type="button"
                                                        onClick={() => handleOpenAnnotation(item)}
                                                        className="group -mx-2 flex w-[calc(100%+1rem)] cursor-pointer items-start justify-between gap-3 rounded-md px-2 py-3 text-left transition hover:bg-stone-100/60 dark:hover:bg-stone-900/60"
                                                    >
                                                        <div className="min-w-0 flex-1">
                                                            <div className="flex items-center gap-2">
                                                                <span
                                                                    className={cn(
                                                                        "inline-block size-1.5 shrink-0 rounded-full",
                                                                        item.status === "awaiting_review"
                                                                            ? "bg-emerald-500"
                                                                            : "bg-amber-500",
                                                                    )}
                                                                />
                                                                <span className="text-[11px] font-medium text-stone-500 dark:text-stone-400">
                                                                    {annotationStatusLabel(item.status, isZh)}
                                                                </span>
                                                                <span className="text-[11px] tabular-nums text-stone-400 dark:text-stone-500">
                                                                    {formatShortTime(item.updatedAt, locale)}
                                                                </span>
                                                            </div>
                                                            <p className="mt-1 line-clamp-2 text-xs leading-5 text-stone-800 dark:text-stone-200">
                                                                {item.content}
                                                            </p>
                                                        </div>
                                                        <ArrowRight className="mt-1 size-3.5 shrink-0 text-stone-400 opacity-0 transition group-hover:translate-x-0.5 group-hover:opacity-100" />
                                                    </button>
                                                </li>
                                            ))}
                                        </ul>
                                    )}
                                </section>

                                <section>
                                    <h2 className="mb-3 text-sm font-semibold tracking-tight text-stone-900 dark:text-stone-100">
                                        {t("home.standaloneTools")}
                                    </h2>
                                    <ul className="divide-y divide-stone-200/80 border-y border-stone-200 dark:divide-stone-800/80 dark:border-stone-800">
                                        {secondaryNavigationTools.filter(tool => tool.slug !== "workflows").map((tool) => {
                                            const Icon = tool.icon;
                                            return (
                                                <li key={tool.slug}>
                                                    <Link
                                                        to={`/${tool.slug}`}
                                                        className="group -mx-2 flex items-center justify-between gap-3 rounded-md px-2 py-3 text-sm text-stone-700 transition hover:bg-stone-100/60 hover:text-stone-950 dark:text-stone-300 dark:hover:bg-stone-900/60 dark:hover:text-stone-50"
                                                    >
                                                        <span className="flex items-center gap-2.5">
                                                            <Icon className="size-4 text-stone-500 dark:text-stone-400" />
                                                            <span>{t(`navigation.${tool.slug}`)}</span>
                                                        </span>
                                                        <ArrowRight className="size-3.5 text-stone-400 opacity-0 transition group-hover:translate-x-0.5 group-hover:opacity-100" />
                                                    </Link>
                                                </li>
                                            );
                                        })}
                                    </ul>
                                </section>
                            </aside>
                        </div>
                    </>
                )}
            </div>
        </main>
    );
}

function StudioStatusOverviewCard({
    isZh,
    bridgeOnline,
    engineHealthy,
    codexImageAvailable,
    remoteComfy,
    probingRemote,
    cloudPower,
    wakingCloud,
    sleepingCloud,
    cloudActionError,
    updateStatus,
    checkingUpdate,
    updatingStudio,
    onProbeRemote,
    onWakeCloud,
    onSleepCloud,
    onCheckUpdate,
    onStartUpdate,
}: {
    isZh: boolean;
    bridgeOnline: boolean;
    engineHealthy: boolean;
    codexImageAvailable: boolean;
    remoteComfy: ReturnType<typeof useStudioStore.getState>["remoteComfy"];
    probingRemote: boolean;
    cloudPower: ReturnType<typeof useStudioStore.getState>["cloudPower"];
    wakingCloud: boolean;
    sleepingCloud: boolean;
    cloudActionError: string | null;
    updateStatus: ReturnType<typeof useStudioStore.getState>["updateStatus"];
    checkingUpdate: boolean;
    updatingStudio: boolean;
    onProbeRemote: () => void;
    onWakeCloud: () => void;
    onSleepCloud: () => void;
    onCheckUpdate: () => void;
    onStartUpdate: () => void;
}) {
    const pro = useStudioStore(s => s.edition === "pro");
    const compute = useComputeStatus();
    const { features, localHardware, computeTargets: targets } = compute;
    const showLocal = features?.localGpu !== false || Boolean(localHardware) || pro;
    const gpu = localGpuOverview(compute, isZh);
    const localImage = targets.find(t => t.id === "local:image");
    const localImageReady = Boolean(localImage?.reachable || localImage?.online);
    const primary = remoteComfy?.primary;
    const backup = remoteComfy?.backup;
    const anyConfigured = features?.cloudConfigured ?? Boolean(primary?.configured || backup?.configured);
    const anyOnline = Boolean(primary?.reachable === true || backup?.reachable === true);
    const anyOffline = Boolean(
        anyConfigured && !anyOnline && (primary?.reachable === false || backup?.reachable === false),
    );

    const localDot = !bridgeOnline
        ? "bg-stone-400 dark:bg-stone-500"
        : engineHealthy
          ? "bg-emerald-500"
          : "bg-amber-500";
    const localTitle = !bridgeOnline
        ? (isZh ? "Bridge 离线" : "Bridge offline")
        : engineHealthy
          ? (isZh ? "已就绪" : "Ready")
          : (isZh ? "引擎未启动" : "Engine offline");
    const upToDateSuffix =
        bridgeOnline &&
        !updatingStudio &&
        updateStatus?.checkedAt &&
        !updateStatus.hasUpdate &&
        !updateStatus.checkError
            ? (isZh ? " · 已是最新" : " · Up to date")
            : "";
    const localDesc = !bridgeOnline
        ? (isZh ? "请先启动本地工作台服务" : "Start local studio services first")
        : `${isZh ? "管理画布、素材和生成任务" : "Manages canvases, assets and jobs"}${upToDateSuffix}`;

    const imageDot = !bridgeOnline
        ? "bg-stone-400 dark:bg-stone-500"
        : codexImageAvailable || localImageReady
          ? "bg-emerald-500"
          : features?.cloudConfigured === false ? "bg-stone-400" : "bg-sky-500";
    const imageTitle = !bridgeOnline
        ? (isZh ? "待连接" : "Waiting")
        : codexImageAvailable
          ? (isZh ? "Codex 本机直出" : "Codex local image")
          : localImageReady ? (isZh ? "本机 H3 生图" : "Local H3 Image")
          : features?.cloudConfigured === false ? (isZh ? "待配置" : "Setup required")
          : (isZh ? "云端 H3 备用" : "Cloud H3 fallback");
    const imageDesc = !bridgeOnline
        ? (isZh ? "连接本地工作台后自动检测" : "Detected once Bridge connects")
        : codexImageAvailable
          ? (isZh ? "生图免占云端显卡，适合先定角色与首尾帧" : "Free of cloud GPU; great for character & frame prep")
          : localImageReady ? (isZh ? "本机 8189 已连接" : "Local 8189 is online")
          : features?.cloudConfigured === false ? (isZh ? "请登录 Codex 或启动本机生图服务" : "Sign in to Codex or start the local image service")
          : (isZh ? "未检测到本机 Codex，生图自动走云端 H3" : "No local Codex found; uses cloud H3 Image");

    const formatSlot = (label: string, slot: typeof primary) => {
        if (!slot?.configured) return null;
        const mask = slot.host ? ` (${slot.host})` : "";
        const state = slot.reachable === true
            ? (isZh ? "在线" : "online")
            : slot.reachable === false
              ? (isZh ? "未连通" : "offline")
              : (isZh ? "待测" : "unchecked");
        return `${label}${mask} ${state}`;
    };
    const slotText = [
        formatSlot(isZh ? "主槽" : "Primary", primary),
        formatSlot(isZh ? "备槽" : "Backup", backup),
    ]
        .filter(Boolean)
        .join(" · ");

    const busySlots = useStudioStore(s => s.busyCloudSlots);
    const slots = cloudPower?.slots ?? (cloudPower?.configured ? [{ ...cloudPower, slot: cloudPower.activeSlot ?? "primary" }] : []);
    const refreshPool = async () => {
        try {
            await useStudioStore.getState().refreshTargets(true);
        } catch (error) {
            useStudioStore.setState({ cloudActionError: String(error) });
        }
    };
    const hasAutoPower = features?.cloudConfigured !== false && Boolean(cloudPower?.configured);
    const showSlots = hasAutoPower && (pro || slots.length > 1) && slots.length > 0;
    const isCloudWaking = Boolean(
        hasAutoPower && (wakingCloud || cloudPower?.phase === "waking" || cloudPower?.phase === "waiting_comfy"),
    );
    const isCloudReady = Boolean(hasAutoPower && (cloudPower?.phase === "ready" || cloudPower?.comfyReady === true));
    const isCloudStopping = Boolean(hasAutoPower && (sleepingCloud || cloudPower?.phase === "stopping"));
    const cloudErrText = cloudActionError || (cloudPower?.phase === "error" ? (cloudPower.lastError || cloudPower.message) : null);
    const isCloudError = Boolean(hasAutoPower && !isCloudWaking && !isCloudReady && cloudErrText);

    let remoteDot = "bg-stone-400 dark:bg-stone-500";
    let remoteTitle = isZh ? "待连接" : "Waiting";
    let remoteDesc = isZh ? "连接工作台后可控制云端显卡" : "Connect Bridge to check cloud GPU";

    if (bridgeOnline && hasAutoPower) {
        const instPrefix = cloudPower?.maskedInstance ? `${cloudPower.maskedInstance} · ` : "";
        const idleMin = cloudPower?.idleShutdownMinutes ?? 20;
        if (isCloudReady) {
            remoteDot = "bg-emerald-500";
            remoteTitle = isZh ? "已开机就绪" : "Running & ready";
            if (cloudPower?.errorHold) {
                remoteDesc = isZh
                    ? `${instPrefix}报错保机中（不自动关机，可手动点关机）`
                    : `${instPrefix}Error-hold active (auto-sleep paused)`;
            } else if (typeof cloudPower?.idleRemainingSeconds === "number" && idleMin > 0) {
                const remainMin = Math.max(1, Math.ceil(cloudPower.idleRemainingSeconds / 60));
                remoteDesc = isZh
                    ? `${instPrefix}空闲约 ${remainMin} 分钟后自动停表`
                    : `${instPrefix}Auto-sleeps in ~${remainMin} min idle`;
            } else {
                remoteDesc = isZh ? `${instPrefix}云端算力已就绪` : `${instPrefix}Cloud GPU ready`;
            }
        } else if (isCloudWaking) {
            remoteDot = "bg-amber-500 animate-pulse";
            remoteTitle = isZh ? "开机中..." : "Waking GPU...";
            remoteDesc = cloudPower?.message || (isZh ? "正在启动云端显卡（预计 40–90 秒）..." : "Starting cloud GPU (40–90s)...");
        } else if (isCloudStopping) {
            remoteDot = "bg-stone-400 dark:bg-stone-500";
            remoteTitle = isZh ? "关机中..." : "Stopping...";
            remoteDesc = cloudPower?.message || (isZh ? "正在关机停表..." : "Powering off GPU...");
        } else if (isCloudError) {
            remoteDot = "bg-amber-500";
            remoteTitle = isZh ? "开机异常" : "Wake error";
            remoteDesc = cloudErrText || (isZh ? "云端显卡开机失败" : "Cloud GPU error");
        } else {
            remoteDot = "bg-stone-400 dark:bg-stone-500";
            remoteTitle = isZh ? "待机省钱中" : "Asleep (0 GPU cost)";
            const idleNote = idleMin > 0
                ? (isZh ? `，空闲 ${idleMin} 分钟自动停表` : `; auto-sleeps after ${idleMin}m idle`)
                : "";
            remoteDesc = isZh
                ? `${instPrefix}未开机不计费；点生成视频会自动开机${idleNote}`
                : `${instPrefix}No GPU charge; wakes automatically on video job${idleNote}`;
        }
    } else if (bridgeOnline) {
        remoteDot = !anyConfigured
            ? "bg-stone-400 dark:bg-stone-500"
            : anyOnline
              ? "bg-emerald-500"
              : anyOffline
                ? "bg-amber-500"
                : "bg-stone-400 dark:bg-stone-500";
        remoteTitle = !anyConfigured
            ? (isZh ? "未配置（无 Token 不扣费）" : "Not configured (no GPU charges)")
            : anyOnline
              ? (isZh ? "已连通" : "Reachable")
              : anyOffline
                ? (isZh ? "当前未连通" : "Unreachable")
                : (isZh ? "已配置（待测）" : "Configured");
        remoteDesc = !anyConfigured
            ? (isZh ? "未配置云端 Token 时仅使用本机算力，不会消耗任何云端资费；填入 Token 或网址即可同时调用云端" : "Local compute only, with no cloud GPU charges. Add a token or URL to use cloud compute too.")
            : anyOffline
              ? `${slotText}${isZh ? "（若云端尚未开机属正常）" : " (normal if instance is stopped)"}`
              : slotText;
    }

    const showHasUpdateBtn = Boolean(bridgeOnline && updateStatus?.hasUpdate);

    return (
        <section
            aria-label={isZh ? "运行状态直览" : "Studio connection overview"}
            className="mb-8 grid grid-cols-1 divide-y divide-stone-200 rounded-xl border border-stone-200 bg-card md:grid-cols-3 md:divide-x md:divide-y-0 dark:divide-stone-800 dark:border-stone-800"
        >
            <div className="flex items-start justify-between gap-3 px-4 py-3.5 sm:px-5">
                <div className="min-w-0">
                    <div className="text-xs font-medium text-stone-500 dark:text-stone-400">
                        {isZh ? "本地服务" : "Local workbench"}
                    </div>
                    <div className="mt-1 flex items-center gap-2 text-sm font-semibold text-stone-950 dark:text-stone-50">
                        <span className={cn("inline-block size-2 shrink-0 rounded-full", localDot)} />
                        <span>{localTitle}</span>
                    </div>
                    <p className="mt-1 text-xs leading-5 text-stone-500 dark:text-stone-400">{localDesc}</p>
                </div>
                {showHasUpdateBtn ? (
                    <Button
                        size="small"
                        type="primary"
                        className="shrink-0"
                        loading={updatingStudio}
                        onClick={() => {
                            if (updateStatus?.canAutoRestart) onStartUpdate();
                            else onCheckUpdate();
                        }}
                    >
                        {isZh ? "有新版" : "Update"}
                    </Button>
                ) : (
                    <Button
                        size="small"
                        className="shrink-0"
                        icon={<RefreshCw className={cn("size-3", checkingUpdate && "animate-spin")} />}
                        loading={checkingUpdate}
                        disabled={!bridgeOnline || updatingStudio}
                        onClick={onCheckUpdate}
                    >
                        {isZh ? "检查更新" : "Check update"}
                    </Button>
                )}
            </div>

            <div className="px-4 py-3.5 sm:px-5">
                <div className="text-xs font-medium text-stone-500 dark:text-stone-400">
                    {isZh ? "生图通路" : "Image pipeline"}
                </div>
                <div className="mt-1 flex items-center gap-2 text-sm font-semibold text-stone-950 dark:text-stone-50">
                    <span className={cn("inline-block size-2 shrink-0 rounded-full", imageDot)} />
                    <span>{imageTitle}</span>
                </div>
                <p className="mt-1 text-xs leading-5 text-stone-500 dark:text-stone-400">{imageDesc}</p>
            </div>

            <div className="min-w-0 space-y-3 divide-y divide-stone-200/70 px-4 py-3.5 sm:px-5 dark:divide-stone-800">
                {showLocal ? (
                    <div className="space-y-1 pb-3">
                        <div className="flex flex-wrap items-center justify-between gap-1 text-xs font-medium text-stone-500 dark:text-stone-400">
                            <span>{isZh ? "本机显卡（Tela / 本地算力）" : "Local GPU (Tela)"}</span>
                            <div className="flex items-center gap-2">
                                {pro ? (
                                    <Link to="/workflows" className="text-sky-700 hover:underline dark:text-sky-400">
                                        {isZh ? "工作流管理 ↗" : "Workflows ↗"}
                                    </Link>
                                ) : null}
                                <Button size="small" type="text" onClick={refreshPool} disabled={!engineHealthy}>
                                    {isZh ? "检测显卡" : "Check GPU"}
                                </Button>
                            </div>
                        </div>
                        <div className="flex items-center gap-2 text-sm font-semibold text-stone-950 dark:text-stone-50">
                            <span className={cn("inline-block size-2 shrink-0 rounded-full", gpu.dot)} />
                            {gpu.title}
                        </div>
                        {gpu.description ? (
                            <p className="text-xs leading-5 text-stone-500 dark:text-stone-400">
                                {gpu.description}
                                {gpu.setup ? <code className="ml-1 select-all break-words">{gpu.setup}</code> : null}
                            </p>
                        ) : null}
                        <div className="space-y-1 text-xs">
                            {(["local:video", "local:image"] as const).map((id) => {
                                const info = targets.find((t) => t.id === id);
                                if (!pro && !info?.configured && !info?.online && !info?.reachable && !info?.busy) return null;
                                const st = targetStatus(info);
                                const dot = st === "在线" ? "bg-emerald-500" : st === "忙碌" ? "bg-amber-500" : "bg-stone-400";
                                return (
                                    <div key={id} className="flex items-center justify-between gap-2 text-stone-700 dark:text-stone-300">
                                        <span className="flex items-center gap-1.5 font-medium">
                                            <span className={cn("inline-block size-1.5 rounded-full", dot)} />
                                            {labels[id]}
                                        </span>
                                        <span className="tabular-nums text-stone-500 dark:text-stone-400">
                                            {st}
                                            {info?.maskedHost ? ` · ${info.maskedHost}` : ""}
                                        </span>
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                ) : null}
                <div>
                    <div className="flex flex-wrap items-center justify-between gap-1 text-xs font-medium text-stone-500 dark:text-stone-400">
                        <span>{isZh ? "云端显卡（按需 Token / 6006）" : "Cloud GPU (Token / 6006)"}</span>
                        {showSlots && cloudPower?.concurrencyMode ? (
                            <span className="rounded bg-stone-100 px-1.5 py-0.5 text-[11px] dark:bg-stone-800">
                                {cloudPower.concurrencyMode === "parallel" ? "双路并发已开" : "主备容灾"}
                            </span>
                        ) : null}
                        {hasAutoPower || anyConfigured ? (
                            <div className="flex items-center gap-1.5">
                                {bridgeOnline && hasAutoPower && !showSlots ? (
                                    isCloudReady ? (
                                        <Button
                                            size="small"
                                            icon={<Power className="size-3" />}
                                            loading={isCloudStopping}
                                            onClick={onSleepCloud}
                                        >
                                            {isZh ? "关机" : "Sleep"}
                                        </Button>
                                    ) : isCloudWaking ? (
                                        <Button size="small" loading disabled>
                                            {isZh ? "开机中" : "Waking"}
                                        </Button>
                                    ) : (
                                        <Button
                                            size="small"
                                            type="primary"
                                            icon={<Power className="size-3" />}
                                            loading={isCloudStopping}
                                            disabled={isCloudStopping}
                                            onClick={onWakeCloud}
                                        >
                                            {isZh ? "开机" : "Wake"}
                                        </Button>
                                    )
                                ) : null}
                                <Button
                                    size="small"
                                    className="shrink-0"
                                    icon={<RefreshCw className={cn("size-3", probingRemote && "animate-spin")} />}
                                    loading={probingRemote}
                                    disabled={!bridgeOnline}
                                    onClick={onProbeRemote}
                                    aria-label={hasAutoPower ? (isZh ? "刷新云端状态" : "Refresh cloud status") : undefined}
                                    title={hasAutoPower ? (isZh ? "刷新状态" : "Refresh status") : undefined}
                                >
                                    {hasAutoPower ? null : (isZh ? "测连通" : "Check")}
                                </Button>
                            </div>
                        ) : null}
                    </div>
                    {showSlots ? (
                        <div className="divide-y divide-stone-200/70 dark:divide-stone-800">
                            {slots.map((slot) => {
                                const slotReady = slot.phase === "ready" || slot.comfyReady === true;
                                const slotWaking = slot.phase === "waking" || slot.phase === "waiting_comfy" || busySlots[slot.slot] === "waking";
                                const slotStopping = slot.phase === "stopping" || busySlots[slot.slot] === "sleeping";
                                const slotError = slot.phase === "error";
                                const slotCanSleep = slotReady || slot.phase === "waiting_comfy" || slotError || slot.instanceStatus === "running";
                                const slotDot = slotReady ? "bg-emerald-500" : slotWaking ? "bg-amber-500 animate-pulse" : slotError ? "bg-red-500" : "bg-stone-400";
                                const slotDisabled = slot.configured === false;
                                return (
                                    <div key={slot.slot} className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs">
                                        <div className="min-w-0">
                                            <div className="flex items-center gap-1.5 font-medium text-stone-800 dark:text-stone-200">
                                                <span className={cn("inline-block size-1.5 shrink-0 rounded-full", slotDot)} />
                                                <span>{slot.label || labels["cloud:" + slot.slot] || slot.slot}</span>
                                                {slot.maskedInstance ? (
                                                    <span className="font-mono text-[11px] text-stone-400">{slot.maskedInstance}</span>
                                                ) : null}
                                            </div>
                                            <div className={cn("mt-0.5 text-[11px]", slotError ? "text-amber-600 dark:text-amber-400" : "text-stone-500 dark:text-stone-400")}>
                                                {slotReady
                                                    ? slot.errorHold
                                                        ? "报错保机中"
                                                        : slot.idleRemainingSeconds != null
                                                          ? `已就绪 · 空闲约 ${Math.max(1, Math.ceil(slot.idleRemainingSeconds / 60))} 分钟后停表`
                                                          : "已开机就绪"
                                                    : slotWaking
                                                      ? slot.message || "开机中..."
                                                      : slotStopping
                                                        ? "关机中..."
                                                        : slotError
                                                          ? slot.lastError || slot.message || "实例状态异常"
                                                          : "待机省钱中（0算力费）"}
                                            </div>
                                        </div>
                                        <div className="flex shrink-0 items-center gap-1.5">
                                            <Button
                                                size="small"
                                                type={slotReady ? "default" : "primary"}
                                                loading={slotWaking}
                                                disabled={slotDisabled || slotReady || slotWaking || slotStopping}
                                                onClick={() => void useStudioStore.getState().wakeCloud(slot.slot)}
                                            >
                                                开机
                                            </Button>
                                            <Button
                                                size="small"
                                                loading={slotStopping}
                                                disabled={slotDisabled || !slotCanSleep || slotStopping}
                                                onClick={() => void useStudioStore.getState().sleepCloud(slot.slot)}
                                            >
                                                关机
                                            </Button>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    ) : (
                        <>
                            <div className="mt-1 flex items-center gap-2 text-sm font-semibold text-stone-950 dark:text-stone-50">
                                <span className={cn("inline-block size-2 shrink-0 rounded-full", remoteDot)} />
                                <span>{remoteTitle}</span>
                            </div>
                            <p className="mt-1 text-xs leading-5 text-stone-500 dark:text-stone-400">{remoteDesc}</p>
                        </>
                    )}
                    {cloudActionError && (showSlots || remoteDesc !== cloudActionError) ? (
                        <p role="alert" className="mt-1 text-xs leading-5 text-amber-600 dark:text-amber-400">{cloudActionError}</p>
                    ) : null}
                </div>
            </div>
        </section>
    );
}

function MetricCell({
    label,
    value,
    subtext,
    accent = false,
    onClick,
}: {
    label: string;
    value: number;
    subtext?: string;
    accent?: boolean;
    onClick: () => void;
}) {
    return (
        <button
            type="button"
            onClick={onClick}
            className="group flex cursor-pointer flex-col items-start px-4 py-4 text-left transition first:pl-0 hover:bg-stone-100/50 dark:hover:bg-stone-900/50 sm:px-5 sm:first:pl-0"
        >
            <span className="text-xs font-medium text-stone-500 transition group-hover:text-stone-800 dark:text-stone-400 dark:group-hover:text-stone-200">
                {label}
            </span>
            <div className="mt-1.5 flex items-baseline gap-2">
                <span
                    className={cn(
                        "text-2xl font-semibold tracking-tight tabular-nums",
                        accent ? "text-emerald-600 dark:text-emerald-400" : "text-stone-950 dark:text-stone-50",
                    )}
                >
                    {value}
                </span>
                {subtext ? (
                    <span className="truncate text-xs tabular-nums text-stone-500 dark:text-stone-400">{subtext}</span>
                ) : null}
            </div>
        </button>
    );
}
