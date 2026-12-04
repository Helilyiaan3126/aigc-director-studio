import { create } from "zustand";

import { studioApi } from "../api";
import type { BridgeHealth, StudioProjectSummary } from "../types";
import { useEngineProfilesStore } from "./use-engine-profiles-store";

type StudioStore = {
    initialized: boolean;
    loading: boolean;
    bridgeOnline: boolean;
    engineHealthy: boolean;
    engineUrl: string;
    codexImageAvailable: boolean;
    remoteComfy: BridgeHealth["remoteComfy"] | null;
    probingRemote: boolean;
    studioRoot: string;
    activeProjectId: string | null;
    projects: StudioProjectSummary[];
    error: string | null;
    init: () => Promise<void>;
    refresh: () => Promise<void>;
    probeRemote: () => Promise<void>;
    switchProject: (projectId: string) => Promise<void>;
    createProject: (input: { projectId: string; title: string; summary?: string; aspect?: string }) => Promise<StudioProjectSummary>;
};

let pollTimer: number | null = null;
let initPromise: Promise<void> | null = null;

export const useStudioStore = create<StudioStore>((set, get) => ({
    initialized: false,
    loading: false,
    bridgeOnline: false,
    engineHealthy: false,
    engineUrl: "地址待获取",
    codexImageAvailable: false,
    remoteComfy: null,
    probingRemote: false,
    studioRoot: "",
    activeProjectId: null,
    projects: [],
    error: null,

    init: async () => {
        if (initPromise) return initPromise;
        initPromise = (async () => {
            await get().refresh();
            if (!pollTimer && typeof window !== "undefined") {
                pollTimer = window.setInterval(() => {
                    void get().refresh();
                }, 5000);
            }
        })();
        try {
            await initPromise;
        } finally {
            initPromise = null;
        }
    },

    refresh: async () => {
        const prevEngineHealthy = get().engineHealthy;
        set((s) => ({ loading: !s.initialized }));
        try {
            const [health, list] = await Promise.all([
                studioApi.getHealth(),
                studioApi.listProjects(),
            ]);
            set({
                initialized: true,
                loading: false,
                bridgeOnline: Boolean(health.ok),
                engineHealthy: Boolean(health.engineHealthy),
                engineUrl: health.engineUrl || "地址待获取",
                codexImageAvailable: Boolean(health.codexImageAvailable),
                remoteComfy: health.remoteComfy ?? null,
                studioRoot: list.studioRoot || health.studioRoot,
                activeProjectId: list.activeProjectId ?? health.activeProject ?? null,
                projects: list.projects,
                error: null,
            });
            const profileState = useEngineProfilesStore.getState();
            const codexAvailable = Boolean(health.codexImageAvailable);
            if (health.ok && (health.engineHealthy || codexAvailable)) {
                if (
                    !profileState.loading &&
                    (
                        (health.engineHealthy && (!prevEngineHealthy || !profileState.engineHealthy)) ||
                        codexAvailable !== profileState.codexImageAvailable ||
                        profileState.profiles.length === 0
                    )
                ) {
                    void profileState.fetchProfiles(false);
                }
            } else if (!health.engineHealthy) {
                profileState.setEngineHealthy(false);
            }
        } catch (err) {
            useEngineProfilesStore.getState().setEngineHealthy(false);
            set({
                initialized: true,
                loading: false,
                bridgeOnline: false,
                engineHealthy: false,
                codexImageAvailable: false,
                remoteComfy: null,
                error: err instanceof Error ? err.message : "Studio Bridge 未连接",
            });
        }
    },

    probeRemote: async () => {
        if (get().probingRemote) return;
        set({ probingRemote: true });
        try {
            const health = await studioApi.getHealth({ probeRemote: true });
            set({
                bridgeOnline: Boolean(health.ok),
                engineHealthy: Boolean(health.engineHealthy),
                engineUrl: health.engineUrl || get().engineUrl,
                codexImageAvailable: Boolean(health.codexImageAvailable),
                remoteComfy: health.remoteComfy ?? null,
            });
        } catch {
            // Keep existing status if probe fails
        } finally {
            set({ probingRemote: false });
        }
    },

    switchProject: async (projectId: string) => {
        const res = await studioApi.setActiveProject(projectId);
        set({ activeProjectId: res.activeProjectId });
        await get().refresh();
    },

    createProject: async (input) => {
        const res = await studioApi.createProject(input);
        await get().refresh();
        return res.project;
    },
}));

export function selectActiveProject(state: Pick<StudioStore, "projects" | "activeProjectId">): StudioProjectSummary | null {
    if (!state.activeProjectId) return null;
    return state.projects.find((p) => p.id === state.activeProjectId) || null;
}
