import assert from "node:assert/strict";
import { after, before, it } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import type { VideoCardDraftSession } from "../../src/studio-ext/components/video-card/video-card-workbench-panel.tsx";
import type { VideoCard } from "../../src/studio-ext/types.ts";

let vite: ViteDevServer;
let Session: typeof VideoCardDraftSession;

before(async () => {
    vite = await createServer({
        configFile: false,
        resolve: { alias: { "@": fileURLToPath(new URL("../../src", import.meta.url)) } },
        server: { middlewareMode: true, ws: false, hmr: false, watch: null },
        optimizeDeps: { noDiscovery: true },
    });
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => null } });
    ({ VideoCardDraftSession: Session } = await vite.ssrLoadModule("/src/studio-ext/components/video-card/video-card-workbench-panel.tsx"));
});

after(async () => {
    await vite?.close();
    Reflect.deleteProperty(globalThis, "localStorage");
});

function card(id: string, revision: number): VideoCard {
    return {
        id, projectId: "studio", revision, title: "镜头", promptPrimary: "原稿", promptZhNote: "",
        profileId: "video", slots: {}, params: {}, candidates: [], createdAt: "", updatedAt: "",
    };
}

for (const resolution of ["reload", "overwrite"] as const) {
    it(`retains a dirty draft through a remote revision and 409 until explicit ${resolution}`, async t => {
        const initial = card(resolution, 2);
        const remote = { ...initial, revision: 3, title: "队友改名" };
        const session = new Session(initial.projectId, initial.id);
        const patches: Record<string, unknown>[] = [];
        t.mock.method(globalThis, "fetch", async (_url: string, options: RequestInit) => {
            if (options.method !== "PUT") return Response.json({ card: remote });
            const patch = JSON.parse(String(options.body));
            patches.push(patch);
            return patch.expectedRevision !== remote.revision
                ? Response.json({ error: "版本冲突" }, { status: 409 })
                : Response.json({ card: { ...remote, promptPrimary: patch.promptPrimary, revision: 4 } });
        });
        session.edit(initial, { promptPrimary: "本地修改" });
        session.edit(remote, { promptPrimary: "本地终稿" });
        await assert.rejects(session.flush(), /版本冲突/);
        assert.equal(session.view.getState().conflict, true);
        assert.equal(session.view.getState().draft?.promptPrimary, "本地终稿");
        session.edit(remote, { promptPrimary: "冲突后续写" }, true);
        await assert.rejects(session.flush());
        assert.deepEqual(patches, [{ promptPrimary: "本地终稿", expectedRevision: 2 }]);

        const saved = await session.flush(resolution);
        assert.equal(saved?.title, remote.title);
        assert.equal(saved?.promptPrimary, resolution === "reload" ? "原稿" : "冲突后续写");
        assert.deepEqual(patches.slice(1), resolution === "reload" ? [] : [{ promptPrimary: "冲突后续写", expectedRevision: 3 }]);
        assert.equal(session.view.getState().draft, null);
        assert.equal(session.view.getState().conflict, false);
        assert.equal(session.view.getState().status.dirty, false);
    });
}

it("uses the acknowledged revision for edits queued during a save", async t => {
    const initial = card("queued", 6);
    const session = new Session(initial.projectId, initial.id);
    const first = Promise.withResolvers<Response>();
    const revisions: number[] = [];
    t.mock.method(globalThis, "fetch", async (_url: string, options: RequestInit) => {
        const patch = JSON.parse(String(options.body));
        revisions.push(patch.expectedRevision);
        if (revisions.length === 1) return first.promise;
        assert.equal(patch.promptPrimary, "续写");
        return Response.json({ card: { ...initial, revision: 8 } });
    });
    session.edit(initial, { promptPrimary: "正文" });
    const done = session.flush();
    session.edit(initial, { promptPrimary: "续写" });
    first.resolve(Response.json({ card: { ...initial, revision: 7 } }));
    await done;
    assert.deepEqual(revisions, [6, 7]);
    assert.equal(session.view.getState().status.dirty, false);
});
