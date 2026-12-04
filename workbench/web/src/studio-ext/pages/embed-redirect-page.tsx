import { useEffect } from "react";
import { Spin } from "antd";
import { useNavigate } from "react-router-dom";

import { studioApi } from "../api";
import { useStudioStore } from "../stores/use-studio-store";

export default function EmbedRedirectPage() {
    const navigate = useNavigate();
    const initStudio = useStudioStore((state) => state.init);

    useEffect(() => {
        let cancelled = false;
        const resolve = async () => {
            await initStudio();
            const studio = useStudioStore.getState();
            if (!studio.bridgeOnline) {
                if (!cancelled) navigate("/projects?embed=1", { replace: true });
                return;
            }
            try {
                const last = await studioApi.getLastLocation();
                const hasLast = Boolean(last.projectId && studio.projects.some((p) => p.id === last.projectId));
                const targetProjectId =
                    (hasLast ? last.projectId : null) ||
                    useStudioStore.getState().activeProjectId ||
                    studio.projects[0]?.id ||
                    null;
                if (targetProjectId) {
                    if (targetProjectId !== useStudioStore.getState().activeProjectId) {
                        await studio.switchProject(targetProjectId);
                    }
                    const { canvases } = await studioApi.listCanvases<{ id: string }>(targetProjectId);
                    const targetCanvasId =
                        last.projectId === targetProjectId && last.canvasId && canvases.some((c) => c.id === last.canvasId)
                            ? last.canvasId
                            : canvases[0]?.id;
                    if (!cancelled) {
                        if (targetCanvasId) {
                            navigate(`/canvas/${targetCanvasId}?embed=1`, { replace: true });
                        } else {
                            navigate("/canvas?embed=1", { replace: true });
                        }
                        return;
                    }
                }
            } catch {
                // Fall back to /projects?embed=1
            }
            if (!cancelled) {
                navigate("/projects?embed=1", { replace: true });
            }
        };
        void resolve();
        return () => {
            cancelled = true;
        };
    }, [initStudio, navigate]);

    return (
        <div className="flex h-full w-full items-center justify-center">
            <div className="flex flex-col items-center gap-3 text-xs opacity-70">
                <Spin />
                <span>正在打开最近的工作台现场…</span>
            </div>
        </div>
    );
}
