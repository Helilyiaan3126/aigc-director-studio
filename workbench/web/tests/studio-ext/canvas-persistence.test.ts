import assert from "node:assert/strict";
import { after, before, it } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type { useCanvasStore } from "../../src/stores/canvas/use-canvas-store.ts";

let vite: ViteDevServer;
let persistence: typeof import("../../src/studio-ext/canvas-persistence.ts");
let store: typeof useCanvasStore;

before(async () => {
    const src = fileURLToPath(new URL("../../src", import.meta.url));
    vite = await createServer({
        configFile: false,
        resolve: { alias: { "@": src } },
        server: { middlewareMode: true, hmr: false, watch: null },
        optimizeDeps: { noDiscovery: true },
    });
    persistence = await vite.ssrLoadModule("/src/studio-ext/canvas-persistence.ts");
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => null } });
    ({ useCanvasStore: store } = await vite.ssrLoadModule("/src/stores/canvas/use-canvas-store.ts"));
});

after(async () => {
    await vite?.close();
    Reflect.deleteProperty(globalThis, "localStorage");
});

function doc(id: string, revision: number, title: string) {
    return persistence.normalizeBridgeCanvas({ id, title, revision });
}

it("rejects saves from the previous render while remote content hydrates and permits edits after a local acknowledgement", () => {
    const studioProjectId = "studio";
    const id = "hydrating";
    const previous = doc(id, 3, "初稿");
    const remote = doc(id, 4, "队友的版本");
    remote.connections = [{ id: "remote-edge", fromNodeId: "left", toNodeId: "right" }];
    store.setState({ studioProjectId, projects: [previous], remoteRevisions: { [id]: 3 } });
    store.getState().applyRemoteCanvas(remote);
    store.getState().updateProject(id, { connections: [] }, { studioProjectId, remoteRevision: 3 });
    assert.deepEqual(store.getState().openProject(id)?.connections, remote.connections);
    assert.equal(persistence.isCanvasDirty(id), false);

    store.getState().updateCanvasRevision(id, 5);
    store.getState().updateProject(id, { connections: [] }, { studioProjectId, remoteRevision: 4 });
    assert.deepEqual(store.getState().openProject(id)?.connections, []);
    assert.equal(persistence.getPendingCanvasSave(studioProjectId, id)?.baseRevision, 5);
    persistence.cancelCanvasSave(studioProjectId, id);
});

it("keeps the original revision across debounce and 409, including edits made during debounce", async (t) => {
    const projectId = "studio";
    const id = "conflict";
    const initial = doc(id, 3, "初稿");
    const server = doc(id, 4, "队友的版本");
    store.setState({ studioProjectId: projectId, projects: [initial] });
    store.getState().renameProject(id, "本地初改");
    persistence.recordCanvasRevision(projectId, id, 4);
    store.getState().renameProject(id, "本地终稿");
    const writes: number[] = [];
    t.mock.method(globalThis, "fetch", async (_url: string, options: RequestInit) => {
        const body = JSON.parse(String(options.body));
        writes.push(body.expectedRevision);
        assert.equal(body.title, "本地终稿");
        assert.equal(body.author, "导演");
        assert.equal(new Headers(options.headers).get("X-Studio-Author"), encodeURIComponent("导演"));
        assert.equal("viewport" in body, false);
        return Response.json({ detail: { canvas: server, author: "摄影" } }, { status: 409 });
    });
    await persistence.flushCanvasSave(projectId, id);
    await persistence.flushPendingCanvasSaves();
    assert.deepEqual(writes, [3]);
    assert.equal(store.getState().openProject(id)?.title, "本地终稿");
    assert.equal(store.getState().canvasConflict?.localSnapshot.title, "本地终稿");
    assert.equal(store.getState().canvasConflict?.remoteAuthor, "摄影");
    assert.equal(persistence.isCanvasDirty(id), true);

    store.getState().acceptRemoteConflict();
    assert.equal(store.getState().openProject(id)?.title, "队友的版本");
    assert.equal(store.getState().openProject(id)?.revision, 4);
    assert.equal(store.getState().canvasConflict, null);
    assert.equal(persistence.isCanvasDirty(id), false);
});

