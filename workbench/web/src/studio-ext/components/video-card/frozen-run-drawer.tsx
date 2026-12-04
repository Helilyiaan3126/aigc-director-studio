import { Copy, Lock } from "lucide-react";
import { App, Button, Descriptions, Drawer, Empty, Tag, Typography } from "antd";

import { frozenBlobUrl } from "@/studio-ext/api";
import type { Candidate } from "@/studio-ext/types";

type FrozenRunDrawerProps = {
    projectId: string;
    candidate: Candidate | null;
    open: boolean;
    onClose: () => void;
};

export function FrozenRunDrawer({ projectId, candidate, open, onClose }: FrozenRunDrawerProps) {
    const { message } = App.useApp();
    const frozen = candidate?.frozenRun;

    const copyText = (text: string, label: string) => {
        void navigator.clipboard.writeText(text).then(() => message.success(`已复制${label}`));
    };

    return (
        <Drawer
            title={
                <div className="flex items-center gap-2">
                    <Lock className="size-4 text-stone-500" />
                    <span>本次输入 · 冻结溯源</span>
                    {candidate ? (
                        <Tag className="!m-0" color="default">
                            {candidate.id}
                        </Tag>
                    ) : null}
                </div>
            }
            open={open}
            size="large"
            onClose={onClose}
            destroyOnHidden
        >
            {!candidate || !frozen ? (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无冻结快照" />
            ) : (
                <div className="space-y-5">
                    <Descriptions bordered size="small" column={2}>
                        <Descriptions.Item label="工作流 / 模型">{frozen.profileId}</Descriptions.Item>
                        <Descriptions.Item label="随机种子 (Seed)">
                            <Tag className="!m-0" color="blue">
                                {frozen.seed}
                            </Tag>
                        </Descriptions.Item>
                        <Descriptions.Item label="调度方式">
                            {candidate.dispatchMode === "cloud" ? "云端渠道" : "本地引擎"}
                        </Descriptions.Item>
                        <Descriptions.Item label="创建时间">
                            {new Date(candidate.createdAt).toLocaleString("zh-CN", { hour12: false })}
                        </Descriptions.Item>
                    </Descriptions>

                    <div className="space-y-2">
                        <div className="flex items-center justify-between">
                            <span className="text-xs font-semibold text-stone-600 dark:text-stone-300">生成正文 (Frozen)</span>
                            {frozen.promptPrimary ? (
                                <Button size="small" type="text" icon={<Copy className="size-3.5" />} onClick={() => copyText(frozen.promptPrimary, "生成正文")}>
                                    复制
                                </Button>
                            ) : null}
                        </div>
                        <div className="whitespace-pre-wrap rounded-lg border border-stone-200 bg-stone-50 p-3 text-sm dark:border-stone-800 dark:bg-stone-900">
                            {frozen.promptPrimary || <span className="text-stone-400">（空）</span>}
                        </div>
                    </div>

                    <div className="space-y-2">
                        <div className="flex items-center justify-between">
                            <span className="text-xs font-semibold text-stone-600 dark:text-stone-300">中文对照 / 导演备注 (Frozen)</span>
                            {frozen.promptZhNote ? (
                                <Button size="small" type="text" icon={<Copy className="size-3.5" />} onClick={() => copyText(frozen.promptZhNote, "导演备注")}>
                                    复制
                                </Button>
                            ) : null}
                        </div>
                        <div className="whitespace-pre-wrap rounded-lg border border-stone-200 bg-stone-50 p-3 text-sm dark:border-stone-800 dark:bg-stone-900">
                            {frozen.promptZhNote || <span className="text-stone-400">（无备注）</span>}
                        </div>
                    </div>

                    <div className="space-y-2">
                        <div className="text-xs font-semibold text-stone-600 dark:text-stone-300">冻结参数快照</div>
                        {Object.keys(frozen.params || {}).length ? (
                            <div className="flex flex-wrap gap-1.5 rounded-lg border border-stone-200 p-3 dark:border-stone-800">
                                {Object.entries(frozen.params).map(([k, v]) => (
                                    <Tag key={k} className="!m-0">
                                        {k}: {String(v)}
                                    </Tag>
                                ))}
                            </div>
                        ) : (
                            <div className="text-xs text-stone-400">无额外参数</div>
                        )}
                    </div>

                    <div className="space-y-2">
                        <div className="text-xs font-semibold text-stone-600 dark:text-stone-300">
                            冻结参考素材（来自 frozen-blobs，不受原素材替换/删除影响）
                        </div>
                        {frozen.references.length ? (
                            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                {frozen.references.map((ref) => {
                                    const blobUrl = frozenBlobUrl(projectId, ref.frozenBlobFile);
                                    return (
                                        <div
                                            key={`${ref.slotKey}-${ref.sha256}`}
                                            className="overflow-hidden rounded-lg border border-stone-200 bg-stone-50/60 dark:border-stone-800 dark:bg-stone-900/50"
                                        >
                                            <div className="flex h-36 items-center justify-center bg-black/5 dark:bg-black/30">
                                                {ref.mediaType === "image" ? (
                                                    <img src={blobUrl} alt={ref.originalRelPath} className="size-full object-contain" />
                                                ) : ref.mediaType === "video" ? (
                                                    <video src={blobUrl} controls className="size-full bg-black object-contain" />
                                                ) : (
                                                    <audio src={blobUrl} controls className="w-11/12" />
                                                )}
                                            </div>
                                            <div className="space-y-1 p-2.5 text-xs">
                                                <div className="flex items-center justify-between gap-2">
                                                    <Tag className="!m-0" color="processing">
                                                        {ref.slotKey}
                                                    </Tag>
                                                    <Tag className="!m-0 font-mono !text-[10px]" color="default">
                                                        sha256:{ref.sha256.slice(0, 10)}
                                                    </Tag>
                                                </div>
                                                <Typography.Text className="block truncate !text-[11px]" type="secondary" title={ref.originalRelPath}>
                                                    原路径：{ref.originalRelPath}
                                                </Typography.Text>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        ) : (
                            <div className="rounded-lg border border-dashed border-stone-300 p-4 text-center text-xs text-stone-400 dark:border-stone-700">
                                本次运行未使用参考素材
                            </div>
                        )}
                    </div>
                </div>
            )}
        </Drawer>
    );
}
