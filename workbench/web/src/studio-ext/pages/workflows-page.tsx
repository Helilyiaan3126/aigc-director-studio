import { useEffect, useState } from "react";
import { Button, Input, Modal, Popconfirm, Segmented, Select, Switch, Tag } from "antd";
import { Link } from "react-router-dom";
import { studioApi } from "../api";
import { useComputeStatus, useStudioStore } from "../stores/use-studio-store";
import { useEngineProfilesStore } from "../stores/use-engine-profiles-store";
import type { WorkflowDetailResponse, WorkflowPreflightResult, WorkflowRecord } from "../types";
import { labels, releaseGroup, targetOptions } from "../workflows-helpers";
import { parseObject, ProbeReport, WorkflowEditor } from "./workflow-editor";

const categories: Record<string, string> = { video: "视频", image: "生图", upscale: "超分" };
export default function WorkflowsPage() {
    const pro = useStudioStore((s) => s.edition === "pro");
    return pro ? (
        <Manager />
    ) : (
        <main className="mx-auto max-w-3xl space-y-4 p-8">
            <h1>工作流管理</h1>
            <p>此功能在超测服模式（STUDIO_EDITION=pro）开放。</p>
            <Link to="/">返回首页</Link>
        </main>
    );
}
function Manager() {
    const [rows, setRows] = useState<WorkflowRecord[]>([]);
    const [kind, setKind] = useState("全部"),
        [edition, setEdition] = useState("全部"),
        [query, setQuery] = useState("");
    const compute = useComputeStatus();
    const targets = compute.computeTargets;
    const probeOptions = targetOptions(undefined, targets, undefined, compute).filter(o => o.value !== "auto" && o.value !== "cloud:auto");
    const [probeTarget, setTarget] = useState("local:video"),
        [results, setResults] = useState<Record<string, WorkflowPreflightResult>>({});
    const target = probeOptions.some(o => o.value === probeTarget && !o.disabled) ? probeTarget
        : probeOptions.find(o => !o.disabled)?.value ?? "";
    const [detail, setDetail] = useState<WorkflowDetailResponse>(),
        [report, setReport] = useState<WorkflowPreflightResult[]>();
    const [creating, setCreating] = useState(false),
        [source, setSource] = useState(""),
        [id, setId] = useState(""),
        [label, setLabel] = useState("");
    const [file, setFile] = useState<File>(),
        [busy, setBusy] = useState(false),
        [error, setError] = useState("");
    const refresh = async () => setRows((await studioApi.listWorkflows()).workflows);
    const saved = async () => {
        setResults({});
        await refresh();
        await useEngineProfilesStore.getState().fetchProfiles(true);
    };
    const run = async (fn: () => Promise<void>) => {
        setBusy(true);
        setError("");
        try {
            await fn();
        } catch (e) {
            setError(String(e));
        } finally {
            setBusy(false);
        }
    };
    useEffect(() => {
        void run(refresh);
    }, []);
    const create = (from = "") => {
        setSource(from);
        setId("");
        setLabel("");
        setFile(undefined);
        setCreating(true);
        setError("");
    };
    const groups = ["好友发布版", "仅超测服", "已停用"];
    const toggle = (w: WorkflowRecord, key: "enabled" | "pro_enabled", value: boolean) =>
        run(async () => {
            const current = await studioApi.getWorkflow(w.id);
            await studioApi.updateWorkflow(w.id, { manifest: { ...current.manifest, [key]: value } });
            await saved();
        });
    return (
        <main className="mx-auto max-w-7xl space-y-6 p-5 lg:p-8">
            <header className="flex flex-wrap items-end justify-between gap-4 border-b pb-5">
                <div>
                    <h1 className="text-2xl font-semibold">工作流管理与升级中心</h1>
                    <p className="mt-2 text-sm tabular-nums text-stone-500">
                        总计 {rows.length}　{groups.map((g) => g + " " + rows.filter((w) => releaseGroup(w) === g).length).join("　")}
                    </p>
                </div>
                <div className="flex flex-wrap gap-2">
                    <Select
                        aria-label="批量预检显卡"
                        value={target || undefined}
                        placeholder="暂无可用显卡"
                        options={probeOptions}
                        onChange={(v) => {
                            setTarget(v);
                            setResults({});
                        }}
                    />
                    <Button disabled={busy} onClick={() => run(refresh)}>
                        刷新
                    </Button>
                    <Button
                        disabled={busy || !target}
                        onClick={() =>
                            run(async () => {
                                const batch = await studioApi.preflightAllWorkflows({ target, include_disabled: true });
                                if (batch.results.length) {
                                    setResults(Object.fromEntries(batch.results.map((r) => [r.id ?? r.profile_id ?? r.target, r])));
                                    setReport(batch.results);
                                } else {
                                    setResults({});
                                    setReport([
                                        {
                                            ok: false,
                                            reachable: Boolean(batch.reachable),
                                            target: batch.source || target,
                                            source: batch.source || target,
                                            maskedHost: batch.maskedHost || "",
                                            missing_nodes: [],
                                            missing_models: [],
                                            invalid_enums: [],
                                            missing_required_inputs: [],
                                        },
                                    ]);
                                }
                            })
                        }
                    >
                        批量预检
                    </Button>
                    <Button type="primary" onClick={() => create()}>
                        新建 / 克隆工作流
                    </Button>
                </div>
            </header>
            <div className="flex flex-wrap gap-2">
                <Segmented value={kind} options={["全部", ...Object.values(categories)]} onChange={setKind} />
                <Select aria-label="发布范围" value={edition} options={["全部", ...groups].map((value) => ({ value }))} onChange={setEdition} />
                <Input className="!w-52" placeholder="搜索名称或 ID" value={query} onChange={(e) => setQuery(e.target.value)} />
            </div>
            {error && (
                <p role="alert" className="text-red-600">
                    {error}
                </p>
            )}
            <div className="divide-y border-y">
                {rows
                    .filter((w) => (kind === "全部" || categories[w.kind ?? ""] === kind) && (edition === "全部" || releaseGroup(w) === edition) && (w.id + " " + w.label).toLowerCase().includes(query.trim().toLowerCase()))
                    .map((w) => (
                        <article key={w.id} className="flex flex-wrap items-center justify-between gap-4 py-4">
                            <div>
                                <strong>{w.label || w.id}</strong>{" "}
                                <Tag>
                                    {categories[w.kind ?? ""]} {w.mode}
                                </Tag>
                                {w.version && <Tag>{w.version}</Tag>}
                                <div className="font-mono text-xs text-stone-500">{w.id}</div>
                                <div className="mt-2 text-xs">
                                    {targets.find(t => t.id === w.default_target)?.label || labels[w.default_target ?? "auto"] || w.default_target} · {Object.values(w.presets ?? {}).join(" / ")} · {w.steps} 步 {w.sampler}
                                </div>
                            </div>
                            <div className="flex flex-wrap items-center gap-3 text-xs">
                                {results[w.id] && <Tag color={results[w.id].ok ? "green" : "red"}>{results[w.id].ok ? "通过" : "未通过"}</Tag>}
                                <label>
                                    自用启用 <Switch size="small" disabled={busy} checked={!!w.pro_enabled} onChange={(v) => toggle(w, "pro_enabled", v)} />
                                </label>
                                <label>
                                    好友版开放 <Switch size="small" disabled={busy} checked={!!w.enabled} onChange={(v) => toggle(w, "enabled", v)} />
                                </label>
                                <Button disabled={busy} onClick={() => run(async () => setDetail(await studioApi.getWorkflow(w.id)))}>
                                    编辑 / 升级
                                </Button>
                                <Button onClick={() => create(w.id)}>克隆</Button>
                                <Button
                                    disabled={busy || !target}
                                    onClick={() =>
                                        run(async () => {
                                            const r = await studioApi.preflightWorkflow(w.id, { target });
                                            setResults((prev) => ({ ...prev, [w.id]: r }));
                                            setReport([r]);
                                        })
                                    }
                                >
                                    预检
                                </Button>
                                <Popconfirm
                                    title={"删除工作流 " + w.id + "？"}
                                    disabled={w.enabled}
                                    onConfirm={() =>
                                        run(async () => {
                                            await studioApi.deleteWorkflow(w.id);
                                            await saved();
                                        })
                                    }
                                >
                                    <span title={w.enabled ? "请先关闭好友版开放" : undefined}>
                                        <Button danger disabled={busy || w.enabled}>
                                            删除
                                        </Button>
                                    </span>
                                </Popconfirm>
                            </div>
                        </article>
                    ))}
            </div>
            {detail && <WorkflowEditor detail={detail} close={() => setDetail(undefined)} saved={saved} />}
            <Modal open={!!report} title="显卡预检结果" footer={null} onCancel={() => setReport(undefined)}>
                {report?.map((r, i) => (
                    <div key={i}>
                        <strong>{(r as { id?: string }).id}</strong>
                        <ProbeReport result={r} />
                    </div>
                ))}
            </Modal>
            <Modal
                open={creating}
                title="新建 / 克隆工作流"
                okText="创建"
                confirmLoading={busy}
                onCancel={() => setCreating(false)}
                onOk={() =>
                    run(async () => {
                        if (!/^[a-z0-9][a-z0-9_-]*$/i.test(id) || !label.trim()) throw new Error("请填写有效的工作流 ID 和名称");
                        const created = await studioApi.createWorkflow({ id, clone_from: source || undefined, manifest: { label }, graph: file ? parseObject(await file.text()) : undefined });
                        setCreating(false);
                        await saved();
                        setDetail(created);
                    })
                }
            >
                <div className="grid gap-3">
                    <Select value={source} options={[{ value: "", label: "从零新建" }, ...rows.map((w) => ({ value: w.id, label: w.label || w.id }))]} onChange={setSource} />
                    <Input placeholder="新工作流 ID" value={id} onChange={(e) => setId(e.target.value)} />
                    <Input placeholder="名称" value={label} onChange={(e) => setLabel(e.target.value)} />
                    <label>
                        导入 .api.json（可选）
                        <input key={creating ? "open" : "closed"} type="file" accept=".json" onChange={(e) => setFile(e.target.files?.[0])} />
                    </label>
                    {error && <p role="alert">{error}</p>}
                </div>
            </Modal>
        </main>
    );
}
