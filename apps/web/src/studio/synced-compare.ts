// Synchronized multi-viewport HTML5 Canvas controller for proportional zoom/pan/crosshair
// comparison across 2-6 candidate astrophotography views with automatic native 1:1 tile refinement.

export interface SyncTileFrame {
  image: HTMLImageElement;
  cropRect: [number, number, number, number]; // source pixel rect [x0, y0, x1, y1]
}

export interface SyncCandidateFrames {
  viewId: string;
  sourceWidth: number;
  sourceHeight: number;
  base: SyncTileFrame | null;
  hiRes: SyncTileFrame | null;
}

export interface SyncViewportInfo {
  zoomPct: number; // % relative to native 1:1 source pixels
  fitZoom: number; // multiplier over fit-to-box
  hoverPixel: { x: number; y: number } | null;
  visibleRect: [number, number, number, number] | null;
  needsHiRes: boolean;
}

export interface SyncedCompareCallbacks {
  onViewportChange: (info: SyncViewportInfo) => void;
  onRequestHiRes: (visibleNorm: [number, number, number, number]) => void;
}

export class SyncedCompareController {
  private readonly callbacks: SyncedCompareCallbacks;
  private canvases = new Map<string, HTMLCanvasElement>();
  private frames = new Map<string, SyncCandidateFrames>();
  private resizeObservers: ResizeObserver[] = [];

  // Shared normalized viewport in image UV coordinates [0..1] x [0..1]
  private centerU = 0.5;
  private centerV = 0.5;
  private fitZoom = 1; // 1 = fit entire base crop inside card canvas
  private showCrosshair = true;
  private hoverUV: { u: number; v: number } | null = null;
  private refWidth = 1000;
  private refHeight = 750;
  private baseRectNorm: [number, number, number, number] = [0, 0, 1, 1];

  // Pointer drag state
  private draggingViewId: string | null = null;
  private dragStartX = 0;
  private dragStartY = 0;
  private dragStartU = 0.5;
  private dragStartV = 0.5;
  private hiResTimer: number | null = null;
  private lastHiResKey = "";

  constructor(callbacks: SyncedCompareCallbacks) {
    this.callbacks = callbacks;
  }

  destroy(): void {
    this.clearHiResTimer();
    this.disconnectCanvases();
    this.frames.clear();
  }

  private clearHiResTimer(): void {
    if (this.hiResTimer !== null) {
      window.clearTimeout(this.hiResTimer);
      this.hiResTimer = null;
    }
  }

  private disconnectCanvases(): void {
    for (const ro of this.resizeObservers) ro.disconnect();
    this.resizeObservers = [];
    this.canvases.clear();
  }

  resetSession(resetViewport = true): void {
    this.clearHiResTimer();
    this.lastHiResKey = "";
    this.frames.clear();
    if (resetViewport) {
      this.centerU = 0.5;
      this.centerV = 0.5;
      this.fitZoom = 1;
      this.hoverUV = null;
      this.baseRectNorm = [0, 0, 1, 1];
    }
  }

  clearHiResTiles(): void {
    this.lastHiResKey = "";
    for (const entry of this.frames.values()) {
      entry.hiRes = null;
    }
    this.drawAll();
  }

  setShowCrosshair(enabled: boolean): void {
    this.showCrosshair = enabled;
    this.drawAll();
  }

  isCrosshairShown(): boolean {
    return this.showCrosshair;
  }

  attachCanvases(root: HTMLElement): void {
    this.disconnectCanvases();
    const list = root.querySelectorAll<HTMLCanvasElement>("canvas[data-cmp-canvas]");
    list.forEach((canvas) => {
      const viewId = canvas.dataset.cmpCanvas;
      if (!viewId) return;
      this.canvases.set(viewId, canvas);
      this.bindCanvasEvents(viewId, canvas);
      const ro = new ResizeObserver(() => {
        this.syncCanvasSize(canvas);
        this.drawOne(viewId, canvas);
        this.emitInfo();
      });
      ro.observe(canvas);
      this.resizeObservers.push(ro);
      this.syncCanvasSize(canvas);
    });
    this.drawAll();
    this.emitInfo();
  }

