import { ArrowUpCircle, ChevronDown, GitBranch, Loader2, Menu, RefreshCw } from "lucide-react";
import { BranchLauncherDrawer } from "@/studio-ext/components/branch-launcher-drawer";
import { Button, Dropdown, type MenuProps } from "antd";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";

import {
    navigationTools,
    primaryNavigationTools,
    secondaryNavigationTools,
    type NavigationToolSlug,
} from "@/constant/navigation-tools";
import { useConfigStore } from "@/stores/use-config-store";
import { MobileNavDrawer } from "@/components/layout/mobile-nav-drawer";
import { UserStatusActions } from "@/components/layout/user-status-actions";
import { cn } from "@/lib/utils";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { discoverAgentConfig } from "@/services/api/canvas-agent";
import { useAgentStore } from "@/stores/use-agent-store";
import { AnnotationsBadgeButton } from "@/studio-ext/components/annotations/annotations-drawer";
import { ProjectSwitcher } from "@/studio-ext/components/project-switcher";
import { useEngineProfilesStore } from "@/studio-ext/stores/use-engine-profiles-store";
import { useProjectAssetsStore } from "@/studio-ext/stores/use-project-assets-store";
import { useStudioStore } from "@/studio-ext/stores/use-studio-store";
import { useVideoCardsStore } from "@/studio-ext/stores/use-video-cards-store";

const AppConfigModal = lazy(async () => ({ default: (await import("@/components/layout/app-config-modal")).AppConfigModal }));

