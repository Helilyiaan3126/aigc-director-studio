import { nanoid } from "nanoid";
import { readFileAsDataUrl } from "@/lib/image-utils";
import { requestEdit, requestGeneration } from "@/services/api/image";
import { imageToDataUrl } from "@/services/image-storage";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import type { AiConfig } from "@/stores/use-config-store";
import type { ReferenceImage } from "@/types/image";
import { dispatchEngineImage, getEngineImageJob, studioBridgeUrl, type EngineImageDispatch } from "./api";
import { defaultParamsForSchema, extractEngineProfileId, getEngineImageJobTerminalError, isEngineImageModel } from "./schema-helpers";
import { useEngineProfilesStore } from "./stores/use-engine-profiles-store";
import { useStudioStore } from "./stores/use-studio-store";
import type { JobProgress } from "./types";

export async function runEngineImageGeneration({ signal, onProgress, ...payload }: EngineImageDispatch & {
    signal?: AbortSignal;
    onProgress?: (progress: JobProgress) => void;
}) {
    const startedAt = Date.now();
    const { jobId, projectId } = await dispatchEngineImage(payload, signal);
    for (;;) {
        const job = await getEngineImageJob(jobId, projectId, signal);
        onProgress?.({ ...job.progress, elapsedSec: job.progress?.elapsedSec ?? job.elapsedSec ?? (Date.now() - startedAt) / 1000 });
        const terminalError = getEngineImageJobTerminalError(job);
        if (terminalError) throw new Error(terminalError, { cause: job.rawLog });
        if (job.status === "done") {
            const url = job.imageUrls?.[0];
            if (!url) throw new Error("引擎任务未返回图片");
            const response = await fetch(studioBridgeUrl(url), { signal });
            if (!response.ok) throw new Error(`下载生成图片失败（HTTP ${response.status}）`);
            const blob = await response.blob();
            const dataUrl = await readFileAsDataUrl(new File([blob], "image", { type: blob.type }));
            signal?.throwIfAborted();
            return { dataUrl, mimeType: blob.type, outputRelPath: job.outputRelPaths?.[0], projectId };
        }
        await new Promise<void>((resolve, reject) => {
            const abort = () => {
                clearTimeout(timer);
                reject(signal?.reason);
            };
            const timer = setTimeout(() => {
                signal?.removeEventListener("abort", abort);
                resolve();
            }, 1000);
            if (signal?.aborted) abort();
            else signal?.addEventListener("abort", abort, { once: true });
        });
    }
}

export async function prepareEngineImageReferences(references: ReferenceImage[], projectId?: string, signal?: AbortSignal) {
    return Promise.all(references.map(async (reference) => {
        if (projectId && reference.studioAssetRelPath && reference.studioProjectId === projectId) {
            return { relPath: reference.studioAssetRelPath, name: reference.name };
        }
        return { dataUrl: await imageToDataUrl(reference, { signal }), name: reference.name };
    }));
}

type CanvasImageResult = {
    id: string;
    dataUrl: string;
    studioAssetRelPath?: string;
    studioProjectId?: string;
};

export async function executeCanvasImageGeneration(
    config: AiConfig,
    prompt: string,
    references: ReferenceImage[],
    { signal, onProgress, params, projectId = useCanvasStore.getState().studioProjectId || useStudioStore.getState().activeProjectId || undefined }:
        { signal?: AbortSignal; onProgress?: (progress: JobProgress) => void; params?: Record<string, unknown>; projectId?: string | null } = {},
): Promise<CanvasImageResult[]> {
    if (!isEngineImageModel(config.model)) {
        onProgress?.({ stage: "running", label: "云端生图中", elapsedSec: 0 });
        return references.length ? requestEdit(config, prompt, references, { signal }) : requestGeneration(config, prompt, { signal });
    }
    const targetProjectId = projectId || undefined;
    const profileId = extractEngineProfileId(config.model);
    const schema = useEngineProfilesStore.getState().getProfile(profileId);
    const engineReferences = await prepareEngineImageReferences(references, targetProjectId, signal);
    const images: CanvasImageResult[] = [];
    const count = Math.max(1, Math.floor(Number(config.count) || 1));
    for (let index = 0; index < count; index++) {
        const result = await runEngineImageGeneration({
            projectId: targetProjectId, profileId, prompt, params: { ...defaultParamsForSchema(schema), ...params }, references: engineReferences, signal, onProgress,
        });
        images.push({
            id: nanoid(),
            dataUrl: result.dataUrl,
            ...(result.projectId && result.outputRelPath ? { studioAssetRelPath: result.outputRelPath, studioProjectId: result.projectId } : {}),
        });
    }
    return images;
}
