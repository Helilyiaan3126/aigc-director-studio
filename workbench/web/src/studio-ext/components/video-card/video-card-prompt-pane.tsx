import { useState, type ComponentProps } from "react";
import { Input } from "antd";
import { SchemaParamControls } from "./schema-param-controls";
import { VideoCardModelPicker } from "./video-card-model-picker";

type PromptPaneProps = {
    cardId: string;
    promptPrimary: string;
    promptZhNote: string;
    onPromptChange: (value: string) => void;
    onNoteChange: (value: string) => void;
    model: ComponentProps<typeof VideoCardModelPicker>;
    workflow: ComponentProps<typeof SchemaParamControls>;
};

export function VideoCardPromptPane({ cardId, promptPrimary, promptZhNote, onPromptChange, onNoteChange, model, workflow }: PromptPaneProps) {
    const language = workflow.schema?.hints?.promptLanguage;
    const [noteOpen, setNoteOpen] = useState(() => Boolean(promptZhNote.trim()));
    return (
        <div className="flex h-full min-h-0 flex-col">
            <div className="thin-scrollbar min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
                <label className="block space-y-1.5 text-xs font-semibold">
                    <span>生成正文</span>
                    {language && <span className="ml-2 font-normal text-muted-foreground">推荐{language === "en" ? "英文" : language === "zh" ? "中文" : "不限"}</span>}
                    <Input.TextArea autoSize={{ minRows: 8, maxRows: 22 }} data-card-id={cardId}
                        data-annotation-field="promptPrimary" value={promptPrimary}
                        onChange={e => onPromptChange(e.target.value)} />
                </label>
                <details open={noteOpen} onToggle={event => setNoteOpen(event.currentTarget.open)}>
                    <summary className="cursor-pointer text-xs font-medium">中文对照 / 导演备注</summary>
                    <Input.TextArea aria-label="中文对照 / 导演备注" className="mt-2" autoSize={{ minRows: 3, maxRows: 12 }}
                        data-card-id={cardId} data-annotation-field="promptZhNote" value={promptZhNote}
                        onChange={e => onNoteChange(e.target.value)} />
                </details>
            </div>
            <div className="thin-scrollbar shrink-0 space-y-2 overflow-y-auto border-t p-4 lg:max-h-[55%]">
                <div className="text-xs font-semibold">模型选择</div>
                <VideoCardModelPicker {...model} />
                <details open>
                    <summary className="cursor-pointer text-xs font-medium">工作流参数</summary>
                    <div className="pt-2"><SchemaParamControls {...workflow} /></div>
                </details>
            </div>
        </div>
    );
}
