import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Alert, Button, Checkbox, Drawer, Input, Popconfirm, Select, Tag, Tooltip, message } from "antd";
import { studioApi } from "../api";
import { defaultEditionForBranch, unmountedBranches } from "../branch-helpers";
import type { BranchSandboxInfo, StudioEdition } from "../types";

type Action = () => Promise<unknown>;

function SandboxRow({ sandbox: s, busy, run, shortcut }: {
    sandbox: BranchSandboxInfo;
    busy: boolean;
    run: (action: Action) => void;
    shortcut: (slug: string) => Promise<void>;
}) {
    const [deleteBranch, setDeleteBranch] = useState(false);
    const current = Number(window.location.port || (window.location.protocol === "https:" ? 443 : 80)) === s.ports.web;
    const canDeleteBranch = !["main", "dev"].includes(s.branch);
    const script = s.startScript || s.stopScript;
    return <article className="space-y-2 border-b border-stone-200 py-4 dark:border-stone-800">
        <div className="flex flex-wrap items-center gap-2">
            <strong className="break-all">{s.branch}</strong>
            <code className="text-xs text-stone-500">{s.commit?.slice(0, 8)}</code>
            <Tag color={s.edition === "pro" ? "blue" : "green"}>{s.edition === "pro" ? "超测服 Pro" : "好友发布版"}</Tag>
            <span className="inline-flex items-center gap-1.5 text-xs">
                <span className={`size-1.5 rounded-full ${s.running ? "bg-emerald-500" : "bg-stone-400"}`} />
                {s.running ? "运行中" : "已停止"}
            </span>
        </div>
        {s.isMain && <div className="text-xs text-stone-500">{current ? "主工作区 · 当前" : "主工作区"}</div>}
        <div className="text-xs tabular-nums">Web :{s.ports.web} · Bridge :{s.ports.bridge} · Engine :{s.ports.engine}</div>
        {script && <Tooltip title={script}><div className="truncate font-mono text-xs text-stone-500">{script}</div></Tooltip>}
        <div className="flex flex-wrap gap-2">
            {s.running ? <>
                <Button size="small" onClick={() => window.open(s.url, "_blank", "noopener,noreferrer")}>打开 ↗</Button>
                {!(s.isMain && current) && <Button size="small" disabled={busy} onClick={() => run(() => studioApi.stopBranchSandbox(s.slug))}>停止</Button>}
            </> : <Button size="small" disabled={busy} onClick={() => run(() => studioApi.startBranchSandbox(s.slug, { open: false }))}>启动</Button>}
            {!s.isMain && <>
                <Button size="small" disabled={busy} onClick={() => run(() => shortcut(s.slug))}>桌面快捷方式</Button>
                <Popconfirm title={`移除 ${s.branch} 的测试工作区？`}
                    description={canDeleteBranch && <Checkbox checked={deleteBranch} onChange={e => setDeleteBranch(e.target.checked)}>同时删除 Git 分支</Checkbox>}
                    onOpenChange={open => { if (open) setDeleteBranch(false); }}
                    okText="移除" cancelText="取消" onConfirm={() => run(() => studioApi.removeBranchSandbox(s.slug, { deleteBranch: canDeleteBranch && deleteBranch }))}>
                    <Button size="small" type="text" danger disabled={busy}>移除</Button>
                </Popconfirm>
            </>}
        </div>
    </article>;
}

export function BranchLauncherDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
    const [branch, setBranch] = useState("");
    const [edition, setEdition] = useState<StudioEdition>("pro");
    const [base, setBase] = useState<string>();
    const [desktop, setDesktop] = useState(true);
    const [start, setStart] = useState(false);
    const [toast, holder] = message.useMessage();
    const list = useQuery({ queryKey: ["branch-launcher"], queryFn: studioApi.listBranches, enabled: open, staleTime: 0, retry: false });
    const mutation = useMutation({
        mutationFn: (action: Action) => action(),
        onSettled: async () => { await list.refetch(); },
    });
    const data = list.data;
    const name = branch.trim();
    const existing = data?.availableBranches.includes(name);
    const busy = mutation.isPending || list.isFetching;
    const error = mutation.error || list.error;
    function pick(value: string) {
        setBranch(value);
        setEdition(defaultEditionForBranch(value.trim()));
    }
    async function shortcut(slug: string) {
        const result = await studioApi.createBranchShortcut(slug);
        void toast.success("已生成桌面快捷方式：" + result.desktopShortcut);
    }
    function create() {
        if (!data || !name || busy) return;
        mutation.mutate(async () => {
            await studioApi.createBranchSandbox({ branch: name, edition, base: existing ? undefined : base || data.currentBranch, desktop, start });
            pick("");
            setBase(undefined);
        });
    }
    return <Drawer title="分支版本快捷入口" size={560} open={open} onClose={onClose}
        extra={<Button size="small" disabled={mutation.isPending} loading={list.isFetching} onClick={() => { mutation.reset(); void list.refetch(); }}>刷新</Button>}>
        {holder}
        {error && <div role="alert" className="mb-4"><Alert type="error" showIcon title={error.message} /></div>}
        <form className="space-y-3 rounded-md border border-stone-200 p-4 dark:border-stone-800" onSubmit={e => { e.preventDefault(); create(); }}>
            <label className="block text-sm">分支名<Input value={branch} disabled={busy} onChange={e => pick(e.target.value)} /></label>
            {data && <div className="flex max-h-24 flex-wrap gap-1 overflow-y-auto empty:hidden">
                {unmountedBranches(data.availableBranches, data.sandboxes).map(b =>
                    <Button key={b} size="small" disabled={busy} onClick={() => pick(b)}>{b}</Button>)}
            </div>}
            <div className="flex flex-wrap gap-3">
                <label className="flex flex-col gap-1 text-sm">运行版本
                    <Select value={edition} onChange={setEdition} options={[{ value: "friend", label: "好友发布版 (friend)" }, { value: "pro", label: "超测服 (pro)" }]} />
                </label>
                {data && name && !existing && <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm">基于分支
                    <Select showSearch value={base || data.currentBranch} onChange={setBase} options={data.availableBranches.map(value => ({ value, label: value }))} />
                </label>}
            </div>
            <div className="flex flex-wrap gap-3"><Checkbox checked={desktop} onChange={e => setDesktop(e.target.checked)}>生成桌面快捷方式</Checkbox>
                <Checkbox checked={start} onChange={e => setStart(e.target.checked)}>创建后立即启动</Checkbox></div>
            <Button type="primary" htmlType="submit" disabled={!name || !data || busy}>创建快捷入口</Button>
        </form>
        <section aria-label="分支工作区">{data?.sandboxes.map(s =>
            <SandboxRow key={s.slug} sandbox={s} busy={busy} run={mutation.mutate} shortcut={shortcut} />)}</section>
    </Drawer>;
}
