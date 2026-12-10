import { AnnotationActions } from "./annotation-actions";
import { useEffect, useState } from "react";
import { App, Button, Checkbox, Drawer, Empty, Segmented, Tag, Tooltip } from "antd";
import { ChevronDown, ChevronUp, Copy, MessageSquareText, Pin } from "lucide-react";
import { useLocation, useNavigate } from "react-router-dom";

import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import { getAuthorName } from "../../collab-identity";
import { studioApi } from "../../api";
import { useAnnotationsStore } from "../../stores/use-annotations-store";
import { useStudioStore } from "../../stores/use-studio-store";
import type { WorkbenchAnnotation } from "../../types";
import { buildAnnotationDispatchCommand, describeAnnotationAnchor, getAnnotationLaneMeta, resolveAnnotationLane, type AnnotationLane, isAnnotationDone, isAnnotationOpen } from "../../utils/annotation-commands";
import { copyTextToClipboard } from "../../utils/clipboard";

type BadgeProps = {
    canvasId?: string;
    showPinToggle?: boolean;
};

export function AnnotationsBadgeButton({ canvasId, showPinToggle = false }: BadgeProps) {
    const theme = canvasThemes[useThemeStore((s) => s.theme)];
    const bridgeOnline = useStudioStore((s) => s.bridgeOnline);
    const activeProjectId = useStudioStore((s) => s.activeProjectId);
    const annotations = useAnnotationsStore((s) => s.annotations);
    const setDrawerOpen = useAnnotationsStore((s) => s.setDrawerOpen);
    const pinMode = useAnnotationsStore((s) => s.pinMode);
    const setPinMode = useAnnotationsStore((s) => s.setPinMode);

    if (!bridgeOnline || !activeProjectId) return null;

    const activeCount = annotations.filter(
        (item) =>
            isAnnotationOpen(item.status) &&
            (!canvasId || !item.canvasId || item.canvasId === canvasId),
    ).length;

    return (
        <div className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap">
            {showPinToggle ? (
                <Tooltip title={pinMode ? "退出图钉模式 (Esc)" : "进入图钉模式，左键直接批注 (C)"}>
                    <button
                        type="button"
                        onClick={() => setPinMode(!pinMode)}
                        className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 text-xs font-medium transition hover:bg-black/5 dark:hover:bg-white/10"
                        style={{
                            color: pinMode ? "#ef4444" : theme.node.text,
                            background: pinMode ? theme.toolbar.activeBg : "transparent",
                        }}
                    >
                        <Pin className="size-3.5 shrink-0" />
                        <span className="hidden whitespace-nowrap sm:inline">{pinMode ? "批注中" : "图钉"}</span>
                    </button>
                </Tooltip>
            ) : null}
            <button
                type="button"
                onClick={() => setDrawerOpen(true)}
                className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-xs font-medium transition hover:bg-black/5 dark:hover:bg-white/10"
                style={{ color: theme.node.text }}
                title="查看并管理批注"
            >
                <MessageSquareText className="size-3.5 shrink-0" />
                <span className="whitespace-nowrap">未处理批注</span>
                <span
                    className={`inline-flex min-w-5 shrink-0 items-center justify-center rounded-full px-1.5 py-0.5 text-[11px] font-semibold leading-none tabular-nums ${
                        activeCount > 0 ? "bg-red-500 text-white" : "opacity-60"
                    }`}
                >
                    {activeCount}
                </span>
            </button>
        </div>
    );
}

function isLongText(text: string): boolean {
    if (text.length > 96) return true;
    const lineBreaks = text.match(/\n/g)?.length ?? 0;
    return lineBreaks >= 3;
}

