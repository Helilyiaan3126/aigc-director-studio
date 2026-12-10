import { useEffect, useId, useRef, useState } from "react";

export interface CommandPaletteCanvasItem { id: string; title: string; nodeCount?: number; }
export interface CommandPaletteNodeItem { id: string; title: string; type: string; roleLabel?: string; previewText?: string; }
export interface CommandPaletteShotItem { cardId: string; shotId: string; title?: string; status?: string; nodeId?: string; }
export interface CommandPaletteAnnotationItem { id: string; seq: number; summary: string; status: string; author?: string; canvasId?: string; targetNodeId?: string; }
export interface CanvasCommandPaletteProps {
    open: boolean;
    onClose: () => void;
    nodes: CommandPaletteNodeItem[];
    shots: CommandPaletteShotItem[];
    annotations: CommandPaletteAnnotationItem[];
    canvases: CommandPaletteCanvasItem[];
    activeCanvasId?: string | null;
    onSelectNode: (nodeId: string) => void;
    onSelectShot: (shot: CommandPaletteShotItem) => void;
    onSelectAnnotation: (annotationId: string) => void;
    onSelectCanvas: (canvasId: string) => void;
}

export function CanvasCommandPalette(props: CanvasCommandPaletteProps) {
    return props.open ? <PaletteDialog {...props} /> : null;
}

function PaletteDialog({ nodes, shots, annotations, canvases, activeCanvasId, onClose, onSelectNode,
    onSelectShot, onSelectAnnotation, onSelectCanvas }: CanvasCommandPaletteProps) {
    const dialog = useRef<HTMLDialogElement>(null);
    const selected = useRef<HTMLButtonElement>(null);
    const listId = useId();
    const [query, setQuery] = useState("");
    const [index, setIndex] = useState(0);
    const needle = query.trim().toLowerCase();
    const rows = [
        ...nodes.map(n => ({ group: "节点", id: n.id, title: n.title || n.id, detail: [n.roleLabel, n.type, n.previewText].filter(Boolean).join(" · "), select: () => onSelectNode(n.id) })),
        ...shots.map(s => ({ group: "镜头卡", id: s.cardId, title: [s.shotId, s.title].filter(Boolean).join(" "), detail: s.status, select: () => onSelectShot(s) })),
        ...annotations.map(a => ({ group: "批注", id: a.id, title: `#${a.seq} ${a.summary}`, detail: [a.author, a.status].filter(Boolean).join(" · "), select: () => onSelectAnnotation(a.id) })),
        ...canvases.map(c => ({ group: "画布", id: c.id, title: c.title || c.id, detail: [c.id === activeCanvasId && "当前画布", c.nodeCount != null && `${c.nodeCount} 个节点`].filter(Boolean).join(" · "), select: () => onSelectCanvas(c.id) })),
    ].filter(row => [row.group, row.title, row.detail, row.id].join(" ").toLowerCase().includes(needle));
    const active = Math.min(index, rows.length - 1);

    useEffect(() => {
        const element = dialog.current;
        element?.showModal();
        return () => element?.close();
    }, []);
    useEffect(() => {
        selected.current?.scrollIntoView({ block: "nearest" });
    }, [active, query]);

    function choose(position: number) {
        const row = rows[position];
        if (row) {
            onClose();
            row.select();
        }
    }

    return (
        <dialog ref={dialog} aria-label="画布命令面板" onCancel={e => { e.preventDefault(); onClose(); }}
            onClick={e => { if (e.target === dialog.current) onClose(); }}
            className="fixed inset-x-0 top-[15vh] mx-auto w-[min(32rem,92vw)] rounded-xl border border-stone-400/30 bg-[#F4F2ED] p-0 text-stone-900 shadow-xl backdrop:bg-black/35 dark:bg-[#181715] dark:text-stone-100">
            <div className="p-2">
                <input autoFocus role="combobox" aria-label="搜索工作台" aria-autocomplete="list" aria-expanded
                    aria-controls={listId} aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
                    value={query} placeholder="搜索节点、镜头卡、批注、画布…" className="w-full border-b border-stone-400/30 bg-transparent px-3 py-3 text-sm outline-none"
                    onChange={e => { setQuery(e.target.value); setIndex(0); }}
                    onKeyDown={e => {
                        if (e.nativeEvent.isComposing) return;
                        if (e.key === "Enter") {
                            e.preventDefault();
                            choose(active);
                        } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                            e.preventDefault();
                            if (rows.length) setIndex((active + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length);
                        }
                    }} />
                <div id={listId} role="listbox" aria-label="搜索结果" className="max-h-[55vh] overflow-y-auto">
                    {rows.map((row, i) => (
                        <div key={row.group + row.id} role="presentation">
                            {row.group !== rows[i - 1]?.group && <div className="px-3 pb-1 pt-3 text-xs text-stone-500">{row.group}</div>}
                            <button type="button" role="option" tabIndex={-1} aria-selected={active === i}
                                id={`${listId}-${i}`} ref={active === i ? selected : undefined}
                                onMouseDown={e => e.preventDefault()} onClick={() => choose(i)}
                                className="flex w-full items-baseline gap-3 rounded-md px-3 py-2 text-left text-sm hover:bg-stone-400/10 aria-selected:bg-stone-400/20">
                                <span className="min-w-0 flex-1 truncate">{row.title}</span>
                                <span className="max-w-[45%] truncate text-xs opacity-65">{row.detail}</span>
                            </button>
                        </div>
                    ))}
                </div>
                {!rows.length && <p role="status" className="m-0 px-3 py-5 text-sm opacity-65">没有匹配结果</p>}
            </div>
        </dialog>
    );
}
