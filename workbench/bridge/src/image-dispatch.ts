import { createHash, randomBytes, randomInt } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {
    buildCodexImageProfile,
    dispatchCodexImage,
    getCodexImageJob,
    isCodexImageJobId,
    isCodexImageProfileId,
} from "./codex-image.ts";
import type { EngineClient } from "./engine-client.ts";
import { atomicWriteBytes, HttpError, resolveSafeInside } from "./fs-utils.ts";
import { getProjectDir, readStudioConfig } from "./projects.ts";

export type ImageDispatch = {
    projectId?: string;
    profileId: string;
    prompt: string;
    params?: Record<string, unknown>;
    references?: Array<{ relPath?: string; dataUrl?: string; name?: string }>;
};

const cachedImagesDir = (studioRoot: string) => path.join(studioRoot, ".workbench-cache", "images");
const projectImagesPath = "outputs/workbench/images";
const imageExtension = /\.(?:png|jpe?g|webp|gif|bmp|avif)$/i;

export async function resolveCachedImage(studioRoot: string, filename: string) {
    if (filename !== path.basename(filename) || filename.includes(":") || !imageExtension.test(filename)) {
        throw new HttpError(400, "无效的图片文件名");
    }
    const cacheDir = cachedImagesDir(studioRoot);
    const filePath = resolveSafeInside(cacheDir, filename);
    const actual = await fs.realpath(filePath).catch(() => null);
    if (!actual) throw new HttpError(404, "图片不存在");
    const actualRoot = await fs.realpath(cacheDir);
    return resolveSafeInside(actualRoot, path.relative(actualRoot, actual));
}

export async function dispatchImage(
    studioRoot: string,
    engine: EngineClient,
    body: ImageDispatch,
    options?: { codexEnv?: NodeJS.ProcessEnv },
) {
    if (typeof body?.profileId !== "string" || !body.profileId.trim() || typeof body.prompt !== "string" || !body.prompt.trim()) {
        throw new HttpError(400, "请选择生图工作流并填写提示词");
    }
    const { profileId, prompt, params = {}, references = [] } = body;
    if (!Array.isArray(references) || !params || typeof params !== "object" || Array.isArray(params)) {
        throw new HttpError(400, "无效的参考图或工作流参数");
    }
    const projectId = body.projectId ?? (await readStudioConfig(studioRoot)).active_project ?? null;
    const projectDir = projectId === null ? null : await getProjectDir(studioRoot, projectId);
    const outputDir = projectDir ? path.join(projectDir, projectImagesPath) : cachedImagesDir(studioRoot);
    const blobsDir = projectDir ? path.join(projectDir, ".workbench", "frozen-blobs") : path.join(outputDir, "frozen-blobs");
    const codexProfile = isCodexImageProfileId(profileId);
    const profile = codexProfile
        ? buildCodexImageProfile()
        : (await engine.getProfiles()).find((item) => item.id === profileId && item.kind === "image");
    if (!profile) throw new HttpError(400, "本地生图工作流不存在");
    const slots = profile.slots.filter((slot) => slot.mediaType === "image");
    if (references.length > slots.length) throw new HttpError(400, "参考图数量超过工作流槽位");
    const missing = slots.find((slot, index) => slot.required && !references[index]);
    if (missing) throw new HttpError(400, `请添加参考图：${missing.label}`);

    const refs: Record<string, string> = {};
    const actualProjectDir = projectDir && await fs.realpath(projectDir);
    for (const [index, reference] of references.entries()) {
        if (projectDir && actualProjectDir && typeof reference?.relPath === "string" && reference.relPath) {
            const referencePath = resolveSafeInside(projectDir, reference.relPath);
            const actual = await fs.realpath(referencePath).catch(() => null);
            if (!actual || !(await fs.stat(resolveSafeInside(actualProjectDir, path.relative(actualProjectDir, actual)))).isFile()) {
                throw new HttpError(400, "参考图文件不存在");
            }
            refs[slots[index].key] = referencePath;
            continue;
        }
        const match = typeof reference?.dataUrl === "string" && /^data:image\/(png|jpeg|webp|gif|bmp|tiff|avif);base64,([A-Za-z0-9+/]+={0,2})$/i.exec(reference.dataUrl);
        if (!match) throw new HttpError(400, "参考图必须是项目文件或图片 Data URL");
        const bytes = Buffer.from(match[2], "base64");
        const hash = createHash("sha256").update(bytes).digest("hex");
        const type = match[1].toLowerCase();
        const blobPath = path.join(blobsDir, `${hash}.${type === "jpeg" ? "jpg" : type}`);
        if (!(await fs.stat(blobPath).catch(() => null))) await atomicWriteBytes(blobPath, bytes);
        refs[slots[index].key] = blobPath;
    }

    if (codexProfile) {
        return {
            ok: true,
            ...(await dispatchCodexImage({
                studioRoot,
                projectId,
                outputDir,
                prompt,
                params,
                refPaths: Object.values(refs),
                env: options?.codexEnv,
            })),
        };
    }

    await fs.mkdir(outputDir, { recursive: true });
    const spec: Record<string, unknown> = {
        project_id: projectId ?? "_workbench",
        shot_id: `img_${Date.now()}_${randomBytes(2).toString("hex")}`,
        profile: profileId,
        output_dir: outputDir,
        prompt_zh: prompt,
        ...(typeof params.compute_target === "string" && params.compute_target.trim() ? { compute_target: params.compute_target.trim() } : {}),
        prompt_exec: prompt,
        seed: typeof params.seed === "number" && params.seed >= 0 ? params.seed : randomInt(1, 0x7fffffff),
        aspect: typeof params.aspect === "string" ? params.aspect : "1:1",
        refs,
    };
    for (const key of ["width", "height", "steps", "denoise", "style_lora", "lora_strength", "unet_model", "fourview_strength"]) {
        const value = params[key];
        if (typeof value === "number" || typeof value === "string") spec[key] = value;
    }
    return { ok: true, ...(await engine.dispatchWithoutGate(spec)), projectId };
}

