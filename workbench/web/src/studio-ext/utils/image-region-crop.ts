export type NormalizedCropRect = {
    rx: number;
    ry: number;
    rw: number;
    rh: number;
};

export type PixelCropBox = {
    x: number;
    y: number;
    w: number;
    h: number;
};

export type ImageRegionCropResult = {
    overviewPngBase64: string;
    cropPngBase64: string;
    naturalWidth: number;
    naturalHeight: number;
    pixelBox: PixelCropBox;
};

function clamp01(value: number): number {
    if (!Number.isFinite(value)) return 0;
    return Math.min(1, Math.max(0, value));
}

export function computePixelCropBox(
    naturalWidth: number,
    naturalHeight: number,
    rect: NormalizedCropRect,
): PixelCropBox {
    const safeW = Math.max(1, Math.round(naturalWidth));
    const safeH = Math.max(1, Math.round(naturalHeight));

    const rx = clamp01(rect.rx);
    const ry = clamp01(rect.ry);
    const maxRw = Math.max(0.001, 1 - rx);
    const maxRh = Math.max(0.001, 1 - ry);
    const rw = Math.min(maxRw, Math.max(0.001, clamp01(rect.rw)));
    const rh = Math.min(maxRh, Math.max(0.001, clamp01(rect.rh)));

    const x = Math.min(safeW - 1, Math.max(0, Math.round(rx * safeW)));
    const y = Math.min(safeH - 1, Math.max(0, Math.round(ry * safeH)));
    const w = Math.min(safeW - x, Math.max(1, Math.round(rw * safeW)));
    const h = Math.min(safeH - y, Math.max(1, Math.round(rh * safeH)));

    return { x, y, w, h };
}

function loadCorsImage(src: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.crossOrigin = "anonymous";
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error("无法加载图片以生成局部裁图"));
        img.src = src;
    });
}

function stripPngPrefix(dataUrl: string): string {
    return dataUrl.replace(/^data:image\/png;base64,/, "");
}

export async function captureImageRegionCrops(options: {
    imageSrc: string;
    rect: NormalizedCropRect;
    label?: string;
}): Promise<ImageRegionCropResult> {
    const img = await loadCorsImage(options.imageSrc);
    const naturalWidth = img.naturalWidth || img.width;
    const naturalHeight = img.naturalHeight || img.height;
    if (!naturalWidth || !naturalHeight) {
        throw new Error("图片尺寸无效");
    }

    const pixelBox = computePixelCropBox(naturalWidth, naturalHeight, options.rect);

    // 1. Overview canvas (max 960px on longest side) with crisp red box
    const maxOverview = 960;
    const overviewScale = Math.min(1, maxOverview / Math.max(naturalWidth, naturalHeight));
    const ovW = Math.max(1, Math.round(naturalWidth * overviewScale));
    const ovH = Math.max(1, Math.round(naturalHeight * overviewScale));
    const ovCanvas = document.createElement("canvas");
    ovCanvas.width = ovW;
    ovCanvas.height = ovH;
    const ovCtx = ovCanvas.getContext("2d");
    if (!ovCtx) throw new Error("Canvas 2D 上下文不可用");
    ovCtx.drawImage(img, 0, 0, ovW, ovH);

    const bx = pixelBox.x * overviewScale;
    const by = pixelBox.y * overviewScale;
    const bw = Math.max(4, pixelBox.w * overviewScale);
    const bh = Math.max(4, pixelBox.h * overviewScale);
    const strokeW = Math.max(2.5, Math.round(Math.min(ovW, ovH) * 0.0045));

    ovCtx.strokeStyle = "#ef4444";
    ovCtx.lineWidth = strokeW;
    ovCtx.strokeRect(bx, by, bw, bh);

    if (options.label && options.label.trim()) {
        const text = options.label.trim().slice(0, 24);
        ovCtx.font = "600 13px sans-serif";
        const textW = ovCtx.measureText(text).width;
        const padX = 6;
        const badgeH = 20;
        const badgeW = textW + padX * 2;
        const badgeY = by >= badgeH + 4 ? by - badgeH - 2 : Math.min(ovH - badgeH, by + 2);
        const badgeX = Math.min(Math.max(0, bx), Math.max(0, ovW - badgeW));
        ovCtx.fillStyle = "#ef4444";
        ovCtx.fillRect(badgeX, badgeY, badgeW, badgeH);
        ovCtx.fillStyle = "#ffffff";
        ovCtx.textBaseline = "middle";
        ovCtx.fillText(text, badgeX + padX, badgeY + badgeH / 2);
    }

    // 2. High-detail zoomed crop canvas (native pixels capped at 1280px)
    const maxCrop = 1280;
    const cropScale = Math.min(1, maxCrop / Math.max(pixelBox.w, pixelBox.h));
    const cpW = Math.max(1, Math.round(pixelBox.w * cropScale));
    const cpH = Math.max(1, Math.round(pixelBox.h * cropScale));
    const cpCanvas = document.createElement("canvas");
    cpCanvas.width = cpW;
    cpCanvas.height = cpH;
    const cpCtx = cpCanvas.getContext("2d");
    if (!cpCtx) throw new Error("Canvas 2D 上下文不可用");
    cpCtx.drawImage(img, pixelBox.x, pixelBox.y, pixelBox.w, pixelBox.h, 0, 0, cpW, cpH);

    const overviewPngBase64 = stripPngPrefix(ovCanvas.toDataURL("image/png"));
    const cropPngBase64 = stripPngPrefix(cpCanvas.toDataURL("image/png"));

    return {
        overviewPngBase64,
        cropPngBase64,
        naturalWidth,
        naturalHeight,
        pixelBox,
    };
}

export function captureVideoFrameDataUrl(videoEl: HTMLVideoElement): string {
    const w = videoEl.videoWidth;
    const h = videoEl.videoHeight;
    if (!w || !h) {
        throw new Error("视频帧尚未就绪，请先等待画面加载完成");
    }
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D 上下文不可用");
    ctx.drawImage(videoEl, 0, 0, w, h);
    return canvas.toDataURL("image/png");
}
