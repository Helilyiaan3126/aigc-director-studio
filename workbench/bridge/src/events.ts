import type { ServerResponse } from "node:http";

import type { PresencePeer } from "./types.ts";

type PresenceFields = Partial<Pick<PresencePeer, "author" | "canvasId" | "view">>;

export type BridgeEventPayload = {
    projectId: string;
    event: string;
    data: Record<string, unknown>;
};

type Subscriber = {
    projectId: string;
    res: ServerResponse;
    peer?: PresencePeer;
    heartbeat: ReturnType<typeof setInterval>;
};

type EventListener = (payload: BridgeEventPayload) => void;

export function createEventBus() {
    const subscribers = new Set<Subscriber>();
    const listeners = new Set<EventListener>();

    function listPresence(projectId: string): PresencePeer[] {
        const peers = new Set<PresencePeer>();
        for (const sub of subscribers) {
            if (sub.peer && sub.projectId === projectId) peers.add(sub.peer);
        }
        return [...peers];
    }

    function publishPresence(projectId: string) {
        publish(projectId, "presence.updated", { projectId, peers: listPresence(projectId) });
    }

    function updatePresence(projectId: string, clientId: string, fields: PresenceFields) {
        const peer = listPresence(projectId).find(p => p.clientId === clientId);
        if (peer) {
            Object.assign(peer, fields, { updatedAt: new Date().toISOString() });
            publishPresence(projectId);
        }
        return listPresence(projectId);
    }

    const removeSubscriber = (sub: Subscriber) => {
        if (!subscribers.has(sub)) return;
        clearInterval(sub.heartbeat);
        subscribers.delete(sub);
        if (sub.peer && !listPresence(sub.projectId).includes(sub.peer)) publishPresence(sub.projectId);
    };

    const subscribe = (projectId: string, res: ServerResponse, info: PresenceFields & { clientId?: string } = {}): void => {
        res.writeHead(200, {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache, no-transform",
            Connection: "keep-alive",
            "Access-Control-Allow-Origin": "*",
            "X-Accel-Buffering": "no",
        });
        res.write(": connected\n\n");

        const heartbeat = setInterval(() => {
            if (res.writableEnded || res.destroyed) {
                removeSubscriber(sub);
                return;
            }
            try {
                res.write(": ping\n\n");
            } catch {
                removeSubscriber(sub);
            }
        }, 25_000);
        heartbeat.unref();

        const sub: Subscriber = { projectId, res, heartbeat };
        if (info.clientId) {
            const now = new Date().toISOString();
            sub.peer = listPresence(projectId).find(p => p.clientId === info.clientId)
                ?? { projectId, clientId: info.clientId, author: "匿名", connectedAt: now, updatedAt: now };
            Object.assign(sub.peer, info, { updatedAt: now });
        }
        subscribers.add(sub);
        if (sub.peer) publishPresence(projectId);

        res.on("close", () => removeSubscriber(sub));
        res.on("error", () => removeSubscriber(sub));
    };

    const publish = (projectId: string, event: string, data: Record<string, unknown>): void => {
        const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
        for (const sub of [...subscribers]) {
            if (sub.projectId !== projectId) continue;
            if (sub.res.writableEnded || sub.res.destroyed) {
                removeSubscriber(sub);
                continue;
            }
            try {
                sub.res.write(frame);
            } catch {
                removeSubscriber(sub);
            }
        }
        const payload: BridgeEventPayload = { projectId, event, data };
        for (const listener of [...listeners]) {
            try {
                listener(payload);
            } catch {
                // Ignore listener failures so broadcasts cannot crash publishers
            }
        }
    };

    const onEvent = (listener: EventListener): (() => void) => {
        listeners.add(listener);
        return () => {
            listeners.delete(listener);
        };
    };

    const closeAll = (): void => {
        for (const sub of [...subscribers]) {
            removeSubscriber(sub);
            if (!sub.res.writableEnded && !sub.res.destroyed) {
                try {
                    sub.res.end();
                } catch {
                    // Ignore shutdown stream close errors
                }
            }
        }
        listeners.clear();
    };

    return { subscribe, publish, onEvent, closeAll, listPresence, updatePresence };
}

export type BridgeEventBus = ReturnType<typeof createEventBus>;
