import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";

import { getTabActiveProjectId, setTabActiveProjectId } from "../collab-identity";
import { studioApi } from "../api";
import type { PresencePeer, StudioEdition, ComputeStatus, ComputeTargetInfo, ComputeTargetsResponse, BridgeHealth, CloudPowerStatus, StudioProjectSummary, SystemUpdateStatus } from "../types";
import { useEngineProfilesStore } from "./use-engine-profiles-store";

type StudioStore = ComputeStatus & {
    edition: StudioEdition;
    computeTargets: ComputeTargetInfo[];
    busyCloudSlots: Record<string, "waking" | "sleeping">;
    refreshTargets: (probe?: boolean) => Promise<void>;
    initialized: boolean;
    loading: boolean;
    bridgeOnline: boolean;
    engineHealthy: boolean;
    engineUrl: string;
    codexImageAvailable: boolean;
    remoteComfy: BridgeHealth["remoteComfy"] | null;
    probingRemote: boolean;
    cloudPower: CloudPowerStatus | null;
    wakingCloud: boolean;
    sleepingCloud: boolean;
    cloudActionError: string | null;
    clearCloudActionError: () => void;
    updateStatus: SystemUpdateStatus | null;
    checkingUpdate: boolean;
    updatingStudio: boolean;
    updateActionError: string | null;
    updateDismissedCommit: string | null;
    studioRoot: string;
    activeProjectId: string | null;
    projects: StudioProjectSummary[];
    error: string | null;
    init: () => Promise<void>;
    refresh: (includeProjects?: boolean) => Promise<void>;
    presencePeers: PresencePeer[];
    setPresencePeers: (peers: PresencePeer[]) => void;
    probeRemote: () => Promise<void>;
    wakeCloud: (slot?: string) => Promise<void>;
    sleepCloud: (slot?: string) => Promise<void>;
    checkUpdate: (force?: boolean) => Promise<void>;
    startUpdate: () => Promise<void>;
    dismissUpdateNotice: () => void;
    switchProject: (projectId: string) => Promise<void>;
    createProject: (input: { projectId: string; title: string; summary?: string; aspect?: string }) => Promise<StudioProjectSummary>;
};

const emptyCompute = { features: undefined, localHardware: undefined, localTela: undefined, computeTargets: [] };

function computeState(data: BridgeHealth | ComputeTargetsResponse, previous: StudioStore) {
    const targets = "targets" in data ? data.targets : data.computeTargets;
    if ("engineHealthy" in data && !data.engineHealthy) return emptyCompute;
    return {
        features: data.features ?? previous.features,
        localHardware: data.localHardware === undefined ? previous.localHardware : data.localHardware,
        localTela: data.localTela === undefined ? previous.localTela : data.localTela,
        computeTargets: targets ?? previous.computeTargets,
    };
}

type ComputeSnapshot = ComputeStatus & Pick<StudioStore, "computeTargets">;

function availabilityChanged(before: ComputeSnapshot, after: ComputeSnapshot) {
    const localOnline = (snapshot: ComputeSnapshot, id: string) =>
        snapshot.computeTargets.some(t => t.id === id && (t.reachable || t.online));
    return before.features?.localGpu !== after.features?.localGpu
        || before.features?.cloudConfigured !== after.features?.cloudConfigured
        || before.localHardware?.tier !== after.localHardware?.tier
        || before.localHardware?.localRunnable !== after.localHardware?.localRunnable
        || before.localHardware?.maxResolution !== after.localHardware?.maxResolution
        || before.localTela?.binaryReady !== after.localTela?.binaryReady
        || before.localTela?.modelsReady !== after.localTela?.modelsReady
        || ["local:video", "local:image"].some(id => localOnline(before, id) !== localOnline(after, id));
}

function cloudIsOnline(health: BridgeHealth) {
    const power = health.cloudPower;
    const poweredOn = (slot: CloudPowerStatus) => slot.phase === "ready" || slot.comfyReady || slot.instanceStatus === "running";
    return health.engineHealthy || health.remoteComfy?.primary?.reachable || health.remoteComfy?.backup?.reachable
        || (power && (poweredOn(power) || power.slots?.some(poweredOn)));
}

