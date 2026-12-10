import type { ViewportTransform } from "@/types/canvas";

const prefix = "aigc-workbench:";
const authorKey = prefix + "author";
const authorChange = prefix + "author-changed";
const memory = new Map<string, string>();
type Scope = "sessionStorage" | "localStorage";

function read(scope: Scope, key: string) {
    try {
        if (typeof window !== "undefined") return window[scope].getItem(key);
    } catch { /* Storage may be disabled in an embedded view. */ }
    return memory.get(key) ?? null;
}

function write(scope: Scope, key: string, value: string | null) {
    try {
        if (typeof window !== "undefined") {
            if (value === null) window[scope].removeItem(key);
            else window[scope].setItem(key, value);
            return;
        }
    } catch { /* Keep this session usable without browser storage. */ }
    if (value === null) memory.delete(key);
    else memory.set(key, value);
}

const clientKey = prefix + "client";
const clientChange = prefix + "client-changed";
let clientChannel: BroadcastChannel | undefined;

function newClientId() {
    return globalThis.crypto?.randomUUID?.() ?? `web_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
}

// Duplicating a tab copies sessionStorage. Ask a live owner before reusing its saved ID.
function checkCopiedSession(clientId: string) {
    if (typeof window === "undefined" || !window.BroadcastChannel || clientChannel) return;
    const channel = new window.BroadcastChannel(prefix + "tabs");
    clientChannel = channel;
    const documentId = newClientId();
    channel.onmessage = ({ data }) => {
        if (!data || data.clientId !== read("sessionStorage", clientKey)) return;
        if (data.type === "probe") {
            channel.postMessage({ type: "occupied", clientId: data.clientId, target: data.sender });
        } else if (data.type === "occupied" && data.target === documentId) {
            write("sessionStorage", clientKey, newClientId());
            window.dispatchEvent(new Event(clientChange));
        }
    };
    channel.postMessage({ type: "probe", clientId, sender: documentId });
}

export function getClientId(): string {
    let id = read("sessionStorage", clientKey);
    if (!id) {
        id = newClientId();
        write("sessionStorage", clientKey, id);
    }
    checkCopiedSession(id);
    return id;
}

export function subscribeClientId(listener: () => void) {
    if (typeof window === "undefined") return () => {};
    window.addEventListener(clientChange, listener);
    return () => window.removeEventListener(clientChange, listener);
}

function normalizeName(name: string) {
    return Array.from(name.trim()).slice(0, 24).join("").trimEnd() || "导演";
}

export function getAuthorName() {
    return normalizeName(read("localStorage", authorKey) ?? "");
}

export function setAuthorName(name: string) {
    write("localStorage", authorKey, normalizeName(name));
    if (typeof window !== "undefined") window.dispatchEvent(new Event(authorChange));
}

export function subscribeAuthorName(listener: () => void) {
    if (typeof window === "undefined") return () => {};
    const onStorage = (event: StorageEvent) => {
        if (event.key === null || event.key === authorKey) listener();
    };
    window.addEventListener(authorChange, listener);
    window.addEventListener("storage", onStorage);
    return () => {
        window.removeEventListener(authorChange, listener);
        window.removeEventListener("storage", onStorage);
    };
}

export function getTabActiveProjectId() {
    return read("sessionStorage", prefix + "project");
}

export function setTabActiveProjectId(projectId: string | null) {
    write("sessionStorage", prefix + "project", projectId?.trim() || null);
}

function viewportKey(projectId: string, canvasId: string) {
    return prefix + "viewport:" + JSON.stringify([projectId, canvasId]);
}

export function getTabCanvasViewport(projectId: string, canvasId: string): ViewportTransform | null {
    const raw = read("sessionStorage", viewportKey(projectId, canvasId));
    if (!raw) return null;
    try {
        const vp = JSON.parse(raw);
        if (vp && Number.isFinite(vp.x) && Number.isFinite(vp.y) && Number.isFinite(vp.k) && vp.k > 0)
            return { x: vp.x, y: vp.y, k: vp.k };
    } catch { /* A malformed cache entry can be replaced on the next pan. */ }
    return null;
}

export function setTabCanvasViewport(projectId: string, canvasId: string, viewport: ViewportTransform) {
    write("sessionStorage", viewportKey(projectId, canvasId), JSON.stringify(viewport));
}
