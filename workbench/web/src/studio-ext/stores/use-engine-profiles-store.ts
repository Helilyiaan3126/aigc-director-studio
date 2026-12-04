import { create } from "zustand";

import { useConfigStore } from "@/stores/use-config-store";
import { studioApi } from "../api";
import {
    resolveDefaultImageModel,
    WORKBENCH_IMAGE_DEFAULT_PRESET_KEY,
} from "../schema-helpers";
import type { ProfileSchema } from "../types";

type EngineProfilesStore = {
    loading: boolean;
    engineHealthy: boolean;
    codexImageAvailable: boolean;
    error: string | null;
    profiles: ProfileSchema[];
    fetchProfiles: (refresh?: boolean) => Promise<EngineProfilesResult>;
    setEngineHealthy: (engineHealthy: boolean) => void;
    getProfile: (profileId?: string | null) => ProfileSchema | undefined;
};

type EngineProfilesResult = Pick<EngineProfilesStore, "engineHealthy" | "codexImageAvailable" | "profiles" | "error">;

export const useEngineProfilesStore = create<EngineProfilesStore>((set, get) => ({
    loading: false,
    engineHealthy: false,
    codexImageAvailable: false,
    error: null,
    profiles: [],

    fetchProfiles: async (refresh = false) => {
        set({ loading: true });
        try {
            const data = await studioApi.listEngineProfiles(refresh);
            const nextProfiles =
                data.engineHealthy || (Array.isArray(data.profiles) && data.profiles.length > 0)
                    ? data.profiles || []
                    : get().profiles;
            set({
                loading: false,
                engineHealthy: Boolean(data.engineHealthy),
                codexImageAvailable: Boolean(data.codexImageAvailable),
                error: data.error || null,
                profiles: nextProfiles,
            });

            const configState = useConfigStore.getState();
            const currentModel = configState.config.imageModel || configState.config.model;
            const appliedPreset =
                typeof window !== "undefined" ? localStorage.getItem(WORKBENCH_IMAGE_DEFAULT_PRESET_KEY) : null;
            const resolved = resolveDefaultImageModel({
                currentModel,
                hasConfiguredChannel: configState.isAiConfigReady(configState.config, currentModel),
                profiles: nextProfiles,
                appliedPreset,
            });
            if (resolved) {
                configState.updateConfig("imageModel", resolved.model);
                if (typeof window !== "undefined") {
                    localStorage.setItem(WORKBENCH_IMAGE_DEFAULT_PRESET_KEY, resolved.presetVersion);
                }
            }
        } catch (err) {
            set({
                loading: false,
                engineHealthy: false,
                codexImageAvailable: false,
                error: err instanceof Error ? err.message : "无法读取引擎工作流",
            });
        }
        const { engineHealthy, codexImageAvailable, profiles, error } = get();
        return { engineHealthy, codexImageAvailable, profiles, error };
    },

    setEngineHealthy: (engineHealthy) => set({ engineHealthy }),

    getProfile: (profileId) => {
        if (!profileId) return undefined;
        return get().profiles.find((p) => p.id === profileId);
    },
}));
