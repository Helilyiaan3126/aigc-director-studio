import { useState } from "react";
import { App, Button, Modal } from "antd";
import { useTranslation } from "react-i18next";

import { useAssetStore } from "@/stores/use-asset-store";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { useCanvasUiStore } from "@/stores/canvas/use-canvas-ui-store";

type CanvasDeleteProjectsDialogProps = {
    ids?: string[];
    open?: boolean;
    onClose?: () => void;
    onDeleted?: (deletedIds: string[]) => void;
};

export function CanvasDeleteProjectsDialog({ ids: controlledIds, open: controlledOpen, onClose, onDeleted }: CanvasDeleteProjectsDialogProps = {}) {
    const { message } = App.useApp();
    const { t } = useTranslation();
    const [deleting, setDeleting] = useState(false);

    const storeIds = useCanvasUiStore((state) => state.deleteProjectIds);
    const setDeleteIds = useCanvasUiStore((state) => state.setDeleteProjectIds);
    const removeSelectedIds = useCanvasUiStore((state) => state.removeSelectedProjectIds);
    const projects = useCanvasStore((state) => state.projects);
    const deleteProjects = useCanvasStore((state) => state.deleteProjects);
    const cleanupImages = useAssetStore((state) => state.cleanupImages);

    const isControlled = controlledIds !== undefined || controlledOpen !== undefined || onClose !== undefined;
    const ids = isControlled ? (controlledIds ?? []) : storeIds;
    const open = isControlled ? Boolean(controlledOpen && ids.length > 0) : ids.length > 0;

    const singleCanvasTitle =
        ids.length === 1 ? projects.find((project) => project.id === ids[0])?.title?.trim() || t("canvas.project.untitled") : "";

    const handleClose = () => {
        if (deleting) return;
        if (isControlled) {
            onClose?.();
        } else {
            setDeleteIds([]);
        }
    };

    const confirm = async () => {
        if (deleting || ids.length === 0) return;
        setDeleting(true);
        try {
            const result = await deleteProjects(ids);
            if (result.deletedIds.length > 0) {
                cleanupImages();
                removeSelectedIds(result.deletedIds);
            }
            if (!result.ok) {
                if (result.deletedIds.length > 0) {
                    message.warning(
                        t("canvas.project.deletePartialFailed", {
                            deleted: result.deletedIds.length,
                            failed: result.failedIds.length,
                            reason: result.error || t("apiErrors.requestFailed"),
                        }),
                    );
                    if (!isControlled) {
                        setDeleteIds(result.failedIds);
                    }
                } else {
                    message.error(
                        result.error
                            ? t("canvas.project.deleteFailedWithReason", { reason: result.error })
                            : t("canvas.project.deleteFailed"),
                    );
                }
                return;
            }
            if (isControlled) {
                onClose?.();
            } else {
                setDeleteIds([]);
            }
            onDeleted?.(result.deletedIds);
        } catch (error) {
            const reason = error instanceof Error ? error.message : "";
            message.error(reason ? t("canvas.project.deleteFailedWithReason", { reason }) : t("canvas.project.deleteFailed"));
        } finally {
            setDeleting(false);
        }
    };

    return (
        <Modal
            title={ids.length === 1 ? t("canvas.project.deleteSingleTitle", { title: singleCanvasTitle }) : t("canvas.project.deleteTitle")}
            open={open}
            centered
            closable={!deleting}
            maskClosable={!deleting}
            keyboard={!deleting}
            onCancel={handleClose}
            footer={
                <>
                    <Button disabled={deleting} onClick={handleClose}>
                        {t("common.cancel")}
                    </Button>
                    <Button danger type="primary" loading={deleting} onClick={() => void confirm()}>
                        {t("common.delete")}
                    </Button>
                </>
            }
        >
            <p className="text-sm leading-6 text-stone-600 dark:text-stone-300">
                {ids.length === 1
                    ? t("canvas.project.deleteSingleDescription", { title: singleCanvasTitle })
                    : t("canvas.project.deleteDescription", { count: ids.length })}
            </p>
        </Modal>
    );
}
