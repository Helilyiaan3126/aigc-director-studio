import { create } from "zustand";

import { studioApi } from "../api";
import type { ProfileSchema } from "../types";

type EngineProfilesStore = {
    loading: boolean;
    engineHealthy: boolean;
    error: string | null;
    profiles: ProfileSchema[];
    fetchProfiles: (refresh?: boolean) => Promise<EngineProfilesResult>;
    setEngineHealthy: (engineHealthy: boolean) => void;
    getProfile: (profileId?: string | null) => ProfileSchema | undefined;
};

type EngineProfilesResult = Pick<EngineProfilesStore, "engineHealthy" | "profiles" | "error">;

export const useEngineProfilesStore = create<EngineProfilesStore>((set, get) => ({
    loading: false,
    engineHealthy: false,
    error: null,
    profiles: [],

    fetchProfiles: async (refresh = false) => {
        set({ loading: true });
        try {
            const data = await studioApi.listEngineProfiles(refresh);
            set({
                loading: false,
                engineHealthy: Boolean(data.engineHealthy),
                error: data.error || null,
                profiles: data.engineHealthy ? data.profiles || [] : get().profiles,
            });
        } catch (err) {
            set({
                loading: false,
                engineHealthy: false,
                error: err instanceof Error ? err.message : "无法读取引擎工作流",
            });
        }
        const { engineHealthy, profiles, error } = get();
        return { engineHealthy, profiles, error };
    },

    setEngineHealthy: (engineHealthy) => set({ engineHealthy }),

    getProfile: (profileId) => {
        if (!profileId) return undefined;
        return get().profiles.find((p) => p.id === profileId);
    },
}));
