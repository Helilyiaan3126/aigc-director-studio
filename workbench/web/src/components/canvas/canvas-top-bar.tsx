import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ArrowLeft, Bot, Clapperboard, Download, Home, Images, Menu, PanelLeftClose, PanelLeftOpen, Plus, Redo2, Trash2, Undo2, Upload } from "lucide-react";
import { Dropdown, Modal, Tooltip } from "antd";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { UserStatusActions } from "@/components/layout/user-status-actions";
import { canvasThemes } from "@/lib/canvas-theme";
import { useCanvasSidePanelStore } from "@/stores/use-canvas-side-panel-store";
import { useThemeStore } from "@/stores/use-theme-store";
import { AnnotationsBadgeButton } from "@/studio-ext/components/annotations/annotations-drawer";
import { ProjectSwitcher } from "@/studio-ext/components/project-switcher";

import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { studioApi } from "@/studio-ext/api";
import { CollabPresencePill } from "@/studio-ext/components/collab-presence-pill";
import { getAuthorName, setAuthorName, subscribeAuthorName, getClientId, subscribeClientId } from "@/studio-ext/collab-identity";
import { useStudioStore } from "@/studio-ext/stores/use-studio-store";

function CanvasPresence({ canvasId }: { canvasId?: string }) {
    const author = useSyncExternalStore(subscribeAuthorName, getAuthorName);
    const clientId = useSyncExternalStore(subscribeClientId, getClientId);
    const peers = useStudioStore(s => s.presencePeers);
    const canvases = useCanvasStore(s => s.projects);
    const titles = useMemo(() => Object.fromEntries(canvases.map(c => [c.id, c.title])), [canvases]);
    function rename(next: string) {
        setAuthorName(next);
        const { activeProjectId, bridgeOnline } = useStudioStore.getState();
        if (activeProjectId && bridgeOnline) {
            void studioApi.updatePresence(activeProjectId, { author: getAuthorName(), clientId: getClientId(), canvasId, view: "canvas" }).catch(() => {});
        }
    }
    return <CollabPresencePill authorName={author} onChangeAuthorName={rename} peers={peers}
        selfClientId={clientId} activeCanvasId={canvasId} canvasTitleById={titles} />;
}