function CollapsibleText({
    text,
    prefix,
    className,
    toggleClassName,
}: {
    text: string;
    prefix?: string;
    className?: string;
    toggleClassName?: string;
}) {
    const [expanded, setExpanded] = useState(false);
    const collapsible = isLongText(text);

    return (
        <div>
            <div className={`${className || ""} whitespace-pre-wrap break-words leading-relaxed ${collapsible && !expanded ? "line-clamp-3" : ""}`}>
                {prefix ? <span className="font-semibold">{prefix}</span> : null}
                {text}
            </div>
            {collapsible ? (
                <button
                    type="button"
                    onClick={() => setExpanded((prev) => !prev)}
                    className={`mt-1 inline-flex items-center gap-0.5 text-[11px] font-medium transition hover:underline ${
                        toggleClassName || "text-stone-600 dark:text-stone-300"
                    }`}
                >
                    {expanded ? (
                        <>
                            <span>收起</span>
                            <ChevronUp className="size-3" />
                        </>
                    ) : (
                        <>
                            <span>展开全文</span>
                            <ChevronDown className="size-3" />
                        </>
                    )}
                </button>
            ) : null}
        </div>
    );
}

export function AnnotationsDrawer() {
    const projectId = useStudioStore(s => s.activeProjectId);
    return projectId ? <ProjectDrawer key={projectId} activeProjectId={projectId} /> : null;
}

const lanes: AnnotationLane[] = ["image", "video", "general"];
type Dispatch = { lane: AnnotationLane; copiedAt: number };

function readRecord<T>(key: string): Record<string, T> {
    try {
        const data = JSON.parse(localStorage.getItem(key) || "{}");
        return data && typeof data === "object" && !Array.isArray(data) ? data : {};
    } catch {
        return {};
    }
}

function useProjectRecord<T>(key: string) {
    const [record, setRecord] = useState(() => readRecord<T>(key));
    useEffect(() => {
        const refresh = (event: StorageEvent) => {
            if (event.key === key || event.key === null) setRecord(readRecord<T>(key));
        };
        window.addEventListener("storage", refresh);
        return () => window.removeEventListener("storage", refresh);
    }, [key]);
    function save(entries: Record<string, T>) {
        const next = { ...readRecord<T>(key), ...entries };
        localStorage.setItem(key, JSON.stringify(next));
        setRecord(next);
    }
    return [record, save] as const;
}

function annotationCanvasId(ann: WorkbenchAnnotation) {
    return ann.canvasId || ("canvasId" in ann.anchor ? ann.anchor.canvasId : undefined);
}

export function useLocateAnnotation() {
    const navigate = useNavigate();
    const { pathname } = useLocation();
    return (ann: WorkbenchAnnotation) => {
        const state = useAnnotationsStore.getState();
        if (isAnnotationDone(ann.status)) state.setShowResolved(true);
        state.setFocusedAnnotationId(ann.id);
        const anchor = ann.anchor;
        const canvasId = annotationCanvasId(ann);
        if (canvasId) {
            state.requestLocate({ canvasId, nodeId: "nodeId" in anchor ? anchor.nodeId : undefined,
                ...(anchor.kind === "canvas_point" && { x: anchor.x, y: anchor.y }) });
            const route = `/canvas/${encodeURIComponent(canvasId)}`;
            if (pathname !== route) navigate(route);
        } else if ("cardId" in anchor && anchor.cardId) {
            navigate(`/video?card=${encodeURIComponent(anchor.cardId)}`);
        } else if (anchor.kind === "asset_file" || anchor.kind === "image_region") {
            navigate("/assets");
        } else if (anchor.kind === "card_slot") {
            navigate("/shots");
        }
        state.setDrawerOpen(false);
    };
}

