import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { AlertTriangle, ArrowLeft, LayoutGrid, Play, Trash2 } from "lucide-react";
import { App, Button, Input, Popconfirm, Tag, Tooltip } from "antd";
import { createStore, useStore } from "zustand";
import { nanoid } from "nanoid";

import { readFileAsDataUrl } from "@/lib/image-utils";
import { createVideoGenerationTask, waitForVideoGenerationTask } from "@/services/api/video";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { frozenBlobUrl, projectFileUrl, studioApi } from "@/studio-ext/api";
import { reconcileParamsForSchema, reconcileSlotsForSchema, getEngineVideoProfiles } from "@/studio-ext/schema-helpers";
import { useEngineProfilesStore } from "@/studio-ext/stores/use-engine-profiles-store";
import { useVideoCardsStore } from "@/studio-ext/stores/use-video-cards-store";
import type { Candidate, ProfileSchema, VideoCard } from "@/studio-ext/types";
import { useConfigStore, useEffectiveConfig, withLocalProxy, type AiConfig } from "@/stores/use-config-store";
import type { ReferenceImage } from "@/types/image";
import type { ReferenceAudio, ReferenceVideo } from "@/types/media";
import { DraftAutoSaveController, type DraftSaveStatus } from "./draft-autosave";
import { VideoCardPromptPane } from "./video-card-prompt-pane";
import { SchemaSlotGrid } from "./schema-slot-grid";
import { ScreeningDeskSplit } from "./screening-desk-split";
import { extractCloudModelName, isCloudModelId } from "./video-card-model-picker";
import { VideoCardScreeningStage } from "./video-card-screening-stage";

