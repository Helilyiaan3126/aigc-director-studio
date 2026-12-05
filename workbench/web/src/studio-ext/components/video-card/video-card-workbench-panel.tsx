import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { AlertTriangle, Film, LayoutGrid, Play, RefreshCw, Sparkles, Trash2 } from "lucide-react";
import { App, Button, Input, Popconfirm, Tag, Tooltip } from "antd";
import { nanoid } from "nanoid";

import { readFileAsDataUrl } from "@/lib/image-utils";
import { createVideoGenerationTask, waitForVideoGenerationTask } from "@/services/api/video";
import { frozenBlobUrl, projectFileUrl } from "@/studio-ext/api";
import { reconcileParamsForSchema, reconcileSlotsForSchema, getEngineVideoProfiles } from "@/studio-ext/schema-helpers";
import { useEngineProfilesStore } from "@/studio-ext/stores/use-engine-profiles-store";
import { useVideoCardsStore } from "@/studio-ext/stores/use-video-cards-store";
import type { Candidate, ProfileSchema, VideoCard } from "@/studio-ext/types";
import { useConfigStore, useEffectiveConfig, withLocalProxy, type AiConfig } from "@/stores/use-config-store";
import type { ReferenceImage } from "@/types/image";
import type { ReferenceAudio, ReferenceVideo } from "@/types/media";
import { CandidateStrip } from "./candidate-strip";
import { DraftAutoSaveController, type DraftSaveStatus } from "./draft-autosave";
import { SchemaParamControls } from "./schema-param-controls";
import { SchemaSlotGrid } from "./schema-slot-grid";
import { extractCloudModelName, isCloudModelId, VideoCardModelPicker } from "./video-card-model-picker";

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
            for (const relPath of Object.values(dispatchedCard.slots || {})) {
                if (!relPath) continue;
                const url = projectFileUrl(projectId, relPath);
                const resp = await fetch(url);
                if (!resp.ok) continue;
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

type WorkbenchSavePayload = {
    projectId: string;
    draft: DraftState;
};

export function VideoCardWorkbenchPanel({ projectId, card }: VideoCardWorkbenchPanelProps) {
    const { message } = App.useApp();
    const navigate = useNavigate();

    const allProfiles = useEngineProfilesStore((s) => s.profiles);
    const profiles = useMemo(() => getEngineVideoProfiles(allProfiles), [allProfiles]);
    const updateCard = useVideoCardsStore((s) => s.updateCard);
    const deleteCard = useVideoCardsStore((s) => s.deleteCard);
    const dispatchCard = useVideoCardsStore((s) => s.dispatchCard);
    const completeCloudCandidate = useVideoCardsStore((s) => s.completeCloudCandidate);
    const failCloudCandidate = useVideoCardsStore((s) => s.failCloudCandidate);
    const queueCardForCanvas = useVideoCardsStore((s) => s.queueCardForCanvas);

    const effectiveConfig = useEffectiveConfig();
    const isAiConfigReady = useConfigStore((s) => s.isAiConfigReady);
    const openConfigDialog = useConfigStore((s) => s.openConfigDialog);

    const [draft, setDraft] = useState<DraftState>(() => draftFromCard(card));
    const [dispatching, setDispatching] = useState(false);

    const cardIdRef = useRef(card.id);
    const revisionRef = useRef(card.revision);
    const draftRef = useRef(draft);
    draftRef.current = draft;
    const updateCardRef = useRef(updateCard);
    updateCardRef.current = updateCard;

    const autoSaveRef = useRef<DraftAutoSaveController<WorkbenchSavePayload, VideoCard> | null>(null);
    if (!autoSaveRef.current) {
        autoSaveRef.current = new DraftAutoSaveController<WorkbenchSavePayload, VideoCard>({
            debounceMs: 450,
            save: async (targetCardId, payload) => {
                const d = payload.draft;
                return updateCardRef.current(payload.projectId, targetCardId, {
                    title: d.title.trim() || "未命名视频卡",
                    shotId: d.shotId.trim() || undefined,
                    profileId: d.profileId,
                    promptPrimary: d.promptPrimary,
                    promptZhNote: d.promptZhNote,
                    slots: d.slots,
                    params: d.params,
                });
            },
            onStateChange: (changedCardId, status) => {
                if (changedCardId === cardIdRef.current) {
                    setSaveStatus(status);
                }
            },
            onSaved: (savedCardId, saved) => {
                if (savedCardId === cardIdRef.current) {
                    revisionRef.current = saved.revision;
                }
            },
        });
    }
    const autoSave = autoSaveRef.current;

    const [saveStatus, setSaveStatus] = useState<DraftSaveStatus>(() => autoSave.getStatus(card.id));

    useEffect(() => {
        if (card.id !== cardIdRef.current) {
            const prevCardId = cardIdRef.current;
            void autoSave.flushInBackground(prevCardId);
            cardIdRef.current = card.id;
            revisionRef.current = card.revision;
            const pendingDraft = autoSave.isDirty(card.id) ? autoSave.getLatestDraft(card.id)?.draft : null;
            const nextDraft = pendingDraft ?? draftFromCard(card);
            draftRef.current = nextDraft;
            setDraft(nextDraft);
            setSaveStatus(autoSave.getStatus(card.id));
            return;
        }
        if (card.revision !== revisionRef.current) {
            revisionRef.current = card.revision;
            if (!autoSave.hasPendingWork(card.id)) {
                const nextDraft = draftFromCard(card);
                draftRef.current = nextDraft;
                setDraft(nextDraft);
            }
        }
    }, [autoSave, card]);

    useEffect(() => {
        return () => {
            void autoSave.flushAllPending();
        };
    }, [autoSave]);

    const flushSave = useCallback(async (): Promise<VideoCard> => {
        const saved = await autoSave.flush(card.id);
        return saved ?? card;
    }, [autoSave, card]);

    const handleRetrySave = useCallback(async () => {
        try {
            await autoSave.retry(card.id);
            message.success("草稿已保存");
        } catch (err) {
            message.error(err instanceof Error ? err.message : "保存失败，请检查 Studio Bridge 连接");
        }
    }, [autoSave, card.id, message]);

    const patchDraft = useCallback(
        (patch: Partial<DraftState>, immediate = false) => {
            const next = { ...draftRef.current, ...patch };
            draftRef.current = next;
            setDraft(next);
            autoSave.recordEdit(card.id, { projectId, draft: next }, { immediate });
        },
        [autoSave, card.id, projectId],
    );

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
        const currentPrompt = rerollFromCandidate ? rerollFromCandidate.frozenRun.promptPrimary : draftRef.current.promptPrimary;
        if (!currentPrompt.trim()) {
            message.warning("请先填写「生成正文」");
            return;
        }

        const targetProfileId = rerollFromCandidate ? rerollFromCandidate.frozenRun.profileId : draftRef.current.profileId;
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
                await dispatchCard(projectId, savedCard.id, {
                    dispatchMode: "local",
                    rerollFromCandidateId: rerollFromCandidate?.id,
                });
                message.success(rerollFromCandidate ? "已换新种子重开生成" : "已立即派发生成任务");
            }
        } catch (err) {
            message.error(err instanceof Error ? err.message : "派发生成失败");
        } finally {
            setDispatching(false);
        }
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

    const latestNonRejected = useMemo(
        () => card.candidates.find((c) => !c.rejected) || card.candidates[0],
        [card.candidates],
    );

    const isZhNativeProfile = activeSchema?.hints?.promptLanguage === "zh";

    return (
        <div className="flex flex-col gap-5">
            {/* Header Bar */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-stone-200 bg-card p-4 shadow-sm dark:border-stone-800">
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2.5">
                    <Film className="size-5 shrink-0 text-stone-500" />
                    <Input
                        className="!w-24 shrink-0 font-mono font-semibold"
                        placeholder="镜头号 S01"
                        value={draft.shotId}
                        onChange={(e) => patchDraft({ shotId: e.target.value })}
                        onBlur={() => void autoSave.flushInBackground(card.id)}
                    />
                    <Input
                        className="min-w-[180px] max-w-sm flex-1 font-semibold"
                        placeholder="视频卡名称"
                        value={draft.title}
                        onChange={(e) => patchDraft({ title: e.target.value })}
                        onBlur={() => void autoSave.flushInBackground(card.id)}
                    />
                    {card.missingSlotKeys?.length ? (
                        <Tag color="error" icon={<AlertTriangle className="inline size-3 mr-1" />}>
                            上游缺失 ({card.missingSlotKeys.length})
                        </Tag>
                    ) : null}
                    {saveStatus.error ? (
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
                    ) : (
                        <span className="text-xs tabular-nums text-stone-500 dark:text-stone-400">rev.{card.revision}</span>
                    )}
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

                    <Tooltip title="保留当前提示词与参考，换新随机种子生成一版">
                        <Button
                            icon={<RefreshCw className="size-4" />}
                            loading={dispatching}
                            onClick={() => void executeDispatch(latestNonRejected)}
                        >
                            换种子重开
                        </Button>
                    </Tooltip>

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
                        <Button danger type="text" icon={<Trash2 className="size-4" />} />
                    </Popconfirm>
                </div>
            </div>

            {/* Model + Prompts + Slots + Params */}
            <div className="space-y-4 rounded-xl border border-stone-200 bg-card p-4 shadow-sm dark:border-stone-800">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                        <Sparkles className="size-4 text-stone-500" />
                        <span className="text-sm font-semibold">工作流 / 模型选择</span>
                    </div>
                    {activeSchema?.summary ? (
                        <span className="text-xs text-stone-500 dark:text-stone-400">{activeSchema.summary}</span>
                    ) : null}
                </div>

                <VideoCardModelPicker value={draft.profileId} onChange={handleModelChange} />

                {/* Dual-column prompts */}
                <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
                    <div className="space-y-1.5">
                        <div className="flex items-center justify-between">
                            <span className="text-xs font-semibold text-stone-700 dark:text-stone-300">生成正文（实际送入模型/引擎）</span>
                            {activeSchema?.hints?.promptLanguage ? (
                                <Tag className="!m-0 !text-[10px]" color="default">
                                    推荐语言：{activeSchema.hints.promptLanguage === "en" ? "英文" : activeSchema.hints.promptLanguage === "zh" ? "中文" : "不限"}
                                </Tag>
                            ) : null}
                        </div>
                        <Input.TextArea
                            rows={5}
                            data-card-id={card?.id}
                            data-annotation-field="promptPrimary"
                            value={draft.promptPrimary}
                            onChange={(e) => patchDraft({ promptPrimary: e.target.value })}
                            placeholder="填写直接送入引擎/模型的权威提示词..."
                        />
                    </div>

                    <div className="space-y-1.5">
                        <div className="flex items-center justify-between">
                            <span className="text-xs font-semibold text-stone-700 dark:text-stone-300">
                                中文对照 / 导演备注{isZhNativeProfile ? "（可选）" : ""}
                            </span>
                            <span className="text-[11px] text-stone-400">仅用于审阅记录与冻结溯源</span>
                        </div>
                        <Input.TextArea
                            rows={5}
                            data-card-id={card?.id}
                            data-annotation-field="promptZhNote"
                            value={draft.promptZhNote}
                            onChange={(e) => patchDraft({ promptZhNote: e.target.value })}
                            placeholder={isZhNativeProfile ? "可选：补充导演分镜意图、表演备注..." : "填写中文对照或导演审阅备注..."}
                        />
                    </div>
                </div>

                {/* Dynamic Slots */}
                <div className="space-y-1.5">
                    <div className="text-xs font-semibold text-stone-700 dark:text-stone-300">参考槽位</div>
                    <SchemaSlotGrid
                        cardId={card.id}
                        projectId={projectId}
                        schema={activeSchema}
                        slots={draft.slots}
                        missingSlotKeys={card.missingSlotKeys}
                        isCloudMode={isCloud}
                        videoMode={typeof draft.params.videoMode === "string" ? draft.params.videoMode : undefined}
                        onChange={(nextSlots) => patchDraft({ slots: nextSlots }, true)}
                    />
                </div>

                {/* Dynamic Params */}
                <div className="space-y-1.5">
                    <div className="text-xs font-semibold text-stone-700 dark:text-stone-300">工作流参数</div>
                    <SchemaParamControls
                        schema={activeSchema}
                        params={draft.params}
                        promptPrimary={draft.promptPrimary}
                        promptZhNote={draft.promptZhNote}
                        isCloudMode={isCloud}
                        onChange={(nextParams) => patchDraft({ params: nextParams }, true)}
                    />
                </div>
            </div>

            {/* Candidate Strip */}
            <div className="rounded-xl border border-stone-200 bg-card p-4 shadow-sm dark:border-stone-800">
                <CandidateStrip
                    projectId={projectId}
                    card={card}
                    onRerollCandidate={(cand) => executeDispatch(cand)}
                />
            </div>
        </div>
    );
}
