import { useEffect, useState } from "react";
import { App } from "antd";
import { LocateFixed, Sparkles, Undo2, X } from "lucide-react";

import { canvasThemes } from "@/lib/canvas-theme";
import { useCanvasStore, type CanvasProject } from "@/stores/canvas/use-canvas-store";
import { useThemeStore } from "@/stores/use-theme-store";
import { studioApi } from "../../api";
import { normalizeBridgeCanvas } from "../../canvas-persistence";
import { useAnnotationsStore } from "../../stores/use-annotations-store";

type AgentSyncBannerProps = {
    projectId: string | null;
    canvasId: string;
};

export function AgentSyncBanner({ projectId, canvasId }: AgentSyncBannerProps) {
    const { message } = App.useApp();
    const theme = canvasThemes[useThemeStore((s) => s.theme)];
    const recentAgentBatch = useAnnotationsStore((s) => s.recentAgentBatch);
    const clearRecentAgentBatch = useAnnotationsStore((s) => s.clearRecentAgentBatch);
    const requestLocate = useAnnotationsStore((s) => s.requestLocate);
    const conflict = useCanvasStore(s => s.canvasConflict);
    const notice = useCanvasStore(s => s.remoteSyncNotice);
    const acceptRemote = useCanvasStore(s => s.acceptRemoteConflict);
    const overwriteRemote = useCanvasStore(s => s.overwriteWithLocalConflict);
    const clearNotice = useCanvasStore(s => s.clearRemoteSyncNotice);
    const batch = recentAgentBatch?.canvasId === canvasId ? recentAgentBatch : null;
    const hasConflict = conflict?.canvasId === canvasId;
    const activeNotice = notice?.canvasId === canvasId ? notice : null;
    useEffect(() => {
        if (!activeNotice || hasConflict) return;
        const timer = window.setTimeout(clearNotice, 5000);
        return () => window.clearTimeout(timer);
    }, [activeNotice, hasConflict, clearNotice]);
    const [undoing, setUndoing] = useState(false);

    if (!projectId || (!hasConflict && !activeNotice && !batch)) {
        return null;
    }

    const handleUndo = async () => {
        if (undoing || !batch) return;
        setUndoing(true);
        try {
            const res = await studioApi.undoCanvasBatch<Partial<CanvasProject>>(
                projectId,
                canvasId,
                batch.batchId,
            );
            const normalized = normalizeBridgeCanvas(res.canvas);
            if (useCanvasStore.getState().studioProjectId !== projectId) return;
            useCanvasStore.getState().applyRemoteCanvas(normalized);
            if (useAnnotationsStore.getState().recentAgentBatch?.batchId === batch.batchId) clearRecentAgentBatch();
            message.success("已撤回本批 Agent 修改");
        } catch (err) {
            if (err instanceof Error && (("status" in err && err.status === 409) || err.message === "undo_conflict")) {
                message.warning("这批修改之后画布已有更新，无法直接撤回。请定位并核对相关节点。");
            } else {
                message.error(err instanceof Error ? err.message : "撤回失败");
            }
        } finally {
            setUndoing(false);
        }
    };

    const firstNodeId = batch?.touchedNodeIds[0];

    return (
        <div
            className="pointer-events-auto absolute left-1/2 top-16 z-[60] flex max-w-[92%] -translate-x-1/2 items-center gap-2.5 rounded-full border px-3.5 py-1.5 text-xs shadow-lg backdrop-blur"
            style={{
                background: theme.toolbar.panel,
                borderColor: theme.toolbar.border,
                color: theme.node.text,
            }}
        >
            {hasConflict ? <>
                <span role="status" className="font-semibold text-amber-700 dark:text-amber-300">远端已有更新（{conflict.remoteAuthor || "协作者"}）· 你的本地改动已保留</span>
                <button type="button" className="shrink-0 rounded border px-2 py-1" onClick={acceptRemote}>采用远端</button>
                <button type="button" className="shrink-0 rounded border px-2 py-1" onClick={overwriteRemote}>覆盖远端</button>
            </> : <>
                {activeNotice && !(batch && batch.batchId === activeNotice.batchId) && <>
                    <span role="status">{activeNotice.author || "协作者"} 更新了画布（v{activeNotice.revision}）</span>
                    <button type="button" aria-label="关闭更新提示" onClick={clearNotice}><X className="size-3" /></button>
                </>}
                {batch && <>
                    <Sparkles className="size-3.5 shrink-0 text-blue-500" />
                    <span className="truncate font-medium">
                        Agent 修改了 {batch.touchedNodeIds.length || 1} 处（{batch.summary}）
                    </span>
                    {firstNodeId ? (
                        <button
                            type="button"
                            onClick={() => {
                                useAnnotationsStore.getState().setFocusedAnnotationId(null);
                                requestLocate({ canvasId, nodeId: firstNodeId });
                            }}
                            className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 font-medium text-blue-500 transition hover:bg-black/5 dark:hover:bg-white/10"
                        >
                            <LocateFixed className="size-3" />
                            <span>定位</span>
                        </button>
                    ) : null}
                    <button
                        type="button"
                        disabled={undoing}
                        onClick={() => void handleUndo()}
                        className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 font-medium transition hover:bg-black/5 disabled:opacity-50 dark:hover:bg-white/10"
                    >
                        <Undo2 className="size-3" />
                        <span>{undoing ? "撤回中…" : "撤回"}</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => {
                            if (activeNotice?.batchId === batch.batchId) clearNotice();
                            clearRecentAgentBatch();
                        }}
                        className="grid size-5 shrink-0 place-items-center rounded-full opacity-60 transition hover:bg-black/5 hover:opacity-100 dark:hover:bg-white/10"
                        aria-label="关闭同步提示"
                    >
                        <X className="size-3" />
                    </button>
                </>}
            </>}
        </div>
    );
}
