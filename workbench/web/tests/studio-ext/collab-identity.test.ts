import assert from "node:assert/strict";
import { it } from "node:test";
import {
    getAuthorName, getClientId, getTabActiveProjectId, getTabCanvasViewport,
    setAuthorName, setTabActiveProjectId, setTabCanvasViewport, subscribeAuthorName,
} from "../../src/studio-ext/collab-identity.ts";

class StorageMock {
    values = new Map<string, string>();
    getItem(key: string) { return this.values.get(key) ?? null; }
    setItem(key: string, value: string) { this.values.set(key, value); }
    removeItem(key: string) { this.values.delete(key); }
}

it("shares the author across tabs and isolates each tab's client, project and viewport", (t) => {
    const localStorage = new StorageMock();
    const tabA = Object.assign(new EventTarget(), { localStorage, sessionStorage: new StorageMock() });
    const tabB = Object.assign(new EventTarget(), { localStorage, sessionStorage: new StorageMock() });
    const enter = (tab: typeof tabA) => Object.defineProperty(globalThis, "window", { value: tab, configurable: true });
    t.after(() => Reflect.deleteProperty(globalThis, "window"));

    enter(tabA);
    const idA = getClientId();
    assert.equal(getAuthorName(), "导演");
    let changes = 0;
    const unsubscribe = subscribeAuthorName(() => changes++);
    setAuthorName("  摄影  ");
    unsubscribe();
    assert.equal(changes, 1);
    setTabActiveProjectId("  project-A ");
    const viewport = { x: 72, y: -26, k: 1.5 };
    setTabCanvasViewport("p", "canvas", viewport);

    enter(tabB);
    assert.notEqual(getClientId(), idA);
    assert.equal(getTabActiveProjectId(), null);
    assert.equal(getTabCanvasViewport("p", "canvas"), null);
    assert.equal(getAuthorName(), "摄影");
    setAuthorName("🎬".repeat(30));
    setTabActiveProjectId("B");
    setTabCanvasViewport("p", "canvas", { x: 1, y: 2, k: 3 });

    enter(tabA);
    assert.equal(getClientId(), idA);
    assert.equal(getTabActiveProjectId(), "project-A");
    assert.deepEqual(getTabCanvasViewport("p", "canvas"), viewport);
    assert.equal(getTabCanvasViewport("another-project", "canvas"), null);
    assert.equal(getAuthorName(), "🎬".repeat(24));
    setAuthorName("   ");
    assert.equal(getAuthorName(), "导演");
    setTabActiveProjectId(null);
    assert.equal(getTabActiveProjectId(), null);
});

it("retains a stable identity without browser storage", () => {
    assert.equal(getClientId(), getClientId());
    setTabActiveProjectId("offline");
    assert.equal(getTabActiveProjectId(), "offline");
});

it("rekeys a cloned session when its original tab answers the ownership probe", (t) => {
    const sessionStorage = new StorageMock();
    sessionStorage.setItem("aigc-workbench:client", "copied-client");
    let channel: Channel;
    class Channel {
        onmessage?: (event: { data: object }) => void;
        sender?: string;
        constructor() { channel = this; }
        postMessage(message: { type: string; sender?: string }) {
            if (message.type === "probe") this.sender = message.sender;
        }
    }
    const tab = Object.assign(new EventTarget(), { sessionStorage, BroadcastChannel: Channel });
    Object.defineProperty(globalThis, "window", { value: tab, configurable: true });
    t.after(() => Reflect.deleteProperty(globalThis, "window"));
    assert.equal(getClientId(), "copied-client");
    channel!.onmessage!({ data: { type: "occupied", clientId: "copied-client", target: channel!.sender } });
    const fresh = getClientId();
    assert.notEqual(fresh, "copied-client");
    assert.equal(getClientId(), fresh);
});
