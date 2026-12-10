import { useEffect, useSyncExternalStore } from "react";
import { useLocation } from "react-router-dom";

import { useCanvasStore, type CanvasProject } from "@/stores/canvas/use-canvas-store";
import { studioApi } from "../api";
import { normalizeBridgeCanvas } from "../canvas-persistence";
import { getAuthorName, getClientId, subscribeAuthorName, subscribeClientId } from "../collab-identity";
import { useAnnotationsStore } from "../stores/use-annotations-store";
import { useStudioStore } from "../stores/use-studio-store";
import { useVideoCardsStore } from "../stores/use-video-cards-store";
import type { PresencePeer } from "../types";

type CanvasUpdatedPayload = {
    canvasId: string;
    revision?: number;
    clientId?: string;
    author?: string;
    source?: "agent" | "ui";
    batchId?: string;
    summary?: string;
    touchedNodeIds?: string[];
};

function payload<T>(event: MessageEvent<string>): T | null {
    try {
        return JSON.parse(event.data);
    } catch {
        return null;
    }
}

export function StudioBridgeRealtimeBridge() {
    const bridgeOnline = useStudioStore((state) => state.bridgeOnline);
    const activeProjectId = useStudioStore((state) => state.activeProjectId);
    const { pathname } = useLocation();
    const [, view = "", canvasId = ""] = pathname.split("/");
    const clientId = useSyncExternalStore(subscribeClientId, getClientId, getClientId);
    const author = useSyncExternalStore(subscribeAuthorName, getAuthorName, getAuthorName);

    useEffect(() => {
        if (!bridgeOnline || !activeProjectId || typeof EventSource === "undefined") return;
        const source = new EventSource(studioApi.eventsUrl(activeProjectId, { clientId, author, canvasId: view === "canvas" ? canvasId : "", view: view || "home" }));
        let closed = false;
        let disconnected = false;
        let presenceVersion = 0;
        let annotationTimer: ReturnType<typeof setTimeout>;
        const cardRequests = new Map<string, number>();
        const isCurrent = () => !closed && useStudioStore.getState().activeProjectId === activeProjectId;

        const loadAnnotations = () => void useAnnotationsStore.getState().loadAnnotations(activeProjectId);
        const refreshCanvas = (id: string, data?: CanvasUpdatedPayload) => {
            void studioApi.getCanvas<Partial<CanvasProject>>(activeProjectId, id).then(({ canvas }) => {
                const store = useCanvasStore.getState();
                if (!isCurrent() || store.studioProjectId !== activeProjectId) return;
                const remote = normalizeBridgeCanvas(canvas);
                const current = store.openProject(remote.id);
                if (current && (current.revision ?? 0) >= (remote.revision ?? 1)) return;
                store.applyRemoteCanvas(remote, data && {
                    source: data.source, author: data.author, batchId: data.batchId,
                    summary: data.summary, nodeIds: data.touchedNodeIds,
                });
                if (data?.source === "agent" && data.batchId && !useCanvasStore.getState().canvasConflict) {
                    useAnnotationsStore.getState().triggerAgentHighlight({
                        canvasId: remote.id, batchId: data.batchId,
                        summary: data.summary || "画布已更新", touchedNodeIds: data.touchedNodeIds ?? [],
                    });
                }
            }).catch(() => {});
        };
        loadAnnotations();
        source.onerror = () => { disconnected = true; };
        source.onopen = () => {
            const version = ++presenceVersion;
            void studioApi.fetchPresence(activeProjectId).then(({ peers }) => {
                if (isCurrent() && version === presenceVersion) useStudioStore.getState().setPresencePeers(peers);
            }).catch(() => {});
            if (disconnected) {
                disconnected = false;
                clearTimeout(annotationTimer);
                loadAnnotations();
                if (view === "canvas" && canvasId) refreshCanvas(canvasId);
                void useVideoCardsStore.getState().loadCards(activeProjectId);
            }
        };

        source.addEventListener("presence.updated", (event) => {
            const data = payload<{ peers: PresencePeer[] }>(event);
            if (isCurrent() && Array.isArray(data?.peers)) {
                presenceVersion++;
                useStudioStore.getState().setPresencePeers(data.peers);
            }
        });
        source.addEventListener("canvas.updated", (event) => {
            const data = payload<CanvasUpdatedPayload>(event);
            if (!data?.canvasId || data.clientId === clientId) return;
            refreshCanvas(data.canvasId, data);
        });
        const queueAnnotations = () => {
            clearTimeout(annotationTimer);
            annotationTimer = setTimeout(loadAnnotations, 150);
        };
        for (const name of ["annotation.created", "annotation.updated", "annotation.deleted"]) {
            source.addEventListener(name, queueAnnotations);
        }
        source.addEventListener("card.updated", (event) => {
            const id = payload<{ cardId: string }>(event)?.cardId;
            if (!id) return;
            const version = (cardRequests.get(id) ?? 0) + 1;
            cardRequests.set(id, version);
            void studioApi.getCard(activeProjectId, id).then(({ card }) => {
                if (isCurrent() && version === cardRequests.get(id)) useVideoCardsStore.getState().upsertCardLocal(card);
            }).catch(() => {});
        });
        source.addEventListener("card.deleted", (event) => {
            const id = payload<{ cardId: string }>(event)?.cardId;
            if (!id || !isCurrent()) return;
            cardRequests.set(id, (cardRequests.get(id) ?? 0) + 1);
            useVideoCardsStore.getState().removeCardLocal(id);
        });

        return () => {
            closed = true;
            source.close();
            clearTimeout(annotationTimer);
            useStudioStore.getState().setPresencePeers([]);
        };
    }, [activeProjectId, author, bridgeOnline, canvasId, clientId, view]);

    return null;
}
