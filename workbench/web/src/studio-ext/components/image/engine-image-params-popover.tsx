import { Button, Popover } from "antd";
import { Settings2 } from "lucide-react";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import { defaultParamsForSchema, extractEngineProfileId } from "@/studio-ext/schema-helpers";
import { useEngineProfilesStore } from "@/studio-ext/stores/use-engine-profiles-store";
import { SchemaParamControls } from "../video-card/schema-param-controls";

export function EngineImageSettingsPopover({ model, params, prompt, onChange, onOpenChange, compact = false }: {
    model: string;
    params?: Record<string, unknown>;
    prompt: string;
    onChange: (params: Record<string, unknown>) => void;
    onOpenChange?: (open: boolean) => void;
    compact?: boolean;
}) {
    const schema = useEngineProfilesStore((state) => state.getProfile(extractEngineProfileId(model)));
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    return (
        <Popover
            trigger="click"
            onOpenChange={onOpenChange}
            placement={compact ? "topRight" : "topLeft"}
            getPopupContainer={() => document.body}
            styles={{ root: { zIndex: 1200 }, container: { background: theme.toolbar.panel, color: theme.node.text } }}
            content={
                <div className="max-h-[55dvh] w-72 max-w-[calc(100vw-48px)] overflow-y-auto" data-canvas-no-zoom onWheel={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}>
                    {schema ? (
                        <SchemaParamControls schema={schema} params={{ ...defaultParamsForSchema(schema), ...params }} promptPrimary={prompt} promptZhNote="" onChange={onChange} compact />
                    ) : "工作流参数暂不可用"}
                </div>
            }
        >
            <Button type="text" size="small" style={{ color: theme.node.text }}
                className={compact ? "canvas-compact-control !h-10 !w-full !justify-start !rounded-lg !px-2" : "!h-8 !rounded-full !px-2.5"}
                icon={<Settings2 className="size-3.5" />}>
                工作流参数
            </Button>
        </Popover>
    );
}
