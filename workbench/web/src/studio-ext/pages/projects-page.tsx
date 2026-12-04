import { useEffect, useMemo, useState } from "react";
import { Alert, App, Button, Card, Empty, Form, Input, Modal, Select, Switch, Tooltip, Typography } from "antd";
import { Clapperboard, FolderOpen, Images, Layers, LoaderCircle, Plus, RefreshCw, Search, Sparkles } from "lucide-react";
import { useNavigate } from "react-router-dom";

import { useEngineProfilesStore } from "../stores/use-engine-profiles-store";
import { useProjectAssetsStore } from "../stores/use-project-assets-store";
import { useStudioStore } from "../stores/use-studio-store";
import type { StudioProjectSummary } from "../types";

type CreateProjectForm = {
    projectId: string;
    title: string;
    summary?: string;
    aspect: "9:16" | "16:9" | "1:1";
    activateAfterCreate: boolean;
};

const PROJECT_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{1,63}$/;

export default function ProjectsPage() {
    const { message } = App.useApp();
    const navigate = useNavigate();
    const [form] = Form.useForm<CreateProjectForm>();

    const initialized = useStudioStore((s) => s.initialized);
    const loading = useStudioStore((s) => s.loading);
    const bridgeOnline = useStudioStore((s) => s.bridgeOnline);
    const engineHealthy = useStudioStore((s) => s.engineHealthy);
    const engineUrl = useStudioStore((s) => s.engineUrl);
    const studioRoot = useStudioStore((s) => s.studioRoot);
    const activeProjectId = useStudioStore((s) => s.activeProjectId);
    const projects = useStudioStore((s) => s.projects);
    const init = useStudioStore((s) => s.init);
    const refresh = useStudioStore((s) => s.refresh);
    const switchProject = useStudioStore((s) => s.switchProject);
    const createProject = useStudioStore((s) => s.createProject);
    const loadAssets = useProjectAssetsStore((s) => s.loadAssets);
    const fetchProfiles = useEngineProfilesStore((s) => s.fetchProfiles);

    const [keyword, setKeyword] = useState("");
    const [switchingId, setSwitchingId] = useState<string | null>(null);
    const [createOpen, setCreateOpen] = useState(false);
    const [creating, setCreating] = useState(false);

    useEffect(() => {
        if (!initialized) {
            void init();
        }
    }, [initialized, init]);

    useEffect(() => {
        if (bridgeOnline) {
            void fetchProfiles();
        }
    }, [bridgeOnline, fetchProfiles]);

    const filteredProjects = useMemo(() => {
        const q = keyword.trim().toLowerCase();
        if (!q) return projects;
        return projects.filter((p) =>
            [p.title, p.id, p.summary].some((field) => (field || "").toLowerCase().includes(q)),
        );
    }, [projects, keyword]);

    const handleSwitch = async (project: StudioProjectSummary) => {
        if (project.id === activeProjectId) return;
        setSwitchingId(project.id);
        try {
            await switchProject(project.id);
            await loadAssets(project.id);
            message.success(`已切换当前项目为「${project.title || project.id}」`);
        } catch (err) {
            message.error(err instanceof Error ? err.message : "切换项目失败");
        } finally {
            setSwitchingId(null);
        }
    };

    const handleEnterRoute = async (project: StudioProjectSummary, target: "/canvas" | "/shots" | "/assets") => {
        if (project.id !== activeProjectId) {
            setSwitchingId(project.id);
            try {
                await switchProject(project.id);
                await loadAssets(project.id);
            } catch (err) {
                message.error(err instanceof Error ? err.message : "切换项目失败");
                setSwitchingId(null);
                return;
            } finally {
                setSwitchingId(null);
            }
        }
        navigate(target);
    };

    const openCreateModal = () => {
        form.setFieldsValue({
            projectId: "",
            title: "",
            summary: "",
            aspect: "9:16",
            activateAfterCreate: true,
        });
        setCreateOpen(true);
    };

    const handleCreate = async () => {
        const values = await form.validateFields();
        setCreating(true);
        try {
            const created = await createProject({
                projectId: values.projectId.trim(),
                title: values.title.trim(),
                summary: values.summary?.trim() || "",
                aspect: values.aspect,
            });
            if (values.activateAfterCreate) {
                await switchProject(created.id);
                await loadAssets(created.id);
            }
            message.success(`项目「${created.title || created.id}」已创建`);
            setCreateOpen(false);
        } catch (err) {
            message.error(err instanceof Error ? err.message : "创建项目失败");
        } finally {
            setCreating(false);
        }
    };

    return (
        <main className="h-full overflow-y-auto bg-background text-stone-900 dark:text-stone-100">
            <div className="mx-auto flex w-full max-w-[1680px] flex-col gap-8 px-8 py-10">
                <header className="flex flex-wrap items-end justify-between gap-4 border-b border-stone-200 pb-6 dark:border-stone-800">
                    <div>
                        <div className="flex flex-wrap items-center gap-2 text-xs text-stone-600 dark:text-stone-400">
                            {studioRoot ? (
                                <>
                                    <span className="font-mono text-stone-600 dark:text-stone-400">工作区：{studioRoot}</span>
                                    <span className="text-stone-300 dark:text-stone-700">/</span>
                                </>
                            ) : null}
                            {!initialized ? (
                                <span className="inline-flex items-center gap-1.5 rounded-full border border-stone-300 bg-stone-100 px-2.5 py-0.5 font-medium text-stone-700 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200">
                                    <LoaderCircle className="size-3 animate-spin" />
                                    连接检测中…
                                </span>
                            ) : (
                                <>
                                    <span
                                        className={
                                            bridgeOnline
                                                ? "inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 font-medium text-emerald-800 dark:border-emerald-800/80 dark:bg-emerald-950/70 dark:text-emerald-200"
                                                : "inline-flex items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 font-medium text-amber-900 dark:border-amber-800/80 dark:bg-amber-950/70 dark:text-amber-200"
                                        }
                                    >
                                        <span
                                            className={
                                                bridgeOnline
                                                    ? "size-1.5 rounded-full bg-emerald-600 dark:bg-emerald-400"
                                                    : "size-1.5 rounded-full bg-amber-600 dark:bg-amber-400"
                                            }
                                        />
                                        {bridgeOnline ? "Bridge 在线" : "Bridge 未连接"}
                                    </span>
                                    <Tooltip title={`引擎地址：${engineUrl}`}>
                                        <span
                                            className={
                                                bridgeOnline && engineHealthy
                                                    ? "inline-flex cursor-help items-center gap-1.5 rounded-full border border-sky-200 bg-sky-50 px-2.5 py-0.5 font-medium text-sky-900 dark:border-sky-800/80 dark:bg-sky-950/70 dark:text-sky-200"
                                                    : "inline-flex cursor-help items-center gap-1.5 rounded-full border border-stone-300 bg-stone-100 px-2.5 py-0.5 font-medium text-stone-700 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-300"
                                            }
                                        >
                                            <span
                                                className={
                                                    bridgeOnline && engineHealthy
                                                        ? "size-1.5 rounded-full bg-sky-600 dark:bg-sky-400"
                                                        : "size-1.5 rounded-full bg-stone-400 dark:bg-stone-500"
                                                }
                                            />
                                            {bridgeOnline && engineHealthy ? "H3 引擎就绪" : "H3 引擎未连接"}
                                        </span>
                                    </Tooltip>
                                </>
                            )}
                        </div>
                        <h1 className="mt-2.5 text-3xl font-semibold tracking-tight text-stone-950 dark:text-stone-100">项目管理</h1>
                        <p className="mt-1 text-sm text-stone-600 dark:text-stone-400">
                            管理本地磁盘项目、切换当前工作空间并直达画布与镜头平铺。
                        </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2.5">
                        <Button size="large" icon={<RefreshCw className="size-4" />} loading={loading} onClick={() => void refresh()}>
                            刷新
                        </Button>
                        <Button size="large" type="primary" icon={<Plus className="size-4" />} disabled={!bridgeOnline} onClick={openCreateModal}>
                            新建项目
                        </Button>
                    </div>
                </header>

                {initialized && !bridgeOnline ? (
                    <Alert
                        type="warning"
                        showIcon
                        message="Studio Bridge 未连接"
                        description={
                            <div className="space-y-1 text-xs">
                                <p>无法读取本地磁盘项目列表。请在仓库根目录或 bridge 目录启动 Studio Bridge 服务后重试：</p>
                                <code className="block rounded bg-black/5 px-2 py-1 dark:bg-white/10">
                                    cd bridge &amp;&amp; npm run dev
                                </code>
                            </div>
                        }
                        action={
                            <Button size="small" onClick={() => void refresh()}>
                                重新检测
                            </Button>
                        }
                    />
                ) : null}

                <div className="flex flex-wrap items-center justify-between gap-3">
                    <Input
                        size="large"
                        allowClear
                        className="w-full max-w-md"
                        prefix={<Search className="size-4 text-stone-400" />}
                        placeholder="搜索项目名称、ID 或简介..."
                        value={keyword}
                        onChange={(e) => setKeyword(e.target.value)}
                    />
                    <Typography.Text type="secondary" className="text-sm tabular-nums">
                        共 {filteredProjects.length} 个项目
                    </Typography.Text>
                </div>

                {filteredProjects.length ? (
                    <div className={filteredProjects.length <= 2 ? "grid gap-6 md:grid-cols-2" : "grid gap-6 md:grid-cols-2 2xl:grid-cols-3"}>
                        {filteredProjects.map((project) => {
                            const isActive = project.id === activeProjectId;
                            const busy = switchingId === project.id;
                            return (
                                <Card
                                    key={project.id}
                                    className={
                                        isActive
                                            ? "border-stone-900/25 ring-1 ring-stone-900/15 dark:border-stone-300/35 dark:ring-stone-200/20"
                                            : undefined
                                    }
                                    styles={{ body: { display: "flex", flexDirection: "column", height: "100%", gap: 18, padding: 24 } }}
                                >
                                    <div className="flex items-start justify-between gap-3">
                                        <div className="min-w-0">
                                            <div className="flex flex-wrap items-center gap-2">
                                                <h2 className="line-clamp-2 text-xl font-semibold leading-snug text-stone-950 dark:text-stone-100">
                                                    {project.title || project.id}
                                                </h2>
                                                {project.aspect ? (
                                                    <span className="inline-flex shrink-0 items-center rounded border border-stone-200 bg-stone-100 px-1.5 py-0.5 font-mono text-[11px] font-medium text-stone-700 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200">
                                                        {project.aspect}
                                                    </span>
                                                ) : null}
                                            </div>
                                            <Typography.Text type="secondary" className="mt-1 block font-mono text-xs">
                                                {project.id}
                                            </Typography.Text>
                                        </div>
                                        {isActive ? (
                                            <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-800 dark:border-emerald-800/80 dark:bg-emerald-950/70 dark:text-emerald-200">
                                                <span className="size-1.5 rounded-full bg-emerald-600 dark:bg-emerald-400" />
                                                当前项目
                                            </span>
                                        ) : null}
                                    </div>

                                    <div className="min-h-[60px] flex-1">
                                        <p className="line-clamp-3 whitespace-pre-line text-sm leading-6 text-stone-600 dark:text-stone-300">
                                            {project.summary || "暂无项目简介（可在项目根目录 PROJECT.md 中编辑）"}
                                        </p>
                                    </div>

                                    <div className="grid grid-cols-5 gap-2 border-t border-stone-200/80 pt-4 dark:border-stone-800">
                                        <CountStat label="资产" value={project.assetCount} />
                                        <CountStat label="画布" value={project.canvasCount} />
                                        <CountStat label="卡片" value={project.cardCount} />
                                        <CountStat label="镜头" value={project.shotCount} />
                                        <CountStat label="已采用" value={project.adoptedShotCount} />
                                    </div>

                                    <div className="flex flex-wrap items-center gap-2 border-t border-stone-200/80 pt-4 dark:border-stone-800">
                                        {isActive ? (
                                            <>
                                                <Button
                                                    type="primary"
                                                    icon={<Layers className="size-4" />}
                                                    loading={busy}
                                                    onClick={() => void handleEnterRoute(project, "/canvas")}
                                                >
                                                    打开画布
                                                </Button>
                                                <Button
                                                    icon={<Images className="size-4" />}
                                                    loading={busy}
                                                    onClick={() => void handleEnterRoute(project, "/assets")}
                                                >
                                                    资产库
                                                </Button>
                                                <Button
                                                    icon={<Clapperboard className="size-4" />}
                                                    loading={busy}
                                                    onClick={() => void handleEnterRoute(project, "/shots")}
                                                >
                                                    镜头平铺
                                                </Button>
                                            </>
                                        ) : (
                                            <>
                                                <Button
                                                    loading={busy}
                                                    icon={<Sparkles className="size-4" />}
                                                    onClick={() => void handleSwitch(project)}
                                                >
                                                    切换为当前项目
                                                </Button>
                                                <Button
                                                    icon={<Layers className="size-4" />}
                                                    loading={busy}
                                                    onClick={() => void handleEnterRoute(project, "/canvas")}
                                                >
                                                    画布
                                                </Button>
                                                <Button
                                                    icon={<Images className="size-4" />}
                                                    loading={busy}
                                                    onClick={() => void handleEnterRoute(project, "/assets")}
                                                >
                                                    资产库
                                                </Button>
                                                <Button
                                                    icon={<Clapperboard className="size-4" />}
                                                    loading={busy}
                                                    onClick={() => void handleEnterRoute(project, "/shots")}
                                                >
                                                    镜头平铺
                                                </Button>
                                            </>
                                        )}
                                    </div>
                                </Card>
                            );
                        })}
                    </div>
                ) : (
                    <Empty
                        image={Empty.PRESENTED_IMAGE_SIMPLE}
                        description={
                            !initialized
                                ? "连接检测中…"
                                : bridgeOnline
                                  ? keyword
                                      ? "没有匹配的项目"
                                      : "暂无项目，点击右上角「新建项目」创建第一个项目"
                                  : "Studio Bridge 未连接，暂时无法列出磁盘项目"
                        }
                        className="py-16"
                    >
                        {initialized && bridgeOnline && !keyword ? (
                            <Button type="primary" icon={<FolderOpen className="size-4" />} onClick={openCreateModal}>
                                新建项目
                            </Button>
                        ) : null}
                    </Empty>
                )}
            </div>

            <Modal
                title="新建磁盘项目"
                open={createOpen}
                onCancel={() => setCreateOpen(false)}
                onOk={() => void handleCreate()}
                confirmLoading={creating}
                okText="创建项目"
                cancelText="取消"
                destroyOnHidden
            >
                <Form form={form} layout="vertical" requiredMark="optional" className="pt-2">
                    <Form.Item
                        name="projectId"
                        label="项目目录 ID（Slug）"
                        extra="仅支持小写字母、数字、下划线或短横线，2-64 位，例如 zhiqing-xiaowu"
                        rules={[
                            { required: true, message: "请输入项目 ID" },
                            { pattern: PROJECT_ID_PATTERN, message: "须以小写字母或数字开头，仅含 a-z、0-9、_、-（2~64 位）" },
                        ]}
                    >
                        <Input placeholder="例如：my-short-film" />
                    </Form.Item>
                    <Form.Item
                        name="title"
                        label="项目名称"
                        rules={[{ required: true, message: "请输入项目名称" }]}
                    >
                        <Input placeholder="例如：纸青小屋 第一集" />
                    </Form.Item>
                    <Form.Item name="aspect" label="默认画幅比例" rules={[{ required: true }]}>
                        <Select
                            options={[
                                { label: "9:16 竖屏短剧 / 漫剧", value: "9:16" },
                                { label: "16:9 横屏电影 / 动画", value: "16:9" },
                                { label: "1:1 方形画幅", value: "1:1" },
                            ]}
                        />
                    </Form.Item>
                    <Form.Item name="summary" label="项目简介（写入 PROJECT.md）">
                        <Input.TextArea rows={3} placeholder="简要描述世界观、画风定位或分集目标..." />
                    </Form.Item>
                    <Form.Item name="activateAfterCreate" label="创建后自动切换为当前项目" valuePropName="checked" className="mb-0">
                        <Switch />
                    </Form.Item>
                </Form>
            </Modal>
        </main>
    );
}

function CountStat({ label, value }: { label: string; value: number }) {
    return (
        <div>
            <div className="text-lg font-semibold tabular-nums text-stone-950 dark:text-stone-100">{value}</div>
            <div className="mt-0.5 text-xs text-stone-600 dark:text-stone-400">{label}</div>
        </div>
    );
}
