import { create } from "zustand";

import { studioApi } from "../api";
import type { AnnotationAnchor, AnnotationStatus, WorkbenchAnnotation } from "../types";

export type AgentBatchNotice = {
    canvasId: string;
    batchId: string;
    summary: string;
    touchedNodeIds: string[];
    seq: number;
};

export type LocateCanvasRequest = {
    canvasId?: string;
    nodeId?: string;
    x?: number;
    y?: number;
    seq: number;
};

type AnnotationsStore = {
    projectId: string | null;
    annotations: WorkbenchAnnotation[];
    loading: boolean;
    drawerOpen: boolean;
    showResolved: boolean;
    pinMode: boolean;
    focusedAnnotationId: string | null;
    recentAgentBatch: AgentBatchNotice | null;
    highlightedNodeIds: string[];
    remoteCanvasSignal: { canvasId: string; revision: number; seq: number } | null;
    locateRequest: LocateCanvasRequest | null;
    loadAnnotations: (projectId: string | null) => Promise<void>;
    createAnnotation: (
        projectId: string,
        payload: {
            canvasId?: string;
            author?: string;
            anchor: AnnotationAnchor;
            content: string;
            mode?: "staged" | "direct";
            overviewPngBase64?: string;
            cropPngBase64?: string;
            naturalWidth?: number;
            naturalHeight?: number;
            pixelBox?: { x: number; y: number; w: number; h: number };
        },
    ) => Promise<WorkbenchAnnotation>;
    updateAnnotation: (
        projectId: string,
        annotationId: string,
        patch: {
            content?: string;
            status?: AnnotationStatus;
            agentSummary?: string;
            agentBatchId?: string;
            agentTouchedNodeIds?: string[];
            reply?: { author?: string; role?: "user" | "agent"; message: string };
        },
    ) => Promise<WorkbenchAnnotation>;
    deleteAnnotation: (projectId: string, annotationId: string) => Promise<void>;
    setDrawerOpen: (open: boolean) => void;
    setShowResolved: (show: boolean) => void;
    setPinMode: (enabled: boolean) => void;
    setFocusedAnnotationId: (id: string | null) => void;
    notifyRemoteCanvas: (canvasId: string, revision: number) => void;
    triggerAgentHighlight: (notice: Omit<AgentBatchNotice, "seq">) => void;
    clearRecentAgentBatch: () => void;
    requestLocate: (req: Omit<LocateCanvasRequest, "seq">) => void;
    clearLocateRequest: () => void;
};

let seqCounter = 0;
let latestLoad = 0;
let highlightTimer: ReturnType<typeof setTimeout> | null = null;

function mergeAnnotation(list: WorkbenchAnnotation[], next: WorkbenchAnnotation): WorkbenchAnnotation[] {
    const idx = list.findIndex((item) => item.id === next.id);
    if (idx === -1) return [next, ...list];
    const copy = [...list];
    copy[idx] = next;
    return copy;
}

export const useAnnotationsStore = create<AnnotationsStore>((set) => ({
    projectId: null,
    annotations: [],
    loading: false,
    drawerOpen: false,
    showResolved: false,
    pinMode: false,
    focusedAnnotationId: null,
    recentAgentBatch: null,
    highlightedNodeIds: [],
    remoteCanvasSignal: null,
    locateRequest: null,

    loadAnnotations: async (projectId) => {
        const request = ++latestLoad;
        if (!projectId) {
            set({ projectId: null, annotations: [], loading: false });
            return;
        }
        set({ loading: true, projectId });
        try {
            const res = await studioApi.listAnnotations(projectId);
            set((state) => (request === latestLoad && state.projectId === projectId ? { annotations: res.annotations, loading: false } : state));
        } catch {
            if (request === latestLoad) set({ loading: false });
        }
    },

    createAnnotation: async (projectId, payload) => {
        const res = await studioApi.createAnnotation(projectId, payload);
        set((state) => ({
            projectId,
            annotations: mergeAnnotation(state.annotations, res.annotation),
        }));
        return res.annotation;
    },

    updateAnnotation: async (projectId, annotationId, patch) => {
        const res = await studioApi.updateAnnotation(projectId, annotationId, patch);
        set((state) => ({
            annotations: mergeAnnotation(state.annotations, res.annotation),
        }));
        return res.annotation;
    },

    deleteAnnotation: async (projectId, annotationId) => {
        await studioApi.deleteAnnotation(projectId, annotationId);
        set((state) => ({
            annotations: state.annotations.filter((item) => item.id !== annotationId),
            focusedAnnotationId: state.focusedAnnotationId === annotationId ? null : state.focusedAnnotationId,
        }));
    },

    setDrawerOpen: (drawerOpen) => set({ drawerOpen }),
    setShowResolved: (showResolved) => set({ showResolved }),
    setPinMode: (pinMode) => set({ pinMode }),
    setFocusedAnnotationId: (focusedAnnotationId) => set({ focusedAnnotationId }),

    notifyRemoteCanvas: (canvasId, revision) => {
        seqCounter += 1;
        set({ remoteCanvasSignal: { canvasId, revision, seq: seqCounter } });
    },

    triggerAgentHighlight: (notice) => {
        if (highlightTimer) {
            clearTimeout(highlightTimer);
            highlightTimer = null;
        }
        seqCounter += 1;
        set({
            recentAgentBatch: { ...notice, seq: seqCounter },
            highlightedNodeIds: notice.touchedNodeIds,
        });
        if (notice.touchedNodeIds.length > 0) {
            highlightTimer = setTimeout(() => {
                highlightTimer = null;
                set({ highlightedNodeIds: [] });
            }, 5000);
        }
    },

    clearRecentAgentBatch: () => {
        if (highlightTimer) {
            clearTimeout(highlightTimer);
            highlightTimer = null;
        }
        set({ recentAgentBatch: null, highlightedNodeIds: [] });
    },

    requestLocate: (req) => {
        seqCounter += 1;
        set({ locateRequest: { ...req, seq: seqCounter } });
    },

    clearLocateRequest: () => set({ locateRequest: null }),
}));
