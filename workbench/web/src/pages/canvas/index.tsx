import { useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { App, Button, Tag } from "antd";
import { Copy, Download, FileUp, Plus } from "lucide-react";
import { useTranslation } from "react-i18next";

import { readZip } from "@/lib/zip";
import { setMediaBlob } from "@/services/file-storage";
import { setImageBlob } from "@/services/image-storage";
import { CanvasDeleteProjectsDialog } from "@/components/canvas/canvas-delete-projects-dialog";
import { CanvasProjectCard } from "@/components/canvas/canvas-project-card";
import type { CanvasExportFile } from "@/types/canvas-export";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { useCanvasUiStore } from "@/stores/canvas/use-canvas-ui-store";
import { exportCanvasProjects } from "@/lib/canvas/canvas-export";
import { hasAgentUrlBootstrap } from "@/lib/agent/agent-url-bootstrap";
import { selectActiveProject, useStudioStore } from "@/studio-ext/stores/use-studio-store";
import { useProjectAssetsStore } from "@/studio-ext/stores/use-project-assets-store";
import { useVideoCardsStore } from "@/studio-ext/stores/use-video-cards-store";

export default function CanvasPage() {
    const { message } = App.useApp();
    const { t } = useTranslation();
    const navigate = useNavigate();
    const [searchParams] = useSearchParams();
    const inputRef = useRef<HTMLInputElement>(null);
    const autoOpenRef = useRef(false);
    const [duplicating, setDuplicating] = useState(false);

    const studioInitialized = useStudioStore((state) => state.initialized);
    const bridgeOnline = useStudioStore((state) => state.bridgeOnline);
    const activeProjectId = useStudioStore((state) => state.activeProjectId);
    const activeStudioProject = useStudioStore(selectActiveProject);
    const initStudio = useStudioStore((state) => state.init);

    const hydrated = useCanvasStore((state) => state.hydrated);
    const projects = useCanvasStore((state) => state.projects);
    const loadForStudioProject = useCanvasStore((state) => state.loadForStudioProject);
    const createProject = useCanvasStore((state) => state.createProject);
    const duplicateProject = useCanvasStore((state) => state.duplicateProject);
    const importProject = useCanvasStore((state) => state.importProject);

    const pendingCanvasAsset = useProjectAssetsStore((state) => state.pendingCanvasAsset);
    const pendingCanvasCardId = useVideoCardsStore((state) => state.pendingCanvasCardId);

    const selectedIds = useCanvasUiStore((state) => state.selectedProjectIds);
    const setDeleteIds = useCanvasUiStore((state) => state.setDeleteProjectIds);

    const mode = searchParams.get("mode");
    const agentMode = mode === "new" || mode === "recent" || mode === "choose";
    const agentQuery = agentMode ? `?${searchParams.toString()}` : "";
    const targetStudioProjectId = bridgeOnline ? activeProjectId : null;
    const [studioSynced, setStudioSynced] = useState(false);
    const hasPendingPlacement = Boolean(pendingCanvasAsset || pendingCanvasCardId);

    useEffect(() => {
        if (!studioInitialized) {
            setStudioSynced(false);
            void initStudio();
            return;
        }
        if (useCanvasStore.getState().studioProjectId === targetStudioProjectId) {
            setStudioSynced(true);
            return;
        }
        let cancelled = false;
        setStudioSynced(false);
        void loadForStudioProject(targetStudioProjectId).finally(() => {
            if (!cancelled) setStudioSynced(true);
        });
        return () => {
            cancelled = true;
        };
    }, [initStudio, loadForStudioProject, studioInitialized, targetStudioProjectId]);

    const enterProject = (id: string) => {
        const agentHash = hasAgentUrlBootstrap(window.location.hash) ? window.location.hash : "";
        navigate(`/canvas/${id}${agentQuery}${agentHash}`, { replace: Boolean(agentHash) });
    };
    const createAndEnter = () => enterProject(createProject(t("canvas.defaultTitle", { count: projects.length + 1 })));
    const handleDuplicateSelected = async () => {
        if (selectedIds.length !== 1 || duplicating) return;
        setDuplicating(true);
        try {
            const duplicated = await duplicateProject(selectedIds[0]);
            if (duplicated) {
                message.success(`已复制画布：${duplicated.title}`);
            }
        } catch (err) {
            message.error(err instanceof Error ? err.message : "复制画布失败");
        } finally {
            setDuplicating(false);
        }
    };
    const importCanvas = async (file?: File) => {
        if (!file) return;
        try {
            const zip = await readZip(file);
            const projectFile = zip.get("projects.json");
            if (!projectFile) throw new Error("missing projects.json");
            const data = JSON.parse(await projectFile.text()) as CanvasExportFile;
            await Promise.all(
                data.projects.flatMap((project) =>
                    project.files.map(async (item) => {
                        const blob = zip.get(item.path);
                        if (!blob) return;
                        const typedBlob = blob.type ? blob : blob.slice(0, blob.size, item.mimeType);
                        await (item.storageKey.startsWith("image:") ? setImageBlob(item.storageKey, typedBlob) : setMediaBlob(item.storageKey, typedBlob));
                    }),
                ),
            );
            data.projects.forEach((item) => importProject(item.project));
            message.success(t("canvas.imported", { count: data.projects.length }));
        } catch {
            message.error(t("canvas.importFailed"));
        } finally {
            if (inputRef.current) inputRef.current.value = "";
        }
    };

    useEffect(() => {
        if (!hydrated || !studioSynced || autoOpenRef.current) return;
        if (mode !== "new" && mode !== "recent" && !hasPendingPlacement) return;
        autoOpenRef.current = true;
        enterProject(mode === "new" ? createProject(t("canvas.defaultTitle", { count: projects.length + 1 })) : projects[0]?.id || createProject(t("canvas.defaultTitle", { count: projects.length + 1 })));
    }, [createProject, hasPendingPlacement, hydrated, mode, projects, studioSynced, t]);

    if (hydrated && studioSynced && (mode === "new" || mode === "recent" || hasPendingPlacement)) {
        return <main className="flex h-full items-center justify-center bg-background text-sm text-stone-500">{t("canvas.opening")}</main>;
    }

    return (
        <main className="h-full overflow-auto bg-background text-stone-950 dark:text-stone-100">
            <div className="mx-auto flex w-full max-w-6xl flex-col gap-8 px-6 py-10">
                <header className="flex flex-wrap items-end justify-between gap-4 border-b border-stone-200 pb-6 dark:border-stone-800">
                    <div>
                        <div className="flex flex-wrap items-center gap-2">
                            <p className="text-xs text-stone-500">{t("canvas.library")}</p>
                            {activeProjectId ? (
                                <Tag color="blue" className="m-0">
                                    {activeStudioProject?.title || activeProjectId}
                                </Tag>
                            ) : null}
                        </div>
                        <h1 className="mt-3 text-3xl font-semibold">{t("canvas.title")}</h1>
                    </div>
                    <div className="flex items-center gap-2">
                        {selectedIds.length === 1 ? (
                            <Button disabled={!hydrated || duplicating} loading={duplicating} icon={<Copy className="size-4" />} onClick={() => void handleDuplicateSelected()}>
                                复制画布
                            </Button>
                        ) : null}
                        {selectedIds.length ? (
                            <>
                                <Button disabled={!hydrated} icon={<Download className="size-4" />} onClick={() => void exportCanvasProjects(projects.filter((project) => selectedIds.includes(project.id)), `${t("canvas.title")}-${selectedIds.length}`)}>
                                    {t("canvas.exportSelected")}
                                </Button>
                                <Button disabled={!hydrated} onClick={() => setDeleteIds(selectedIds)}>
                                    {t("canvas.deleteSelected")}
                                </Button>
                            </>
                        ) : null}
                        {projects.length ? (
                            <Button disabled={!hydrated} onClick={() => setDeleteIds(projects.map((project) => project.id))}>
                                {t("canvas.deleteAll")}
                            </Button>
                        ) : null}
                        <Button disabled={!hydrated} icon={<FileUp className="size-4" />} onClick={() => inputRef.current?.click()}>
                            {t("canvas.import")}
                        </Button>
                        <Button disabled={!hydrated} type="primary" icon={<Plus className="size-4" />} onClick={createAndEnter}>
                            {t("canvas.create")}
                        </Button>
                    </div>
                </header>

                {!hydrated ? (
                    <section className="flex min-h-[360px] items-center justify-center border-y border-stone-200 text-sm text-stone-500 dark:border-stone-800">{t("canvas.loading")}</section>
                ) : projects.length ? (
                    <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
                        {projects.map((project) => (
                            <CanvasProjectCard key={project.id} project={project} />
                        ))}
                    </div>
                ) : (
                    <section className="flex min-h-[360px] flex-col items-center justify-center border-y border-stone-200 text-center dark:border-stone-800">
                        <h2 className="text-xl font-medium">{t("canvas.empty")}</h2>
                        <p className="mt-3 text-sm text-stone-500">{t("canvas.emptyDescription")}</p>
                        <Button type="primary" className="mt-6" icon={<Plus className="size-4" />} onClick={createAndEnter}>
                            {t("canvas.create")}
                        </Button>
                    </section>
                )}
            </div>

            <input ref={inputRef} type="file" accept="application/zip,.zip" className="hidden" onChange={(event) => void importCanvas(event.target.files?.[0])} />
            <CanvasDeleteProjectsDialog />
        </main>
    );
}