export async function runCloudVideoCardDispatch(opts: {
    projectId: string;
    card: VideoCard;
    cloudModel: string;
    effectiveConfig: AiConfig;
    rerollFromCandidateId?: string;
    dispatchCard: ReturnType<typeof useVideoCardsStore.getState>["dispatchCard"];
    completeCloudCandidate: ReturnType<typeof useVideoCardsStore.getState>["completeCloudCandidate"];
    failCloudCandidate: ReturnType<typeof useVideoCardsStore.getState>["failCloudCandidate"];
}) {
    const {
        projectId,
        card,
        cloudModel,
        effectiveConfig,
        rerollFromCandidateId,
        dispatchCard,
        completeCloudCandidate,
        failCloudCandidate,
    } = opts;

    const { card: dispatchedCard, candidate } = await dispatchCard(projectId, card.id, {
        dispatchMode: "cloud-record",
        modelOverride: cloudModel,
        paramOverrides: card.params,
        rerollFromCandidateId,
    });

    try {
        const frozen = candidate.frozenRun;
        const refImages: ReferenceImage[] = [];
        const refVideos: ReferenceVideo[] = [];
        const refAudios: ReferenceAudio[] = [];

        if (frozen.references.length) {
            for (const ref of frozen.references) {
                const url = frozenBlobUrl(projectId, ref.frozenBlobFile);
                if (ref.mediaType === "image") {
                    const resp = await fetch(url);
                    if (!resp.ok) throw new Error(`读取冻结参考图失败: ${ref.originalRelPath}`);
                    const blob = await resp.blob();
                    const file = new File([blob], ref.originalRelPath.split("/").pop() || "ref.png", {
                        type: blob.type || "image/png",
                    });
                    const dataUrl = await readFileAsDataUrl(file);
                    refImages.push({
                        id: nanoid(),
                        name: file.name,
                        type: file.type,
                        dataUrl,
                    });
                } else if (ref.mediaType === "video") {
                    refVideos.push({
                        id: nanoid(),
                        name: ref.originalRelPath.split("/").pop() || "ref.mp4",
                        type: "video/mp4",
                        url,
                    });
                } else if (ref.mediaType === "audio") {
                    refAudios.push({
                        id: nanoid(),
                        name: ref.originalRelPath.split("/").pop() || "ref.mp3",
                        type: "audio/mpeg",
                        url,
                    });
                }
            }
        } else {
            for (const [slotKey, relPath] of Object.entries(dispatchedCard.slots || {})) {
                if (!relPath) continue;
                const url = projectFileUrl(projectId, relPath);
                const resp = await fetch(url);
                if (!resp.ok) throw new Error(`无法读取参考槽位 ${slotKey} 的文件 ${relPath}（HTTP ${resp.status}）`);
                const blob = await resp.blob();
                const file = new File([blob], relPath.split("/").pop() || "ref.png", { type: blob.type || "image/png" });
                if (file.type.startsWith("video/")) {
                    refVideos.push({ id: nanoid(), name: file.name, type: file.type, url });
                } else if (file.type.startsWith("audio/")) {
                    refAudios.push({ id: nanoid(), name: file.name, type: file.type, url });
                } else {
                    const dataUrl = await readFileAsDataUrl(file);
                    refImages.push({ id: nanoid(), name: file.name, type: file.type, dataUrl });
                }
            }
        }

        const p = frozen.params || {};
        const reqConfig: AiConfig = {
            ...effectiveConfig,
            model: cloudModel,
            videoModel: cloudModel,
            vquality: typeof p.vquality === "string" && p.vquality ? p.vquality : effectiveConfig.vquality,
            size: typeof p.size === "string" && p.size ? p.size : effectiveConfig.size,
            videoSeconds: typeof p.videoSeconds === "string" && p.videoSeconds ? p.videoSeconds : effectiveConfig.videoSeconds,
            videoGenerateAudio:
                typeof p.videoGenerateAudio === "string" && p.videoGenerateAudio
                    ? p.videoGenerateAudio
                    : effectiveConfig.videoGenerateAudio,
            videoWatermark:
                typeof p.videoWatermark === "string" && p.videoWatermark
                    ? p.videoWatermark
                    : effectiveConfig.videoWatermark,
            videoMode: p.videoMode === "reference" ? "reference" : "frames",
        };

        const task = await createVideoGenerationTask(reqConfig, frozen.promptPrimary, refImages, {
            videos: refVideos,
            audios: refAudios,
        });
        const result = await waitForVideoGenerationTask(reqConfig, task);
        let blob = result.blob;
        if (!blob && result.url) {
            const resp = await fetch(withLocalProxy(result.url));
            if (!resp.ok) throw new Error(`下载云端视频失败 (${resp.status})`);
            blob = await resp.blob();
        }
        if (!blob) throw new Error("云端任务完成但未返回视频文件");

        return await completeCloudCandidate(projectId, dispatchedCard.id, candidate.id, blob, "mp4");
    } catch (err) {
        const errorMessage = err instanceof Error ? err.message : "云端视频生成失败";
        await failCloudCandidate(
            projectId,
            dispatchedCard.id,
            candidate.id,
            errorMessage,
            err instanceof Error ? err.stack : undefined,
        );
        throw err;
    }
}

type DraftState = {
    title: string;
    shotId: string;
    profileId: string;
    promptPrimary: string;
    promptZhNote: string;
    slots: Record<string, string>;
    params: Record<string, unknown>;
};

function draftFromCard(card: VideoCard): DraftState {
    return {
        title: card.title || "",
        shotId: card.shotId || "",
        profileId: card.profileId || "",
        promptPrimary: card.promptPrimary || "",
        promptZhNote: card.promptZhNote || "",
        slots: { ...(card.slots || {}) },
        params: { ...(card.params || {}) },
    };
}

type VideoCardWorkbenchPanelProps = {
    projectId: string;
    card: VideoCard;
};

type CardDraftView = {
    draft: DraftState | null;
    status: DraftSaveStatus;
    conflict: boolean;
};

// Keep unsaved edits accessible if the inspector closes or the user changes shots.
const pendingCardDrafts = new Map<string, VideoCardDraftSession>();

