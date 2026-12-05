import { GenerationProgressSurface } from "@/studio-ext/components/generation-progress-surface";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
    AlertTriangle,
    Archive,
    CheckCircle2,
    ChevronDown,
    ChevronUp,
    ExternalLink,
    Eye,
    LoaderCircle,
    Maximize2,
    Minimize2,
    X,
    Play,
    Plus,
    RefreshCw,
    SlidersHorizontal,
    Undo2,
} from "lucide-react";
import { App, Button, Input, Popover, Tag, Tooltip } from "antd";

import { canvasThemes } from "@/lib/canvas-theme";
import { projectFileUrl } from "@/studio-ext/api";
import { defaultParamsForSchema, FALLBACK_VIDEO_PROFILE_ID, pickDefaultVideoProfile, reconcileParamsForSchema, reconcileSlotsForSchema, getEngineVideoProfiles, snapH3Frames } from "@/studio-ext/schema-helpers";
import { useEngineProfilesStore } from "@/studio-ext/stores/use-engine-profiles-store";
import { useStudioStore } from "@/studio-ext/stores/use-studio-store";
import { useVideoCardsStore } from "@/studio-ext/stores/use-video-cards-store";
import { pollJobProgress } from "@/studio-ext/job-progress";
import type { Candidate, ProfileSchema, VideoCard } from "@/studio-ext/types";
import { useConfigStore, useEffectiveConfig } from "@/stores/use-config-store";
import { useThemeStore } from "@/stores/use-theme-store";
import { DraftAutoSaveController, type DraftSaveStatus } from "./draft-autosave";
import { FrozenRunDrawer } from "./frozen-run-drawer";
import { SchemaParamControls } from "./schema-param-controls";
import { SchemaSlotGrid, type UpstreamImageAsset } from "./schema-slot-grid";
import { extractCloudModelName, isCloudModelId, VideoCardModelPicker } from "./video-card-model-picker";
import { runCloudVideoCardDispatch } from "./video-card-workbench-panel";