  setBaseFrame(
    viewId: string,
    sourceWidth: number,
    sourceHeight: number,
    cropRect: [number, number, number, number],
    image: HTMLImageElement,
  ): void {
    const sw = Math.max(1, sourceWidth);
    const sh = Math.max(1, sourceHeight);
    if (this.frames.size === 0 || (this.refWidth === 1000 && this.refHeight === 750)) {
      this.refWidth = sw;
      this.refHeight = sh;
      this.baseRectNorm = [
        cropRect[0] / sw,
        cropRect[1] / sh,
        cropRect[2] / sw,
        cropRect[3] / sh,
      ];
    }
    const prev = this.frames.get(viewId);
    this.frames.set(viewId, {
      viewId,
      sourceWidth: sw,
      sourceHeight: sh,
      base: { image, cropRect },
      hiRes: prev?.hiRes ?? null,
    });
    this.drawAll();
    this.emitInfo();
    this.scheduleHiResCheck();
  }

  setHiResTile(viewId: string, cropRect: [number, number, number, number], image: HTMLImageElement): void {
    const entry = this.frames.get(viewId);
    if (!entry) return;
    entry.hiRes = { image, cropRect };
    const canvas = this.canvases.get(viewId);
    if (canvas) this.drawOne(viewId, canvas);
  }

  fitAll(): void {
    this.centerU = 0.5;
    this.centerV = 0.5;
    this.fitZoom = 1;
    this.clearHiResTimer();
    this.drawAll();
    this.emitInfo();
  }

  setNativeZoomPct(pct: number): void {
    const firstCanvas = this.canvases.values().next().value as HTMLCanvasElement | undefined;
    if (!firstCanvas) return;
    const geom = this.computeBaseDrawMetrics(firstCanvas);
    const baseSpanPx = Math.max(1, (this.baseRectNorm[2] - this.baseRectNorm[0]) * this.refWidth);
    // At fitZoom = 1, displayed width is geom.baseW for baseSpanPx source pixels.
    // We want (geom.baseW * fitZoom) / baseSpanPx == pct / 100.
    const desiredFitZoom = ((pct / 100) * baseSpanPx) / Math.max(1, geom.baseW);
    this.fitZoom = this.clampZoom(desiredFitZoom);
    this.clampCenter();
    this.drawAll();
    this.emitInfo();
    this.scheduleHiResCheck();
  }

  zoomBy(factor: number): void {
    this.fitZoom = this.clampZoom(this.fitZoom * factor);
    this.clampCenter();
    this.drawAll();
    this.emitInfo();
    this.scheduleHiResCheck();
  }

  requestHiResNow(): void {
    const vis = this.computeVisibleNormalizedRect();
    if (!vis) return;
    this.lastHiResKey = "";
    this.callbacks.onRequestHiRes(vis);
  }

  private clampZoom(z: number): number {
    // Allow zooming up to ~800% native pixels (or at least 32x fit zoom).
    const firstCanvas = this.canvases.values().next().value as HTMLCanvasElement | undefined;
    let maxZoom = 32;
    if (firstCanvas) {
      const geom = this.computeBaseDrawMetrics(firstCanvas);
      const baseSpanPx = Math.max(1, (this.baseRectNorm[2] - this.baseRectNorm[0]) * this.refWidth);
      maxZoom = Math.max(24, (8 * baseSpanPx) / Math.max(1, geom.baseW));
    }
    return Math.max(1, Math.min(maxZoom, z));
  }

  private clampCenter(): void {
    if (this.fitZoom <= 1.001) {
      this.centerU = 0.5;
      this.centerV = 0.5;
      return;
    }
    const halfSpan = Math.min(0.5, 0.5 / this.fitZoom);
    this.centerU = Math.max(halfSpan * 0.25, Math.min(1 - halfSpan * 0.25, this.centerU));
    this.centerV = Math.max(halfSpan * 0.25, Math.min(1 - halfSpan * 0.25, this.centerV));
  }

  private computeBaseDrawMetrics(canvas: HTMLCanvasElement): {
    cw: number;
    ch: number;
    baseW: number;
    baseH: number;
    drawW: number;
    drawH: number;
  } {
    const cw = Math.max(1, canvas.clientWidth || 320);
    const ch = Math.max(1, canvas.clientHeight || 240);
    const spanW = Math.max(1, (this.baseRectNorm[2] - this.baseRectNorm[0]) * this.refWidth);
    const spanH = Math.max(1, (this.baseRectNorm[3] - this.baseRectNorm[1]) * this.refHeight);
    const ar = spanW / spanH;
    let baseW = cw;
    let baseH = cw / ar;
    if (baseH > ch) {
      baseH = ch;
      baseW = ch * ar;
    }
    return {
      cw,
      ch,
      baseW,
      baseH,
      drawW: baseW * this.fitZoom,
      drawH: baseH * this.fitZoom,
    };
  }