export function AnnotationReplies({ projectId, annotation }: { projectId: string; annotation: WorkbenchAnnotation }) {
    const { message } = App.useApp();
    const [expanded, setExpanded] = useState(false);
    const [draft, setDraft] = useState("");
    const [sending, setSending] = useState(false);
    async function submit() {
        const text = draft.trim();
        if (!text || sending) return;
        setSending(true);
        try {
            await studioApi.replyAnnotation(projectId, annotation.id, text, getAuthorName());
            if (useStudioStore.getState().activeProjectId === projectId) {
                await useAnnotationsStore.getState().loadAnnotations(projectId);
            }
            setExpanded(false);
            setDraft("");
        } catch {
            message.error("回复发送失败，请重试");
        } finally {
            setSending(false);
        }
    }
    return <div className="mt-2 space-y-1 text-xs">
        {!!annotation.replies?.length && <div className="max-h-28 space-y-1 overflow-auto">
            {annotation.replies.map(reply => {
                const author = reply.author?.trim();
                const label = author && author !== "user" && author !== "agent" ? author
                    : reply.role === "agent" || author === "agent" ? "AI 助手" : "导演";
                return <p key={reply.id} className="m-0 whitespace-pre-wrap break-words">
                    <span className="mr-2 font-medium opacity-70">{label}</span>{reply.message}
                </p>;
            })}
        </div>}
        {expanded ? <input autoFocus aria-label="批注回复" placeholder="输入回复，回车发送" value={draft}
            className="w-full rounded border border-stone-400/40 bg-transparent px-2 py-1" disabled={sending}
            onChange={e => setDraft(e.target.value)} onKeyDown={e => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Enter" || e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    if (e.key === "Enter") void submit();
                    else setExpanded(false);
                }
            }} /> : <button type="button" className="rounded px-1 py-0.5 opacity-70 hover:underline" onClick={() => setExpanded(true)}>回复</button>}
    </div>;
}