let pollingStarted = false;
let projectListRequest = 0;
let selectionInitialized = false;

function selectTabProject(projects: StudioProjectSummary[], current: string | null, fallback: string | null) {
    const params = typeof window !== "undefined" ? new URLSearchParams(window.location.search) : null;
    const fromUrl = !selectionInitialized && (params?.get("projectId") || params?.get("studioProjectId") || params?.get("project"));
    const preferred = [fromUrl, current, getTabActiveProjectId(), fallback];
    return preferred.find((id): id is string => typeof id === "string" && projects.some((p) => p.id === id)) ?? projects[0]?.id ?? null;
}
let initPromise: Promise<void> | null = null;
let initialUpdateChecked = false;

export const useStudioStore = create<StudioStore>((set, get) => ({
    edition: "friend",
    ...emptyCompute,
    busyCloudSlots: {},
    refreshTargets: async (probe) => {
        const data = await studioApi.getComputeTargets({ probe });
        const compute = computeState(data, get());
        const changed = availabilityChanged(get(), compute);
        set({ edition: data.edition, ...compute });
        if (changed || probe) void useEngineProfilesStore.getState().fetchProfiles(false);
    },
    initialized: false,
    loading: false,
    bridgeOnline: false,
    engineHealthy: false,
    engineUrl: "地址待获取",
    codexImageAvailable: false,
    remoteComfy: null,
    probingRemote: false,
    cloudPower: null,
    wakingCloud: false,
    sleepingCloud: false,
    cloudActionError: null,
    clearCloudActionError: () => set({ cloudActionError: null }),
    updateStatus: null,
    checkingUpdate: false,
    updatingStudio: false,
    updateActionError: null,
    updateDismissedCommit: null,
    studioRoot: "",
    activeProjectId: null,
    projects: [],
    presencePeers: [],
    setPresencePeers: (presencePeers) => set({ presencePeers }),
    error: null,

    init: async () => {
        if (initPromise) return initPromise;
        if (pollingStarted && get().initialized) return;
        initPromise = (async () => {
            await get().refresh();
            if (!pollingStarted && typeof document !== "undefined") {
                pollingStarted = true;
                let timer: ReturnType<typeof setInterval>;
                const start = () => {
                    let ticks = 0;
                    timer = setInterval(() => void get().refresh(++ticks % 3 === 0), 10_000);
                };
                document.addEventListener("visibilitychange", () => {
                    clearInterval(timer);
                    if (document.visibilityState !== "hidden") {
                        void get().refresh();
                        start();
                    }
                });
                if (document.visibilityState !== "hidden") start();
            }
        })();
        try {
            await initPromise;
        } finally {
            initPromise = null;
        }
    },

    refresh: async (includeProjects = true) => {
        const request = includeProjects ? ++projectListRequest : projectListRequest;
        const prevEngineHealthy = get().engineHealthy;
        set((s) => ({ loading: !s.initialized }));
        try {
            const [health, list] = await Promise.all([
                studioApi.getHealth(),
                includeProjects ? studioApi.listProjects() : null,
            ]);
            const listIsCurrent = list && request === projectListRequest;
            const activeProjectId = listIsCurrent
                ? selectTabProject(list.projects, get().activeProjectId, list.activeProjectId ?? health.activeProject)
                : get().activeProjectId;
            if (listIsCurrent) {
                selectionInitialized = true;
                setTabActiveProjectId(activeProjectId);
            }
            const compute = computeState(health, get());
            const changed = availabilityChanged(get(), compute);
            set({
                initialized: true,
                loading: false,
                edition: health.edition ?? "friend",
                ...compute,
                bridgeOnline: Boolean(health.ok),
                engineHealthy: Boolean(health.engineHealthy),
                engineUrl: health.engineUrl || "地址待获取",
                codexImageAvailable: Boolean(health.codexImageAvailable),
                remoteComfy: health.remoteComfy ?? null,
                cloudPower: health.cloudPower ?? null,
                ...(cloudIsOnline(health) ? { cloudActionError: null } : {}),
                studioRoot: list?.studioRoot || health.studioRoot,
                ...(listIsCurrent && { activeProjectId, projects: list.projects }),
                ...(activeProjectId !== get().activeProjectId && { presencePeers: [] }),
                error: null,
            });
            if (health.ok && !initialUpdateChecked) {
                initialUpdateChecked = true;
                void get().checkUpdate(false);
            }
            const profileState = useEngineProfilesStore.getState();
            const codexAvailable = Boolean(health.codexImageAvailable);
            if (health.ok && (health.engineHealthy || codexAvailable)) {
                if (
                    !profileState.loading &&
                    (
                        (health.engineHealthy && (changed || !prevEngineHealthy || !profileState.engineHealthy)) ||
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
                ...emptyCompute,
                engineHealthy: false,
                codexImageAvailable: false,
                remoteComfy: null,
                cloudPower: null,
                error: err instanceof Error ? err.message : "Studio Bridge 未连接",
            });
        }
    },

    probeRemote: async () => {
        if (get().probingRemote) return;
        set({ probingRemote: true });
        try {
            const health = await studioApi.getHealth({ probeRemote: true });
            const compute = computeState(health, get());
            const changed = availabilityChanged(get(), compute);
            set({
                edition: health.edition ?? "friend",
                ...compute,
                bridgeOnline: Boolean(health.ok),
                engineHealthy: Boolean(health.engineHealthy),
                engineUrl: health.engineUrl || get().engineUrl,
                codexImageAvailable: Boolean(health.codexImageAvailable),
                remoteComfy: health.remoteComfy ?? null,
                cloudPower: health.cloudPower ?? null,
                ...(cloudIsOnline(health) ? { cloudActionError: null } : {}),
            });
            if (changed && health.engineHealthy) void useEngineProfilesStore.getState().fetchProfiles(false);
        } catch {
            // Keep existing status if probe fails
        } finally {
            set({ probingRemote: false });
        }
    },

    wakeCloud: async (slot) => {
        if (slot) {
            if (get().busyCloudSlots[slot]) return;
            set(state => ({ busyCloudSlots: { ...state.busyCloudSlots, [slot]: "waking" }, cloudActionError: null }));
            try {
                await studioApi.wakeCloudGpu(slot);
                await get().refresh();
            } catch (error) {
                set({ cloudActionError: String(error) });
            } finally {
                set(state => {
                    const busyCloudSlots = { ...state.busyCloudSlots };
                    delete busyCloudSlots[slot];
                    return { busyCloudSlots };
                });
            }
            return;
        }
        if (get().wakingCloud || get().sleepingCloud) return;
        set({ wakingCloud: true, cloudActionError: null });
        try {
            const res = await studioApi.wakeCloudGpu();
            set({ cloudPower: res.cloud, wakingCloud: false });
            window.setTimeout(() => {
                void get().refresh();
            }, 2500);
        } catch (err) {
            set({
                wakingCloud: false,
                cloudActionError: err instanceof Error ? err.message : "云端显卡开机请求失败",
            });
        }
    },

    sleepCloud: async (slot) => {
        if (slot) {
            if (get().busyCloudSlots[slot]) return;
            set(state => ({ busyCloudSlots: { ...state.busyCloudSlots, [slot]: "sleeping" }, cloudActionError: null }));
            try {
                await studioApi.sleepCloudGpu(slot);
                await get().refresh();
            } catch (error) {
                set({ cloudActionError: String(error) });
            } finally {
                set(state => {
                    const busyCloudSlots = { ...state.busyCloudSlots };
                    delete busyCloudSlots[slot];
                    return { busyCloudSlots };
                });
            }
            return;
        }
        if (get().sleepingCloud || get().wakingCloud) return;
        set({ sleepingCloud: true, cloudActionError: null });
        try {
            const res = await studioApi.sleepCloudGpu();
            set({ cloudPower: res.cloud, sleepingCloud: false });
        } catch (err) {
            set({
                sleepingCloud: false,
                cloudActionError: err instanceof Error ? err.message : "云端显卡关机请求失败",
            });
        }
    },

    checkUpdate: async (force = false) => {
        if (get().checkingUpdate) return;
        set({ checkingUpdate: true, updateActionError: null });
        try {
            const status = await studioApi.getSystemUpdateStatus({ force });
            set({
                updateStatus: status,
                checkingUpdate: false,
                ...(force ? { updateDismissedCommit: null } : {}),
            });
        } catch (err) {
            set({
                checkingUpdate: false,
                ...(force
                    ? {
                          updateActionError:
                              err instanceof Error ? err.message : "检查更新失败",
                      }
                    : {}),
            });
        }
    },

    dismissUpdateNotice: () => {
        set((s) => ({
            updateActionError: null,
            updateDismissedCommit: s.updateStatus?.remoteCommit ?? s.updateDismissedCommit,
            updateStatus:
                s.updateStatus?.state === "failed"
                    ? { ...s.updateStatus, state: "idle", message: undefined }
                    : s.updateStatus,
        }));
    },

    startUpdate: async () => {
        if (get().updatingStudio) return;
        const beforeCommit = get().updateStatus?.currentCommit ?? null;
        set((s) => ({
            updatingStudio: true,
            updateActionError: null,
            updateStatus: s.updateStatus
                ? {
                      ...s.updateStatus,
                      state: "updating",
                      phase: "starting",
                      message: "正在检查任务并准备更新（界面与后台将一并升级，不删作品）...",
                  }
                : s.updateStatus,
        }));
        try {
            const res = await studioApi.triggerSystemUpdate();
            set({ updateStatus: res.status });
        } catch (err) {
            set({
                updatingStudio: false,
                updateActionError: err instanceof Error ? err.message : "启动更新失败",
            });
            return;
        }

        let sawOffline = false;
        for (let i = 0; i < 90; i += 1) {
            await new Promise((r) => setTimeout(r, 2000));
            try {
                const status = await studioApi.getSystemUpdateStatus({ force: false });
                set({ updateStatus: status });
                if (status.state === "failed") {
                    set({
                        updatingStudio: false,
                        updateActionError:
                            status.message || "更新失败，请查看 .studio-logs/update.log",
                    });
                    return;
                }
                if (
                    status.state === "succeeded" ||
                    (beforeCommit &&
                        status.currentCommit &&
                        status.currentCommit !== beforeCommit) ||
                    (sawOffline && status.state === "idle")
                ) {
                    set({
                        updateStatus: {
                            ...status,
                            state: "succeeded",
                            message: "工作台已更新到最新版本，正在自动刷新页面...",
                        },
                    });
                    await new Promise((r) => setTimeout(r, 400));
                    if (typeof window !== "undefined") {
                        window.location.reload();
                    }
                    return;
                }
            } catch {
                sawOffline = true;
                set((s) => ({
                    updateStatus: {
                        supported: true,
                        canAutoRestart: true,
                        ...(s.updateStatus || {}),
                        state: "updating",
                        phase: "restarting",
                        currentCommit: s.updateStatus?.currentCommit ?? beforeCommit,
                        remoteCommit: s.updateStatus?.remoteCommit ?? null,
                        hasUpdate: true,
                        message: "正在重启本地工作台（界面与后台将一并生效）...",
                    },
                }));
            }
        }

        set({
            updatingStudio: false,
            updateActionError:
                "更新重启等待超时，请手动刷新页面或查看 .studio-logs/update.log",
        });
    },

    switchProject: async (projectId: string) => {
        const res = await studioApi.setActiveProject(projectId);
        selectionInitialized = true;
        setTabActiveProjectId(res.activeProjectId);
        set({ activeProjectId: res.activeProjectId, presencePeers: [] });
        await get().refresh();
    },

    createProject: async (input) => {
        const res = await studioApi.createProject(input);
        await get().refresh();
        return res.project;
    },
}));

export function useComputeStatus() {
    return useStudioStore(useShallow(({ features, localHardware, localTela, computeTargets }) => ({
        features, localHardware, localTela, computeTargets,
    })));
}

export function selectActiveProject(state: Pick<StudioStore, "projects" | "activeProjectId">): StudioProjectSummary | null {
    if (!state.activeProjectId) return null;
    return state.projects.find((p) => p.id === state.activeProjectId) || null;
}
