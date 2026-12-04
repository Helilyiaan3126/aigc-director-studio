import { useEffect, useRef, useState } from "react";
import { App, Button, Select, Tooltip } from "antd";
import { FolderKanban } from "lucide-react";
import { useLocation, useNavigate } from "react-router-dom";

import { cn } from "@/lib/utils";
import { useProjectAssetsStore } from "../stores/use-project-assets-store";
import { selectActiveProject, useStudioStore } from "../stores/use-studio-store";

type ProjectSwitcherProps = {
    compact?: boolean;
    showManageButton?: boolean;
};

export function ProjectSwitcher({ compact = false, showManageButton = false }: ProjectSwitcherProps) {
    const { message } = App.useApp();
    const navigate = useNavigate();
    const { pathname } = useLocation();
    const [switching, setSwitching] = useState(false);
    const switchingRef = useRef(false);

    const initialized = useStudioStore((s) => s.initialized);
    const bridgeOnline = useStudioStore((s) => s.bridgeOnline);
    const engineHealthy = useStudioStore((s) => s.engineHealthy);
    const engineUrl = useStudioStore((s) => s.engineUrl);
    const activeProjectId = useStudioStore((s) => s.activeProjectId);
    const projects = useStudioStore((s) => s.projects);
    const activeProject = useStudioStore(selectActiveProject);
    const init = useStudioStore((s) => s.init);
    const switchProject = useStudioStore((s) => s.switchProject);
    const loadAssets = useProjectAssetsStore((s) => s.loadAssets);

    useEffect(() => {
        if (!initialized) {
            void init();
        }
    }, [initialized, init]);

    const statusTooltip = !bridgeOnline
        ? "Studio Bridge 未连接 · 当前以离线模式运行"
        : engineHealthy
          ? `Studio Bridge 已连接 · H3 引擎 (${engineUrl}) 就绪`
          : `Studio Bridge 已连接 · H3 引擎 (${engineUrl}) 未连接`;

    const handleSwitch = async (nextId: string) => {
        if (switchingRef.current || !nextId || nextId === activeProjectId) return;
        switchingRef.current = true;
        setSwitching(true);
        try {
            await switchProject(nextId);
            await loadAssets(nextId);
            if (/^\/canvas\/[^/]+/.test(pathname)) {
                navigate("/canvas");
            }
            const next = useStudioStore.getState().projects.find((p) => p.id === nextId) || projects.find((p) => p.id === nextId);
            message.success(`已切换项目：${next?.title || nextId}`);
        } catch (err) {
            message.error(err instanceof Error ? err.message : "切换项目失败");
        } finally {
            switchingRef.current = false;
            setSwitching(false);
        }
    };

    return (
        <div className="flex shrink-0 items-center gap-1.5">
            <Tooltip title={statusTooltip}>
                <span
                    className={cn(
                        "inline-block size-2 shrink-0 rounded-full",
                        !bridgeOnline ? "bg-stone-400 dark:bg-stone-500" : engineHealthy ? "bg-emerald-500" : "bg-amber-500",
                    )}
                    aria-label={statusTooltip}
                />
            </Tooltip>

            <Select
                className={cn(compact ? "w-36 sm:w-44" : "w-40 lg:w-48")}
                size={compact ? "middle" : "middle"}
                aria-label="切换当前项目"
                value={activeProject?.id ?? activeProjectId ?? undefined}
                placeholder={bridgeOnline ? "选择当前项目" : "Bridge 未连接"}
                disabled={switching || (!bridgeOnline && projects.length === 0)}
                loading={switching}
                popupMatchSelectWidth={280}
                optionLabelProp="label"
                options={projects.map((p) => ({
                    value: p.id,
                    label: p.title || p.id,
                    project: p,
                }))}
                optionRender={(option) => {
                    const proj = option.data.project;
                    return (
                        <div className="flex items-center justify-between gap-2 py-0.5">
                            <span className="truncate font-medium">{proj.title || proj.id}</span>
                            <span className="shrink-0 text-xs opacity-55">{proj.id}</span>
                        </div>
                    );
                }}
                onChange={(value) => void handleSwitch(value)}
            />

            {showManageButton ? (
                <Tooltip title="项目管理">
                    <Button
                        type="text"
                        className="!h-8 !w-8 !min-w-8 shrink-0"
                        icon={<FolderKanban className="size-4" />}
                        onClick={() => navigate("/projects")}
                        aria-label="项目管理"
                    />
                </Tooltip>
            ) : null}
        </div>
    );
}