function ProjectDrawer({ activeProjectId }: { activeProjectId: string }) {
    const { message } = App.useApp();
    const handleLocate = useLocateAnnotation();
    const { pathname } = useLocation();
    const annotations = useAnnotationsStore((s) => s.annotations).filter(item => item.projectId === activeProjectId);
    const drawerOpen = useAnnotationsStore((s) => s.drawerOpen);
    const setDrawerOpen = useAnnotationsStore((s) => s.setDrawerOpen);
    const [canvasOnly, setCanvasOnly] = useState(false);
    const [authorFilter, setAuthorFilter] = useState("");
    const canvasId = pathname.match(/^\/canvas\/([^/]+)\/?$/)?.[1];
    const authors = [...new Set(annotations.map(a => a.author?.trim()).filter((a): a is string => !!a))];
    const scoped = annotations.filter(a => (!canvasOnly || !canvasId || annotationCanvasId(a) === canvasId)
        && (authors.length < 2 || !authors.includes(authorFilter) || a.author?.trim() === authorFilter));

    const [filter, setFilter] = useState<"open" | "done">("open");
    const open = scoped.filter(item => isAnnotationOpen(item.status));
    const done = scoped.filter(item => isAnnotationDone(item.status));
    const [laneFilter, setLaneFilter] = useState<AnnotationLane | "all">("all");
    const [checked, setChecked] = useState<string[]>([]);
    const [overrides, saveOverrides] = useProjectRecord<AnnotationLane>(`annotation-lanes:${activeProjectId}`);
    const [dispatches, saveDispatches] = useProjectRecord<Dispatch>(`annotation-dispatches:${activeProjectId}`);
    const laneOf = (item: WorkbenchAnnotation) => resolveAnnotationLane(item, overrides[item.id]);
    const page = filter === "open" ? open : done;
    const counts = { image: 0, video: 0, general: 0 };
    for (const item of page) counts[laneOf(item)]++;
    const currentLane = laneFilter === "general" && !counts.general ? "all" : laneFilter;
    const filtered = page.filter(item => currentLane === "all" || laneOf(item) === currentLane);
    const eligible = filter === "open" ? filtered : [];
    const selected = eligible.filter(item => checked.includes(item.id));
    const targets = selected.length ? selected : eligible;
    const fresh = eligible.filter(item => dispatches[item.id]?.lane !== laneOf(item));
    const copyLabel = selected.length ? "复制所选口令" : currentLane === "all" ? "复制未处理口令" : `复制${getAnnotationLaneMeta(currentLane).label}口令`;

    function markDispatched(items: WorkbenchAnnotation[]) {
        const copiedAt = Date.now();
        saveDispatches(Object.fromEntries(items.map(item => [item.id, { lane: laneOf(item), copiedAt }])));
    }

    async function copy(items: WorkbenchAnnotation[], scoped: boolean) {
        const first = items[0];
        if (!first) return;
        const lane = laneOf(first);
        const sameLane = items.every(item => laneOf(item) === lane);
        try {
            await copyTextToClipboard(buildAnnotationDispatchCommand(items.map(item => item.id),
                scoped ? { lane: sameLane ? lane : undefined, selectedOnly: true } : undefined));
            markDispatched(items);
            message.success(`已复制 ${items.length} 条批注口令`);
        } catch {
            message.error("复制口令或保存派单记录失败");
        }
    }

    return (
        <Drawer
            title="工作台批注"
            open={drawerOpen}
            onClose={() => setDrawerOpen(false)}
            width={420}
        >
            <div className="space-y-4">
                {canvasId && <Checkbox checked={canvasOnly} onChange={e => setCanvasOnly(e.target.checked)}>仅看本画布</Checkbox>}
                {authors.length >= 2 && <div aria-label="按作者筛选" className="flex flex-wrap gap-1">
                    {authors.map(author => <button key={author} type="button" aria-pressed={authorFilter === author}
                        className="rounded-full border border-stone-400/35 px-2 py-0.5 text-xs aria-pressed:bg-stone-400/25"
                        onClick={() => setAuthorFilter(author === authorFilter ? "" : author)}>{author}</button>)}
                </div>}
                <Segmented
                    block
                    value={filter}
                    onChange={(v) => { setFilter(v as typeof filter); setChecked([]); }}
                    options={[
                        { label: `未处理 (${open.length})`, value: "open" },
                        { label: `已完成 (${done.length})`, value: "done" },
                    ]}
                />

                <Segmented className="tabular-nums" block size="small" value={currentLane}
                    onChange={value => { setLaneFilter(value as typeof laneFilter); setChecked([]); }}
                    options={[
                        { label: `全部 (${page.length})`, value: "all" },
                        ...lanes.filter(lane => lane !== "general" || counts.general).map(lane => ({
                            label: `${getAnnotationLaneMeta(lane).label} (${counts[lane]})`, value: lane,
                        })),
                    ]} />
                {filter === "open" && <div className="space-y-2">
                    <div className="flex flex-wrap items-center gap-2 tabular-nums">
                        <Button size="small" icon={<Copy size={14} />} disabled={!targets.length}
                            onClick={() => void copy(targets, !!selected.length || currentLane !== "all")}>
                            {copyLabel} ({targets.length})
                        </Button>
                        {fresh.length > 0 && fresh.length < eligible.length &&
                            <Button size="small" onClick={() => void copy(fresh, true)}>仅复制新批注 ({fresh.length})</Button>}
                    </div>
                    {currentLane === "all" && counts.image > 0 && counts.video > 0 &&
                        <p className="text-xs text-stone-500">双线程协作时，可切换到各分线单独复制口令。</p>}
                    <Checkbox disabled={!eligible.length} checked={!!selected.length && selected.length === eligible.length}
                        indeterminate={selected.length > 0 && selected.length < eligible.length}
                        onChange={e => setChecked(e.target.checked ? eligible.map(item => item.id) : [])}>全选当前页</Checkbox>
                    {!!selected.length && <Button size="small" type="link" onClick={() => setChecked([])}>清空勾选</Button>}
                </div>}

                {filtered.length === 0 ? (
                    <Empty description="暂无匹配批注，在画布/参考图右键或按 C 即可钉批注" />
                ) : (
                    <div className="space-y-3">
                        {filtered.map((ann) => {
                            const completed = isAnnotationDone(ann.status);
                            const lane = laneOf(ann);
                            const meta = getAnnotationLaneMeta(lane);
                            const dispatch = dispatches[ann.id];
                            return (
                                <div key={ann.id} className="rounded-xl border border-stone-200 p-3 text-xs dark:border-stone-800">
                                    <div className="mb-1.5 flex items-center justify-between gap-2">
                                        <div className="flex flex-wrap items-center gap-1.5 font-semibold">
                                            <Checkbox aria-label={`选择批注 #${ann.id}`} disabled={completed}
                                                checked={!completed && checked.includes(ann.id)}
                                                onChange={e => setChecked(previous => e.target.checked ? [...previous, ann.id] : previous.filter(id => id !== ann.id))} />
                                            <span className="font-mono">#{ann.id}</span>
                                            <span className="font-normal opacity-70">{ann.author?.trim() || "导演"}</span>
                                            <button type="button" title="点击切换轨道" className={`rounded-full px-2 py-0.5 ${meta.className}`}
                                                onClick={() => saveOverrides({ [ann.id]: lanes[(lanes.indexOf(lane) + 1) % lanes.length] })}>{meta.label}</button>
                                            <span
                                                className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${completed ? "border-emerald-400/50 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" : "border-red-400/50 bg-red-500/10 text-red-700 dark:text-red-300"}`}
                                            >
                                                {completed ? "已完成" : "未处理"}
                                            </span>
                                            {ann.mode === "direct" ? <Tag className="!m-0">直发</Tag> : null}
                                        </div>
                                        <span title={describeAnnotationAnchor(ann.anchor)} className="max-w-[40%] break-all text-right text-stone-500 dark:text-stone-400">
                                            {describeAnnotationAnchor(ann.anchor)}
                                        </span>
                                    </div>

                                    {dispatch?.lane === lane && <div className="mb-1 text-[11px] tabular-nums text-stone-500">
                                        已派单 {new Date(dispatch.copiedAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false })}
                                    </div>}
                                    <CollapsibleText text={ann.content} className="text-stone-800 dark:text-stone-200" />

                                    {activeProjectId && (ann.crops?.overviewRelPath || ann.crops?.cropRelPath) ? (
                                        <div className="mt-2 grid grid-cols-2 gap-2">
                                            {ann.crops?.overviewRelPath ? (
                                                <img
                                                    src={studioApi.annotationCropUrl(activeProjectId, ann.crops.overviewRelPath)}
                                                    alt="红框总览"
                                                    loading="lazy"
                                                    className="h-24 w-full rounded-lg border object-cover"
                                                />
                                            ) : null}
                                            {ann.crops?.cropRelPath ? (
                                                <img
                                                    src={studioApi.annotationCropUrl(activeProjectId, ann.crops.cropRelPath)}
                                                    alt="局部放大"
                                                    loading="lazy"
                                                    className="h-24 w-full rounded-lg border object-cover"
                                                />
                                            ) : null}
                                        </div>
                                    ) : null}

                                    {ann.agentSummary ? (
                                        <div className="mt-2 rounded-lg border border-sky-200/80 bg-sky-50/70 p-2 text-[11px] text-sky-950 dark:border-sky-800/60 dark:bg-sky-950/50 dark:text-sky-200">
                                            <CollapsibleText
                                                prefix="Agent："
                                                text={ann.agentSummary}
                                                toggleClassName="text-sky-800 dark:text-sky-300"
                                            />
                                        </div>
                                    ) : null}

                                    {activeProjectId && <AnnotationActions projectId={activeProjectId} annotation={ann} lane={lane} onDispatched={() => markDispatched([ann])} onLocate={() => handleLocate(ann)} />}
                                    <AnnotationReplies projectId={activeProjectId} annotation={ann} />
                                </div>
                            );
                        })}
                    </div>
                )}
            </div>
        </Drawer>
    );
}