export async function getImageJob(studioRoot: string, engine: EngineClient, jobId: string, projectId: string | null) {
    if (isCodexImageJobId(jobId)) {
        return getCodexImageJob(jobId);
    }
    const job = await engine.getJob(jobId);
    if (job.status === "failed" || job.status === "submission_uncertain") {
        const fallbackMsg =
            job.status === "submission_uncertain"
                ? "提交结果待确认，请在远端核对任务记录，以免重复计费"
                : "引擎生图失败";
        return { jobId, status: job.status, error: job.error || fallbackMsg, rawLog: job.raw_log || job.log || job.error || fallbackMsg };
    }
    const progress = job.progress;
    const elapsedSec = job.elapsed_sec ?? job.results?.[0]?.elapsed_sec ?? progress?.elapsed_sec ?? progress?.elapsedSec;
    if (job.status !== "done") return { jobId, status: job.status, progress, elapsedSec };
    const imagePaths = job.results?.flatMap((result) =>
        result.all_images?.length ? result.all_images : [result.image_path || result.video_path],
    ).filter((file): file is string => Boolean(file)) ?? [];
    const files = imagePaths.length ? [...new Set(imagePaths)] : [job.image_path || job.video_path].filter((file): file is string => Boolean(file));
    if (!files.length) throw new HttpError(502, "引擎任务未返回图片");
    const outputDir = projectId ? path.join(await getProjectDir(studioRoot, projectId), projectImagesPath) : cachedImagesDir(studioRoot);
    await fs.mkdir(outputDir, { recursive: true });
    const outputRelPaths: string[] = [];
    const imageUrls: string[] = [];
    for (const file of files) {
        const source = path.resolve(outputDir, file);
        if (!imageExtension.test(source)) throw new HttpError(502, "引擎返回的产物不是图片");
        const basename = path.basename(source);
        const filename = path.dirname(source) === outputDir ? basename : `${createHash("sha256").update(jobId).update("\0").update(source).digest("hex").slice(0, 16)}-${basename}`;
        const target = resolveSafeInside(outputDir, filename);
        if (source !== target && !(await fs.stat(target).catch(() => null))) {
            await atomicWriteBytes(target, await fs.readFile(source));
        }
        if (!(await fs.stat(target).catch(() => null))?.isFile()) throw new HttpError(502, "引擎图片文件不存在");
        const relPath = projectId ? `${projectImagesPath}/${filename}` : filename;
        outputRelPaths.push(relPath);
        imageUrls.push(projectId
            ? `/api/projects/${encodeURIComponent(projectId)}/file?relPath=${encodeURIComponent(relPath)}`
            : `/api/engine/cached-image?file=${encodeURIComponent(filename)}`);
    }
    return { jobId, status: "done", progress, elapsedSec, outputRelPaths, imageUrls };
}
