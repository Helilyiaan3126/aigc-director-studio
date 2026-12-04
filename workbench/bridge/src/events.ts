import type { ServerResponse } from "node:http";

export type BridgeEventPayload = {
    projectId: string;
    event: string;
    data: Record<string, unknown>;
};

type Subscriber = {
    projectId: string;
    res: ServerResponse;
    heartbeat: ReturnType<typeof setInterval>;
};

type EventListener = (payload: BridgeEventPayload) => void;

export function createEventBus() {
    const subscribers = new Set<Subscriber>();
    const listeners = new Set<EventListener>();

    const removeSubscriber = (sub: Subscriber) => {
        if (!subscribers.has(sub)) return;
        clearInterval(sub.heartbeat);
        subscribers.delete(sub);
    };

    const subscribe = (projectId: string, res: ServerResponse): void => {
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
        subscribers.add(sub);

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

    return { subscribe, publish, onEvent, closeAll };
}

export type BridgeEventBus = ReturnType<typeof createEventBus>;
