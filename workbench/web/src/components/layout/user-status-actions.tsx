import type { CSSProperties } from "react";
import { Dropdown, Tooltip, type MenuProps } from "antd";
import { FolderKanban, Globe, Keyboard, MoreHorizontal, Puzzle, Settings2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { AnimatedThemeToggler } from "@/components/ui/animated-theme-toggler";
import { changeAppLocale, type AppLocale } from "@/i18n";
import { canvasThemes } from "@/lib/canvas-theme";
import { useConfigStore } from "@/stores/use-config-store";
import { useThemeStore } from "@/stores/use-theme-store";

type UserStatusActionsProps = {
    showConfig?: boolean;
    variant?: "default" | "canvas";
    onOpenShortcuts?: () => void;
    onOpenPlugins?: () => void;
};

export function UserStatusActions({ showConfig = true, variant = "default", onOpenShortcuts, onOpenPlugins }: UserStatusActionsProps) {
    const { i18n, t } = useTranslation();
    const navigate = useNavigate();
    const theme = useThemeStore((state) => state.theme);
    const setTheme = useThemeStore((state) => state.setTheme);
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);
    const canvasTheme = canvasThemes[theme];
    const naturalIconClass =
        "inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-stone-600 transition-colors hover:bg-black/5 hover:text-stone-950 dark:text-stone-300 dark:hover:bg-white/10 dark:hover:text-white [&_svg]:size-4";
    const iconStyle: CSSProperties | undefined = variant === "canvas" ? { color: canvasTheme.node.text } : undefined;
    const locale = i18n.resolvedLanguage as AppLocale;
    const nextLocale = locale === "zh-CN" ? "en-US" : "zh-CN";
    const languageLabel = t("topNav.switchLanguage", { language: t(nextLocale === "zh-CN" ? "locale.zhCN" : "locale.enUS") });

    if (variant === "canvas") {
        const menuItems: MenuProps["items"] = [];
        if (onOpenPlugins) {
            menuItems.push({
                key: "plugins",
                icon: <Puzzle className="size-4" />,
                label: t("topNav.plugins"),
                onClick: onOpenPlugins,
            });
        }
        if (onOpenShortcuts) {
            menuItems.push({
                key: "shortcuts",
                icon: <Keyboard className="size-4" />,
                label: t("topNav.shortcuts"),
                onClick: onOpenShortcuts,
            });
        }
        if (menuItems.length > 0) {
            menuItems.push({ type: "divider" });
        }
        menuItems.push({
            key: "language",
            icon: <Globe className="size-4" />,
            label: languageLabel,
            onClick: () => void changeAppLocale(nextLocale),
        });
        if (showConfig) {
            menuItems.push({
                key: "config",
                icon: <Settings2 className="size-4" />,
                label: t("navigation.config"),
                onClick: () => openConfigDialog(false),
            });
        }
        menuItems.push({
            key: "projects",
            icon: <FolderKanban className="size-4" />,
            label: t("topNav.projectsOverview"),
            onClick: () => navigate("/projects"),
        });

        return (
            <div className="inline-flex shrink-0 items-center gap-1">
                <AnimatedThemeToggler
                    theme={theme}
                    onThemeChange={setTheme}
                    className={naturalIconClass}
                    style={iconStyle}
                    aria-label={t(theme === "dark" ? "topNav.lightTheme" : "topNav.darkTheme")}
                    title={t(theme === "dark" ? "topNav.lightTheme" : "topNav.darkTheme")}
                />
                <Dropdown trigger={["click"]} placement="bottomRight" menu={{ items: menuItems }}>
                    <button
                        type="button"
                        className={naturalIconClass}
                        style={iconStyle}
                        aria-label={t("topNav.moreActions")}
                        title={t("topNav.moreActions")}
                    >
                        <MoreHorizontal className="size-4" />
                    </button>
                </Dropdown>
            </div>
        );
    }

    return (
        <div className="inline-flex shrink-0 items-center gap-1">
            <Tooltip title={languageLabel} mouseEnterDelay={0.2}>
                <button
                    type="button"
                    className={`${naturalIconClass} text-[11px] font-semibold tracking-tight`}
                    onClick={() => void changeAppLocale(nextLocale)}
                    aria-label={languageLabel}
                >
                    {locale === "zh-CN" ? "中" : "EN"}
                </button>
            </Tooltip>
            <AnimatedThemeToggler
                theme={theme}
                onThemeChange={setTheme}
                className={naturalIconClass}
                aria-label={t(theme === "dark" ? "topNav.lightTheme" : "topNav.darkTheme")}
                title={t(theme === "dark" ? "topNav.lightTheme" : "topNav.darkTheme")}
            />
        </div>
    );
}