export type CanvasVideoCardPopoverProps = {
    variant?: "drawer" | "popover";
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
    const navigate = useNavigate();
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
    const syncCandidate = useVideoCardsStore((s) => s.syncCandidate);
    const adoptCandidate = useVideoCardsStore((s) => s.adoptCandidate);
    const rejectCandidate = useVideoCardsStore((s) => s.rejectCandidate);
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
    const widthClass = variant === "drawer" ? "w-full" : expanded ? "w-[1040px] max-w-[92vw]" : "w-[760px] max-w-[90vw]";
    const promptSize = expanded ? { minRows: 8 } : { minRows: 5, maxRows: 10 };
    const closeButton = variant !== "drawer" && <Button type="text" size="small" aria-label="关闭视频卡" icon={<X className="size-4" />} onClick={onClose} />;
    const [showZhSplit, setShowZhSplit] = useState(false);
    const [showSlots, setShowSlots] = useState(true);
    const [dispatching, setDispatching] = useState(false);
    const [adopting, setAdopting] = useState(false);
    const [creating, setCreating] = useState(false);
    const [selectedCandidateId, setSelectedCandidateId] = useState<string | null>(null);
    const [frozenCandidate, setFrozenCandidate] = useState<Candidate | null>(null);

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

    // Auto-poll running local candidates on this card
    const runningLocalIds = (card?.candidates || [])
        .filter(c => c.dispatchMode === "local" && (c.status === "queued" || c.status === "running"))
        .map(c => c.id)
        .join(",");
    const pollingCardId = card?.id;
    useEffect(() => {
        if (!projectId || !pollingCardId || !runningLocalIds) return;
        return pollJobProgress(async signal => {
            for (const id of runningLocalIds.split(",")) {
                if (signal.aborted) return;
                await syncCandidate(projectId, pollingCardId, id).catch(() => {});
            }
        });
    }, [pollingCardId, projectId, runningLocalIds, syncCandidate]);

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

    const visibleCandidates = useMemo(() => {
        if (!card) return [];
        const nonRejected = card.candidates.filter((c) => !c.rejected);
        return nonRejected.length ? nonRejected : card.candidates;
    }, [card]);

    const activeCandidate = useMemo(() => {
        if (!card) return undefined;
        return (
            visibleCandidates.find((c) => c.id === selectedCandidateId) ||
            visibleCandidates.find((c) => c.id === card.adoptedCandidateId) ||
            visibleCandidates[0]
        );
    }, [card, selectedCandidateId, visibleCandidates]);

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
                {!loadingLinkedCard && cardsProjectId === projectId && cards.length > 0 &&
                    <select className="max-w-32 text-xs" aria-label="绑定已有镜头卡" value="" onChange={event => {
                        const selected = cards.find(c => c.id === event.target.value && c.projectId === projectId);
                        if (selected) onCardLinked?.(selected);
                    }}>
                        <option value="" disabled>绑定已有镜头卡…</option>
                        {cards.filter(c => c.projectId === projectId).map(c => <option key={c.id} value={c.id}>{c.shotId} {c.title}</option>)}
                    </select>}
                {closeButton}
            </div>
        );
    }

    return (
        <div
            data-canvas-no-zoom
            className={`${widthClass} space-y-2.5 p-3 ${variant === "drawer" ? "" : "rounded-2xl border shadow-2xl backdrop-blur"}`}
            style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
            onMouseDown={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            onWheel={(e) => e.stopPropagation()}
        >
            {/* Header */}
            <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5">
                    {card.shotId ? (
                        <Tag className="!m-0 font-mono" color="blue">
                            {card.shotId}
                        </Tag>
                    ) : null}
                    <span className="truncate text-xs font-semibold">{card.title}</span>
                    {card.missingSlotKeys?.length ? (
                        <Tag className="!m-0" color="error" icon={<AlertTriangle className="inline size-2.5 mr-0.5" />}>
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

                <div className="flex shrink-0 items-center gap-1">
                    <button
                        type="button"
                        className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs transition hover:bg-black/5 dark:hover:bg-white/10"
                        style={{ color: theme.node.text }}
                        onClick={() => setShowZhSplit((v) => !v)}
                    >
                        {showZhSplit ? "单栏正文" : "双栏对照"}
                    </button>
                    <button
                        type="button"
                        className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs transition hover:bg-black/5 dark:hover:bg-white/10"
                        style={{ color: theme.node.text }}
                        onClick={async () => {
                            try {
                                await flushSave();
                            } catch (err) {
                                message.error(err instanceof Error ? err.message : "保存草稿失败，请先重试保存");
                                return;
                            }
                            navigate(`/video?card=${encodeURIComponent(card.id)}`);
                        }}
                    >
                        <ExternalLink className="size-3" />
                        大屏精调
                    </button>
                    {variant !== "drawer" && <button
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
                        {expanded ? "收起紧凑" : "展开全览"}
                    </button>}
                    {closeButton}
                </div>
            </div>

            {/* Compact Dual-column Prompts */}
            <div className={showZhSplit ? "grid grid-cols-2 gap-2" : "space-y-1.5"}>
                <div>
                    <div className="mb-1 text-[11px]" style={{ color: theme.node.muted }}>
                        生成正文
                    </div>
                    <Input.TextArea
                        autoSize={promptSize}
                        data-card-id={card?.id}
                        data-annotation-field="promptPrimary"
                        value={promptPrimary}
                        placeholder="输入直接送入引擎的生成正文..."
                        onChange={(e) => {
                            const val = e.target.value;
                            setPromptPrimary(val);
                            stateRef.current.promptPrimary = val;
                            scheduleSave(false);
                        }}
                    />
                </div>
                {showZhSplit ? (
                    <div>
                        <div className="mb-1 text-[11px]" style={{ color: theme.node.muted }}>
                            中文对照 / 导演备注
                        </div>
                        <Input.TextArea
                            autoSize={promptSize}
                            data-card-id={card?.id}
                            data-annotation-field="promptZhNote"
                            value={promptZhNote}
                            placeholder="中文对照 / 导演备注..."
                            onChange={(e) => {
                                const val = e.target.value;
                                setPromptZhNote(val);
                                stateRef.current.promptZhNote = val;
                                scheduleSave(false);
                            }}
                        />
                    </div>
                ) : null}
            </div>


            {/* Model + Param Popover + Generate/Reroll */}
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                    <VideoCardModelPicker
                        compact
                        className="min-w-[180px] max-w-[260px]"
                        value={profileId}
                        onChange={(nextId, schema) => {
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
                        }}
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
                                    onChange={(nextParams) => {
                                        setParams(nextParams);
                                        stateRef.current.params = nextParams;
                                        scheduleSave(true);
                                    }}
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
                            <span className="truncate" title={paramSummary}>高级参数</span>
                        </button>
                    </Popover>

                    <button
                        type="button"
                        className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs transition hover:bg-black/5 dark:hover:bg-white/10"
                        style={{ color: theme.node.muted }}
                        onClick={() => setShowSlots((v) => !v)}
                    >
                        参考槽位
                        {showSlots ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}
                    </button>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                    {activeCandidate ? (
                        <Tooltip title="基于当前选中候选换种子重开">
                            <Button
                                size="small"
                                icon={<RefreshCw className="size-3" />}
                                loading={dispatching}
                                onClick={() => void handleDispatch(activeCandidate)}
                            >
                                重开
                            </Button>
                        </Tooltip>
                    ) : null}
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

            {/* Mini Dynamic Slots */}
            {showSlots ? (
                <SchemaSlotGrid
                    upstreamImageAssets={upstreamImageAssets}
                    onUpstreamImported={onUpstreamImported}
                    onSyncSlotAssetToCanvas={onSyncSlotAssetToCanvas}
                    compact
                    cardId={card?.id}
                    projectId={projectId}
                    schema={activeSchema}
                    slots={slots}
                    missingSlotKeys={card.missingSlotKeys}
                    isCloudMode={isCloud}
                    videoMode={typeof params.videoMode === "string" ? params.videoMode : undefined}
                    onChange={(nextSlots) => {
                        setSlots(nextSlots);
                        stateRef.current.slots = nextSlots;
                        scheduleSave(true);
                    }}
                />
            ) : null}

            {/* Inline Candidate Switcher */}
            {card.candidates.length ? (
                <div
                    className="space-y-1.5 rounded-xl border p-2"
                    style={{ borderColor: theme.node.stroke, background: "transparent" }}
                >
                    <div className="flex flex-wrap items-center justify-between gap-1.5 text-xs">
                        <div className="flex items-center gap-1.5 overflow-x-auto">
                            <span style={{ color: theme.node.muted }}>候选 ({visibleCandidates.length}/{card.candidates.length})</span>
                            {visibleCandidates.slice(0, 6).map((c, idx) => {
                                const selected = activeCandidate?.id === c.id;
                                const adopted = card.adoptedCandidateId === c.id;
                                return (
                                    <button
                                        key={c.id}
                                        type="button"
                                        onClick={() => setSelectedCandidateId(c.id)}
                                        className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] transition"
                                        style={{
                                            background: selected ? theme.toolbar.activeBg : "transparent",
                                            color: selected ? theme.toolbar.activeText : theme.node.muted,
                                        }}
                                    >
                                        {c.status === "queued" || c.status === "running" ? (
                                            <LoaderCircle className="size-2.5 animate-spin" />
                                        ) : adopted ? (
                                            <CheckCircle2 className="size-2.5 text-emerald-500" />
                                        ) : null}
                                        <span>#{idx + 1}</span>
                                    </button>
                                );
                            })}
                        </div>

                        {activeCandidate ? (
                            <div className="flex items-center gap-1">
                                <Button
                                    size="small"
                                    type={card.adoptedCandidateId === activeCandidate.id ? "primary" : "text"}
                                    loading={adopting}
                                    disabled={!activeCandidate.outputRelPath || activeCandidate.status !== "completed" || activeCandidate.rejected || card.adoptedCandidateId === activeCandidate.id}
                                    icon={<CheckCircle2 className="size-3" />}
                                    onClick={async () => {
                                        setAdopting(true);
                                        try {
                                            const updated = await adoptCandidate(projectId, card.id, activeCandidate.id);
                                            onCandidateAdopted?.(updated, activeCandidate);
                                            message.success("已采纳成片");
                                        } catch (error) {
                                            message.error(error instanceof Error ? error.message : "采纳失败");
                                        } finally {
                                            setAdopting(false);
                                        }
                                    }}
                                >
                                    {card.adoptedCandidateId === activeCandidate.id ? "已采纳" : "采纳"}
                                </Button>
                                <Button
                                    size="small"
                                    type="text"
                                    icon={activeCandidate.rejected ? <Undo2 className="size-3" /> : <Archive className="size-3" />}
                                    onClick={async () => {
                                        await rejectCandidate(projectId, card.id, activeCandidate.id, !activeCandidate.rejected);
                                    }}
                                >
                                    {activeCandidate.rejected ? "恢复" : "淘汰"}
                                </Button>
                                <Button size="small" type="text" icon={<Eye className="size-3" />} onClick={() => setFrozenCandidate(activeCandidate)}>
                                    溯源
                                </Button>
                            </div>
                        ) : null}
                    </div>

                    {activeCandidate?.status === "completed" && activeCandidate.outputRelPath ? (
                        <video
                            src={projectFileUrl(projectId, activeCandidate.outputRelPath)}
                            controls
                            className={`${expanded ? "max-h-[340px]" : "max-h-48"} aspect-video w-full rounded-lg bg-black object-contain`}
                        />
                    ) : activeCandidate && (activeCandidate.status === "queued" || activeCandidate.status === "running" || activeCandidate.status === "failed") ? (
                        <GenerationProgressSurface key={activeCandidate.id} variant="inline" status={activeCandidate.status} progress={activeCandidate.progress} error={activeCandidate.error} rawLog={activeCandidate.rawLog} onRetry={() => void handleDispatch(activeCandidate)} />
                    ) : null}
                </div>
            ) : null}

            <FrozenRunDrawer
                projectId={projectId}
                candidate={frozenCandidate}
                open={Boolean(frozenCandidate)}
                onClose={() => setFrozenCandidate(null)}
            />
        </div>
    );
}
