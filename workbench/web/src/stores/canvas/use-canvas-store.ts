import { create } from "zustand";
import { persist, type PersistStorage, type StorageValue } from "zustand/middleware";

import { nanoid } from "nanoid";
import i18n from "@/i18n";
import { localForageStorage } from "@/lib/localforage-storage";
import type { CanvasBackgroundMode } from "@/lib/canvas-theme";
import { studioApi } from "@/studio-ext/api";
import {
    cancelCanvasSave,
    debouncedSaveCanvasToBridge,
    debouncedSaveViewportToBridge,
    flushCanvasSave,
    flushPendingCanvasSaves,
    loadCanvasesFromBridge,
    normalizeBridgeCanvas,
    recordCanvasRevision,
    sanitizeCanvasForBridge,
} from "@/studio-ext/canvas-persistence";
import { useAnnotationsStore } from "@/studio-ext/stores/use-annotations-store";
import { useStudioStore } from "@/studio-ext/stores/use-studio-store";
import type { CanvasAssistantSession, CanvasConnection, CanvasNodeData, ViewportTransform } from "@/types/canvas";

export type CanvasProject = {
    id: string;
    title: string;
    revision?: number;
    createdAt: string;
    updatedAt: string;
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    chatSessions: CanvasAssistantSession[];
    activeChatId: string | null;
    backgroundMode: CanvasBackgroundMode;
    showImageInfo: boolean;
    viewport: ViewportTransform;
};

export type CanvasDeletedProject = {
    id: string;
    deletedAt: string;
};

export type DeleteCanvasProjectsResult = {
    ok: boolean;
    deletedIds: string[];
    failedIds: string[];
    error?: string;
};

type CanvasStore = {
    hydrated: boolean;
    studioProjectId: string | null;
    projects: CanvasProject[];
    deletedProjects: CanvasDeletedProject[];
    loadForStudioProject: (projectId: string | null) => Promise<void>;
    createProject: (title?: string) => string;
    duplicateProject: (id: string, title?: string) => Promise<CanvasProject | null>;
    importProject: (project: Partial<CanvasProject>) => string;
    openProject: (id: string) => CanvasProject | null;
    renameProject: (id: string, title: string) => void;
    deleteProjects: (ids: string[]) => Promise<DeleteCanvasProjectsResult>;
    replaceProjects: (projects: CanvasProject[], deletedProjects?: CanvasDeletedProject[]) => void;
    applyRemoteCanvas: (canvas: CanvasProject) => void;
    updateCanvasRevision: (id: string, revision: number) => void;
    updateProject: (id: string, patch: Partial<Pick<CanvasProject, "nodes" | "connections" | "chatSessions" | "activeChatId" | "backgroundMode" | "showImageInfo" | "viewport">>) => void;
};

const initialViewport: ViewportTransform = { x: 0, y: 0, k: 1 };
const CANVAS_STORE_KEY = "infinite-canvas:canvas_store";
type PersistedCanvasState = Pick<CanvasStore, "projects" | "deletedProjects">;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let queuedPersistState: PersistedCanvasState | null = null;
let studioLoadSeq = 0;

function makeCanvasId(): string {
    return `canvas_${Date.now()}_${nanoid(6)}`;
}

async function readStandalonePersistedState(): Promise<PersistedCanvasState> {
    try {
        const raw = await localForageStorage.getItem(CANVAS_STORE_KEY);
        if (!raw) return { projects: [], deletedProjects: [] };
        const parsed = JSON.parse(raw) as StorageValue<CanvasStore>;
        return {
            projects: Array.isArray(parsed?.state?.projects) ? parsed.state.projects : [],
            deletedProjects: Array.isArray(parsed?.state?.deletedProjects) ? parsed.state.deletedProjects : [],
        };
    } catch {
        return { projects: [], deletedProjects: [] };
    }
}

