import assert from "node:assert/strict";
import { after, before, it } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { createServer, type ViteDevServer } from "vite";
import type { ProfileSchema, VideoCard } from "../../src/studio-ext/types.ts";

let vite: ViteDevServer;
let studio: typeof import("../../src/studio-ext/stores/use-studio-store.ts").useStudioStore;
const i18n = createInstance();

before(async () => {
    await i18n.init({ lng: "zh-CN", resources: { "zh-CN": { translation: {} } } });
    vite = await createServer({
        configFile: false,
        resolve: { alias: { "@": fileURLToPath(new URL("../../src", import.meta.url)) } },
        server: { middlewareMode: true, ws: false, hmr: false, watch: null },
        optimizeDeps: { noDiscovery: true },
    });
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => null } });
    ({ useStudioStore: studio } = await vite.ssrLoadModule("/src/studio-ext/stores/use-studio-store.ts"));
});

after(async () => {
    await vite?.close();
    Reflect.deleteProperty(globalThis, "localStorage");
});

it("hydrates the friend overview from health, target refresh and remote probe without exposing unconfigured cloud controls", async t => {
    const { default: Home } = await vite.ssrLoadModule("/src/pages/home/index.tsx");
    const initial = studio.getInitialState();
    const defaults = { ...initial };
    t.after(() => {
        Object.assign(initial, defaults);
        studio.setState(defaults, true);
    });
    const render = () => {
        // Zustand reads the initial snapshot when React renders on the server.
        Object.assign(initial, studio.getState());
        return renderToStaticMarkup(createElement(I18nextProvider, { i18n },
            createElement(MemoryRouter, null, createElement(Home))));
    };
    const local = {
        edition: "friend", features: { localGpu: true, cloudConfigured: false },
        localHardware: { localRunnable: false, summary: "4 GB", reason: "显存不足" },
        localTela: { binaryReady: false, modelsReady: false },
    };
    const ready = {
        ...local,
        localHardware: { localRunnable: true, summary: "8 GB · 480p" },
        localTela: { binaryReady: true, modelsReady: true },
    };
    t.mock.method(globalThis, "fetch", async (url: string) => {
        if (url.endsWith("/health")) return Response.json({ ...local, ok: true, engineHealthy: true });
        if (url.endsWith("/engine/targets?probe=1")) return Response.json({
            ...ready, targets: [{ id: "local:video", configured: true, reachable: true }],
        });
        if (url.endsWith("/health?probeRemote=1")) return Response.json({
            ...ready, ok: true, engineHealthy: true, features: { localGpu: true, cloudConfigured: true },
            cloudPower: { configured: true, phase: "idle" },
        });
        return Response.json({ profiles: [], engineHealthy: true });
    });
    await studio.getState().refresh(false);
    const weak = render();
    assert.match(weak, /本机显卡（Tela \/ 本地算力）/);
    assert.match(weak, /配置不足（已灰置）/);
    assert.match(weak, /显存不足/);
    assert.match(weak, /未配置（无 Token 不扣费）/);
    assert.doesNotMatch(weak, /刷新云端状态|测连通|工作流管理/);

    await studio.getState().refreshTargets(true);
    const readyHtml = render();
    assert.match(readyHtml, /本机可跑 · Tela W4A8/);
    assert.match(readyHtml, /8 GB · 480p/);
    assert.match(readyHtml, /本机 8188/);
    assert.doesNotMatch(readyHtml, /本机 8189/);

    await studio.getState().probeRemote();
    const dual = render();
    assert.match(dual, /本机可跑 · Tela W4A8/);
    assert.match(dual, /刷新云端状态/);
    assert.match(dual, /待机省钱中/);
    assert.doesNotMatch(dual, /无 Token 不扣费/);
});

it("keeps saved cloud targets and frozen rerolls from submitting without a token, and routes auto to local Tela", async t => {
    const { useVideoCardsStore } = await vite.ssrLoadModule("/src/studio-ext/stores/use-video-cards-store.ts");
    const { useEngineProfilesStore } = await vite.ssrLoadModule("/src/studio-ext/stores/use-engine-profiles-store.ts");
    const profile: ProfileSchema = {
        id: "tela_w4a8_pika_480p", backend: "tela", kind: "video", mode: "ref2va", label: "Tela",
        localReady: true, cloudReady: false, runnable: true, default_target: "cloud:auto",
        steps: 4, sampler: "pika", fps: 24, uses_speed_slider: false, presets: {}, summary: "", slots: [], params: [],
        hints: { forbiddenPhrases: [], frameGrid: null, fps: 24 },
    };
    const card: VideoCard = {
        id: "c", projectId: "p", profileId: profile.id, revision: 1, title: "", slots: {}, params: {},
        promptPrimary: "正文", promptZhNote: "", createdAt: "", updatedAt: "",
        candidates: [{
            id: "old", cardId: "c", status: "completed", rejected: false, createdAt: "", dispatchMode: "local",
            frozenRun: {
                profileId: profile.id, promptPrimary: "正文", promptZhNote: "", seed: 1,
                params: { compute_target: "cloud:backup" }, references: [],
            },
        }],
    };
    studio.setState({ ...studio.getInitialState(), features: { localGpu: true, cloudConfigured: false } });
    useEngineProfilesStore.setState({ profiles: [profile] });
    useVideoCardsStore.setState({ cards: [card] });
    const requests: unknown[] = [];
    t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
        requests.push(JSON.parse(String(init.body)));
        return Response.json({ card, candidate: card.candidates[0] });
    });
    const dispatch = useVideoCardsStore.getState().dispatchCard;
    await assert.rejects(dispatch("p", "c", { rerollFromCandidateId: "old" }), /未配置 Token/);
    await assert.rejects(dispatch("p", "c", { paramOverrides: { compute_target: "cloud:auto" } }), /未配置 Token/);
    assert.equal(requests.length, 0);
    await dispatch("p", "c", { paramOverrides: { seed: 7 } });
    assert.deepEqual(requests, [{ paramOverrides: { seed: 7, compute_target: "local:tela" } }]);
});