it("serializes simultaneous flushes and chains only the latest follow-up onto the PUT acknowledgement", async (t) => {
    const id = "serial";
    const writes: Array<[string, number]> = [];
    const first = Promise.withResolvers<Response>();
    t.mock.method(globalThis, "fetch", async (_url: string, options: RequestInit) => {
        const body = JSON.parse(String(options.body));
        writes.push([body.title, body.expectedRevision]);
        if (writes.length === 1) return first.promise;
        return Response.json({ canvas: doc(id, 8, body.title) });
    });
    const queue = (title: string) => persistence.scheduleCanvasSave("p", doc(id, 6, title));
    queue("A");
    const saving = persistence.flushCanvasSave("p", id);
    queue("B");
    queue("C");
    persistence.recordCanvasRevision("p", id, 10);
    const flushing = persistence.flushCanvasSave("p", id);
    assert.deepEqual(writes, [["A", 6]]);
    assert.equal(persistence.hasPendingCanvasSave(id), true);
    first.resolve(Response.json({ canvas: doc(id, 7, "A") }));
    await Promise.all([saving, flushing]);
    assert.deepEqual(writes, [["A", 6], ["C", 7]]);
    assert.equal(persistence.isCanvasDirty(id), false);
});

it("holds dirty edits on SSE until explicit overwrite and uses the latest conflicting revision", async (t) => {
    const id = "sse";
    store.setState({ studioProjectId: "p", projects: [doc(id, 1, "原稿")] });
    const state = store.getState();
    state.renameProject(id, "改一");
    state.applyRemoteCanvas(doc(id, 3, "远端三"), { source: "ui", author: "剪辑" });
    state.applyRemoteCanvas(doc(id, 2, "延迟事件"), { source: "ui" });
    state.renameProject(id, "改二");
    assert.equal(store.getState().canvasConflict?.serverCanvas.title, "远端三");
    assert.equal(store.getState().openProject(id)?.title, "改二");
    assert.equal(store.getState().canvasConflict?.localSnapshot.title, "改二");
    const writes: number[] = [];
    t.mock.method(globalThis, "fetch", async (_url: string, options: RequestInit) => {
        const body = JSON.parse(String(options.body));
        writes.push(body.expectedRevision);
        assert.equal(body.title, "改二");
        return Response.json({ canvas: doc(id, 4, body.title) });
    });
    await persistence.flushPendingCanvasSaves();
    assert.deepEqual(writes, []);
    state.overwriteWithLocalConflict();
    await persistence.flushPendingCanvasSaves();
    assert.deepEqual(writes, [3]);
    assert.equal(store.getState().openProject(id)?.revision, 4);
    state.applyRemoteCanvas(doc(id, 5, "新版"), { source: "agent", summary: "新增节点" });
    assert.equal(store.getState().remoteSyncNotice?.summary, "新增节点");
    assert.equal(store.getState().openProject(id)?.title, "新版");
});

it("keeps the URL-selected project through health and project refreshes until that project is removed", async (t) => {
    const { useStudioStore } = await vite.ssrLoadModule("/src/studio-ext/stores/use-studio-store.ts");
    const identity = await vite.ssrLoadModule("/src/studio-ext/collab-identity.ts");
    const local = new Map<string, string>();
    const storage = {
        getItem: (key: string) => local.get(key) ?? null,
        setItem: (key: string, value: string) => local.set(key, value),
        removeItem: (key: string) => local.delete(key),
    };
    Object.defineProperty(globalThis, "window", {
        configurable: true,
        value: { location: { search: "?projectId=B" }, sessionStorage: storage },
    });
    t.after(() => Reflect.deleteProperty(globalThis, "window"));
    identity.setTabActiveProjectId("A");
    let projects = ["A", "B", "C"];
    let serverSelection = "A";
    let lists = 0;
    t.mock.method(globalThis, "fetch", async (url: string) => {
        if (url.endsWith("/projects")) {
            lists++;
            return Response.json({ projects: projects.map(id => ({ id })), activeProjectId: serverSelection });
        }
        if (url.endsWith("/health")) return Response.json({ ok: true, activeProject: serverSelection });
        if (url.endsWith("/canvases")) return Response.json({ canvases: [] });
        return Response.json({});
    });
    const refresh = useStudioStore.getState().refresh;
    await refresh();
    assert.equal(useStudioStore.getState().activeProjectId, "B");
    assert.equal(identity.getTabActiveProjectId(), "B");
    serverSelection = "C";
    await refresh(false);
    assert.equal(lists, 1);
    await refresh();
    assert.equal(useStudioStore.getState().activeProjectId, "B");
    projects = ["A", "C"];
    await refresh();
    assert.equal(useStudioStore.getState().activeProjectId, "C");
});
