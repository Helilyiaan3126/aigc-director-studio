import { useStudioStore } from "@/studio-ext/stores/use-studio-store";
import { Drawer } from "antd";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";

import {
    primaryNavigationTools,
    secondaryNavigationTools,
    type NavigationToolSlug,
} from "@/constant/navigation-tools";
import { cn } from "@/lib/utils";

type MobileNavDrawerProps = {
    open: boolean;
    activeToolSlug?: NavigationToolSlug;
    onClose: () => void;
};

export function MobileNavDrawer({ open, activeToolSlug, onClose }: MobileNavDrawerProps) {
    const pro = useStudioStore(s => s.edition === "pro");
    const { t } = useTranslation();

    const renderGroup = (
        label: string,
        tools: readonly { readonly slug: NavigationToolSlug; readonly icon: (typeof primaryNavigationTools)[number]["icon"] }[],
    ) => (
        <div className="space-y-1">
            <div className="px-3 pb-1 text-[11px] font-medium uppercase tracking-wider text-stone-400 dark:text-stone-500">
                {label}
            </div>
            {tools.map((tool) => {
                const Icon = tool.icon;
                const active = tool.slug === activeToolSlug;
                return (
                    <Link
                        key={tool.slug}
                        to={`/${tool.slug}`}
                        onClick={onClose}
                        className={cn(
                            "flex items-center gap-3 rounded-lg px-3 py-2.5 text-[15px] transition",
                            active
                                ? "bg-stone-100 font-medium text-stone-950 dark:bg-stone-800 dark:text-stone-100"
                                : "text-stone-600 hover:bg-stone-100 hover:text-stone-950 dark:text-stone-300 dark:hover:bg-stone-800 dark:hover:text-stone-100",
                        )}
                    >
                        <Icon className="size-4 shrink-0" />
                        <span>{t(`navigation.${tool.slug}`)}</span>
                    </Link>
                );
            })}
        </div>
    );

    return (
        <Drawer title={t("topNav.navigation")} placement="left" size={280} open={open} onClose={onClose} className="lg:hidden">
            <div className="space-y-5">
                {renderGroup(t("topNav.workspace"), primaryNavigationTools)}
                <div className="border-t border-stone-200 dark:border-stone-800" />
                {pro && <small>超测服 · Pro</small>}
                {renderGroup(t("topNav.moreTools"), secondaryNavigationTools.filter(t => pro || t.slug !== "workflows"))}
            </div>
        </Drawer>
    );
}
