import { useEffect, useId, useRef, useState } from "react";

export interface CollabPeerItem {
    clientId: string;
    author: string;
    canvasId?: string | null;
    view?: string;
}

export interface CollabPresencePillProps {
    authorName: string;
    onChangeAuthorName: (next: string) => void;
    peers: CollabPeerItem[];
    selfClientId: string;
    activeCanvasId?: string | null;
    canvasTitleById?: Record<string, string>;
}

export function CollabPresencePill({ authorName, onChangeAuthorName, peers, selfClientId, activeCanvasId,
    canvasTitleById }: CollabPresencePillProps) {
    const [open, setOpen] = useState(false);
    const [draft, setDraft] = useState(authorName);
    const root = useRef<HTMLDivElement>(null);
    const trigger = useRef<HTMLButtonElement>(null);
    const popoverId = useId();
    const others = peers.filter(p => p.clientId !== selfClientId);

    useEffect(() => {
        if (!open) return;
        function outside(event: MouseEvent) {
            if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
        }
        document.addEventListener("click", outside);
        return () => document.removeEventListener("click", outside);
    }, [open]);

    function save() {
        const name = draft.trim();
        if (name && name !== authorName) onChangeAuthorName(name);
        setDraft(name || authorName);
    }

    return (
        <div ref={root} className="relative shrink-0" onKeyDown={e => {
            if (open && e.key === "Escape" && !e.nativeEvent.isComposing) {
                e.stopPropagation();
                trigger.current?.focus();
                setOpen(false);
            }
        }} onBlur={e => {
            if (e.relatedTarget instanceof Node && !root.current?.contains(e.relatedTarget)) setOpen(false);
        }}>
            <button type="button" ref={trigger} aria-expanded={open} aria-controls={open ? popoverId : undefined}
                aria-label={`${authorName || "我"}，编辑昵称${others.length ? `，另有 ${others.length} 人在线` : ""}`}
                onClick={() => { setDraft(authorName); setOpen(!open); }}
                className="inline-flex h-7 items-center gap-1.5 rounded-full border border-stone-400/35 px-2 text-xs font-medium hover:bg-stone-400/10">
                <span>{Array.from(authorName.trim() || "我").slice(0, 3).join("")}</span>
                {others.length > 0 && <span aria-hidden className="flex items-center -space-x-0.5">
                    {others.slice(0, 3).map(peer => (
                        <span key={peer.clientId} title={peer.author} className="grid size-4 place-items-center rounded-full bg-stone-200 text-[9px] text-stone-700 dark:bg-stone-700 dark:text-stone-200">
                            {Array.from(peer.author.trim())[0] || "客"}
                        </span>
                    ))}
                    {others.length > 3 && <span className="pl-1 text-[10px]">+{others.length - 3}</span>}
                </span>}
            </button>
            {open && <div id={popoverId} className="absolute right-0 top-full z-50 mt-2 w-60 rounded-xl border border-stone-400/30 bg-[#F4F2ED] p-3 text-stone-900 shadow-lg dark:bg-[#181715] dark:text-stone-100">
                <label className="grid gap-1 text-xs">我的昵称
                    <input autoFocus value={draft} onChange={e => setDraft(e.target.value)} onBlur={save}
                        onKeyDown={e => {
                            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                                e.preventDefault();
                                trigger.current?.focus();
                            }
                        }}
                        className="w-full rounded-md border border-stone-400/40 bg-transparent px-2 py-1.5 text-sm" />
                </label>
                {others.length > 0 && <ul aria-label="在线成员" className="m-0 mt-3 grid list-none gap-2 border-t border-stone-400/25 px-0 pt-2">
                    {others.map(peer => (
                        <li key={peer.clientId} className="flex items-center justify-between gap-2 text-xs">
                            <span className="truncate">{peer.author || "访客"}</span>
                            <span className="max-w-[60%] truncate opacity-65">{peer.canvasId
                                ? peer.canvasId === activeCanvasId ? "当前画布" : canvasTitleById?.[peer.canvasId] || "其他画布"
                                : peer.view || "工作台"}</span>
                        </li>
                    ))}
                </ul>}
            </div>}
        </div>
    );
}
