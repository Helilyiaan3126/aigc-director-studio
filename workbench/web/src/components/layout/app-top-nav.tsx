import { ChevronDown, Menu } from "lucide-react";
import { Dropdown, type MenuProps } from "antd";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";

import {
    navigationTools,
    primaryNavigationTools,
    secondaryNavigationTools,
    type NavigationToolSlug,
} from "@/constant/navigation-tools";
import { AppConfigModal } from "@/components/layout/app-config-modal";
import { MobileNavDrawer } from "@/components/layout/mobile-nav-drawer";
import { UserStatusActions } from "@/components/layout/user-status-actions";
import { cn } from "@/lib/utils";
import { useEffect, useRef, useState } from "react";
import { discoverAgentConfig } from "@/services/api/canvas-agent";
import { useAgentStore } from "@/stores/use-agent-store";
import { AnnotationsBadgeButton } from "@/studio-ext/components/annotations/annotations-drawer";
import { ProjectSwitcher } from "@/studio-ext/components/project-switcher";
import { useEngineProfilesStore } from "@/studio-ext/stores/use-engine-profiles-store";
import { useProjectAssetsStore } from "@/studio-ext/stores/use-project-assets-store";
import { useStudioStore } from "@/studio-ext/stores/use-studio-store";
import { useVideoCardsStore } from "@/studio-ext/stores/use-video-cards-store";

export function AppTopNav() {
    const { t } = useTranslation();
    const { pathname } = useLocation();
    const navigate = useNavigate();
    const [mobileNavOpen, setMobileNavOpen] = useState(false);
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
    const slug = pathname.split("/").filter(Boolean)[0];
    const activeToolSlug = navigationTools.some((tool) => tool.slug === slug) ? (slug as NavigationToolSlug) : undefined;
    const activeSecondaryTool = secondaryNavigationTools.find((tool) => tool.slug === activeToolSlug);

    const secondaryMenuItems: MenuProps["items"] = secondaryNavigationTools.map((tool) => {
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

            <MobileNavDrawer open={mobileNavOpen} activeToolSlug={activeToolSlug} onClose={() => setMobileNavOpen(false)} />
            <AppConfigModal />
        </>
    );
}