export class VideoCardDraftSession {
    private baseRevision = 0;
    private changes: Partial<DraftState> = {};
    private resolution?: "reload" | "overwrite";
    private readonly key: string;
    private readonly cardId: string;
    private readonly autoSave: DraftAutoSaveController<Partial<DraftState>, VideoCard>;
    readonly view;

    constructor(projectId: string, cardId: string) {
        this.cardId = cardId;
        this.key = JSON.stringify([projectId, cardId]);
        this.autoSave = new DraftAutoSaveController({
            save: async (_, patch, version) => {
                const resolution = this.resolution;
                this.resolution = undefined;
                let expectedRevision = this.baseRevision;
                if (resolution) {
                    const { card } = await studioApi.getCard(projectId, cardId);
                    if (resolution === "reload") {
                        if (version !== this.autoSave.getStatus(cardId).draftVersion) {
                            throw new Error("重新加载期间草稿有修改，请重新选择");
                        }
                        const store = useVideoCardsStore.getState();
                        const latest = store.cards.find(c => c.projectId === projectId && c.id === cardId);
                        if (latest && latest.revision > card.revision) return latest;
                        if (store.projectId === projectId) store.upsertCardLocal(card);
                        return card;
                    }
                    expectedRevision = card.revision;
                } else if (this.view.getState().conflict) {
                    throw new Error("请先处理视频卡版本冲突");
                }
                return useVideoCardsStore.getState().updateCard(projectId, cardId, {
                    ...patch,
                    ...(patch.title !== undefined && { title: patch.title.trim() || "未命名视频卡" }),
                    ...(patch.shotId !== undefined && { shotId: patch.shotId.trim() || undefined }),
                    expectedRevision,
                });
            },
            onError: (_, error) => {
                if (error instanceof Error && "status" in error && error.status === 409) {
                    this.view.setState({ conflict: true });
                }
            },
            onSaved: (_, saved) => {
                this.baseRevision = saved.revision;
                if (!this.autoSave.isDirty(cardId)) {
                    this.changes = {};
                    if (pendingCardDrafts.get(this.key) === this) pendingCardDrafts.delete(this.key);
                    this.view.setState({ draft: null, conflict: false });
                } else {
                    this.view.setState({ conflict: false });
                }
            },
            onStateChange: (_, status) => this.view.setState({ status }),
        });
        this.view = createStore<CardDraftView>(() => ({
            draft: null, status: this.autoSave.getStatus(cardId), conflict: false,
        }));
    }

    edit(card: VideoCard, patch: Partial<DraftState>, immediate = false) {
        const { draft, conflict, status } = this.view.getState();
        if (!draft) this.baseRevision = card.revision;
        this.changes = { ...this.changes, ...patch };
        this.view.setState({ draft: { ...(draft ?? draftFromCard(card)), ...patch } });
        pendingCardDrafts.set(this.key, this);
        if (conflict && !status.saving) return;
        this.autoSave.recordEdit(card.id, this.changes, { immediate });
    }

    flush(resolution?: "reload" | "overwrite") {
        if (resolution && this.view.getState().conflict && !this.autoSave.isSaving(this.cardId)) {
            this.resolution = resolution;
            this.autoSave.recordEdit(this.cardId, this.changes);
        }
        return this.autoSave.flush(this.cardId);
    }

    flushInBackground() {
        if (!this.view.getState().conflict) void this.autoSave.flushInBackground(this.cardId);
    }
}

export async function flushPendingVideoCard(projectId: string, cardId: string) {
    return pendingCardDrafts.get(JSON.stringify([projectId, cardId]))?.flush();
}

export function useVideoCardDraft(card?: VideoCard) {
    const projectId = card?.projectId ?? "";
    const cardId = card?.id ?? "";
    const session = useMemo(() => pendingCardDrafts.get(JSON.stringify([projectId, cardId])) ??
        new VideoCardDraftSession(projectId, cardId), [projectId, cardId]);
    const view = useStore(session.view);
    useEffect(() => () => session.flushInBackground(), [session]);
    return { view, session };
}

