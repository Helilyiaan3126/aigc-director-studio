import { create } from "zustand";

import { studioApi } from "../api";
import { isTelaProfile, videoProfileAvailability } from "../schema-helpers";
import type { Candidate, ShotBoardItem, VideoCard } from "../types";
import { targetDisabledReason } from "../workflows-helpers";
import { useEngineProfilesStore } from "./use-engine-profiles-store";
import { useStudioStore } from "./use-studio-store";

type VideoCardsStore = {
    projectId: string | null;
    loading: boolean;
    error: string | null;
    cards: VideoCard[];
    shots: ShotBoardItem[];
    selectedCardId: string | null;
    pendingCanvasCardId: string | null;
    loadCards: (projectId: string | null) => Promise<void>;
    loadShots: (projectId: string | null) => Promise<void>;
    setSelectedCardId: (cardId: string | null) => void;
    createCard: (projectId: string, payload?: Partial<VideoCard>) => Promise<VideoCard>;
    updateCard: (projectId: string, cardId: string, patch: Partial<VideoCard> & { expectedRevision?: number }) => Promise<VideoCard>;
    deleteCard: (projectId: string, cardId: string) => Promise<void>;
    dispatchCard: (
        projectId: string,
        cardId: string,
        options?: {
            rerollFromCandidateId?: string;
            seed?: number;
            dispatchMode?: "local" | "cloud-record";
            modelOverride?: string;
            paramOverrides?: Record<string, unknown>;
        },
    ) => Promise<{ card: VideoCard; candidate: Candidate }>;
    syncCandidate: (projectId: string, cardId: string, candidateId: string) => Promise<{ card: VideoCard; candidate: Candidate }>;
    completeCloudCandidate: (projectId: string, cardId: string, candidateId: string, blob: Blob, ext?: string) => Promise<VideoCard>;
    failCloudCandidate: (projectId: string, cardId: string, candidateId: string, error: string, rawLog?: string) => Promise<VideoCard>;
    adoptCandidate: (projectId: string, cardId: string, candidateId: string) => Promise<VideoCard>;
    rejectCandidate: (projectId: string, cardId: string, candidateId: string, rejected?: boolean) => Promise<VideoCard>;
    restoreCandidate: (projectId: string, cardId: string, candidateId: string) => Promise<VideoCard>;
    upscaleCandidate: (projectId: string, cardId: string, candidateId: string, aspect?: string) => Promise<{ card: VideoCard; candidate: Candidate }>;
    syncUpscale: (projectId: string, cardId: string, candidateId: string) => Promise<{ card: VideoCard; candidate: Candidate }>;
    queueCardForCanvas: (cardId: string) => void;
    consumePendingCanvasCardId: () => string | null;
    upsertCardLocal: (card: VideoCard) => void;
    removeCardLocal: (cardId: string) => void;
};

function mergeCard(cards: VideoCard[], next: VideoCard): VideoCard[] {
    const idx = cards.findIndex((c) => c.id === next.id);
    if (idx === -1) return [next, ...cards];
    const copy = [...cards];
    copy[idx] = next;
    return copy;
}