  private screenToUV(canvas: HTMLCanvasElement, sx: number, sy: number): { u: number; v: number } {
    const { cw, ch, drawW, drawH } = this.computeBaseDrawMetrics(canvas);
    return {
      u: this.centerU + (sx - cw * 0.5) / Math.max(1, drawW),
      v: this.centerV + (sy - ch * 0.5) / Math.max(1, drawH),
    };
  }

  private uvToScreen(canvas: HTMLCanvasElement, u: number, v: number): { x: number; y: number } {
    const { cw, ch, drawW, drawH } = this.computeBaseDrawMetrics(canvas);
    return {
      x: cw * 0.5 + (u - this.centerU) * drawW,
      y: ch * 0.5 + (v - this.centerV) * drawH,
    };
  }

  private uvToFullSource(u: number, v: number): { x: number; y: number } {
    const [b0, b1, b2, b3] = this.baseRectNorm;
    const fu = b0 + u * (b2 - b0);
    const fv = b1 + v * (b3 - b1);
    return {
      x: Math.round(Math.max(0, Math.min(this.refWidth, fu * this.refWidth))),
      y: Math.round(Math.max(0, Math.min(this.refHeight, fv * this.refHeight))),
    };
  }

  private computeVisibleNormalizedRect(): [number, number, number, number] | null {
    const firstCanvas = this.canvases.values().next().value as HTMLCanvasElement | undefined;
    if (!firstCanvas) return null;
    const cw = Math.max(1, firstCanvas.clientWidth || 320);
    const ch = Math.max(1, firstCanvas.clientHeight || 240);
    const tl = this.screenToUV(firstCanvas, 0, 0);
    const br = this.screenToUV(firstCanvas, cw, ch);
    const [b0, b1, b2, b3] = this.baseRectNorm;
    const spanU = b2 - b0;
    const spanV = b3 - b1;
    // Map local base-crop UV [0..1] back to full source normalized [0..1] with 15% pan margin.
    const padU = (br.u - tl.u) * 0.15;
    const padV = (br.v - tl.v) * 0.15;
    const u0 = Math.max(0, Math.min(1, b0 + (tl.u - padU) * spanU));
    const v0 = Math.max(0, Math.min(1, b1 + (tl.v - padV) * spanV));
    const u1 = Math.max(0, Math.min(1, b0 + (br.u + padU) * spanU));
    const v1 = Math.max(0, Math.min(1, b1 + (br.v + padV) * spanV));
    if (u1 - u0 < 0.004 || v1 - v0 < 0.004) return null;
    return [u0, v0, u1, v1];
  }

  private isHighResNeeded(): boolean {
    const firstCanvas = this.canvases.values().next().value as HTMLCanvasElement | undefined;
    const firstFrame = this.frames.values().next().value as SyncCandidateFrames | undefined;
    if (!firstCanvas || !firstFrame?.base) return false;
    const { drawW } = this.computeBaseDrawMetrics(firstCanvas);
    const baseImgW = Math.max(1, firstFrame.base.image.naturalWidth);
    const baseSpanPx = Math.max(1, (this.baseRectNorm[2] - this.baseRectNorm[0]) * firstFrame.sourceWidth);
    // Only fetch a hi-res tile when the base thumbnail was actually downsampled AND we zoomed past its native pixels.
    return baseSpanPx > baseImgW * 1.15 && drawW > baseImgW * 1.15;
  }

  private scheduleHiResCheck(): void {
    this.clearHiResTimer();
    if (!this.isHighResNeeded()) return;
    this.hiResTimer = window.setTimeout(() => {
      this.hiResTimer = null;
      if (!this.isHighResNeeded()) return;
      const vis = this.computeVisibleNormalizedRect();
      if (!vis) return;
      const key = vis.map((n) => n.toFixed(3)).join(",");
      if (key === this.lastHiResKey) return;
      this.lastHiResKey = key;
      this.callbacks.onRequestHiRes(vis);
    }, 320);
  }