const canvasStorage: PersistStorage<CanvasStore> = {
    getItem: async (name) => {
        const value = await localForageStorage.getItem(name);
        if (useCanvasStore?.getState?.()?.studioProjectId) return null;
        if (!value) return null;
        const parsed = JSON.parse(value) as StorageValue<CanvasStore>;
        queuedPersistState = parsed.state as PersistedCanvasState;
        return parsed;
    },
    setItem: (name, value) => {
        if (useCanvasStore?.getState?.()?.studioProjectId) return;
        const nextState = value.state as PersistedCanvasState;
        if (queuedPersistState && queuedPersistState.projects === nextState.projects && queuedPersistState.deletedProjects === nextState.deletedProjects) return;
        queuedPersistState = nextState;
        if (saveTimer) clearTimeout(saveTimer);
        saveTimer = setTimeout(() => {
            saveTimer = null;
            void localForageStorage.setItem(name, JSON.stringify(value));
        }, 400);
    },
    removeItem: (name) => localForageStorage.removeItem(name),
};

export const useCanvasStore = create<CanvasStore>()(
    persist(
        (set, get) => ({
            hydrated: false,
            studioProjectId: null,
            projects: [],
            deletedProjects: [],
            loadForStudioProject: async (projectId) => {
                const seq = ++studioLoadSeq;
                await flushPendingCanvasSaves();
                if (seq !== studioLoadSeq) return;

                if (!projectId) {
                    if (get().studioProjectId === null && get().hydrated) return;
                    const standalone = await readStandalonePersistedState();
                    if (seq !== studioLoadSeq) return;
                    queuedPersistState = standalone;
                    set({
                        studioProjectId: null,
                        projects: standalone.projects,
                        deletedProjects: standalone.deletedProjects,
                        hydrated: true,
                    });
                    return;
                }

                if (get().studioProjectId !== projectId) {
                    set({ studioProjectId: projectId, projects: [], deletedProjects: [], hydrated: false });
                }

                try {
                    const canvases = await loadCanvasesFromBridge(projectId);
                    if (seq !== studioLoadSeq) return;
                    set({
                        studioProjectId: projectId,
                        projects: canvases,
                        deletedProjects: [],
                        hydrated: true,
                    });
                } catch (err) {
                    console.warn("[studio-ext] Failed to load canvases from Bridge, falling back to localforage:", err);
                    if (seq !== studioLoadSeq) return;
                    const standalone = await readStandalonePersistedState();
                    if (seq !== studioLoadSeq) return;
                    queuedPersistState = standalone;
                    set({
                        studioProjectId: null,
                        projects: standalone.projects,
                        deletedProjects: standalone.deletedProjects,
                        hydrated: true,
                    });
                }
            },
            createProject: (title = i18n.t("canvas.project.untitled")) => {
                const now = new Date().toISOString();
                const id = makeCanvasId();
                const project: CanvasProject = {
                    id,
                    title,
                    revision: 1,
                    createdAt: now,
                    updatedAt: now,
                    nodes: [],
                    connections: [],
                    chatSessions: [],
                    activeChatId: null,
                    backgroundMode: "lines",
                    showImageInfo: false,
                    viewport: initialViewport,
                };
                set((state) => ({ projects: [project, ...state.projects] }));
                const studioProjectId = get().studioProjectId;
                if (studioProjectId) {
                    recordCanvasRevision(studioProjectId, project.id, 1);
                    void studioApi
                        .createCanvas<Partial<CanvasProject>>(studioProjectId, {
                            title: project.title,
                            canvas: sanitizeCanvasForBridge(project),
                        })
                        .then((res) => {
                            const created = normalizeBridgeCanvas(res.canvas);
                            recordCanvasRevision(studioProjectId, created.id, created.revision);
                        })
                        .catch((err) => {
                            console.warn("[studio-ext] Failed to create canvas on Bridge:", err);
                        });
                }
                return id;
            },
            duplicateProject: async (id, title) => {
                const studioProjectId = get().studioProjectId;
                if (studioProjectId) {
                    await flushCanvasSave(studioProjectId, id).catch(() => undefined);
                    const res = await studioApi.createCanvas<Partial<CanvasProject>>(studioProjectId, {
                        duplicateFromCanvasId: id,
                        ...(title ? { title } : {}),
                    });
                    const duplicated = normalizeBridgeCanvas(res.canvas);
                    if (get().studioProjectId === studioProjectId) {
                        set((state) => ({
                            projects: [duplicated, ...state.projects.filter((item) => item.id !== duplicated.id)],
                        }));
                    }
                    return duplicated;
                }

                const source = get().projects.find((item) => item.id === id);
                if (!source) return null;
                const now = new Date().toISOString();
                const copy = structuredClone(source);
                const duplicated: CanvasProject = {
                    ...copy,
                    id: makeCanvasId(),
                    title: title?.trim() || `${source.title} (副本)`,
                    createdAt: now,
                    updatedAt: now,
                };
                set((state) => ({ projects: [duplicated, ...state.projects] }));
                return duplicated;
            },
            importProject: (source) => {
                const now = new Date().toISOString();
                const project: CanvasProject = {
                    id: makeCanvasId(),
                    title: source.title || i18n.t("canvas.project.imported"),
                    createdAt: source.createdAt || now,
                    updatedAt: now,
                    nodes: source.nodes || [],
                    connections: source.connections || [],
                    chatSessions: source.chatSessions || [],
                    activeChatId: source.activeChatId || null,
                    backgroundMode: source.backgroundMode || "lines",
                    showImageInfo: source.showImageInfo || false,
                    viewport: source.viewport || initialViewport,
                };
                set((state) => ({ projects: [project, ...state.projects] }));
                const studioProjectId = get().studioProjectId;
                if (studioProjectId) {
                    void studioApi
                        .createCanvas<CanvasProject>(studioProjectId, {
                            title: project.title,
                            canvas: sanitizeCanvasForBridge(project),
                        })
                        .catch((err) => {
                            console.warn("[studio-ext] Failed to import canvas to Bridge:", err);
                        });
                }
                return project.id;
            },
            openProject: (id) => {
                return get().projects.find((item) => item.id === id) || null;
            },
            renameProject: (id, title) => {
                const now = new Date().toISOString();
                let updated: CanvasProject | undefined;
                set((state) => ({
                    projects: state.projects.map((project) => {
                        if (project.id !== id) return project;
                        updated = { ...project, title: title.trim() || project.title, updatedAt: now };
                        return updated;
                    }),
                }));
                const studioProjectId = get().studioProjectId;
                if (studioProjectId && updated) {
                    debouncedSaveCanvasToBridge(studioProjectId, updated);
                }
            },
            deleteProjects: async (ids) => {
                const uniqueIds = Array.from(new Set(ids.filter(Boolean)));
                if (uniqueIds.length === 0) {
                    return { ok: true, deletedIds: [], failedIds: [] };
                }
                const studioProjectId = get().studioProjectId;
                const deletedIds: string[] = [];
                const failedIds: string[] = [];
                let firstError: string | undefined;

                if (studioProjectId) {
                    uniqueIds.forEach((id) => cancelCanvasSave(studioProjectId, id));
                    const settled = await Promise.allSettled(
                        uniqueIds.map(async (id) => {
                            await studioApi.deleteCanvas(studioProjectId, id);
                            return id;
                        }),
                    );
                    settled.forEach((outcome, index) => {
                        const id = uniqueIds[index];
                        if (outcome.status === "fulfilled") {
                            deletedIds.push(id);
                        } else {
                            failedIds.push(id);
                            if (!firstError) {
                                firstError = outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason || "删除画布失败");
                            }
                        }
                    });
                } else {
                    deletedIds.push(...uniqueIds);
                }

                if (deletedIds.length > 0) {
                    set((state) => {
                        const now = new Date().toISOString();
                        const removing = new Set(deletedIds);
                        const projects = state.projects.filter((project) => !removing.has(project.id));
                        const deletedProjects = [
                            ...state.deletedProjects.filter((item) => !removing.has(item.id)),
                            ...deletedIds.map((id) => ({ id, deletedAt: now })),
                        ];
                        return { projects, deletedProjects };
                    });
                }

                return {
                    ok: failedIds.length === 0,
                    deletedIds,
                    failedIds,
                    ...(firstError ? { error: firstError } : {}),
                };
            },
            replaceProjects: (projects, deletedProjects = []) => set({ projects, deletedProjects }),
            applyRemoteCanvas: (canvas) => {
                const studioProjectId = get().studioProjectId;
                if (studioProjectId && canvas.revision) {
                    recordCanvasRevision(studioProjectId, canvas.id, canvas.revision);
                }
                set((state) => {
                    const exists = state.projects.some((item) => item.id === canvas.id);
                    const projects = exists
                        ? state.projects.map((item) => (item.id === canvas.id ? canvas : item))
                        : [canvas, ...state.projects];
                    return { projects };
                });
            },
            updateCanvasRevision: (id, revision) => {
                const studioProjectId = get().studioProjectId;
                if (studioProjectId) {
                    recordCanvasRevision(studioProjectId, id, revision);
                }
                set((state) => ({
                    projects: state.projects.map((project) => (project.id === id ? { ...project, revision } : project)),
                }));
            },
            updateProject: (id, patch) => {
                const patchKeys = Object.keys(patch);
                const isViewportOnly = patchKeys.length === 1 && patchKeys[0] === "viewport";
                const now = new Date().toISOString();
                let updated: CanvasProject | undefined;
                set((state) => ({
                    projects: state.projects.map((project) => {
                        if (project.id !== id) return project;
                        updated = { ...project, ...patch, ...(isViewportOnly ? {} : { updatedAt: now }) };
                        return updated;
                    }),
                }));
                const studioProjectId = get().studioProjectId;
                if (studioProjectId && updated) {
                    if (isViewportOnly && updated.viewport) {
                        debouncedSaveViewportToBridge(studioProjectId, updated.id, updated.viewport);
                        return;
                    }
                    debouncedSaveCanvasToBridge(studioProjectId, updated, undefined, {
                        onSaved: (saved) => {
                            if (saved.revision) {
                                get().updateCanvasRevision(saved.id, saved.revision);
                            }
                        },
                        onConflict: (serverCanvas) => {
                            cancelCanvasSave(studioProjectId, serverCanvas.id);
                            get().applyRemoteCanvas(serverCanvas);
                            if (serverCanvas.revision) {
                                useAnnotationsStore.getState().notifyRemoteCanvas(serverCanvas.id, serverCanvas.revision);
                            }
                        },
                    });
                }
            },
        }),
        {
            name: CANVAS_STORE_KEY,
            storage: canvasStorage,
            partialize: (state) =>
                ({
                    projects: state.projects,
                    deletedProjects: state.deletedProjects,
                }) as StorageValue<CanvasStore>["state"],
            onRehydrateStorage: () => () => {
                if (!useCanvasStore.getState().studioProjectId) {
                    useCanvasStore.setState({ hydrated: true });
                }
            },
        },
    ),
);

useStudioStore.subscribe((state, prevState) => {
    if (!state.initialized) return;
    const nextProjectId = state.bridgeOnline ? state.activeProjectId : null;
    const prevProjectId = prevState.initialized && prevState.bridgeOnline ? prevState.activeProjectId : null;
    if (!prevState.initialized || nextProjectId !== prevProjectId) {
        if (useCanvasStore.getState().studioProjectId !== nextProjectId) {
            void useCanvasStore.getState().loadForStudioProject(nextProjectId);
        }
    }
});
