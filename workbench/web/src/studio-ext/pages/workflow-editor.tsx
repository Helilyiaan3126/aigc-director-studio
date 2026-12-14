import { useState } from "react";
import { Button, Drawer, Input, InputNumber, Select, Switch, Tabs, Tag } from "antd";
import CodeMirror from "@uiw/react-codemirror";
import { json } from "@codemirror/lang-json";
import { studioApi } from "../api";
import { useComputeStatus } from "../stores/use-studio-store";
import type { WorkflowDetailResponse, WorkflowPreflightResult } from "../types";
import { targetOptions } from "../workflows-helpers";

export function parseObject(text: string): Record<string, unknown> {
    const value = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("请输入 JSON 对象");
    return value;
}

export function ProbeReport({ result }: { result: WorkflowPreflightResult }) {
    return (
        <section className="space-y-2 border-t pt-3">
            <Tag color={result.ok ? "green" : "red"}>{result.ok ? "预检通过" : result.reachable ? "存在兼容性问题" : "无法连接"}</Tag>
            <span>
                {result.maskedHost} · {result.target}
            </span>
            {(
                [
                    ["缺少节点", result.missing_nodes],
                    ["缺少模型", result.missing_models],
                    ["枚举值无效", result.invalid_enums],
                    ["缺少必填输入", result.missing_required_inputs],
                ] as const
            ).map(([label, items]) =>
                items?.length ? (
                    <table className="w-full text-left text-xs" key={label}>
                        <caption>{label}</caption>
                        <tbody>
                            {items.map((v, i) => (
                                <tr key={i}>
                                    <td className="border-t p-2 break-all">{typeof v === "string" ? v : JSON.stringify(v)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                ) : null,
            )}
        </section>
    );
}
function normalizePresetEntries(raw: unknown): Array<[string, string]> {
    if (!raw || typeof raw !== "object") return [];
    return Object.entries(raw as Record<string, unknown>).map(([k, v]) => {
        if (Array.isArray(v) && v.length === 2) return [k, `${v[0]}x${v[1]}`];
        return [k, String(v ?? "")];
    });
}
export function WorkflowEditor({ detail, close, saved }: { detail: WorkflowDetailResponse; close: () => void; saved: () => Promise<void> }) {
    const [form, setForm] = useState<Record<string, unknown>>(() => ({
        ...detail.manifest,
        enabled: detail.manifest.enabled !== false,
        pro_enabled: detail.manifest.pro_enabled !== false,
    }));
    const [raw, setRaw] = useState(JSON.stringify(detail.graph, null, 2));
    const [params, setParams] = useState(JSON.stringify(form.params ?? [], null, 2));
    const [presets, setPresets] = useState<Array<[string, string]>>(() => normalizePresetEntries(detail.manifest.presets));
    const isTela = detail.manifest.backend === "tela" || detail.workflow.default_target === "local:tela";
    const compute = useComputeStatus();
    const options = targetOptions(detail.workflow.kind, compute.computeTargets, isTela ? "tela" : "remote_http", {
        ...compute, schema: detail.workflow,
    });
    const preferredTarget = isTela
        ? (detail.workflow.default_target?.startsWith("local:") ? "local:tela" : "cloud:primary")
        : (detail.workflow.kind === "image" ? "local:image" : "local:video");
    const [probeTarget, setTarget] = useState<string>(preferredTarget);
    const probeOptions = options.filter(o => o.value !== "auto");
    const target = probeOptions.some(o => o.value === probeTarget && !o.disabled) ? probeTarget
        : probeOptions.find(o => !o.disabled)?.value ?? "";
    const [result, setResult] = useState<WorkflowPreflightResult>();
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const [expanded, setExpanded] = useState(false);
    const set = (key: string, value: unknown) => setForm((prev) => ({ ...prev, [key]: value }));
    let graph: Record<string, unknown> = {},
        syntax = "";
    try {
        graph = parseObject(raw);
    } catch (e) {
        syntax = String(e);
    }
    const nodes = Object.values(graph).filter((v): v is { class_type: string; inputs?: Record<string, unknown> } => !!v && typeof v === "object" && "class_type" in v);
    const models = [...new Set(nodes.flatMap((n) => Object.values(n.inputs ?? {}).filter((v): v is string => typeof v === "string" && /\.(safetensors|ckpt|gguf|pth|bin|pt)$/i.test(v))))];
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
    const save = () =>
        run(async () => {
            if (syntax) throw new Error(syntax);
            const definitions = JSON.parse(params);
            if (!Array.isArray(definitions)) throw new Error("参数定义需要 JSON 数组");
            if (
                presets.some(([k, v]) => !k.trim() || !/^\d+\s*[x×]\s*\d+$/i.test(v.trim())) ||
                new Set(presets.map(([k]) => k.trim())).size !== presets.length
            )
                throw new Error("请检查画幅名和宽x高（如 1344x768 或 0x0），各画幅名须唯一");
            const normalizedPresets = Object.fromEntries(
                presets.map(([k, v]) => [k.trim(), v.trim().replace(/\s*[x×]\s*/gi, "x")]),
            );
            await studioApi.updateWorkflow(detail.workflow.id, { manifest: { ...form, params: definitions, presets: normalizedPresets }, ...(isTela ? {} : { graph }) });
            await saved();
            close();
        });
    const fields = (
        <div className="grid gap-4 sm:grid-cols-2">
            {Object.entries({ label: "名称", summary: "简介", version: "版本", sampler: "采样器", notes: "备注" }).map(([k, v]) => (
                <label key={k}>
                    {v}
                    <Input value={String(form[k] ?? "")} onChange={(e) => set(k, e.target.value)} />
                </label>
            ))}
            <label>
                默认显卡
                <Select className="w-full" value={String(form.default_target ?? "auto")} options={options} onChange={(v) => set("default_target", v)} />
            </label>
            {Object.entries({ order: "排序", steps: "步数", default_duration_sec: "默认时长（秒）", max_refs: "参考图上限" }).map(([k, v]) => (
                <label key={k}>
                    {v}
                    <InputNumber className="!w-full" value={form[k] as number} onChange={(n) => set(k, n)} />
                </label>
            ))}
            {Object.entries({ enabled: "好友版开放", pro_enabled: "自用启用", default_upscale_2k: "默认 2K 超分", supports_keyframe_guides: "支持关键帧" }).map(([k, v]) => (
                <label key={k} className="flex gap-2">
                    {v}
                    <Switch checked={Boolean(form[k])} onChange={(b) => set(k, b)} />
                </label>
            ))}
            <label>
                标签
                <Select className="w-full" mode="tags" value={(form.tags ?? []) as string[]} onChange={(v) => set("tags", v)} />
            </label>
            <section className="space-y-2 sm:col-span-2">
                <strong>分辨率预设</strong>
                {presets.map((row, i) => (
                    <div key={i} className="flex gap-2">
                        {row.map((v, j) => (
                            <Input key={j} aria-label={j ? "宽×高" : "画幅"} value={v} onChange={(e) => setPresets((p) => p.map((r, k) => (i === k ? (j === 0 ? [e.target.value, r[1]] : [r[0], e.target.value]) : r)))} />
                        ))}
                        <Button onClick={() => setPresets((p) => p.filter((_, k) => k !== i))}>移除</Button>
                    </div>
                ))}
                <Button onClick={() => setPresets((p) => [...p, ["", ""]])}>添加画幅</Button>
            </section>
            <label className="sm:col-span-2">
                参数定义（JSON）
                <Input.TextArea rows={4} value={params} onChange={(e) => setParams(e.target.value)} />
            </label>
        </div>
    );
    return (
        <Drawer
            open
            size={760}
            title={detail.workflow.label || detail.workflow.id}
            onClose={close}
            extra={
                <Button loading={busy} disabled={!!syntax} type="primary" onClick={save}>
                    保存
                </Button>
            }
        >
            {error && <p role="alert">{error}</p>}
            <Tabs
                items={[
                    { key: "base", label: "基础与发布配置", children: fields },
                    {
                        key: "graph",
                        disabled: isTela,
                        label: "工作流节点图升级",
                        children: (
                            <div className="space-y-4">
                                <label>
                                    导入新 .api.json 文件{" "}
                                    <input
                                        type="file"
                                        accept=".json"
                                        onChange={(e) => {
                                            const f = e.target.files?.[0];
                                            if (f) void run(async () => setRaw(await f.text()));
                                        }}
                                    />
                                </label>
                                <div>
                                    节点类型 · {nodes.length} 个节点
                                    <div>
                                        {[...new Set(nodes.map((n) => n.class_type))].map((n) => (
                                            <Tag key={n}>{n}</Tag>
                                        ))}
                                    </div>
                                </div>
                                <div>
                                    模型 / LoRA 权重
                                    <div>
                                        {models.map((m) => (
                                            <Tag key={m}>{m}</Tag>
                                        ))}
                                    </div>
                                </div>
                                <details onToggle={(e) => setExpanded(e.currentTarget.open)}>
                                    <summary>查看或编辑 .api.json 源码</summary>
                                    {expanded && <CodeMirror value={raw} extensions={[json()]} onChange={setRaw} />}
                                </details>
                                {syntax && <p role="alert">{syntax}</p>}
                            </div>
                        ),
                    },
                    {
                        key: "probe",
                        label: "多显卡预检",
                        children: (
                            <div className="space-y-3">
                                <div className="flex gap-2">
                                    <Select
                                        value={target || undefined}
                                        placeholder="暂无可用显卡"
                                        options={probeOptions}
                                        onChange={(v) => {
                                            setTarget(v);
                                            setResult(undefined);
                                        }}
                                    />
                                    <Button
                                        loading={busy}
                                        disabled={!!syntax || !target}
                                        onClick={() =>
                                            run(async () => {
                                                if (syntax) throw new Error(syntax);
                                                setResult(await studioApi.preflightWorkflow(detail.workflow.id, { target, graph, manifest: form }));
                                            })
                                        }
                                    >
                                        立即预检（含未保存草稿）
                                    </Button>
                                </div>
                                {result && <ProbeReport result={result} />}
                            </div>
                        ),
                    },
                ]}
            />
        </Drawer>
    );
}