  private emitInfo(): void {
    const firstCanvas = this.canvases.values().next().value as HTMLCanvasElement | undefined;
    let zoomPct = 100;
    let visibleRect: [number, number, number, number] | null = null;
    if (firstCanvas) {
      const { drawW } = this.computeBaseDrawMetrics(firstCanvas);
      const baseSpanPx = Math.max(1, (this.baseRectNorm[2] - this.baseRectNorm[0]) * this.refWidth);
      zoomPct = Math.max(1, Math.round((drawW / baseSpanPx) * 100));
      const vis = this.computeVisibleNormalizedRect();
      if (vis) {
        visibleRect = [
          Math.round(vis[0] * this.refWidth),
          Math.round(vis[1] * this.refHeight),
          Math.round(vis[2] * this.refWidth),
          Math.round(vis[3] * this.refHeight),
        ];
      }
    }
    const hoverPixel = this.hoverUV ? this.uvToFullSource(this.hoverUV.u, this.hoverUV.v) : null;
    this.callbacks.onViewportChange({
      zoomPct,
      fitZoom: this.fitZoom,
      hoverPixel,
      visibleRect,
      needsHiRes: this.isHighResNeeded(),
    });
  }

  private syncCanvasSize(canvas: HTMLCanvasElement): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(canvas.clientWidth));
    const h = Math.max(1, Math.round(canvas.clientHeight));
    const tw = Math.round(w * dpr);
    const th = Math.round(h * dpr);
    if (canvas.width !== tw || canvas.height !== th) {
      canvas.width = tw;
      canvas.height = th;
    }
  }

  private bindCanvasEvents(viewId: string, canvas: HTMLCanvasElement): void {
    const getPos = (e: PointerEvent | WheelEvent | MouseEvent) => {
      const r = canvas.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };

    canvas.addEventListener("wheel", (e) => {
      if (this.frames.size === 0) return;
      e.preventDefault();
      const pos = getPos(e);
      const uvBefore = this.screenToUV(canvas, pos.x, pos.y);
      const factor = e.deltaY < 0 ? 1.2 : 1 / 1.2;
      this.fitZoom = this.clampZoom(this.fitZoom * factor);
      const { cw, ch, drawW, drawH } = this.computeBaseDrawMetrics(canvas);
      this.centerU = uvBefore.u - (pos.x - cw * 0.5) / Math.max(1, drawW);
      this.centerV = uvBefore.v - (pos.y - ch * 0.5) / Math.max(1, drawH);
      this.clampCenter();
      this.hoverUV = this.screenToUV(canvas, pos.x, pos.y);
      this.drawAll();
      this.emitInfo();
      this.scheduleHiResCheck();
    }, { passive: false });

    canvas.addEventListener("dblclick", () => {
      if (this.fitZoom <= 1.05) this.setNativeZoomPct(100);
      else this.fitAll();
    });

    canvas.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || this.frames.size === 0) return;
      const pos = getPos(e);
      this.draggingViewId = viewId;
      this.dragStartX = pos.x;
      this.dragStartY = pos.y;
      this.dragStartU = this.centerU;
      this.dragStartV = this.centerV;
      canvas.setPointerCapture(e.pointerId);
      canvas.style.cursor = "grabbing";
    });

    canvas.addEventListener("pointermove", (e) => {
      const pos = getPos(e);
      if (this.draggingViewId === viewId) {
        const { drawW, drawH } = this.computeBaseDrawMetrics(canvas);
        this.centerU = this.dragStartU - (pos.x - this.dragStartX) / Math.max(1, drawW);
        this.centerV = this.dragStartV - (pos.y - this.dragStartY) / Math.max(1, drawH);
        this.clampCenter();
        this.hoverUV = this.screenToUV(canvas, pos.x, pos.y);
        this.drawAll();
        this.emitInfo();
        return;
      }
      const uv = this.screenToUV(canvas, pos.x, pos.y);
      if (uv.u >= 0 && uv.u <= 1 && uv.v >= 0 && uv.v <= 1) {
        this.hoverUV = uv;
      } else {
        this.hoverUV = null;
      }
      if (this.showCrosshair) this.drawAll();
      this.emitInfo();
    });

    const endDrag = (e: PointerEvent) => {
      if (this.draggingViewId === viewId) {
        this.draggingViewId = null;
        try { canvas.releasePointerCapture(e.pointerId); } catch {}
        canvas.style.cursor = "grab";
        this.scheduleHiResCheck();
      }
    };
    canvas.addEventListener("pointerup", endDrag);
    canvas.addEventListener("pointercancel", endDrag);
    canvas.addEventListener("pointerleave", () => {
      if (!this.draggingViewId) {
        this.hoverUV = null;
        if (this.showCrosshair) this.drawAll();
        this.emitInfo();
      }
    });
  }

  drawAll(): void {
    for (const [viewId, canvas] of this.canvases.entries()) {
      this.drawOne(viewId, canvas);
    }
  }

  private drawTile(
    ctx: CanvasRenderingContext2D,
    canvas: HTMLCanvasElement,
    entry: SyncCandidateFrames,
    tile: SyncTileFrame,
    crisp: boolean,
  ): void {
    const [b0, b1, b2, b3] = this.baseRectNorm;
    const spanU = Math.max(1e-6, b2 - b0);
    const spanV = Math.max(1e-6, b3 - b1);
    const [tx0, ty0, tx1, ty1] = tile.cropRect;
    const u0 = (tx0 / entry.sourceWidth - b0) / spanU;
    const v0 = (ty0 / entry.sourceHeight - b1) / spanV;
    const u1 = (tx1 / entry.sourceWidth - b0) / spanU;
    const v1 = (ty1 / entry.sourceHeight - b1) / spanV;
    const p0 = this.uvToScreen(canvas, u0, v0);
    const p1 = this.uvToScreen(canvas, u1, v1);
    const dw = p1.x - p0.x;
    const dh = p1.y - p0.y;
    if (dw <= 0 || dh <= 0) return;
    ctx.imageSmoothingEnabled = !crisp;
    ctx.drawImage(tile.image, p0.x, p0.y, dw, dh);
  }

  private drawOne(viewId: string, canvas: HTMLCanvasElement): void {
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cw = Math.max(1, canvas.clientWidth || 320);
    const ch = Math.max(1, canvas.clientHeight || 240);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cw, ch);

    const entry = this.frames.get(viewId);
    if (!entry?.base) return;

    const { drawW } = this.computeBaseDrawMetrics(canvas);
    const baseSpanPx = Math.max(1, (this.baseRectNorm[2] - this.baseRectNorm[0]) * entry.sourceWidth);
    const nativeScale = drawW / baseSpanPx;
    const crisp = nativeScale >= 1.5;

    this.drawTile(ctx, canvas, entry, entry.base, crisp);
    if (entry.hiRes && nativeScale >= 0.7) {
      this.drawTile(ctx, canvas, entry, entry.hiRes, crisp);
    }

    // Draw synchronized hollow-center crosshair so the exact star core stays unobstructed.
    if (this.showCrosshair && this.hoverUV) {
      const pt = this.uvToScreen(canvas, this.hoverUV.u, this.hoverUV.v);
      if (pt.x >= 0 && pt.x <= cw && pt.y >= 0 && pt.y <= ch) {
        const gap = 6;
        const arm = 16;
        ctx.save();
        ctx.strokeStyle = "rgba(15, 23, 42, 0.75)";
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(pt.x - arm, pt.y); ctx.lineTo(pt.x - gap, pt.y);
        ctx.moveTo(pt.x + gap, pt.y); ctx.lineTo(pt.x + arm, pt.y);
        ctx.moveTo(pt.x, pt.y - arm); ctx.lineTo(pt.x, pt.y - gap);
        ctx.moveTo(pt.x, pt.y + gap); ctx.lineTo(pt.x, pt.y + arm);
        ctx.stroke();

        ctx.strokeStyle = "rgba(70, 156, 224, 0.92)";
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.moveTo(pt.x - arm, pt.y); ctx.lineTo(pt.x - gap, pt.y);
        ctx.moveTo(pt.x + gap, pt.y); ctx.lineTo(pt.x + arm, pt.y);
        ctx.moveTo(pt.x, pt.y - arm); ctx.lineTo(pt.x, pt.y - gap);
        ctx.moveTo(pt.x, pt.y + gap); ctx.lineTo(pt.x, pt.y + arm);
        ctx.stroke();
        ctx.restore();
      }
    }
  }
}
