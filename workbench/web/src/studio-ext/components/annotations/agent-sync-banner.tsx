import { useState } from "react";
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
    const notifyRemoteCanvas = useAnnotationsStore((s) => s.notifyRemoteCanvas);
    const [undoing, setUndoing] = useState(false);

    if (!projectId || !recentAgentBatch || recentAgentBatch.canvasId !== canvasId) {
        return null;
    }

    const handleUndo = async () => {
        if (undoing) return;
        setUndoing(true);
        try {
            const res = await studioApi.undoCanvasBatch<Partial<CanvasProject>>(
                projectId,
                canvasId,
                recentAgentBatch.batchId,
            );
            const normalized = normalizeBridgeCanvas(res.canvas);
            useCanvasStore.getState().applyRemoteCanvas(normalized);
            notifyRemoteCanvas(normalized.id, normalized.revision || 1);
            clearRecentAgentBatch();
            message.success("已撤回本批 Agent 修改");
        } catch (err) {
            message.error(err instanceof Error ? err.message : "撤回失败");
        } finally {
            setUndoing(false);
        }
    };

    const firstNodeId = recentAgentBatch.touchedNodeIds[0];

    return (
        <div
            className="pointer-events-auto absolute left-1/2 top-16 z-[60] flex max-w-[92%] -translate-x-1/2 items-center gap-2.5 rounded-full border px-3.5 py-1.5 text-xs shadow-lg backdrop-blur"
            style={{
                background: theme.toolbar.panel,
                borderColor: theme.toolbar.border,
                color: theme.node.text,
            }}
        >
            <Sparkles className="size-3.5 shrink-0 text-blue-500" />
            <span className="truncate font-medium">
                Agent 修改了 {recentAgentBatch.touchedNodeIds.length || 1} 处（{recentAgentBatch.summary}）
            </span>
            {firstNodeId ? (
                <button
                    type="button"
                    onClick={() => requestLocate({ canvasId, nodeId: firstNodeId })}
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
                onClick={clearRecentAgentBatch}
                className="grid size-5 shrink-0 place-items-center rounded-full opacity-60 transition hover:bg-black/5 hover:opacity-100 dark:hover:bg-white/10"
                aria-label="关闭同步提示"
            >
                <X className="size-3" />
            </button>
        </div>
    );
}
