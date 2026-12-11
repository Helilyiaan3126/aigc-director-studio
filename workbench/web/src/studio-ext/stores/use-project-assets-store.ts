import { create } from "zustand";

import { studioApi } from "../api";
import type { AssetTreeNode, ProjectAsset } from "../types";

export type PendingCanvasAsset = {
    projectId: string;
    asset: ProjectAsset;
};

type ProjectAssetsStore = {
    projectId: string | null;
    loading: boolean;
    error: string | null;
    assets: ProjectAsset[];
    tree: AssetTreeNode[];
    revision: number;
    pendingCanvasAsset: PendingCanvasAsset | null;
    loadAssets: (projectId: string | null) => Promise<void>;
    uploadAsset: (projectId: string, dir: string, filename: string, file: File | Blob) => Promise<ProjectAsset>;
    replaceAsset: (projectId: string, relPath: string, file: File | Blob) => Promise<{ asset: ProjectAsset; affectedCardIds: string[] }>;
    deleteAsset: (projectId: string, relPath: string) => Promise<{ affectedCardIds: string[] }>;
    queueAssetForCanvas: (projectId: string, asset: ProjectAsset) => void;
    consumePendingCanvasAsset: () => PendingCanvasAsset | null;
};

export const useProjectAssetsStore = create<ProjectAssetsStore>((set, get) => ({
    projectId: null,
    loading: false,
    error: null,
    assets: [],
    tree: [],
    revision: 0,
    pendingCanvasAsset: null,

    loadAssets: async (projectId) => {
        if (!projectId) {
            set({ projectId: null, assets: [], tree: [], loading: false, error: null });
            return;
        }
        set({ loading: true, error: null, projectId });
        try {
            const data = await studioApi.listAssets(projectId);
            if (get().projectId !== projectId) return;
            // Legacy canvas pickers still use the numeric revision for replaced files.
            const previous = new Map(get().assets.map((asset) => [asset.relPath, asset]));
            const replaced = data.assets.some((asset) => {
                const old = previous.get(asset.relPath);
                return old && (old.updatedAt !== asset.updatedAt || old.sizeBytes !== asset.sizeBytes);
            });
            set({
                projectId,
                revision: get().revision + Number(replaced),
                assets: data.assets,
                tree: data.tree,
                loading: false,
                error: null,
            });
        } catch (err) {
            if (get().projectId !== projectId) return;
            set({
                loading: false,
                error: err instanceof Error ? err.message : "加载项目资产失败",
            });
        }
    },

    uploadAsset: async (projectId, dir, filename, file) => {
        const res = await studioApi.uploadAsset(projectId, dir, filename, file);
        await get().loadAssets(projectId);
        return res.asset;
    },

    replaceAsset: async (projectId, relPath, file) => {
        const res = await studioApi.replaceAsset(projectId, relPath, file);
        await get().loadAssets(projectId);
        return res;
    },

    deleteAsset: async (projectId, relPath) => {
        const res = await studioApi.deleteAsset(projectId, relPath);
        await get().loadAssets(projectId);
        return { affectedCardIds: res.affectedCardIds };
    },

    queueAssetForCanvas: (projectId, asset) => {
        set({ pendingCanvasAsset: { projectId, asset } });
    },

    consumePendingCanvasAsset: () => {
        const current = get().pendingCanvasAsset;
        if (current) set({ pendingCanvasAsset: null });
        return current;
    },
}));
