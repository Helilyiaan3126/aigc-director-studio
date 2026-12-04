import { useEffect } from "react";

import { useCanvasStore, type CanvasProject } from "@/stores/canvas/use-canvas-store";
import { studioApi } from "../api";
import { normalizeBridgeCanvas, recordCanvasRevision, WORKBENCH_CLIENT_ID } from "../canvas-persistence";
import { useAnnotationsStore } from "../stores/use-annotations-store";
import { useStudioStore } from "../stores/use-studio-store";
import { useVideoCardsStore } from "../stores/use-video-cards-store";

type CanvasUpdatedPayload = {
    projectId?: string;
    canvasId?: string;
    revision?: number;
    clientId?: string;
    source?: "agent" | "ui";
    batchId?: string;
    summary?: string;
    touchedNodeIds?: string[];
};

type CardUpdatedPayload = {
    projectId?: string;
    cardId?: string;
};

export function StudioBridgeRealtimeBridge() {
    const bridgeOnline = useStudioStore((state) => state.bridgeOnline);
    const activeProjectId = useStudioStore((state) => state.activeProjectId);

    useEffect(() => {
        if (!bridgeOnline || !activeProjectId || typeof EventSource === "undefined") return;

        void useAnnotationsStore.getState().loadAnnotations(activeProjectId);
        const source = new EventSource(studioApi.eventsUrl(activeProjectId));

        const handleCanvasUpdated = (event: MessageEvent<string>) => {
            let payload: CanvasUpdatedPayload = {};
            try {
                payload = JSON.parse(event.data || "{}") as CanvasUpdatedPayload;
            } catch {
                return;
            }
            if (!payload.canvasId) return;
            if (payload.clientId && payload.clientId === WORKBENCH_CLIENT_ID) {
                if (payload.revision) {
                    recordCanvasRevision(activeProjectId, payload.canvasId, payload.revision);
                }
                return;
            }

            void studioApi
                .getCanvas<Partial<CanvasProject>>(activeProjectId, payload.canvasId)
                .then((res) => {
                    const normalized = normalizeBridgeCanvas(res.canvas);
                    useCanvasStore.getState().applyRemoteCanvas(normalized);
                    useAnnotationsStore.getState().notifyRemoteCanvas(normalized.id, normalized.revision || 1);
                    if (payload.source === "agent" && payload.batchId) {
                        useAnnotationsStore.getState().triggerAgentHighlight({
                            canvasId: normalized.id,
                            batchId: payload.batchId,
                            summary: payload.summary || "画布已更新",
                            touchedNodeIds: Array.isArray(payload.touchedNodeIds) ? payload.touchedNodeIds : [],
                        });
                    }
                })
                .catch(() => {
                    // Ignore transient fetch races
                });
        };

        const handleAnnotationEvent = () => {
            void useAnnotationsStore.getState().loadAnnotations(activeProjectId);
        };

        const handleCardUpdated = (event: MessageEvent<string>) => {
            let payload: CardUpdatedPayload = {};
            try {
                payload = JSON.parse(event.data || "{}") as CardUpdatedPayload;
            } catch {
                return;
            }
            if (!payload.cardId) return;
            void studioApi
                .getCard(activeProjectId, payload.cardId)
                .then((res) => {
                    useVideoCardsStore.getState().upsertCardLocal(res.card);
                })
                .catch(() => {
                    // Ignore missing/deleted cards
                });
        };

        source.addEventListener("canvas.updated", handleCanvasUpdated as EventListener);
        source.addEventListener("annotation.created", handleAnnotationEvent);
        source.addEventListener("annotation.updated", handleAnnotationEvent);
        source.addEventListener("annotation.deleted", handleAnnotationEvent);
        source.addEventListener("card.updated", handleCardUpdated as EventListener);

        return () => {
            source.close();
        };
    }, [activeProjectId, bridgeOnline]);

    return null;
}