export function AppTopNav() {
    const configOpen = useConfigStore((state) => state.isConfigOpen);
    const { t } = useTranslation();
    const { pathname } = useLocation();
    const navigate = useNavigate();
    const [mobileNavOpen, setMobileNavOpen] = useState(false);
    const [branchesOpen, setBranchesOpen] = useState(false);
    const autoConnectRef = useRef(false);
    const agentUrl = useAgentStore((state) => state.url);
    const agentToken = useAgentStore((state) => state.token);
    const agentEnabled = useAgentStore((state) => state.enabled);
    const agentConnected = useAgentStore((state) => state.connected);
    const setAgentState = useAgentStore((state) => state.setAgentState);
    const connectAgent = useAgentStore((state) => state.connectAgent);
    const panelOpen = useAgentStore((state) => state.panelOpen);
    const activeProjectId = useStudioStore((state) => state.activeProjectId);
    const bridgeOnline = useStudioStore((state) => state.bridgeOnline);
    const initStudio = useStudioStore((state) => state.init);
    const fetchProfiles = useEngineProfilesStore((state) => state.fetchProfiles);
    const hideHeader = /^\/canvas\/[^/]+/.test(pathname);
    const pro = useStudioStore(s => s.edition === "pro");
    const slug = pathname.split("/").filter(Boolean)[0];
    const activeToolSlug = navigationTools.some((tool) => tool.slug === slug) ? (slug as NavigationToolSlug) : undefined;
    const activeSecondaryTool = secondaryNavigationTools.find((tool) => tool.slug === activeToolSlug);

    const secondaryMenuItems: MenuProps["items"] = secondaryNavigationTools.filter(t => pro || t.slug !== "workflows").map((tool) => {
        const Icon = tool.icon;
        return {
            key: tool.slug,
            icon: <Icon className="size-4" />,
            label: t(`navigation.${tool.slug}`),
            onClick: () => navigate(`/${tool.slug}`),
        };
    });

    useEffect(() => {
        void initStudio();
        void fetchProfiles();
    }, [fetchProfiles, initStudio]);

    useEffect(() => {
        if (!bridgeOnline || !activeProjectId) return;
        void useProjectAssetsStore.getState().loadAssets(activeProjectId);
        void useVideoCardsStore.getState().loadCards(activeProjectId);
    }, [activeProjectId, bridgeOnline]);

    useEffect(() => {
        if (!panelOpen || autoConnectRef.current || agentEnabled || agentConnected) return;
        autoConnectRef.current = true;
        if (agentToken.trim()) {
            connectAgent({ silent: true });
            return;
        }
        const endpoint = (agentUrl || "http://127.0.0.1:17371").trim().replace(/\/$/, "");
        void discoverAgentConfig(endpoint).then((discovered) => {
            if (!discovered?.token) return;
            const current = useAgentStore.getState();
            if (current.enabled || current.connected) return;
            setAgentState({ url: (discovered.url || endpoint).trim().replace(/\/$/, ""), token: discovered.token });
            useAgentStore.getState().connectAgent({ silent: true });
        });
    }, [agentConnected, agentEnabled, agentToken, agentUrl, connectAgent, panelOpen, setAgentState]);

    return (
        <>
            {!hideHeader ? (
                <header className="sticky top-0 z-20 h-16 shrink-0 border-b border-stone-200 bg-background/92 backdrop-blur-xl dark:border-stone-800">
                    <div className="mx-auto flex h-full max-w-[1680px] items-stretch justify-between gap-3 px-4 lg:gap-4 lg:px-6 xl:px-8">
                        <div className="flex min-w-0 items-center">
                            <Link
                                to="/"
                                className="flex h-full shrink-0 items-center gap-2 whitespace-nowrap text-stone-950 transition hover:text-stone-600 dark:text-stone-100 dark:hover:text-stone-300"
                            >
                                <span
                                    className="size-5 shrink-0 bg-current"
                                    style={{
                                        mask: "url(/logo.svg) center / contain no-repeat",
                                        WebkitMask: "url(/logo.svg) center / contain no-repeat",
                                    }}
                                />
                                <span className="text-[15px] font-semibold tracking-tight">{t("meta.title")}</span>
                            </Link>
                            {pro && <small className="ml-2 rounded border px-1.5 text-stone-500">超测服 · Pro</small>}
                            {pro && <Button type="text" size="small" icon={<GitBranch size={14} />} onClick={() => setBranchesOpen(true)}>分支入口</Button>}

                            <button
                                type="button"
                                className="ml-2.5 inline-flex size-8 shrink-0 items-center justify-center rounded-md text-stone-600 transition hover:bg-stone-100 hover:text-stone-950 lg:hidden dark:text-stone-300 dark:hover:bg-stone-800 dark:hover:text-white"
                                onClick={() => setMobileNavOpen(true)}
                                aria-label={t("topNav.openMenu")}
                                title={t("topNav.menu")}
                            >
                                <Menu className="size-5" />
                            </button>

                            <nav aria-label={t("topNav.navigation")} className="ml-5 hidden h-16 shrink-0 items-center gap-3.5 lg:flex xl:ml-8 xl:gap-5">
                                {primaryNavigationTools.map((tool) => {
                                    const Icon = tool.icon;
                                    const active = tool.slug === activeToolSlug;
                                    return (
                                        <Link
                                            key={tool.slug}
                                            to={`/${tool.slug}`}
                                            className={cn(
                                                "relative flex h-16 shrink-0 items-center gap-1.5 whitespace-nowrap text-[14px] leading-6 transition after:absolute after:inset-x-0 after:bottom-0 after:h-[2px]",
                                                active
                                                    ? "font-medium text-stone-950 after:bg-stone-950 dark:text-stone-100 dark:after:bg-stone-100"
                                                    : "text-stone-500 after:bg-transparent hover:text-stone-950 dark:text-stone-400 dark:hover:text-stone-100",
                                            )}
                                        >
                                            <Icon className="size-4 shrink-0" />
                                            <span>{t(`navigation.${tool.slug}`)}</span>
                                        </Link>
                                    );
                                })}

                                <Dropdown
                                    trigger={["click"]}
                                    placement="bottomLeft"
                                    menu={{
                                        items: secondaryMenuItems,
                                        selectedKeys: activeSecondaryTool ? [activeSecondaryTool.slug] : [],
                                    }}
                                >
                                    <button
                                        type="button"
                                        className={cn(
                                            "relative flex h-16 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap text-[14px] leading-6 transition after:absolute after:inset-x-0 after:bottom-0 after:h-[2px]",
                                            activeSecondaryTool
                                                ? "font-medium text-stone-950 after:bg-stone-950 dark:text-stone-100 dark:after:bg-stone-100"
                                                : "text-stone-500 after:bg-transparent hover:text-stone-950 dark:text-stone-400 dark:hover:text-stone-100",
                                        )}
                                    >
                                        <span>{activeSecondaryTool ? t(`navigation.${activeSecondaryTool.slug}`) : t("topNav.moreTools")}</span>
                                        <ChevronDown className="size-3.5 shrink-0 opacity-70" />
                                    </button>
                                </Dropdown>
                            </nav>
                        </div>

                        <div className="my-auto flex h-9 shrink-0 items-center justify-end gap-2 whitespace-nowrap">
                            <ProjectSwitcher showManageButton={false} />
                            <AnnotationsBadgeButton />
                            <UserStatusActions />
                        </div>
                    </div>
                </header>
            ) : null}

            <StudioUpdateBanner />
            {pro && <BranchLauncherDrawer open={branchesOpen} onClose={() => setBranchesOpen(false)} />}
            <MobileNavDrawer open={mobileNavOpen} activeToolSlug={activeToolSlug} onClose={() => setMobileNavOpen(false)} />
            {configOpen && <Suspense fallback={null}><AppConfigModal /></Suspense>}
        </>
    );
}

