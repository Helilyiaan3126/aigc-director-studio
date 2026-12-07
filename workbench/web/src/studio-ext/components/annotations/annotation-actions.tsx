import { useState } from "react";
import { App, Button, Popconfirm } from "antd";
import { Check, Copy, LocateFixed, RotateCcw, Trash2 } from "lucide-react";
import { useAnnotationsStore } from "../../stores/use-annotations-store";
import type { WorkbenchAnnotation } from "../../types";
import { buildAnnotationDispatchCommand, isAnnotationDone, resolveAnnotationLane, type AnnotationLane } from "../../utils/annotation-commands";
import { copyTextToClipboard } from "../../utils/clipboard";

export function AnnotationActions({ projectId, annotation, onLocate, lane, onDispatched }: {
    projectId: string;
    annotation: WorkbenchAnnotation;
    lane?: AnnotationLane;
    onDispatched?: () => void;
    onLocate?: () => void;
}) {
    const { message } = App.useApp();
    const update = useAnnotationsStore(s => s.updateAnnotation);
    const remove = useAnnotationsStore(s => s.deleteAnnotation);
    const [busy, setBusy] = useState(false);
    const { id, status } = annotation;
    const done = isAnnotationDone(status);
    const label = done ? "重新打开" : "标记完成";
    const perform = async (action: () => Promise<void>) => {
        setBusy(true);
        try {
            await action();
        } catch (error) {
            message.error(error instanceof Error ? error.message : "批注操作失败");
        } finally {
            setBusy(false);
        }
    };
    return (
        <div className="mt-2 flex flex-wrap items-center gap-1 border-t border-stone-200/70 pt-2 tabular-nums dark:border-stone-800">
            {onLocate && <Button size="small" icon={<LocateFixed size={12} />} onClick={onLocate}>定位</Button>}
            <Button size="small" aria-label={`复制批注 #${id} 口令`} icon={<Copy size={12} />} disabled={busy}
                onClick={() => void perform(async () => {
                    await copyTextToClipboard(buildAnnotationDispatchCommand([id], { lane: resolveAnnotationLane(annotation, lane), selectedOnly: true }));
                    onDispatched?.();
                    message.success(`已复制 #${id} 口令`);
                })}>复制口令</Button>
            <Button size="small" aria-label={`${label} #${id}`} loading={busy}
                icon={done ? <RotateCcw size={12} /> : <Check size={12} />}
                onClick={() => void perform(async () => {
                    await update(projectId, id, { status: done ? "pending" : "resolved" });
                })}>{label}</Button>
            <Popconfirm title={`确认删除批注 #${id}？`} okText="删除" cancelText="取消" okButtonProps={{ danger: true }}
                onConfirm={() => perform(() => remove(projectId, id))}>
                <Button size="small" type="text" danger disabled={busy} aria-label={`删除批注 #${id}`} icon={<Trash2 size={12} />} />
            </Popconfirm>
        </div>
    );
}