export const useVideoCardsStore = create<VideoCardsStore>((set, get) => ({
    projectId: null,
    loading: false,
    error: null,
    cards: [],
    shots: [],
    selectedCardId: null,
    pendingCanvasCardId: null,

    upsertCardLocal: (card) => {
        set((s) => ({ cards: mergeCard(s.cards, card) }));
    },

    loadCards: async (projectId) => {
        if (!projectId) {
            set({ projectId: null, cards: [], shots: [], selectedCardId: null, loading: false, error: null });
            return;
        }
        set({ loading: true, error: null, projectId });
        try {
            const data = await studioApi.listCards(projectId);
            if (get().projectId !== projectId) return;
            set((s) => ({
                projectId,
                cards: data.cards,
                loading: false,
                error: null,
                selectedCardId: s.selectedCardId && data.cards.some((c) => c.id === s.selectedCardId) ? s.selectedCardId : data.cards[0]?.id || null,
            }));
        } catch (err) {
            if (get().projectId !== projectId) return;
            set({
                loading: false,
                error: err instanceof Error ? err.message : "加载视频卡失败",
            });
        }
    },

    loadShots: async (projectId) => {
        if (!projectId) {
            set({ shots: [] });
            return;
        }
        try {
            const data = await studioApi.listShots(projectId);
            if (get().projectId !== projectId && get().projectId !== null) return;
            set({ shots: data.shots });
        } catch {
            // Ignore when offline
        }
    },

    setSelectedCardId: (selectedCardId) => set({ selectedCardId }),

    createCard: async (projectId, payload = {}) => {
        const res = await studioApi.createCard(projectId, payload);
        set((s) => ({
            cards: mergeCard(s.cards, res.card),
            selectedCardId: res.card.id,
        }));
        return res.card;
    },

    updateCard: async (projectId, cardId, patch) => {
        const res = await studioApi.updateCard(projectId, cardId, patch);
        set((s) => ({ cards: mergeCard(s.cards, res.card) }));
        return res.card;
    },

    deleteCard: async (projectId, cardId) => {
        await studioApi.deleteCard(projectId, cardId);
        if (get().projectId === projectId) get().removeCardLocal(cardId);
    },

    removeCardLocal: (cardId) => {
        set((s) => {
            const cards = s.cards.filter((c) => c.id !== cardId);
            return {
                cards,
                shots: s.shots.filter((shot) => shot.cardId !== cardId),
                pendingCanvasCardId: s.pendingCanvasCardId === cardId ? null : s.pendingCanvasCardId,
                selectedCardId: s.selectedCardId === cardId ? cards[0]?.id || null : s.selectedCardId,
            };
        });
    },

    dispatchCard: async (projectId, cardId, options = {}) => {
        // Existing cards and frozen rerolls can still point at a target that is now disabled.
        if (options.dispatchMode !== "cloud-record") {
            const card = get().cards.find(c => c.projectId === projectId && c.id === cardId);
            const source = options.rerollFromCandidateId
                ? card?.candidates.find(c => c.id === options.rerollFromCandidateId)?.frozenRun : card;
            const schema = useEngineProfilesStore.getState().getProfile(options.modelOverride ?? source?.profileId);
            const compute = useStudioStore.getState();
            const { features, localHardware, localTela, computeTargets } = compute;
            const target = String(options.paramOverrides?.compute_target ?? source?.params.compute_target ?? "auto").trim();
            const availability = schema && videoProfileAvailability(schema, compute);
            if (availability?.disabled) throw new Error(availability.reason || "当前工作流不可用，请改选可用工作流");
            const reason = targetDisabledReason(target, computeTargets.find(t => t.id === target), { features, localHardware, localTela, schema });
            if (reason) throw new Error(`${reason}，请重新选择执行显卡`);
            if (features?.cloudConfigured === false && availability?.canLocal && (!target || target === "auto")) {
                const compute_target = isTelaProfile(schema) ? "local:tela" : "local:video";
                options = { ...options, paramOverrides: { ...options.paramOverrides, compute_target } };
            }
        }
        const res = await studioApi.dispatchCard(projectId, cardId, options);
        set((s) => ({ cards: mergeCard(s.cards, res.card) }));
        return res;
    },

    syncCandidate: async (projectId, cardId, candidateId) => {
        const res = await studioApi.syncCandidate(projectId, cardId, candidateId);
        set((s) => ({ cards: mergeCard(s.cards, res.card) }));
        return res;
    },

    completeCloudCandidate: async (projectId, cardId, candidateId, blob, ext = "mp4") => {
        const res = await studioApi.completeCloudCandidate(projectId, cardId, candidateId, blob, ext);
        set((s) => ({ cards: mergeCard(s.cards, res.card) }));
        return res.card;
    },

    failCloudCandidate: async (projectId, cardId, candidateId, error, rawLog) => {
        const res = await studioApi.failCloudCandidate(projectId, cardId, candidateId, error, rawLog);
        set((s) => ({ cards: mergeCard(s.cards, res.card) }));
        return res.card;
    },

    adoptCandidate: async (projectId, cardId, candidateId) => {
        const res = await studioApi.adoptCandidate(projectId, cardId, candidateId);
        set((s) => ({ cards: mergeCard(s.cards, res.card) }));
        return res.card;
    },

    rejectCandidate: async (projectId, cardId, candidateId, rejected) => {
        const res = await studioApi.rejectCandidate(projectId, cardId, candidateId, rejected);
        set((s) => ({ cards: mergeCard(s.cards, res.card) }));
        return res.card;
    },

    restoreCandidate: async (projectId, cardId, candidateId) => {
        const res = await studioApi.restoreCandidate(projectId, cardId, candidateId);
        set((s) => ({ cards: mergeCard(s.cards, res.card) }));
        return res.card;
    },

    upscaleCandidate: async (projectId, cardId, candidateId, aspect) => {
        const res = await studioApi.upscaleCandidate(projectId, cardId, candidateId, aspect);
        set((s) => ({ cards: mergeCard(s.cards, res.card) }));
        return res;
    },

    syncUpscale: async (projectId, cardId, candidateId) => {
        const res = await studioApi.syncUpscale(projectId, cardId, candidateId);
        set((s) => ({ cards: mergeCard(s.cards, res.card) }));
        return res;
    },

    queueCardForCanvas: (cardId) => set({ pendingCanvasCardId: cardId }),

    consumePendingCanvasCardId: () => {
        const id = get().pendingCanvasCardId;
        if (id) set({ pendingCanvasCardId: null });
        return id;
    },
}));