function StudioUpdateBanner() {
    const { i18n } = useTranslation();
    const isZh = (i18n.resolvedLanguage || "zh-CN").startsWith("zh");

    const bridgeOnline = useStudioStore((s) => s.bridgeOnline);
    const updateStatus = useStudioStore((s) => s.updateStatus);
    const updatingStudio = useStudioStore((s) => s.updatingStudio);
    const checkingUpdate = useStudioStore((s) => s.checkingUpdate);
    const updateActionError = useStudioStore((s) => s.updateActionError);
    const updateDismissedCommit = useStudioStore((s) => s.updateDismissedCommit);
    const startUpdate = useStudioStore((s) => s.startUpdate);
    const checkUpdate = useStudioStore((s) => s.checkUpdate);
    const dismissUpdateNotice = useStudioStore((s) => s.dismissUpdateNotice);

    const isUpdating = updatingStudio || updateStatus?.state === "updating";
    const errorMsg = updateActionError || (updateStatus?.state === "failed" ? updateStatus.message : null);
    const hasPendingUpdate = Boolean(
        bridgeOnline &&
            updateStatus?.supported &&
            updateStatus.hasUpdate &&
            updateStatus.remoteCommit &&
            updateStatus.remoteCommit !== updateDismissedCommit,
    );

    if (!isUpdating && !errorMsg && !hasPendingUpdate) {
        return null;
    }

    if (isUpdating) {
        return (
            <div className="shrink-0 border-b border-emerald-200 bg-emerald-50/90 px-4 py-2 text-xs text-emerald-950 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-100">
                <div className="mx-auto flex max-w-[1680px] items-center justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-2">
                        <Loader2 className="size-3.5 shrink-0 animate-spin text-emerald-600 dark:text-emerald-400" />
                        <span className="truncate font-medium">
                            {updateStatus?.message ||
                                (isZh
                                    ? "正在更新并重启工作台（界面、后台与技能一并升级，不删作品与配置）..."
                                    : "Updating workbench and restarting services (all creative projects are preserved)...")}
                        </span>
                    </div>
                </div>
            </div>
        );
    }

    if (errorMsg) {
        return (
            <div className="shrink-0 border-b border-amber-200 bg-amber-50/95 px-4 py-2 text-xs text-amber-950 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-100">
                <div className="mx-auto flex max-w-[1680px] flex-wrap items-center justify-between gap-2">
                    <span className="min-w-0 font-medium">{errorMsg}</span>
                    <div className="flex shrink-0 items-center gap-1.5">
                        <Button
                            size="small"
                            icon={<RefreshCw className={cn("size-3", checkingUpdate && "animate-spin")} />}
                            loading={checkingUpdate}
                            onClick={() => void checkUpdate(true)}
                        >
                            {isZh ? "重试检查" : "Retry"}
                        </Button>
                        <Button size="small" type="text" onClick={dismissUpdateNotice}>
                            {isZh ? "关闭" : "Dismiss"}
                        </Button>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div className="shrink-0 border-b border-sky-200 bg-sky-50/90 px-4 py-2 text-xs text-sky-950 dark:border-sky-900/60 dark:bg-sky-950/40 dark:text-sky-100">
            <div className="mx-auto flex max-w-[1680px] flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                    <ArrowUpCircle className="size-3.5 shrink-0 text-sky-600 dark:text-sky-400" />
                    <span className="font-medium">
                        {isZh
                            ? "发现工作台新版本（将一并升级界面、后台与技能，不删你的任何作品）"
                            : "A new studio update is available (updates UI, services, and skills without touching your projects)"}
                    </span>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                    {updateStatus?.canAutoRestart ? (
                        <Button size="small" type="primary" onClick={() => void startUpdate()}>
                            {isZh ? "一键更新并重启" : "Update & Restart"}
                        </Button>
                    ) : (
                        <span className="text-[11px] text-sky-800 dark:text-sky-200">
                            {isZh
                                ? "请让 AI 助手运行 node scripts/studio.mjs update --force-stop --restart"
                                : "Run node scripts/studio.mjs update --force-stop --restart"}
                        </span>
                    )}
                    <Button size="small" type="text" onClick={dismissUpdateNotice}>
                        {isZh ? "稍后" : "Later"}
                    </Button>
                </div>
            </div>
        </div>
    );
}