export function CanvasTopBar({
    canvasId,
    title,
    titleDraft,
    isTitleEditing,
    onTitleDraftChange,
    onStartTitleEditing,
    onFinishTitleEditing,
    onCancelTitleEditing,
    canUndo,
    canRedo,
    onHome,
    onProjects,
    onCreateProject,
    onDeleteProject,
    onClearCanvas,
    onExportProject,
    onImportImage,
    onOpenPlugins,
    onUndo,
    onRedo,
    agentOpen,
    onToggleAgent,
}: {
    canvasId?: string;
    title: string;
    titleDraft: string;
    isTitleEditing: boolean;
    onTitleDraftChange: (value: string) => void;
    onStartTitleEditing: () => void;
    onFinishTitleEditing: () => void;
    onCancelTitleEditing: () => void;
    canUndo: boolean;
    canRedo: boolean;
    onHome: () => void;
    onProjects: () => void;
    onCreateProject: () => void;
    onClearCanvas?: () => void;
    onDeleteProject: () => void;
    onExportProject: () => void;
    onImportImage: () => void;
    onOpenPlugins: () => void;
    onUndo: () => void;
    onRedo: () => void;
    agentOpen: boolean;
    compactAgentStatus?: { connected: boolean; enabled: boolean; activity: string };
    onToggleAgent: () => void;
}) {
    const colorTheme = useThemeStore((state) => state.theme);
    const { t } = useTranslation();
    const navigate = useNavigate();
    const theme = canvasThemes[colorTheme];
    const titleRef = useRef<HTMLDivElement>(null);
    const [shortcutsOpen, setShortcutsOpen] = useState(false);
    const sidePanelOpen = useCanvasSidePanelStore((state) => state.panelOpen);
    const toggleSidePanel = useCanvasSidePanelStore((state) => state.togglePanel);

    useEffect(() => {
        if (!isTitleEditing) return;
        const close = (event: PointerEvent) => {
            if (!titleRef.current?.contains(event.target as Node)) onFinishTitleEditing();
        };
        document.addEventListener("pointerdown", close, true);
        return () => document.removeEventListener("pointerdown", close, true);
    }, [isTitleEditing, onFinishTitleEditing]);

    return (
        <>
            <div className="pointer-events-none absolute left-0 right-0 top-0 z-50 flex h-16 items-center justify-between gap-3 pl-3 pr-4">
                <div className="pointer-events-auto flex min-w-0 flex-1 items-center gap-1.5">
                    <Tooltip title="返回上一级（画布列表与主菜单）">
                        <button
                            type="button"
                            onClick={onProjects}
                            aria-label="返回上一级"
                            className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full px-2 text-xs font-medium transition hover:bg-black/5 dark:hover:bg-white/10"
                            style={{ color: theme.node.text }}
                        >
                            <ArrowLeft className="size-3.5 shrink-0" />
                            <span>返回</span>
                        </button>
                    </Tooltip>
                    <span className="mx-0.5 h-4 w-px shrink-0 opacity-60" style={{ background: theme.toolbar.border }} />
                    <Tooltip title={sidePanelOpen ? t("canvas.collapsePanel") : t("canvas.expandPanel")}>
                        <button
                            type="button"
                            onClick={toggleSidePanel}
                            aria-label={sidePanelOpen ? t("canvas.collapsePanel") : t("canvas.expandPanel")}
                            className="grid size-7 shrink-0 place-items-center rounded-full transition hover:bg-black/5 dark:hover:bg-white/10"
                            style={{ color: theme.node.text }}
                        >
                            {sidePanelOpen ? <PanelLeftClose className="size-4" /> : <PanelLeftOpen className="size-4" />}
                        </button>
                    </Tooltip>
                    <Dropdown
                        trigger={["click"]}
                        menu={{
                            items: [
                                { key: "home", icon: <Home className="size-4" />, label: t("canvas.home"), onClick: onHome },
                                { key: "projects", icon: <Images className="size-4" />, label: t("canvas.projects"), onClick: onProjects },
                                { type: "divider" },
                                { key: "new", icon: <Plus className="size-4" />, label: t("canvas.create"), onClick: onCreateProject },
                                { type: "divider" },
                                { key: "import", icon: <Upload className="size-4" />, label: t("canvas.importAsset"), onClick: onImportImage },
                                { key: "export", icon: <Download className="size-4" />, label: t("canvas.exportCurrent"), onClick: onExportProject },
                                { type: "divider" },
                                { key: "undo", disabled: !canUndo, icon: <Undo2 className="size-4" />, label: <MenuLabel text={t("canvas.undo")} shortcut="⌘ Z" />, onClick: onUndo },
                                { key: "redo", disabled: !canRedo, icon: <Redo2 className="size-4" />, label: <MenuLabel text={t("canvas.redo")} shortcut="⌘ ⇧ Z / ⌘ Y" />, onClick: onRedo },
                                { type: "divider" },
                                { key: "local-agent", icon: <Bot className="size-4" />, label: agentOpen ? "关闭内置聊天侧栏" : "打开内置聊天侧栏", onClick: onToggleAgent },
                                { type: "divider" },
                                ...(onClearCanvas ? [{ key: "clear", danger: true, icon: <Trash2 className="size-4" />, label: "清空画布", onClick: onClearCanvas }] : []),
                                { key: "delete", danger: true, icon: <Trash2 className="size-4" />, label: t("canvas.deleteCurrent"), onClick: onDeleteProject },
                            ],
                        }}
                    >
                        <button
                            type="button"
                            className="grid size-7 shrink-0 place-items-center rounded-full transition hover:bg-black/5 dark:hover:bg-white/10"
                            style={{ color: theme.node.text }}
                            aria-label={t("canvas.openMenu")}
                        >
                            <Menu className="size-4" />
                        </button>
                    </Dropdown>

                    <div ref={titleRef} className="flex min-w-0 flex-1 items-center gap-2">
                        {isTitleEditing ? (
                            <input
                                aria-label="画布名称"
                                autoFocus
                                value={titleDraft}
                                onChange={(event) => onTitleDraftChange(event.target.value)}
                                onBlur={onFinishTitleEditing}
                                onKeyDown={(event) => {
                                    if (event.key === "Enter") onFinishTitleEditing();
                                    if (event.key === "Escape") onCancelTitleEditing();
                                }}
                                className="min-w-0 w-full max-w-[280px] bg-transparent p-0 text-left text-base font-semibold tracking-tight outline-none focus-visible:ring-2"
                                style={{ color: theme.node.text }}
                            />
                        ) : (
                            <button
                                type="button"
                                className="block min-w-0 max-w-full truncate border-b border-dashed border-transparent text-left text-base font-semibold tracking-tight transition hover:border-current"
                                onClick={(event) => { if (event.detail === 0) onStartTitleEditing(); }}
                                onDoubleClick={onStartTitleEditing}
                                title={`${title} · ${t("canvas.renameHint")}`}
                            >
                                {title}
                            </button>
                        )}
                    </div>
                </div>

                <div className="pointer-events-auto flex shrink-0 items-center gap-1.5 whitespace-nowrap">
                    <ProjectSwitcher compact showManageButton={false} />
                    <AnnotationsBadgeButton canvasId={canvasId} showPinToggle />
                    <button
                        type="button"
                        onClick={() => navigate("/shots")}
                        className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-xs font-medium transition hover:bg-black/5 dark:hover:bg-white/10"
                        style={{ color: theme.node.text }}
                        title="镜头产物平铺"
                    >
                        <Clapperboard className="size-3.5 shrink-0" />
                        <span className="hidden whitespace-nowrap sm:inline">镜头平铺</span>
                    </button>
                    <CanvasPresence canvasId={canvasId} />
                    <UserStatusActions variant="canvas" onOpenShortcuts={() => setShortcutsOpen(true)} onOpenPlugins={onOpenPlugins} />
                </div>
            </div>
            <Modal title={t("canvas.shortcuts")} open={shortcutsOpen} onCancel={() => setShortcutsOpen(false)} footer={null} centered>
                <div className="space-y-2 border-t border-stone-200 pt-4 text-sm dark:border-stone-800">
                    <Shortcut keys={["Ctrl / Space", t("canvas.shortcut.drag")]} value={t("canvas.shortcut.toggleTool")} />
                    <Shortcut keys={[t("canvas.shortcut.wheel")]} value={t("canvas.shortcut.zoom")} />
                    <Shortcut keys={[t("canvas.shortcut.zoomSlider")]} value={t("canvas.shortcut.preciseZoom")} />
                    <Shortcut keys={[t("canvas.shortcut.drag")]} value={t("canvas.shortcut.boxSelect")} />
                    <Shortcut keys={["Shift / Cmd", t("canvas.shortcut.click")]} value={t("canvas.shortcut.addSelection")} />
                    <Shortcut keys={["Cmd / Ctrl", "K"]} value="打开命令面板（或 /）" />
                    <Shortcut keys={["Shift", "1"]} value="适配整张画布" />
                    <Shortcut keys={["Shift", "2"]} value="适配所选节点" />
                    <Shortcut keys={["Ctrl / Cmd", "A"]} value={t("canvas.shortcut.selectAll")} />
                    <Shortcut keys={["Ctrl / Cmd", "C / V"]} value={t("canvas.shortcut.copyPaste")} />
                    <Shortcut keys={["Ctrl / Cmd", "G"]} value={t("canvas.shortcut.group")} />
                    <Shortcut keys={["Ctrl / Cmd", "Shift", "G"]} value={t("canvas.shortcut.ungroup")} />
                    <Shortcut keys={["Ctrl / Cmd", "Z"]} value={t("canvas.undo")} />
                    <Shortcut keys={["Ctrl / Cmd", "Shift", "Z"]} value={t("canvas.redo")} />
                    <Shortcut keys={["Ctrl / Cmd", "Y"]} value={t("canvas.redo")} />
                    <Shortcut keys={["Delete / Backspace"]} value={t("canvas.shortcut.delete")} />
                    <Shortcut keys={["Esc"]} value={t("canvas.shortcut.escape")} />
                    <Shortcut keys={[t("canvas.shortcut.dropMedia")]} value={t("canvas.shortcut.upload")} />
                </div>
            </Modal>
        </>
    );
}

function MenuLabel({ text, shortcut }: { text: string; shortcut: string }) {
    return (
        <span className="flex min-w-36 items-center justify-between gap-8">
            <span>{text}</span>
            <span className="text-xs opacity-45">{shortcut}</span>
        </span>
    );
}

function Shortcut({ keys, value }: { keys: string[]; value: string }) {
    return (
        <div className="grid grid-cols-[minmax(0,1fr)_120px] items-center gap-6 rounded-lg px-1 py-1.5">
            <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                {keys.map((key, index) => (
                    <span key={`${key}-${index}`} className="flex items-center gap-1.5">
                        {index ? <span className="text-xs text-stone-400 dark:text-stone-500">+</span> : null}
                        <kbd className="min-w-9 rounded-md border border-stone-300/80 bg-stone-100 px-2.5 py-1.5 text-center font-mono text-xs font-medium leading-none text-stone-700 shadow-[inset_0_-1px_0_rgba(0,0,0,0.08)] dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200 dark:shadow-[inset_0_-1px_0_rgba(255,255,255,0.06)]">
                            {key}
                        </kbd>
                    </span>
                ))}
            </span>
            <span className="text-right text-sm text-stone-500 dark:text-stone-400">{value}</span>
        </div>
    );
}
