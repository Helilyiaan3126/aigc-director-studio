import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
    AlertTriangle,
    ChevronDown,
    ChevronUp,
    Maximize2,
    Minimize2,
    Play,
    Plus,
    SlidersHorizontal,
    X,
} from "lucide-react";
import { App, Button, Input, Popover, Tag, Tooltip } from "antd";

import { createPortal } from "react-dom";
import { VideoCardPromptPane } from "./video-card-prompt-pane";
import { useCanvasInspectorHeaderSlots, type CanvasInspectorMode } from "@/components/canvas/canvas-inspector-drawer";
import { canvasThemes } from "@/lib/canvas-theme";
import { defaultParamsForSchema, FALLBACK_VIDEO_PROFILE_ID, pickDefaultVideoProfile, reconcileParamsForSchema, reconcileSlotsForSchema, getEngineVideoProfiles, snapH3Frames } from "@/studio-ext/schema-helpers";
import { useEngineProfilesStore } from "@/studio-ext/stores/use-engine-profiles-store";
import { useStudioStore } from "@/studio-ext/stores/use-studio-store";
import { useVideoCardsStore } from "@/studio-ext/stores/use-video-cards-store";
import type { Candidate, ProfileSchema, VideoCard } from "@/studio-ext/types";
import { useConfigStore, useEffectiveConfig } from "@/stores/use-config-store";
import { useThemeStore } from "@/stores/use-theme-store";
import { DraftAutoSaveController, type DraftSaveStatus } from "./draft-autosave";
import { SchemaParamControls } from "./schema-param-controls";
import { SchemaSlotGrid, type UpstreamImageAsset } from "./schema-slot-grid";
import { ScreeningDeskSplit } from "./screening-desk-split";
import { extractCloudModelName, isCloudModelId, VideoCardModelPicker } from "./video-card-model-picker";
import { VideoCardScreeningStage } from "./video-card-screening-stage";
import { runCloudVideoCardDispatch } from "./video-card-workbench-panel";

export type CanvasVideoCardPopoverProps = {
    variant?: "drawer" | "popover";
    inspectorMode?: CanvasInspectorMode;
    upstreamImageAssets?: UpstreamImageAsset[];
    onUpstreamImported?: (nodeId: string, relPath: string) => void;
    onSyncSlotAssetToCanvas?: (relPath: string, slotLabel: string) => void;
    cardId?: string;
    projectId?: string | null;
    nodeId?: string;
    initialPrompt?: string;
    onClose: () => void;
    onCardLinked?: (card: VideoCard) => void;
    onCandidateAdopted?: (card: VideoCard, candidate: Candidate) => void;
};

