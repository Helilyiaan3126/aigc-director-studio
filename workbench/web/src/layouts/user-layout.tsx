import type { ReactNode } from "react";

import { AgentPanel } from "@/components/agent/agent-panel";
import { AppTopNav } from "@/components/layout/app-top-nav";
import { AnnotationsDrawer } from "@/studio-ext/components/annotations/annotations-drawer";
import { GlobalWorkbenchContextMenu } from "@/studio-ext/components/annotations/workbench-context-menu";
import { StudioBridgeRealtimeBridge } from "@/studio-ext/hooks/use-bridge-events";

export default function UserLayout({ children }: { children: ReactNode }) {
    return (
        <div className="flex h-dvh overflow-hidden bg-background text-foreground">
            <StudioBridgeRealtimeBridge />
            <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
                <AppTopNav />
                <div className="min-h-0 flex-1 overflow-hidden">{children}</div>
            </div>
            <AgentPanel />
            <GlobalWorkbenchContextMenu />
            <AnnotationsDrawer />
        </div>
    );
}