export function CardDraftConflict({ session }: { session: VideoCardDraftSession }) {
    const { message } = App.useApp();
    const saving = useStore(session.view, s => s.status.saving);
    const resolve = (action: "reload" | "overwrite") => {
        void session.flush(action).catch((error: unknown) => {
            message.error(error instanceof Error ? error.message : "处理版本冲突失败");
        });
    };
    return <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-amber-700 dark:text-amber-300">
        <span>远端已更新，本地草稿已保留。</span>
        <Button size="small" disabled={saving} onClick={() => resolve("reload")}>重新加载远端</Button>
        <Button size="small" disabled={saving} onClick={() => resolve("overwrite")}>强制覆盖我的修改</Button>
    </div>;
}

export function VideoCardWorkbenchPanel({ projectId, card }: VideoCardWorkbenchPanelProps) {
    const { message } = App.useApp();
    const navigate = useNavigate();
    const [searchParams] = useSearchParams();
    const fromCanvasId = searchParams.get("fromCanvas");
    const canvasProjects = useCanvasStore((s) => s.projects);
    const canvasStudioProjectId = useCanvasStore((s) => s.studioProjectId);

    const allProfiles = useEngineProfilesStore((s) => s.profiles);
    const profiles = useMemo(() => getEngineVideoProfiles(allProfiles), [allProfiles]);
    const deleteCard = useVideoCardsStore((s) => s.deleteCard);
    const dispatchCard = useVideoCardsStore((s) => s.dispatchCard);
    const completeCloudCandidate = useVideoCardsStore((s) => s.completeCloudCandidate);
    const failCloudCandidate = useVideoCardsStore((s) => s.failCloudCandidate);
    const queueCardForCanvas = useVideoCardsStore((s) => s.queueCardForCanvas);

    const effectiveConfig = useEffectiveConfig();
    const isAiConfigReady = useConfigStore((s) => s.isAiConfigReady);
    const openConfigDialog = useConfigStore((s) => s.openConfigDialog);

    const { view, session } = useVideoCardDraft(card);
    const draft = view.draft ?? draftFromCard(card);
    const saveStatus = view.status;
    const [dispatching, setDispatching] = useState(false);
    const [selectedCandidateId, setSelectedCandidateId] = useState<string | null>(null);

    useEffect(() => setSelectedCandidateId(null), [card.id]);
    const patchDraft = (patch: Partial<DraftState>, immediate = false) => session.edit(card, patch, immediate);
    const flushSave = async () => (await session.flush()) ?? card;
    const handleRetrySave = () => {
        void session.flush().catch((error: unknown) =>
            message.error(error instanceof Error ? error.message : "保存失败，请检查 Studio Bridge 连接"));
    };

    const activeSchema: ProfileSchema | undefined = useMemo(
        () => profiles.find((p) => p.id === draft.profileId),
        [draft.profileId, profiles],
    );
    const isCloud = isCloudModelId(draft.profileId, profiles);

    const handleModelChange = (nextProfileId: string, schema?: ProfileSchema) => {
        const nextParams = reconcileParamsForSchema(draft.params, schema);
        const { slots, removedKeys } = reconcileSlotsForSchema(draft.slots, schema);
        patchDraft({ profileId: nextProfileId, params: nextParams, slots }, true);
        if (removedKeys.length) message.info(`已清除不兼容的素材槽位：${removedKeys.join("、")}`);
    };

    const executeDispatch = async (rerollFromCandidate?: Candidate) => {
        if (dispatching) return;
        const currentPrompt = rerollFromCandidate ? rerollFromCandidate.frozenRun.promptPrimary : draft.promptPrimary;
        const targetProfileId = rerollFromCandidate ? rerollFromCandidate.frozenRun.profileId : draft.profileId;
        if (!currentPrompt.trim() && !profiles.some(p => p.id === targetProfileId && p.mode === "upscale")) {
            message.warning("请先填写「生成正文」");
            return;
        }

        const targetIsCloud = isCloudModelId(targetProfileId, profiles);

        if (targetIsCloud) {
            const cloudModel = extractCloudModelName(targetProfileId);
            if (!isAiConfigReady(effectiveConfig, cloudModel)) {
                message.warning("请先配置该云端视频渠道的 API 地址与密钥");
                openConfigDialog(false, "channels");
                return;
            }
        }

        setDispatching(true);
        try {
            const savedCard = await flushSave();
            if (targetIsCloud) {
                const cloudModel = extractCloudModelName(targetProfileId);
                message.info("已派发云端视频生成，输出将自动保存至项目 outputs/workbench/");
                await runCloudVideoCardDispatch({
                    projectId,
                    card: savedCard,
                    cloudModel,
                    effectiveConfig,
                    rerollFromCandidateId: rerollFromCandidate?.id,
                    dispatchCard,
                    completeCloudCandidate,
                    failCloudCandidate,
                });
                message.success("云端视频生成完成");
            } else {
                const res = await dispatchCard(projectId, savedCard.id, {
                    dispatchMode: "local",
                    rerollFromCandidateId: rerollFromCandidate?.id,
                });
                setSelectedCandidateId(res.candidate.id);
                if (res.candidate.status === "failed") throw new Error(res.candidate.error || "引擎派发失败");
                message.success(rerollFromCandidate ? "已换新种子重开生成" : "已立即派发生成任务");
            }
        } catch (err) {
            message.error(err instanceof Error ? err.message : "派发生成失败");
        } finally {
            setDispatching(false);
        }
    };

    const handleBackToCanvas = async () => {
        try {
            await flushSave();
        } catch (err) {
            message.error(err instanceof Error ? err.message : "保存草稿失败，请先重试保存");
            return;
        }
        const targetCanvasId =
            fromCanvasId || (canvasStudioProjectId === projectId ? canvasProjects[0]?.id : undefined);
        navigate(targetCanvasId ? `/canvas/${encodeURIComponent(targetCanvasId)}` : "/canvas");
    };

    const handleSendToCanvas = async () => {
        try {
            await flushSave();
        } catch (err) {
            message.error(err instanceof Error ? err.message : "保存草稿失败，请先重试保存");
            return;
        }
        queueCardForCanvas(card.id);
        navigate("/canvas");
    };

    const handleDeleteCard = async () => {
        try {
            await deleteCard(projectId, card.id);
            message.success("已删除视频卡");
        } catch (err) {
            message.error(err instanceof Error ? err.message : "删除失败");
        }
    };

    const effectiveMissingSlotKeys = (card.missingSlotKeys || []).filter(key => Boolean(draft.slots[key]) && draft.slots[key] === card.slots[key]);

    return (
        <div className="flex min-h-0 flex-1 flex-col gap-3 lg:h-full lg:overflow-hidden">
            {/* Header Bar */}
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b pb-3">
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                    <Button icon={<ArrowLeft className="size-4" />} onClick={() => void handleBackToCanvas()}>
                        返回画布
                    </Button>
                    <Input
                        className="!w-24 shrink-0 font-mono font-semibold"
                        placeholder="镜头号 S01"
                        value={draft.shotId}
                        onChange={(e) => patchDraft({ shotId: e.target.value })}
                        onBlur={() => void session.flushInBackground()}
                    />
                    <Input
                        className="min-w-[180px] max-w-sm flex-1 font-semibold"
                        placeholder="视频卡名称"
                        value={draft.title}
                        onChange={(e) => patchDraft({ title: e.target.value })}
                        onBlur={() => void session.flushInBackground()}
                    />
                    {effectiveMissingSlotKeys.length ? (
                        <Tag color="error" icon={<AlertTriangle className="mr-1 inline size-3" />}>
                            上游缺失 ({effectiveMissingSlotKeys.length})
                        </Tag>
                    ) : null}
                    {view.conflict ? <CardDraftConflict session={session} /> : saveStatus.error ? (
                        <span className="inline-flex items-center gap-1.5 text-xs text-red-600 dark:text-red-400">
                            <Tooltip title={saveStatus.error}>
                                <span className="inline-flex items-center gap-1 font-medium">
                                    <AlertTriangle className="size-3.5 shrink-0" />
                                    保存失败
                                </span>
                            </Tooltip>
                            <Button
                                size="small"
                                type="link"
                                danger
                                className="!h-auto !px-1 !py-0 !text-xs"
                                onClick={() => void handleRetrySave()}
                            >
                                重试
                            </Button>
                        </span>
                    ) : saveStatus.saving ? (
                        <span className="text-xs text-stone-500 dark:text-stone-400">保存中...</span>
                    ) : saveStatus.dirty ? (
                        <span className="text-xs text-amber-700 dark:text-amber-400">待保存</span>
                    ) : null}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                    <Button
                        type="primary"
                        icon={<Play className="size-4" />}
                        loading={dispatching}
                        onClick={() => void executeDispatch()}
                    >
                        立即生成
                    </Button>

                    <Button icon={<LayoutGrid className="size-4" />} onClick={() => void handleSendToCanvas()}>
                        放上画布
                    </Button>

                    <Popconfirm
                        title="确认删除该视频卡？"
                        description="仅移除卡片索引，已生成的素材文件仍保留在项目目录。"
                        okText="删除"
                        cancelText="取消"
                        okButtonProps={{ danger: true }}
                        onConfirm={() => void handleDeleteCard()}
                    >
                        <Button aria-label="删除视频卡" danger type="text" icon={<Trash2 className="size-4" />} />
                    </Popconfirm>
                </div>
            </div>

            {/* 三区可拖拽拉片台：左上成片监看与候选 / 左下参考槽位 / 右侧提示词与模型参数 */}
            <ScreeningDeskSplit
                storageKeyPrefix="studio-video-screening-desk"
                topLeft={
                    <VideoCardScreeningStage
                        key={card.id}
                        fillHeight
                        showFullActions
                        projectId={projectId}
                        card={card}
                        selectedCandidateId={selectedCandidateId}
                        onSelectCandidateId={setSelectedCandidateId}
                        dispatching={dispatching}
                        onRerollCandidate={(cand) => executeDispatch(cand)}
                    />
                }
                bottomLeft={
                    <div className="space-y-2">
                        <div className="text-xs font-semibold text-stone-700 dark:text-stone-300">参考槽位</div>
                        <SchemaSlotGrid
                            key={`${projectId}:${card.id}:${draft.profileId}`}
                            cardId={card.id}
                            projectId={projectId}
                            schema={activeSchema}
                            slots={draft.slots}
                            missingSlotKeys={effectiveMissingSlotKeys}
                            isCloudMode={isCloud}
                            videoMode={typeof draft.params.videoMode === "string" ? draft.params.videoMode : undefined}
                            onChange={(nextSlots) => patchDraft({ slots: nextSlots }, true)}
                        />
                    </div>
                }
                right={
                    <VideoCardPromptPane key={card.id} cardId={card.id} promptPrimary={draft.promptPrimary} promptZhNote={draft.promptZhNote}
                        onPromptChange={value => patchDraft({ promptPrimary: value })}
                        onNoteChange={value => patchDraft({ promptZhNote: value })}
                        model={{ value: draft.profileId, onChange: handleModelChange }}
                        workflow={{ schema: activeSchema, params: draft.params, isCloudMode: isCloud, onChange: params => patchDraft({ params }, true) }} />
                }
            />
        </div>
    );
}