export function CanvasVideoCardPopover({
    cardId,
    variant = "popover",
    inspectorMode = "drawer",
    upstreamImageAssets,
    onUpstreamImported,
    onSyncSlotAssetToCanvas,
    projectId: propProjectId,
    initialPrompt = "",
    onCardLinked,
    onCandidateAdopted,
    onClose,
}: CanvasVideoCardPopoverProps) {
    const { message } = App.useApp();
    const theme = canvasThemes[useThemeStore((s) => s.theme)];

    const activeProjectId = useStudioStore((s) => s.activeProjectId);
    const projectId = propProjectId ?? activeProjectId;

    const cards = useVideoCardsStore((s) => s.cards);
    const cardsProjectId = useVideoCardsStore((s) => s.projectId);
    const cardsLoading = useVideoCardsStore((s) => s.loading);
    const loadCards = useVideoCardsStore((s) => s.loadCards);
    const createCard = useVideoCardsStore((s) => s.createCard);
    const updateCard = useVideoCardsStore((s) => s.updateCard);
    const dispatchCard = useVideoCardsStore((s) => s.dispatchCard);
    const completeCloudCandidate = useVideoCardsStore((s) => s.completeCloudCandidate);
    const failCloudCandidate = useVideoCardsStore((s) => s.failCloudCandidate);

    const allProfiles = useEngineProfilesStore((s) => s.profiles);
    const profiles = useMemo(() => getEngineVideoProfiles(allProfiles), [allProfiles]);
    const effectiveConfig = useEffectiveConfig();
    const isAiConfigReady = useConfigStore((s) => s.isAiConfigReady);
    const openConfigDialog = useConfigStore((s) => s.openConfigDialog);

    useEffect(() => {
        if (projectId && cardsProjectId !== projectId) {
            void loadCards(projectId);
        }
    }, [cardsProjectId, loadCards, projectId]);

    const card = useMemo(() => cards.find((c) => c.id === cardId && c.projectId === projectId), [cardId, cards, projectId]);

    const [promptPrimary, setPromptPrimary] = useState(card?.promptPrimary ?? initialPrompt);
    const [promptZhNote, setPromptZhNote] = useState(card?.promptZhNote ?? "");
    const [profileId, setProfileId] = useState(card?.profileId ?? "");
    const [slots, setSlots] = useState<Record<string, string>>(card?.slots ?? {});
    const [params, setParams] = useState<Record<string, unknown>>(card?.params ?? {});
    const [expanded, setExpanded] = useState(() => {
        try {
            return window.localStorage.getItem("studio-video-card-popover-expanded") === "true";
        } catch {
            return false;
        }
    });
    const toggleExpanded = () => {
        const next = !expanded;
        try {
            window.localStorage.setItem("studio-video-card-popover-expanded", String(next));
        } catch {
            // ignore storage errors in restricted contexts
        }
        setExpanded(next);
    };

    const { metaTarget, actionsTarget } = useCanvasInspectorHeaderSlots();
    const isStage = variant === "drawer" && inspectorMode === "stage";
    const isDeskLayout = isStage || (variant !== "drawer" && expanded);
    const widthClass = variant === "drawer" ? "w-full" : expanded ? "w-[1040px] max-w-[92vw]" : "w-[760px] max-w-[90vw]";
    const closeButton = variant !== "drawer" && <Button type="text" size="small" aria-label="关闭视频卡" icon={<X className="size-4" />} onClick={onClose} />;

    const [showZhSplit, setShowZhSplit] = useState(() => Boolean(card?.promptZhNote?.trim()));
    const [showSlots, setShowSlots] = useState(true);
    const [dispatching, setDispatching] = useState(false);
    const [creating, setCreating] = useState(false);
    const [selectedCandidateId, setSelectedCandidateId] = useState<string | null>(null);

    type PopoverDraft = {
        promptPrimary: string;
        promptZhNote: string;
        profileId: string;
        slots: Record<string, string>;
        params: Record<string, unknown>;
    };
    type PopoverSavePayload = {
        projectId: string;
        draft: PopoverDraft;
    };

    const revRef = useRef<number | undefined>(card?.revision);
    const cardIdRef = useRef<string | undefined>(card?.id);
    const stateRef = useRef<PopoverDraft>({ promptPrimary, promptZhNote, profileId, slots, params });
    stateRef.current = { promptPrimary, promptZhNote, profileId, slots, params };
    const updateCardRef = useRef(updateCard);
    updateCardRef.current = updateCard;

    const autoSaveRef = useRef<DraftAutoSaveController<PopoverSavePayload, VideoCard> | null>(null);
    if (!autoSaveRef.current) {
        autoSaveRef.current = new DraftAutoSaveController<PopoverSavePayload, VideoCard>({
            debounceMs: 450,
            save: async (targetCardId, payload) => {
                const s = payload.draft;
                return updateCardRef.current(payload.projectId, targetCardId, {
                    profileId: s.profileId,
                    promptPrimary: s.promptPrimary,
                    promptZhNote: s.promptZhNote,
                    slots: s.slots,
                    params: s.params,
                });
            },
            onStateChange: (changedCardId, status) => {
                if (changedCardId === cardIdRef.current) {
                    setSaveStatus(status);
                }
            },
            onSaved: (savedCardId, saved) => {
                if (savedCardId === cardIdRef.current) {
                    revRef.current = saved.revision;
                }
            },
        });
    }
    const autoSave = autoSaveRef.current;
    const [saveStatus, setSaveStatus] = useState<DraftSaveStatus>(() => autoSave.getStatus(card?.id));

    useEffect(() => {
        if (!card) {
            if (cardIdRef.current) {
                void autoSave.flushInBackground(cardIdRef.current);
                cardIdRef.current = undefined;
                revRef.current = undefined;
                setSaveStatus(autoSave.getStatus(undefined));
            }
            return;
        }
        if (card.id !== cardIdRef.current) {
            const prevCardId = cardIdRef.current;
            if (prevCardId) {
                void autoSave.flushInBackground(prevCardId);
            }
            cardIdRef.current = card.id;
            revRef.current = card.revision;
            setSelectedCandidateId(null);
            const pendingDraft = autoSave.isDirty(card.id) ? autoSave.getLatestDraft(card.id)?.draft : null;
            const nextDraft: PopoverDraft = pendingDraft ?? {
                promptPrimary: card.promptPrimary || "",
                promptZhNote: card.promptZhNote || "",
                profileId: card.profileId || "",
                slots: { ...(card.slots || {}) },
                params: { ...(card.params || {}) },
            };
            stateRef.current = nextDraft;
            setPromptPrimary(nextDraft.promptPrimary);
            setPromptZhNote(nextDraft.promptZhNote);
            setShowZhSplit(Boolean(nextDraft.promptZhNote.trim()));
            setProfileId(nextDraft.profileId);
            setSlots(nextDraft.slots);
            setParams(nextDraft.params);
            setSaveStatus(autoSave.getStatus(card.id));
            return;
        }
        if (card.revision !== revRef.current) {
            revRef.current = card.revision;
            if (!autoSave.hasPendingWork(card.id)) {
                const nextDraft: PopoverDraft = {
                    promptPrimary: card.promptPrimary || "",
                    promptZhNote: card.promptZhNote || "",
                    profileId: card.profileId || "",
                    slots: { ...(card.slots || {}) },
                    params: { ...(card.params || {}) },
                };
                stateRef.current = nextDraft;
                setPromptPrimary(nextDraft.promptPrimary);
                setPromptZhNote(nextDraft.promptZhNote);
                setProfileId(nextDraft.profileId);
                setSlots(nextDraft.slots);
                setParams(nextDraft.params);
            }
        }
    }, [autoSave, card]);

    useEffect(() => {
        return () => {
            void autoSave.flushAllPending();
        };
    }, [autoSave]);

    const flushSave = useCallback(async (): Promise<VideoCard | null> => {
        if (!projectId || !card) return null;
        const saved = await autoSave.flush(card.id);
        return saved ?? card;
    }, [autoSave, card, projectId]);

    const handleRetrySave = useCallback(async () => {
        if (!card) return;
        try {
            await autoSave.retry(card.id);
            message.success("草稿已保存");
        } catch (err) {
            message.error(err instanceof Error ? err.message : "保存失败，请检查 Studio Bridge 连接");
        }
    }, [autoSave, card, message]);

    const scheduleSave = useCallback(
        (immediate = false) => {
            if (!projectId || !card) return;
            const snapshot: PopoverDraft = {
                promptPrimary: stateRef.current.promptPrimary,
                promptZhNote: stateRef.current.promptZhNote,
                profileId: stateRef.current.profileId,
                slots: { ...stateRef.current.slots },
                params: { ...stateRef.current.params },
            };
            autoSave.recordEdit(card.id, { projectId, draft: snapshot }, { immediate });
        },
        [autoSave, card, projectId],
    );

    const activeSchema: ProfileSchema | undefined = useMemo(
        () => profiles.find((p) => p.id === profileId),
        [profileId, profiles],
    );
    const isCloud = isCloudModelId(profileId, profiles);
    const paramSummary = useMemo(() => {
        if (activeSchema) {
            const parts: string[] = [activeSchema.label || activeSchema.id];
            if (activeSchema.hints?.frameGrid === "17k+5") {
                const rawDur = Number(params.duration_sec ?? params.duration ?? params.seconds ?? activeSchema.default_duration_sec ?? 8);
                const snap = snapH3Frames(Number.isFinite(rawDur) && rawDur > 0 ? rawDur : 8, activeSchema.hints?.fps || activeSchema.fps || 24);
                parts.push(`${snap.frames}帧 (${snap.actualSec}s)`);
            }
            if (params.aspect) parts.push(String(params.aspect));
            return parts.join(" · ");
        }
        if (isCloud) {
            return `${params.vquality || effectiveConfig.vquality}p · ${params.videoSeconds || effectiveConfig.videoSeconds}s`;
        }
        return "参数";
    }, [activeSchema, effectiveConfig.videoSeconds, effectiveConfig.vquality, isCloud, params]);

    const handleCreateAndBind = async () => {
        if (!projectId) return;
        setCreating(true);
        try {
            const defaultSchema = pickDefaultVideoProfile(profiles);
            const created = await createCard(projectId, {
                title: initialPrompt.slice(0, 16) || "画布视频卡",
                profileId: defaultSchema?.id || FALLBACK_VIDEO_PROFILE_ID,
                promptPrimary: initialPrompt,
                promptZhNote: "",
                slots: {},
                params: defaultParamsForSchema(defaultSchema),
            });
            onCardLinked?.(created);
        } catch (err) {
            message.error(err instanceof Error ? err.message : "创建视频卡失败");
        } finally {
            setCreating(false);
        }
    };

    const handleDispatch = async (rerollFromCandidate?: Candidate) => {
        if (!projectId || !card || dispatching) return;
        const promptText = rerollFromCandidate ? rerollFromCandidate.frozenRun.promptPrimary : stateRef.current.promptPrimary;
        if (!promptText.trim()) {
            message.warning("请先填写生成正文");
            return;
        }
        const targetProfileId = rerollFromCandidate ? rerollFromCandidate.frozenRun.profileId : stateRef.current.profileId;
        const targetIsCloud = isCloudModelId(targetProfileId, profiles);

        if (targetIsCloud) {
            const cloudModel = extractCloudModelName(targetProfileId);
            if (!isAiConfigReady(effectiveConfig, cloudModel)) {
                message.warning("请先配置云端视频渠道");
                openConfigDialog(false, "channels");
                return;
            }
        }

        setDispatching(true);
        try {
            const saved = (await flushSave()) || card;
            if (targetIsCloud) {
                const cloudModel = extractCloudModelName(targetProfileId);
                await runCloudVideoCardDispatch({
                    projectId,
                    card: saved,
                    cloudModel,
                    effectiveConfig,
                    rerollFromCandidateId: rerollFromCandidate?.id,
                    dispatchCard,
                    completeCloudCandidate,
                    failCloudCandidate,
                });
                message.success("云端视频生成完成");
            } else {
                const res = await dispatchCard(projectId, saved.id, {
                    dispatchMode: "local",
                    rerollFromCandidateId: rerollFromCandidate?.id,
                });
                setSelectedCandidateId(res.candidate.id);
                message.success(rerollFromCandidate ? "已换种子重开" : "已派发生成");
            }
        } catch (err) {
            message.error(err instanceof Error ? err.message : "生成派发失败");
        } finally {
            setDispatching(false);
        }
    };

    const handleModelPick = (nextId: string, schema?: ProfileSchema) => {
        const nextParams = reconcileParamsForSchema(params, schema);
        const { slots: nextSlots, removedKeys } = reconcileSlotsForSchema(slots, schema);
        setSlots(nextSlots);
        stateRef.current.slots = nextSlots;
        if (removedKeys.length) message.info(`已清除不兼容的素材槽位：${removedKeys.join("、")}`);
        setProfileId(nextId);
        setParams(nextParams);
        stateRef.current.profileId = nextId;
        stateRef.current.params = nextParams;
        scheduleSave(true);
    };

    if (!projectId) {
        return (
            <div
                data-canvas-no-zoom
                className="rounded-2xl border p-3 text-xs"
                style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.muted }}
            >
                本地 Studio Bridge 未连接或未选择项目，无法加载视频卡面板。
            </div>
        );
    }

    if (!card) {
        const loadingLinkedCard = Boolean(cardId) && (cardsLoading || cardsProjectId !== projectId);
        return (
            <div
                data-canvas-no-zoom
                className={`${widthClass} flex items-center justify-between gap-3 rounded-2xl border p-3`}
                style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                onMouseDown={(e) => e.stopPropagation()}
                onPointerDown={(e) => e.stopPropagation()}
            >
                <div className="text-xs" style={{ color: theme.node.muted }}>
                    {loadingLinkedCard ? "读取镜头卡中…" : cardId ? "未能读取已绑定的镜头卡" : "当前画布节点尚未绑定项目视频卡"}
                </div>
                <Button size="small" type="primary" icon={<Plus className="size-3.5" />} disabled={loadingLinkedCard} loading={creating} onClick={() => void handleCreateAndBind()}>
                    创建并绑定视频卡
                </Button>
                {!loadingLinkedCard && cardsProjectId === projectId && cards.length > 0 && (
                    <select
                        className="max-w-32 text-xs"
                        aria-label="绑定已有镜头卡"
                        value=""
                        onChange={(event) => {
                            const selected = cards.find((c) => c.id === event.target.value && c.projectId === projectId);
                            if (selected) onCardLinked?.(selected);
                        }}
                    >
                        <option value="" disabled>
                            绑定已有镜头卡…
                        </option>
                        {cards
                            .filter((c) => c.projectId === projectId)
                            .map((c) => (
                                <option key={c.id} value={c.id}>
                                    {c.shotId} {c.title}
                                </option>
                            ))}
                    </select>
                )}
                {closeButton}
            </div>
        );
    }

    const effectiveMissingSlotKeys = (card.missingSlotKeys || []).filter(key => Boolean(slots[key]) && slots[key] === card.slots[key]);
    const slotsPanel = (
        <div className="space-y-2">
            {isDeskLayout && <div className="text-xs font-semibold">参考槽位</div>}
            <SchemaSlotGrid
                key={`${projectId}:${card.id}:${profileId}`}
                upstreamImageAssets={upstreamImageAssets}
                onUpstreamImported={onUpstreamImported}
                onSyncSlotAssetToCanvas={onSyncSlotAssetToCanvas}
                compact
                cardId={card.id}
                projectId={projectId}
                schema={activeSchema}
                slots={slots}
                missingSlotKeys={effectiveMissingSlotKeys}
                isCloudMode={isCloud}
                videoMode={typeof params.videoMode === "string" ? params.videoMode : undefined}
                onChange={(nextSlots) => {
                    setSlots(nextSlots);
                    stateRef.current.slots = nextSlots;
                    scheduleSave(true);
                }}
            />
        </div>
    );

    const portalHeader = isStage && metaTarget && actionsTarget;
    const headerMeta = (
        <div className="flex min-w-0 items-center gap-1.5">
            {card.shotId ? (
                <Tag className="!m-0 font-mono" color="blue">
                    {card.shotId}
                </Tag>
            ) : null}
            {!portalHeader && <span className="truncate text-xs font-semibold">{card.title}</span>}
            {effectiveMissingSlotKeys.length ? (
                <Tag className="!m-0" color="error" icon={<AlertTriangle className="mr-0.5 inline size-2.5" />}>
                    上游缺失
                </Tag>
            ) : null}
            {saveStatus.error ? (
                <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-red-600 dark:text-red-400">
                    <Tooltip title={saveStatus.error}>
                        <span className="font-medium">保存失败</span>
                    </Tooltip>
                    <button
                        type="button"
                        className="rounded px-1 py-0.5 font-medium underline underline-offset-2 transition hover:bg-red-500/10"
                        onClick={() => void handleRetrySave()}
                    >
                        重试
                    </button>
                </span>
            ) : saveStatus.saving ? (
                <span className="shrink-0 text-[11px]" style={{ color: theme.node.muted }}>
                    保存中...
                </span>
            ) : saveStatus.dirty ? (
                <span className="shrink-0 text-[11px] text-amber-700 dark:text-amber-400">待保存</span>
            ) : null}
        </div>
    );
    const generateButton = (
        <Button
            size="small"
            type="primary"
            icon={<Play className="size-3" />}
            loading={dispatching}
            onClick={() => void handleDispatch()}
        >
            立即生成
        </Button>
    );
    const statusBar = portalHeader ? (
        <>{createPortal(headerMeta, metaTarget)}{createPortal(generateButton, actionsTarget)}</>
    ) : (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
            {headerMeta}
            <div className="flex shrink-0 items-center gap-1.5">
                {isDeskLayout && generateButton}
                {variant !== "drawer" ? (
                    <button
                        type="button"
                        aria-expanded={expanded}
                        onClick={toggleExpanded}
                        className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium transition hover:bg-black/5 dark:hover:bg-white/10"
                        style={{
                            borderColor: theme.node.stroke,
                            background: expanded ? theme.toolbar.activeBg : "transparent",
                            color: expanded ? theme.toolbar.activeText : theme.node.text,
                        }}
                    >
                        {expanded ? <Minimize2 className="size-3" /> : <Maximize2 className="size-3" />}
                        {expanded ? "收起紧凑" : "拉片三栏"}
                    </button>
                ) : null}
                {closeButton}
            </div>
        </div>
    );

    function changePrompt(value: string) {
        setPromptPrimary(value);
        stateRef.current.promptPrimary = value;
        scheduleSave(false);
    }
    function changeNote(value: string) {
        setPromptZhNote(value);
        stateRef.current.promptZhNote = value;
        scheduleSave(false);
    }
    function changeParams(value: Record<string, unknown>) {
        setParams(value);
        stateRef.current.params = value;
        scheduleSave(true);
    }

    if (isDeskLayout) {
        return (
            <div
                data-canvas-no-zoom
                className={`${widthClass} flex flex-col gap-3 ${isStage ? "h-full min-h-0 p-3.5" : "h-[78vh] rounded-2xl border p-3 shadow-2xl backdrop-blur"}`}
                style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                onMouseDown={(e) => e.stopPropagation()}
                onPointerDown={(e) => e.stopPropagation()}
                onWheel={(e) => e.stopPropagation()}
            >
                {statusBar}
                <ScreeningDeskSplit
                    storageKeyPrefix="studio-canvas-screening-desk"
                    topLeft={
                        <VideoCardScreeningStage
                            fillHeight
                            showFullActions
                            projectId={projectId}
                            card={card}
                            selectedCandidateId={selectedCandidateId}
                            onSelectCandidateId={setSelectedCandidateId}
                            dispatching={dispatching}
                            onRerollCandidate={handleDispatch}
                            onCandidateAdopted={onCandidateAdopted}
                        />
                    }
                    bottomLeft={slotsPanel}
                    right={
                        <VideoCardPromptPane key={card.id} cardId={card.id} promptPrimary={promptPrimary} promptZhNote={promptZhNote}
                            onPromptChange={changePrompt} onNoteChange={changeNote}
                            model={{ value: profileId, onChange: handleModelPick }}
                            workflow={{ schema: activeSchema, params, isCloudMode: isCloud, onChange: changeParams }} />
                    }
                />
            </div>
        );
    }

    return (
        <div
            data-canvas-no-zoom
            className={`${widthClass} space-y-3 p-3 ${variant === "drawer" ? "" : "rounded-2xl border shadow-2xl backdrop-blur"}`}
            style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
            onMouseDown={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            onWheel={(e) => e.stopPropagation()}
        >
            {statusBar}

            <VideoCardScreeningStage
                compact
                showFullActions
                projectId={projectId}
                card={card}
                selectedCandidateId={selectedCandidateId}
                onSelectCandidateId={setSelectedCandidateId}
                dispatching={dispatching}
                onRerollCandidate={handleDispatch}
                onCandidateAdopted={onCandidateAdopted}
            />

            <div className="space-y-2">
                <div className="flex items-center justify-between gap-2 text-[11px]" style={{ color: theme.node.muted }}>
                    <span>生成正文</span>
                    <button
                        type="button"
                        className="rounded px-1.5 py-0.5 text-[11px] transition hover:bg-black/5 dark:hover:bg-white/10"
                        style={{ color: theme.node.text }}
                        onClick={() => setShowZhSplit((v) => !v)}
                    >
                        {showZhSplit ? "隐藏中文备注" : "+ 中文备注"}
                    </button>
                </div>
                <Input.TextArea
                    autoSize={{ minRows: 5, maxRows: 11 }}
                    data-card-id={card.id}
                    data-annotation-field="promptPrimary"
                    value={promptPrimary}
                    placeholder="输入直接送入引擎的生成正文..."
                    onChange={e => changePrompt(e.target.value)}
                />
                {showZhSplit ? (
                    <Input.TextArea
                        autoSize={{ minRows: 3, maxRows: 8 }}
                        data-card-id={card.id}
                        data-annotation-field="promptZhNote"
                        value={promptZhNote}
                        placeholder="中文对照 / 导演备注..."
                        onChange={e => changeNote(e.target.value)}
                    />
                ) : null}
            </div>

            <div className="space-y-2">
                <div className="flex min-w-0 items-center gap-1.5">
                    <VideoCardModelPicker
                        compact
                        className="min-w-[180px] max-w-[260px]"
                        value={profileId}
                        onChange={handleModelPick}
                    />
                    <Popover
                        trigger="click"
                        placement="topLeft"
                        content={
                            <div className="w-[340px] max-w-[85vw]">
                                <SchemaParamControls
                                    compact
                                    schema={activeSchema}
                                    params={params}
                                    isCloudMode={isCloud}
                                    onChange={changeParams}
                                />
                            </div>
                        }
                    >
                        <button
                            type="button"
                            className="inline-flex h-7 max-w-[190px] items-center gap-1 rounded-md border px-2 text-xs transition hover:bg-black/5 dark:hover:bg-white/10"
                            style={{ borderColor: theme.node.stroke, color: theme.node.text }}
                        >
                            <SlidersHorizontal className="size-3 shrink-0" />
                            <span className="truncate" title={paramSummary}>
                                {paramSummary}
                            </span>
                        </button>
                    </Popover>
                </div>
                <div className="flex items-center justify-between gap-2">
                    <button
                        type="button"
                        className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs transition hover:bg-black/5 dark:hover:bg-white/10"
                        style={{ color: theme.node.muted }}
                        aria-expanded={showSlots}
                        onClick={() => setShowSlots((v) => !v)}
                    >
                        参考槽位
                        {showSlots ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}
                    </button>

                    <Button
                        size="small"
                        type="primary"
                        icon={<Play className="size-3" />}
                        loading={dispatching}
                        onClick={() => void handleDispatch()}
                    >
                        立即生成
                    </Button>
                </div>
            </div>

            {showSlots ? slotsPanel : null}
        </div>
    );
}
