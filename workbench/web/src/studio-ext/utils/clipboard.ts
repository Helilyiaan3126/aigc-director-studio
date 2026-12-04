import copy from "copy-to-clipboard";

export async function copyTextToClipboard(text: string): Promise<boolean> {
    try {
        if (await copy(text)) return true;
    } catch {
        // Fall through to navigator.clipboard
    }
    try {
        if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(text);
            return true;
        }
    } catch {
        return false;
    }
    return false;
}

export function joinStudioAbsPath(studioRoot: string, projectId: string, relPath: string): string {
    if (!studioRoot || !projectId || !relPath) return relPath;
    const sep = studioRoot.includes("\\") ? "\\" : "/";
    const cleanRoot = studioRoot.replace(/[\\/]+$/, "");
    const cleanRel = relPath.replace(/^[\\/]+/, "").replace(/[\\/]+/g, sep);
    return `${cleanRoot}${sep}projects${sep}${projectId}${sep}${cleanRel}`;
}

export function clampMenuPosition(
    x: number,
    y: number,
    width = 230,
    height = 240,
): { left: number; top: number } {
    if (typeof window === "undefined") return { left: x, top: y };
    const margin = 12;
    const left = Math.max(margin, Math.min(x, window.innerWidth - width - margin));
    const top = Math.max(margin, Math.min(y, window.innerHeight - height - margin));
    return { left, top };
}
