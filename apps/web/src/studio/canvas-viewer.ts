// Interactive HTML5 Canvas Astrophotography Darkroom Monitor
// Supports zoom/pan, instant Space-blink & Split Before/After, live R/G/B/L/Clipping overlays,
// 60fps RGB/L pixel probe, client-side ROI local histogram/stats, and AI visual teaching annotations.
import { analyzeNoiseSpectrumFromRgba, type NoiseAnalysisRegion } from "./noise-spectrum.js";
import { analyzeStarsFromRgba } from "./star-audit.js";
import type {
  AnnotationKind,
  CanvasAnnotation,
  CompareMode,
  DarkCastKind,
  FrameClipStats,
  FrameDiagnostics,
  InspectFilter,
  NoiseSpectrumData,
  PixelProbe,
  RoiLiveStats,
  StarPostAuditData,
} from "./types.js";

export interface LoadedFrame {
  label: string;
  image: HTMLImageElement;
  width: number;
  height: number;
  sourceWidth: number;
  sourceHeight: number;
  cropRect: [number, number, number, number];
}

export interface ViewerCallbacks {
  onHoverPixel: (px: PixelProbe | null) => void;
  onRoiChange: (rect: [number, number, number, number] | null, stats: RoiLiveStats | null) => void;
  onRoiScreenBox?: (box: { x: number; y: number; w: number; h: number } | null, dragging: boolean) => void;
  onZoomChange: (zoomPct: number) => void;
  onBlinkChange: (showingB: boolean) => void;
  onFrameStats?: (stats: FrameClipStats | null) => void;
  onDiagnosticsChange?: (diagA: FrameDiagnostics | null, diagB: FrameDiagnostics | null) => void;
  onAnnotationSelect?: (ann: CanvasAnnotation | null, screenPos: { x: number; y: number } | null) => void;
}

interface CachedPixels {
  width: number;
  height: number;
  data: Uint8ClampedArray;
  clip: FrameClipStats;
  diag: FrameDiagnostics;
}

interface AnnotationHitArea {
  ann: CanvasAnnotation;
  x: number;
  y: number;
  w: number;
  h: number;
  anchorX: number;
  anchorY: number;
}

const ANN_COLORS: Record<AnnotationKind, { stroke: string; fill: string; badge: string }> = {
  info: { stroke: "#469CE0", fill: "rgba(70, 156, 224, 0.12)", badge: "#469CE0" },
  issue: { stroke: "#E05D5D", fill: "rgba(224, 93, 93, 0.14)", badge: "#E05D5D" },
  good: { stroke: "#46B89A", fill: "rgba(70, 184, 154, 0.12)", badge: "#46B89A" },
  target: { stroke: "#EAB34B", fill: "rgba(234, 179, 75, 0.14)", badge: "#EAB34B" },
};

const pixelCache = new WeakMap<HTMLImageElement, CachedPixels>();
const filteredCanvasCache = new WeakMap<HTMLImageElement, Record<string, HTMLCanvasElement>>();
const starAuditCache = new WeakMap<HTMLImageElement, StarPostAuditData>();
const noiseSpectrumCache = new WeakMap<HTMLImageElement, Map<string, NoiseSpectrumData | null>>();

function extractStarAudit(frame: LoadedFrame): StarPostAuditData | null {
  const cached = starAuditCache.get(frame.image);
  if (cached) return cached;
  const px = extractPixels(frame);
  if (!px) return null;
  const audit = analyzeStarsFromRgba(px.data, px.width, px.height, frame.cropRect, 100);
  starAuditCache.set(frame.image, audit);
  return audit;
}

function mapSourceRectToFrameRegion(
  frame: LoadedFrame,
  pxW: number,
  pxH: number,
  roiRect?: [number, number, number, number] | null,
): NoiseAnalysisRegion | null {
  if (!roiRect) return null;
  const [cx0, cy0, cx1, cy1] = frame.cropRect;
  const cw = Math.max(1, cx1 - cx0);
  const ch = Math.max(1, cy1 - cy0);
  const ix0 = Math.max(0, Math.min(pxW - 1, Math.floor(((roiRect[0] - cx0) / cw) * pxW)));
  const iy0 = Math.max(0, Math.min(pxH - 1, Math.floor(((roiRect[1] - cy0) / ch) * pxH)));
  const ix1 = Math.max(ix0, Math.min(pxW, Math.ceil(((roiRect[2] - cx0) / cw) * pxW)));
  const iy1 = Math.max(iy0, Math.min(pxH, Math.ceil(((roiRect[3] - cy0) / ch) * pxH)));
  const w = ix1 - ix0;
  const h = iy1 - iy0;
  if (w < 24 || h < 24) return null;
  return { x0: ix0, y0: iy0, w, h };
}

function extractNoiseSpectrum(
  frame: LoadedFrame,
  roiRect?: [number, number, number, number] | null,
): NoiseSpectrumData | null {
  const px = extractPixels(frame);
  if (!px) return null;
  const region = mapSourceRectToFrameRegion(frame, px.width, px.height, roiRect);
  const key = region ? `${region.x0},${region.y0},${region.w},${region.h}` : "auto";
  let byKey = noiseSpectrumCache.get(frame.image);
  if (byKey?.has(key)) {
    return byKey.get(key) ?? null;
  }
  const cropW = Math.max(1, frame.cropRect[2] - frame.cropRect[0]);
  const pxScale = cropW / Math.max(1, px.width);
  const spec = analyzeNoiseSpectrumFromRgba(px.data, px.width, px.height, pxScale, region);
  if (!byKey) {
    byKey = new Map();
    noiseSpectrumCache.set(frame.image, byKey);
  }
  if (byKey.size > 8) byKey.clear();
  byKey.set(key, spec);
  return spec;
}

function quantileFromBins(bins: number[], total: number, q: number): number {
  if (total <= 0) return 0;
  const target = total * q;
  let acc = 0;
  for (let i = 0; i < bins.length; ++i) {
    acc += bins[i]!;
    if (acc >= target) return (i + 0.5) / bins.length;
  }
  return 1;
}

function classifyDarkCast(dr: number, dg: number, db: number): DarkCastKind {
  const spread = Math.max(dr, dg, db) - Math.min(dr, dg, db);
  if (spread < 0.012) return "neutral";
  const maxC = Math.max(dr, dg, db);
  const minC = Math.min(dr, dg, db);
  if (dg === minC && dr > 0.003 && db > 0.003) return "magenta";
  if (dr === minC && dg > 0.003 && db > 0.003) return "cyan";
  if (db === minC && dr > 0.003 && dg > 0.003) return "yellow";
  if (dr === maxC) return "red";
  if (dg === maxC) return "green";
  return "blue";
}

function extractPixels(frame: LoadedFrame): CachedPixels | null {
  const cached = pixelCache.get(frame.image);
  if (cached) return cached;
  const w = Math.max(1, frame.width || frame.image.naturalWidth);
  const h = Math.max(1, frame.height || frame.image.naturalHeight);
  try {
    const off = document.createElement("canvas");
    off.width = w;
    off.height = h;
    const octx = off.getContext("2d", { willReadFrequently: true });
    if (!octx) return null;
    octx.drawImage(frame.image, 0, 0, w, h);
    const imgData = octx.getImageData(0, 0, w, h);
    const data = imgData.data;
    const total = w * h;

    // Sample up to ~240k evenly spaced 2D grid pixels so full broadcast scopes (256-bin, Waveform, Parade, Vectorscope) stay < 5ms.
    const stride = total > 260_000 ? Math.max(1, Math.floor(Math.sqrt(total / 220_000))) : 1;
    const BINS = 64;
    const binsR = new Array<number>(BINS).fill(0);
    const binsG = new Array<number>(BINS).fill(0);
    const binsB = new Array<number>(BINS).fill(0);
    const binsL = new Array<number>(BINS).fill(0);
    const r256 = new Uint32Array(256);
    const g256 = new Uint32Array(256);
    const b256 = new Uint32Array(256);
    const l256u = new Uint32Array(256);
    const l256 = new Array<number>(256).fill(0);
    const satBins = new Array<number>(64).fill(0);
    const hueBins = new Array<number>(12).fill(0);

    // Real 2D pixel-density broadcast scope accumulators (Waveform, RGB Parade, BT.709 Vectorscope)
    const waveW = 192;
    const waveH = 112;
    const waveformL = new Uint16Array(waveW * waveH);
    const paradeW = 112;
    const paradeR = new Uint16Array(paradeW * waveH);
    const paradeG = new Uint16Array(paradeW * waveH);
    const paradeB = new Uint16Array(paradeW * waveH);
    const vecSize = 144;
    const vecCount = new Uint16Array(vecSize * vecSize);
    const vecR = new Uint32Array(vecSize * vecSize);
    const vecG = new Uint32Array(vecSize * vecSize);
    const vecB = new Uint32Array(vecSize * vecSize);

    const invW = 1 / Math.max(1, w);
    const maxRow = waveH - 1;
    const vecHalf = (vecSize - 1) * 0.5;
    const vecSpan = 0.54; // Rec.709 max |Cb|,|Cr| = 0.50 -> slight headroom inside circle

    let sampled = 0;
    let shadowCount = 0;
    let highCount = 0;
    let blackCount = 0;
    let dustCount = 0;
    let midCount = 0;
    let hiToneCount = 0;
    let satSampled = 0;
    let overSatCount = 0;
    let darkCount = 0;
    let darkChromaSum = 0;
    let darkHighSatCount = 0;
    let darkRSum = 0;
    let darkGSum = 0;
    let darkBSum = 0;

    for (let y = 0; y < h; y += stride) {
      const rowOff = y * w * 4;
      for (let x = 0; x < w; x += stride) {
        const p = rowOff + x * 4;
        const r8 = data[p]!;
        const g8 = data[p + 1]!;
        const b8 = data[p + 2]!;
        if (r8 <= 2 && g8 <= 2 && b8 <= 2) shadowCount++;
        if (r8 >= 252 || g8 >= 252 || b8 >= 252) highCount++;

        const r = r8 / 255;
        const g = g8 / 255;
        const b = b8 / 255;
        const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        const lIdx256 = Math.min(255, Math.floor(l * 255.999));

        r256[r8]!++;
        g256[g8]!++;
        b256[b8]!++;
        l256u[lIdx256]!++;
        l256[lIdx256]!++;

        binsR[r8 >> 2]!++;
        binsG[g8 >> 2]!++;
        binsB[b8 >> 2]!++;
        binsL[lIdx256 >> 2]!++;

        // Luma Waveform + RGB Parade column/IRE accumulation
        const xNorm = x * invW;
        const wx = Math.min(waveW - 1, (xNorm * waveW) | 0);
        const wyL = maxRow - Math.min(maxRow, (l * maxRow + 0.5) | 0);
        const wIdx = wyL * waveW + wx;
        if (waveformL[wIdx]! < 65535) waveformL[wIdx]!++;

        const pxCol = Math.min(paradeW - 1, (xNorm * paradeW) | 0);
        const wyR = maxRow - Math.min(maxRow, (r * maxRow + 0.5) | 0);
        const wyG = maxRow - Math.min(maxRow, (g * maxRow + 0.5) | 0);
        const wyB = maxRow - Math.min(maxRow, (b * maxRow + 0.5) | 0);
        const iR = wyR * paradeW + pxCol;
        const iG = wyG * paradeW + pxCol;
        const iB = wyB * paradeW + pxCol;
        if (paradeR[iR]! < 65535) paradeR[iR]!++;
        if (paradeG[iG]! < 65535) paradeG[iG]!++;
        if (paradeB[iB]! < 65535) paradeB[iB]!++;

        // ITU-R BT.709 Vectorscope (Cb horizontal, Cr vertical upward -> broadcast standard orientation)
        const cb = -0.1146 * r - 0.3854 * g + 0.5 * b;
        const cr = 0.5 * r - 0.4542 * g - 0.0458 * b;
        const vx = Math.max(0, Math.min(vecSize - 1, Math.round(vecHalf + (cb / vecSpan) * vecHalf)));
        const vy = Math.max(0, Math.min(vecSize - 1, Math.round(vecHalf - (cr / vecSpan) * vecHalf)));
        const vIdx = vy * vecSize + vx;
        if (vecCount[vIdx]! < 65535) {
          vecCount[vIdx]!++;
          vecR[vIdx]! += r8;
          vecG[vIdx]! += g8;
          vecB[vIdx]! += b8;
        }

        if (l < 0.05) blackCount++;
        else if (l < 0.18) dustCount++;
        else if (l < 0.65) midCount++;
        else hiToneCount++;

        const maxC = r > g ? (r > b ? r : b) : (g > b ? g : b);
        const minC = r < g ? (r < b ? r : b) : (g < b ? g : b);
        const delta = maxC - minC;
        const sat = maxC > 0.001 ? delta / maxC : 0;

        if (maxC > 0.04) {
          satSampled++;
          satBins[Math.min(63, Math.floor(sat * 63.999))]!++;
          if (sat > 0.85 && maxC > 0.2) overSatCount++;
          if (sat > 0.08 && delta > 0.01) {
            let hDeg = 0;
            if (maxC === r) hDeg = 60 * (((g - b) / delta) % 6);
            else if (maxC === g) hDeg = 60 * ((b - r) / delta + 2);
            else hDeg = 60 * ((r - g) / delta + 4);
            if (hDeg < 0) hDeg += 360;
            const hBin = Math.min(11, Math.floor(hDeg / 30));
            hueBins[hBin]! += sat;
          }
        }

        if (l >= 0.02 && l <= 0.18) {
          darkCount++;
          darkChromaSum += delta;
          if (sat > 0.35) darkHighSatCount++;
          darkRSum += r;
          darkGSum += g;
          darkBSum += b;
        }

        sampled++;
      }
    }

    const inv = sampled > 0 ? 100 / sampled : 0;
    const clip: FrameClipStats = {
      shadowClipPct: shadowCount * inv,
      highlightClipPct: highCount * inv,
    };

    const darkMeanR = darkCount > 0 ? darkRSum / darkCount : 0;
    const darkMeanG = darkCount > 0 ? darkGSum / darkCount : 0;
    const darkMeanB = darkCount > 0 ? darkBSum / darkCount : 0;
    const darkAvg = (darkMeanR + darkMeanG + darkMeanB) / 3;
    const dR = darkMeanR - darkAvg;
    const dG = darkMeanG - darkAvg;
    const dB = darkMeanB - darkAvg;

    const diag: FrameDiagnostics = {
      sampleCount: sampled,
      bins: { r: binsR, g: binsG, b: binsB, l: binsL },
      telemetry: {
        bins256: { r: r256, g: g256, b: b256, l: l256u },
        waveW,
        waveH,
        waveformL,
        paradeW,
        paradeR,
        paradeG,
        paradeB,
        vecSize,
        vecCount,
        vecR,
        vecG,
        vecB,
      },
      p01L: quantileFromBins(l256, sampled, 0.01),
      p50L: quantileFromBins(l256, sampled, 0.5),
      p99L: quantileFromBins(l256, sampled, 0.99),
      shadowClipPct: clip.shadowClipPct,
      highlightClipPct: clip.highlightClipPct,
      tones: {
        blackPct: blackCount * inv,
        dustPct: dustCount * inv,
        midPct: midCount * inv,
        highPct: hiToneCount * inv,
      },
      hueBins,
      satMedian: quantileFromBins(satBins, satSampled, 0.5),
      satP95: quantileFromBins(satBins, satSampled, 0.95),
      overSatPct: satSampled > 0 ? (overSatCount / satSampled) * 100 : 0,
      darkChromaMean: darkCount > 0 ? darkChromaSum / darkCount : 0,
      darkHighSatPct: darkCount > 0 ? (darkHighSatCount / darkCount) * 100 : 0,
      darkCast: {
        kind: classifyDarkCast(dR, dG, dB),
        deltaR: dR,
        deltaG: dG,
        deltaB: dB,
      },
    };

    const entry: CachedPixels = { width: w, height: h, data, clip, diag };
    pixelCache.set(frame.image, entry);
    return entry;
  } catch {
    return null;
  }
}

function getFilteredSource(frame: LoadedFrame, filter: InspectFilter, clipOverlay: boolean): CanvasImageSource {
  const effectiveClip = clipOverlay || filter === "clipping";
  const effectiveCh: "rgb" | "r" | "g" | "b" | "l" = filter === "clipping" ? "rgb" : filter;
  if (effectiveCh === "rgb" && !effectiveClip) return frame.image;

  const cacheKey = `${effectiveCh}:${effectiveClip ? 1 : 0}`;
  let map = filteredCanvasCache.get(frame.image);
  if (!map) {
    map = {};
    filteredCanvasCache.set(frame.image, map);
  }
  const existing = map[cacheKey];
  if (existing) return existing;

  const px = extractPixels(frame);
  if (!px) return frame.image;

  const off = document.createElement("canvas");
  off.width = px.width;
  off.height = px.height;
  const octx = off.getContext("2d");
  if (!octx) return frame.image;

  const out = octx.createImageData(px.width, px.height);
  const src = px.data;
  const dst = out.data;
  const len = src.length;

  if (effectiveCh === "rgb") {
    // RGB + Clipping Warning Overlay (Red >= 99%, Blue <= 1%)
    for (let i = 0; i < len; i += 4) {
      const r = src[i]!;
      const g = src[i + 1]!;
      const b = src[i + 2]!;
      if (r >= 252 || g >= 252 || b >= 252) {
        dst[i] = 239;
        dst[i + 1] = 68;
        dst[i + 2] = 68;
      } else if (r <= 2 && g <= 2 && b <= 2) {
        dst[i] = 59;
        dst[i + 1] = 130;
        dst[i + 2] = 246;
      } else {
        dst[i] = Math.round(r * 0.78);
        dst[i + 1] = Math.round(g * 0.78);
        dst[i + 2] = Math.round(b * 0.78);
      }
      dst[i + 3] = 255;
    }
  } else if (effectiveCh === "r" || effectiveCh === "g" || effectiveCh === "b") {
    const chOffset = effectiveCh === "r" ? 0 : effectiveCh === "g" ? 1 : 2;
    for (let i = 0; i < len; i += 4) {
      const v = src[i + chOffset]!;
      if (effectiveClip && v >= 252) {
        dst[i] = 239;
        dst[i + 1] = 68;
        dst[i + 2] = 68;
      } else if (effectiveClip && v <= 2) {
        dst[i] = 59;
        dst[i + 1] = 130;
        dst[i + 2] = 246;
      } else {
        const tone = effectiveClip ? Math.round(v * 0.78) : v;
        dst[i] = tone;
        dst[i + 1] = tone;
        dst[i + 2] = tone;
      }
      dst[i + 3] = 255;
    }
  } else {
    // CIE L* Luminance (optionally with per-luminance clipping warning)
    for (let i = 0; i < len; i += 4) {
      const lum = Math.round(0.2126 * src[i]! + 0.7152 * src[i + 1]! + 0.0722 * src[i + 2]!);
      if (effectiveClip && lum >= 252) {
        dst[i] = 239;
        dst[i + 1] = 68;
        dst[i + 2] = 68;
      } else if (effectiveClip && lum <= 2) {
        dst[i] = 59;
        dst[i + 1] = 130;
        dst[i + 2] = 246;
      } else {
        const tone = effectiveClip ? Math.round(lum * 0.78) : lum;
        dst[i] = tone;
        dst[i + 1] = tone;
        dst[i + 2] = tone;
      }
      dst[i + 3] = 255;
    }
  }

  octx.putImageData(out, 0, 0);
  map[cacheKey] = off;
  return off;
}

export class AstroCanvasViewer {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly callbacks: ViewerCallbacks;
  private readonly ro: ResizeObserver;

  private frameA: LoadedFrame | null = null;
  private frameB: LoadedFrame | null = null;
  private compareMode: CompareMode = "single";
  private inspectFilter: InspectFilter = "rgb";
  private clipOverlay = false;
  private badgeLabels: { aPrefix: string; bPrefix: string; blinkPrefix: string } = {
    aPrefix: "Active A",
    bPrefix: "Ref B",
    blinkPrefix: "Blink B",
  };
  private splitFrac = 0.5;
  private blinkShowB = false;
  private holdBlinkActive = false;

  // AI visual teaching annotations
  private annotations: CanvasAnnotation[] = [];
  private annotationsVisible = true;
  private activeAnnotationId: string | null = null;
  private annotationHits: AnnotationHitArea[] = [];

  // Viewport transform: screenX = offsetX + imageX * scale
  private scale = 1;
  private offsetX = 0;
  private offsetY = 0;
  private fitted = true;

  // Pointer interaction state
  private roiToolActive = false;
  private roiRectSource: [number, number, number, number] | null = null;
  private dragKind: "none" | "pan" | "split" | "roi" = "none";
  private dragStartX = 0;
  private dragStartY = 0;
  private panStartOffsetX = 0;
  private panStartOffsetY = 0;
  private dragMoved = false;
  private roiAnchorImg: { x: number; y: number } | null = null;

  constructor(canvas: HTMLCanvasElement, callbacks: ViewerCallbacks) {
    this.canvas = canvas;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("2D canvas context unavailable");
    this.ctx = ctx;
    this.callbacks = callbacks;

    this.ro = new ResizeObserver(() => {
      this.syncCanvasSize();
      if (this.fitted) this.fitToView();
      else this.draw();
    });
    this.ro.observe(canvas);

    this.bindEvents();
    this.syncCanvasSize();
  }

  destroy(): void {
    this.ro.disconnect();
  }

  setFrameA(frame: LoadedFrame | null, preserveViewport = false): void {
    const prevSameGeom =
      preserveViewport &&
      this.frameA &&
      frame &&
      this.frameA.width === frame.width &&
      this.frameA.height === frame.height &&
      this.frameA.cropRect.every((v, i) => v === frame.cropRect[i]);
    this.frameA = frame;
    const pxA = frame ? extractPixels(frame) : null;
    const pxB = this.frameB ? extractPixels(this.frameB) : null;
    this.callbacks.onFrameStats?.(pxA ? pxA.clip : null);
    this.callbacks.onDiagnosticsChange?.(pxA ? pxA.diag : null, pxB ? pxB.diag : null);
    if (!prevSameGeom) {
      this.fitToView();
    } else {
      this.draw();
    }
    if (this.roiRectSource && frame) {
      this.callbacks.onRoiChange(this.roiRectSource, this.computeRoiStats(this.roiRectSource));
    }
  }

  setFrameB(frame: LoadedFrame | null): void {
    this.frameB = frame;
    if (!frame) {
      this.compareMode = "single";
      this.blinkShowB = false;
      this.holdBlinkActive = false;
    }
    const pxA = this.frameA ? extractPixels(this.frameA) : null;
    const pxB = frame ? extractPixels(frame) : null;
    this.callbacks.onDiagnosticsChange?.(pxA ? pxA.diag : null, pxB ? pxB.diag : null);
    this.draw();
  }

  getFrameA(): LoadedFrame | null {
    return this.frameA;
  }

  getFrameB(): LoadedFrame | null {
    return this.frameB;
  }

  getStarAuditA(): StarPostAuditData | null {
    return this.frameA ? extractStarAudit(this.frameA) : null;
  }

  getStarAuditB(): StarPostAuditData | null {
    return this.frameB ? extractStarAudit(this.frameB) : null;
  }

  getNoiseSpectrumA(roiRect?: [number, number, number, number] | null): NoiseSpectrumData | null {
    return this.frameA ? extractNoiseSpectrum(this.frameA, roiRect) : null;
  }

  getNoiseSpectrumB(roiRect?: [number, number, number, number] | null): NoiseSpectrumData | null {
    return this.frameB ? extractNoiseSpectrum(this.frameB, roiRect) : null;
  }

  setInspectFilter(filter: InspectFilter): void {
    if (filter === "clipping") {
      this.setClipOverlay(true);
      return;
    }
    if (this.inspectFilter === filter) return;
    this.inspectFilter = filter;
    this.draw();
  }

  getInspectFilter(): InspectFilter {
    return this.inspectFilter;
  }

  setClipOverlay(active: boolean): void {
    if (this.clipOverlay === active) return;
    this.clipOverlay = active;
    this.draw();
  }

  isClipOverlayActive(): boolean {
    return this.clipOverlay;
  }

  setBadgeLabels(labels: { aPrefix: string; bPrefix: string; blinkPrefix: string }): void {
    this.badgeLabels = labels;
    this.draw();
  }

  setCompareMode(mode: CompareMode): void {
    this.compareMode = this.frameB ? mode : "single";
    if (this.compareMode !== "blink") {
      this.blinkShowB = false;
      this.callbacks.onBlinkChange(false);
    }
    this.draw();
  }

  getCompareMode(): CompareMode {
    return this.compareMode;
  }

  /** Instant hold-to-blink (e.g. holding Space in darkroom mode). */
  setHoldBlink(active: boolean): boolean {
    if (!this.frameB) {
      this.holdBlinkActive = false;
      return false;
    }
    if (this.holdBlinkActive === active) return active;
    this.holdBlinkActive = active;
    this.callbacks.onBlinkChange(active);
    this.draw();
    return active;
  }

  toggleBlink(): boolean {
    if (!this.frameB) return false;
    if (this.compareMode !== "blink") this.compareMode = "blink";
    this.blinkShowB = !this.blinkShowB;
    this.callbacks.onBlinkChange(this.blinkShowB);
    this.draw();
    return this.blinkShowB;
  }

  setAnnotations(annotations: CanvasAnnotation[]): void {
    this.annotations = annotations;
    if (this.activeAnnotationId && !annotations.some((a) => a.id === this.activeAnnotationId)) {
      this.activeAnnotationId = null;
      this.callbacks.onAnnotationSelect?.(null, null);
    }
    this.draw();
  }

  setAnnotationsVisible(visible: boolean): void {
    this.annotationsVisible = visible;
    if (!visible) {
      this.activeAnnotationId = null;
      this.callbacks.onAnnotationSelect?.(null, null);
    }
    this.draw();
  }

  setActiveAnnotation(id: string | null): void {
    this.activeAnnotationId = id;
    this.draw();
  }

  focusSourceRect(rect: [number, number, number, number]): void {
    const f = this.frameA;
    if (!f || f.width <= 0 || f.height <= 0) return;
    this.syncCanvasSize();
    const [cx0, cy0, cx1, cy1] = f.cropRect;
    const cw = Math.max(1, cx1 - cx0);
    const ch = Math.max(1, cy1 - cy0);
    const rx0 = ((rect[0] - cx0) / cw) * f.width;
    const ry0 = ((rect[1] - cy0) / ch) * f.height;
    const rx1 = ((rect[2] - cx0) / cw) * f.width;
    const ry1 = ((rect[3] - cy0) / ch) * f.height;
    const rw = Math.max(8, rx1 - rx0);
    const rh = Math.max(8, ry1 - ry0);
    const viewW = this.canvas.clientWidth || 640;
    const viewH = this.canvas.clientHeight || 420;
    const targetScale = Math.max(0.2, Math.min(12, Math.min((viewW * 0.72) / rw, (viewH * 0.72) / rh)));
    const midX = (rx0 + rx1) * 0.5;
    const midY = (ry0 + ry1) * 0.5;
    this.scale = targetScale;
    this.offsetX = viewW * 0.5 - midX * this.scale;
    this.offsetY = viewH * 0.5 - midY * this.scale;
    this.fitted = false;
    this.emitZoom();
    this.draw();
  }

  focusSourcePoint(x: number, y: number): void {
    const f = this.frameA;
    if (!f) return;
    const half = Math.max(160, Math.round(Math.min(f.sourceWidth, f.sourceHeight) * 0.14));
    this.focusSourceRect([
      Math.max(0, x - half),
      Math.max(0, y - half),
      Math.min(f.sourceWidth, x + half),
      Math.min(f.sourceHeight, y + half),
    ]);
  }

  setRoiToolActive(active: boolean): void {
    this.roiToolActive = active;
    this.canvas.style.cursor = active ? "crosshair" : "grab";
    this.draw();
  }

  isRoiToolActive(): boolean {
    return this.roiToolActive;
  }

  setRoiRect(rect: [number, number, number, number] | null): void {
    this.roiRectSource = rect;
    this.callbacks.onRoiChange(rect, rect ? this.computeRoiStats(rect) : null);
    this.draw();
  }

  getRoiRect(): [number, number, number, number] | null {
    return this.roiRectSource;
  }

  /**
   * Crops the currently displayed Frame A (including active R/G/B/L* channel filter
   * and highlight/shadow clipping warning overlay) to the given source-pixel ROI rect.
   */
  captureRoiDataUrl(
    rect: [number, number, number, number],
    maxEdge = 1200,
    quality = 0.92,
  ): { dataUrl: string; width: number; height: number; mimeType: "image/jpeg" } | null {
    const f = this.frameA;
    if (!f || f.width <= 0 || f.height <= 0) return null;
    const [cx0, cy0, cx1, cy1] = f.cropRect;
    const cw = Math.max(1, cx1 - cx0);
    const ch = Math.max(1, cy1 - cy0);
    const sx0 = Math.max(0, Math.min(f.width - 1, Math.floor(((rect[0] - cx0) / cw) * f.width)));
    const sy0 = Math.max(0, Math.min(f.height - 1, Math.floor(((rect[1] - cy0) / ch) * f.height)));
    const sx1 = Math.max(sx0 + 1, Math.min(f.width, Math.ceil(((rect[2] - cx0) / cw) * f.width)));
    const sy1 = Math.max(sy0 + 1, Math.min(f.height, Math.ceil(((rect[3] - cy0) / ch) * f.height)));
    const sw = Math.max(1, sx1 - sx0);
    const sh = Math.max(1, sy1 - sy0);
    const scale = Math.min(1, maxEdge / Math.max(sw, sh));
    const dw = Math.max(1, Math.round(sw * scale));
    const dh = Math.max(1, Math.round(sh * scale));
    try {
      const src = getFilteredSource(f, this.inspectFilter, this.clipOverlay);
      const off = document.createElement("canvas");
      off.width = dw;
      off.height = dh;
      const octx = off.getContext("2d");
      if (!octx) return null;
      octx.imageSmoothingEnabled = true;
      octx.imageSmoothingQuality = "high";
      octx.drawImage(src, sx0, sy0, sw, sh, 0, 0, dw, dh);
      const dataUrl = off.toDataURL("image/jpeg", quality);
      if (!dataUrl.startsWith("data:image/jpeg;base64,")) return null;
      return { dataUrl, width: dw, height: dh, mimeType: "image/jpeg" };
    } catch {
      return null;
    }
  }

  computeRoiStats(rect: [number, number, number, number]): RoiLiveStats | null {
    const f = this.frameA;
    if (!f) return null;
    const px = extractPixels(f);
    if (!px) return null;
    const [cx0, cy0, cx1, cy1] = f.cropRect;
    const cw = Math.max(1, cx1 - cx0);
    const ch = Math.max(1, cy1 - cy0);
    const ix0 = Math.max(0, Math.min(px.width - 1, Math.floor(((rect[0] - cx0) / cw) * px.width)));
    const iy0 = Math.max(0, Math.min(px.height - 1, Math.floor(((rect[1] - cy0) / ch) * px.height)));
    const ix1 = Math.max(ix0 + 1, Math.min(px.width, Math.ceil(((rect[2] - cx0) / cw) * px.width)));
    const iy1 = Math.max(iy0 + 1, Math.min(px.height, Math.ceil(((rect[3] - cy0) / ch) * px.height)));

    const total = (ix1 - ix0) * (iy1 - iy0);
    const step = total > 120_000 ? Math.max(1, Math.floor(Math.sqrt(total / 80_000))) : 1;
    const BINS = 128;
    const binsR = new Array<number>(BINS).fill(0);
    const binsG = new Array<number>(BINS).fill(0);
    const binsB = new Array<number>(BINS).fill(0);

    let sumR = 0, sumG = 0, sumB = 0, sumL = 0;
    let sumR2 = 0, sumG2 = 0, sumB2 = 0, sumL2 = 0;
    let shadowCount = 0;
    let highCount = 0;
    let n = 0;

    const data = px.data;
    for (let y = iy0; y < iy1; y += step) {
      const rowOff = y * px.width * 4;
      for (let x = ix0; x < ix1; x += step) {
        const p = rowOff + x * 4;
        const r8 = data[p]!;
        const g8 = data[p + 1]!;
        const b8 = data[p + 2]!;
        const r = r8 / 255;
        const g = g8 / 255;
        const b = b8 / 255;
        const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        sumR += r; sumG += g; sumB += b; sumL += l;
        sumR2 += r * r; sumG2 += g * g; sumB2 += b * b; sumL2 += l * l;
        if (r8 <= 2 && g8 <= 2 && b8 <= 2) shadowCount++;
        if (r8 >= 252 || g8 >= 252 || b8 >= 252) highCount++;
        binsR[Math.min(BINS - 1, Math.floor((r8 / 256) * BINS))]!++;
        binsG[Math.min(BINS - 1, Math.floor((g8 / 256) * BINS))]!++;
        binsB[Math.min(BINS - 1, Math.floor((b8 / 256) * BINS))]!++;
        n++;
      }
    }
    if (n === 0) return null;
    const meanR = sumR / n;
    const meanG = sumG / n;
    const meanB = sumB / n;
    const meanL = sumL / n;
    const sd = (sq: number, m: number) => Math.sqrt(Math.max(0, sq / n - m * m));
    return {
      rect,
      sampleCount: n,
      mean: { r: meanR, g: meanG, b: meanB, l: meanL },
      stdDev: { r: sd(sumR2, meanR), g: sd(sumG2, meanG), b: sd(sumB2, meanB), l: sd(sumL2, meanL) },
      shadowClipPct: (shadowCount / n) * 100,
      highlightClipPct: (highCount / n) * 100,
      bins: { r: binsR, g: binsG, b: binsB },
    };
  }

  fitToView(): void {
    this.syncCanvasSize();
    const f = this.frameA;
    if (!f || f.width <= 0 || f.height <= 0) {
      this.scale = 1;
      this.offsetX = 0;
      this.offsetY = 0;
      this.fitted = true;
      this.draw();
      return;
    }
    const cw = this.canvas.clientWidth || 640;
    const ch = this.canvas.clientHeight || 420;
    const pad = 12;
    const availW = Math.max(40, cw - pad * 2);
    const availH = Math.max(40, ch - pad * 2);
    this.scale = Math.min(availW / f.width, availH / f.height);
    this.offsetX = (cw - f.width * this.scale) * 0.5;
    this.offsetY = (ch - f.height * this.scale) * 0.5;
    this.fitted = true;
    this.emitZoom();
    this.draw();
  }

  setZoomOneToOne(): void {
    const f = this.frameA;
    if (!f) return;
    const cw = this.canvas.clientWidth || 640;
    const ch = this.canvas.clientHeight || 420;
    const cropW = Math.max(1, f.cropRect[2] - f.cropRect[0]);
    const sourceToRenderRatio = cropW / Math.max(1, f.width);
    const targetScale = Math.max(1, sourceToRenderRatio);
    this.zoomAt(cw * 0.5, ch * 0.5, targetScale);
  }

  zoomBy(factor: number): void {
    const cw = this.canvas.clientWidth || 640;
    const ch = this.canvas.clientHeight || 420;
    this.zoomAt(cw * 0.5, ch * 0.5, this.scale * factor);
  }

  private zoomAt(cx: number, cy: number, nextScale: number): void {
    const clamped = Math.max(0.05, Math.min(32, nextScale));
    const imgX = (cx - this.offsetX) / this.scale;
    const imgY = (cy - this.offsetY) / this.scale;
    this.scale = clamped;
    this.offsetX = cx - imgX * this.scale;
    this.offsetY = cy - imgY * this.scale;
    this.fitted = false;
    this.emitZoom();
    this.draw();
  }

  private emitZoom(): void {
    const f = this.frameA;
    if (!f || f.width <= 0) {
      this.callbacks.onZoomChange(100);
      return;
    }
    const cropW = Math.max(1, f.cropRect[2] - f.cropRect[0]);
    const effectivePct = Math.round(((this.scale * f.width) / cropW) * 100);
    this.callbacks.onZoomChange(Math.max(1, effectivePct));
  }

  private syncCanvasSize(): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(this.canvas.clientWidth));
    const h = Math.max(1, Math.round(this.canvas.clientHeight));
    const targetW = Math.round(w * dpr);
    const targetH = Math.round(h * dpr);
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
    }
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  private screenToImage(sx: number, sy: number): { x: number; y: number } {
    return {
      x: (sx - this.offsetX) / this.scale,
      y: (sy - this.offsetY) / this.scale,
    };
  }

  private imageToSource(ix: number, iy: number): { x: number; y: number } | null {
    const f = this.frameA;
    if (!f || f.width <= 0 || f.height <= 0) return null;
    const [cx0, cy0, cx1, cy1] = f.cropRect;
    const fx = Math.max(0, Math.min(1, ix / f.width));
    const fy = Math.max(0, Math.min(1, iy / f.height));
    return {
      x: Math.round(cx0 + fx * (cx1 - cx0)),
      y: Math.round(cy0 + fy * (cy1 - cy0)),
    };
  }

  private sourcePointToScreen(sx: number, sy: number): { x: number; y: number } | null {
    const f = this.frameA;
    if (!f || f.width <= 0 || f.height <= 0) return null;
    const [cx0, cy0, cx1, cy1] = f.cropRect;
    const cw = Math.max(1, cx1 - cx0);
    const ch = Math.max(1, cy1 - cy0);
    const ix = ((sx - cx0) / cw) * f.width;
    const iy = ((sy - cy0) / ch) * f.height;
    return {
      x: this.offsetX + ix * this.scale,
      y: this.offsetY + iy * this.scale,
    };
  }

  private sourceRectToScreen(rect: [number, number, number, number]): { x: number; y: number; w: number; h: number } | null {
    const f = this.frameA;
    if (!f || f.width <= 0 || f.height <= 0) return null;
    const [cx0, cy0, cx1, cy1] = f.cropRect;
    const cw = Math.max(1, cx1 - cx0);
    const ch = Math.max(1, cy1 - cy0);
    const ix0 = ((rect[0] - cx0) / cw) * f.width;
    const iy0 = ((rect[1] - cy0) / ch) * f.height;
    const ix1 = ((rect[2] - cx0) / cw) * f.width;
    const iy1 = ((rect[3] - cy0) / ch) * f.height;
    return {
      x: this.offsetX + ix0 * this.scale,
      y: this.offsetY + iy0 * this.scale,
      w: (ix1 - ix0) * this.scale,
      h: (iy1 - iy0) * this.scale,
    };
  }

  private sampleProbe(ix: number, iy: number): PixelProbe | null {
    const f = this.frameA;
    if (!f) return null;
    const srcPt = this.imageToSource(ix, iy);
    if (!srcPt) return null;
    const px = extractPixels(f);
    if (!px) return { x: srcPt.x, y: srcPt.y, r: 0, g: 0, b: 0, l: 0 };
    const x = Math.max(0, Math.min(px.width - 1, Math.floor(ix)));
    const y = Math.max(0, Math.min(px.height - 1, Math.floor(iy)));
    const off = (y * px.width + x) * 4;
    const r = px.data[off]! / 255;
    const g = px.data[off + 1]! / 255;
    const b = px.data[off + 2]! / 255;
    const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    return { x: srcPt.x, y: srcPt.y, r, g, b, l };
  }

  private hitTestAnnotation(sx: number, sy: number): AnnotationHitArea | null {
    if (!this.annotationsVisible) return null;
    for (let i = this.annotationHits.length - 1; i >= 0; --i) {
      const hit = this.annotationHits[i]!;
      if (sx >= hit.x && sx <= hit.x + hit.w && sy >= hit.y && sy <= hit.y + hit.h) {
        return hit;
      }
    }
    return null;
  }

  private splitScreenX(): number {
    const f = this.frameA;
    const cw = this.canvas.clientWidth || 640;
    if (!f) return cw * this.splitFrac;
    const left = Math.max(0, this.offsetX);
    const right = Math.min(cw, this.offsetX + f.width * this.scale);
    if (right - left < 40) return cw * this.splitFrac;
    return left + (right - left) * this.splitFrac;
  }

  private bindEvents(): void {
    const pointerPos = (e: PointerEvent | WheelEvent | MouseEvent) => {
      const r = this.canvas.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };

    this.canvas.addEventListener("wheel", (e) => {
      if (!this.frameA) return;
      e.preventDefault();
      const pos = pointerPos(e);
      const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
      this.zoomAt(pos.x, pos.y, this.scale * factor);
    }, { passive: false });

    this.canvas.addEventListener("dblclick", (e) => {
      if (!this.frameA) return;
      const pos = pointerPos(e);
      if (this.hitTestAnnotation(pos.x, pos.y)) return;
      if (this.fitted) this.setZoomOneToOne();
      else this.fitToView();
    });

    this.canvas.addEventListener("pointerdown", (e) => {
      if (!this.frameA || e.button !== 0) return;
      const pos = pointerPos(e);
      this.dragMoved = false;

      if (!this.roiToolActive && !e.shiftKey) {
        const annHit = this.hitTestAnnotation(pos.x, pos.y);
        if (annHit) {
          const nextId = this.activeAnnotationId === annHit.ann.id ? null : annHit.ann.id;
          this.activeAnnotationId = nextId;
          this.callbacks.onAnnotationSelect?.(
            nextId ? annHit.ann : null,
            nextId ? { x: annHit.anchorX, y: annHit.anchorY } : null,
          );
          this.draw();
          return;
        }
      }

      this.canvas.setPointerCapture(e.pointerId);

      if (this.compareMode === "split" && this.frameB && Math.abs(pos.x - this.splitScreenX()) <= 10) {
        this.dragKind = "split";
        this.canvas.style.cursor = "ew-resize";
        return;
      }

      if (this.roiToolActive || e.shiftKey) {
        this.dragKind = "roi";
        this.roiAnchorImg = this.screenToImage(pos.x, pos.y);
        return;
      }

      this.dragKind = "pan";
      this.dragStartX = pos.x;
      this.dragStartY = pos.y;
      this.panStartOffsetX = this.offsetX;
      this.panStartOffsetY = this.offsetY;
      this.canvas.style.cursor = "grabbing";
    });

    this.canvas.addEventListener("pointermove", (e) => {
      const pos = pointerPos(e);
      if (this.frameA) {
        const imgPt = this.screenToImage(pos.x, pos.y);
        if (imgPt.x >= 0 && imgPt.y >= 0 && imgPt.x <= this.frameA.width && imgPt.y <= this.frameA.height) {
          this.callbacks.onHoverPixel(this.sampleProbe(imgPt.x, imgPt.y));
        } else {
          this.callbacks.onHoverPixel(null);
        }
      }

      if (this.dragKind === "split" && this.frameA) {
        const cw = this.canvas.clientWidth || 640;
        const left = Math.max(0, this.offsetX);
        const right = Math.min(cw, this.offsetX + this.frameA.width * this.scale);
        const span = Math.max(40, right - left);
        this.splitFrac = Math.max(0.02, Math.min(0.98, (pos.x - left) / span));
        this.draw();
        return;
      }

      if (this.dragKind === "pan") {
        if (Math.hypot(pos.x - this.dragStartX, pos.y - this.dragStartY) > 3) this.dragMoved = true;
        this.offsetX = this.panStartOffsetX + (pos.x - this.dragStartX);
        this.offsetY = this.panStartOffsetY + (pos.y - this.dragStartY);
        this.fitted = false;
        this.draw();
        return;
      }

      if (this.dragKind === "roi" && this.roiAnchorImg && this.frameA) {
        const curImg = this.screenToImage(pos.x, pos.y);
        const p0 = this.imageToSource(Math.min(this.roiAnchorImg.x, curImg.x), Math.min(this.roiAnchorImg.y, curImg.y));
        const p1 = this.imageToSource(Math.max(this.roiAnchorImg.x, curImg.x), Math.max(this.roiAnchorImg.y, curImg.y));
        if (p0 && p1 && p1.x - p0.x >= 4 && p1.y - p0.y >= 4) {
          this.roiRectSource = [p0.x, p0.y, p1.x, p1.y];
          this.dragMoved = true;
        }
        this.draw();
        return;
      }

      if (!this.roiToolActive && this.hitTestAnnotation(pos.x, pos.y)) {
        this.canvas.style.cursor = "pointer";
      } else if (this.compareMode === "split" && this.frameB && Math.abs(pos.x - this.splitScreenX()) <= 10) {
        this.canvas.style.cursor = "ew-resize";
      } else {
        this.canvas.style.cursor = this.roiToolActive ? "crosshair" : "grab";
      }
    });

    const endDrag = (e: PointerEvent) => {
      const wasRoi = this.dragKind === "roi";
      if (this.dragKind !== "none") {
        this.dragKind = "none";
        this.roiAnchorImg = null;
        try { this.canvas.releasePointerCapture(e.pointerId); } catch {}
        this.canvas.style.cursor = this.roiToolActive ? "crosshair" : "grab";
      }
      if (wasRoi && this.roiRectSource) {
        this.callbacks.onRoiChange(this.roiRectSource, this.computeRoiStats(this.roiRectSource));
        this.draw();
      }
    };
    this.canvas.addEventListener("pointerup", endDrag);
    this.canvas.addEventListener("pointercancel", endDrag);
    this.canvas.addEventListener("pointerleave", () => {
      if (this.dragKind === "none") this.callbacks.onHoverPixel(null);
    });
  }

  draw(): void {
    const ctx = this.ctx;
    const cw = this.canvas.clientWidth || 640;
    const ch = this.canvas.clientHeight || 420;
    ctx.clearRect(0, 0, cw, ch);
    this.annotationHits = [];

    const fA = this.frameA;
    if (!fA) return;

    const srcA = getFilteredSource(fA, this.inspectFilter, this.clipOverlay);
    const srcB = this.frameB ? getFilteredSource(this.frameB, this.inspectFilter, this.clipOverlay) : null;

    const drawW = fA.width * this.scale;
    const drawH = fA.height * this.scale;
    const crisp = this.scale >= 1.5;

    ctx.save();
    ctx.imageSmoothingEnabled = !crisp;

    const showingBlinkB = Boolean(this.frameB && srcB && (this.holdBlinkActive || (this.compareMode === "blink" && this.blinkShowB)));

    if (showingBlinkB && this.frameB && srcB) {
      ctx.drawImage(srcB, this.offsetX, this.offsetY, drawW, drawH);
      this.drawCornerBadge(ctx, `${this.badgeLabels.blinkPrefix} · ${this.frameB.label}`, cw - 12, 12, "right", "#E8B878");
    } else if (this.compareMode === "split" && this.frameB && srcB) {
      const splitX = this.splitScreenX();
      // Left side: Ref B; Right side: Active A — explicitly labeled on both corners.
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, splitX, ch);
      ctx.clip();
      ctx.drawImage(srcB, this.offsetX, this.offsetY, drawW, drawH);
      ctx.restore();

      ctx.save();
      ctx.beginPath();
      ctx.rect(splitX, 0, cw - splitX, ch);
      ctx.clip();
      ctx.drawImage(srcA, this.offsetX, this.offsetY, drawW, drawH);
      ctx.restore();

      // Clean Rigel hairline divider with subtle dark halo
      ctx.strokeStyle = "rgba(0, 0, 0, 0.52)";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(splitX, 0);
      ctx.lineTo(splitX, ch);
      ctx.stroke();

      ctx.strokeStyle = "rgba(232, 232, 238, 0.9)";
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(splitX, 0);
      ctx.lineTo(splitX, ch);
      ctx.stroke();

      const midY = ch * 0.5;
      ctx.save();
      ctx.shadowColor = "rgba(0, 0, 0, 0.52)";
      ctx.shadowBlur = 10;
      ctx.fillStyle = "rgba(37, 37, 42, 0.92)";
      ctx.strokeStyle = "rgba(222, 222, 227, 0.55)";
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.roundRect(splitX - 12, midY - 15, 24, 30, 6);
      ctx.fill();
      ctx.stroke();
      ctx.restore();

      ctx.fillStyle = "#E8E8EE";
      ctx.font = "11px monospace";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("↔", splitX, midY);

      this.drawCornerBadge(ctx, `${this.badgeLabels.bPrefix} · ${this.frameB.label}`, 12, 12, "left", "#E8B878");
      this.drawCornerBadge(ctx, `${this.badgeLabels.aPrefix} · ${fA.label}`, cw - 12, 12, "right", "#82B8EE");
    } else {
      ctx.drawImage(srcA, this.offsetX, this.offsetY, drawW, drawH);
      if (this.compareMode === "blink" && this.frameB) {
        this.drawCornerBadge(ctx, `${this.badgeLabels.aPrefix} · ${fA.label}`, 12, 12, "left", "#82B8EE");
      }
    }
    ctx.restore();

    // Draw subtle active filter / clipping badge when viewing a non-RGB channel or clipping overlay
    const chActive = this.inspectFilter !== "rgb" && this.inspectFilter !== "clipping";
    const clipActive = this.clipOverlay || this.inspectFilter === "clipping";
    if (chActive || clipActive) {
      const chPart = chActive
        ? (this.inspectFilter === "l" ? "L* LUMINANCE" : `CHANNEL ${this.inspectFilter.toUpperCase()}`)
        : "";
      const clipPart = clipActive ? "CLIP · RED>99% / BLUE<1%" : "";
      const fLabel = chPart && clipPart ? `${chPart} · ${clipPart}` : (chPart || clipPart);
      const accent = clipActive && !chActive
        ? "#EF4444"
        : this.inspectFilter === "r" ? "#E57A70"
          : this.inspectFilter === "g" ? "#6EC089"
            : this.inspectFilter === "b" ? "#82B8EE"
              : "#CBD5E1";
      this.drawCornerBadge(ctx, fLabel, 12, ch - 30, "left", accent);
    }

    // Draw AI visual teaching annotations
    if (this.annotationsVisible && this.annotations.length > 0) {
      this.drawAnnotations(ctx);
    }

    // Draw ROI selection rectangle and notify floating contextual toolbar bounds
    let screenRoiBox: { x: number; y: number; w: number; h: number } | null = null;
    if (this.roiRectSource) {
      const box = this.sourceRectToScreen(this.roiRectSource);
      if (box && box.w > 2 && box.h > 2) {
        screenRoiBox = box;
        ctx.save();
        ctx.fillStyle = "rgba(130, 184, 238, 0.10)";
        ctx.fillRect(box.x, box.y, box.w, box.h);
        ctx.strokeStyle = "#82B8EE";
        ctx.lineWidth = 1.5;
        ctx.setLineDash([5, 3]);
        ctx.strokeRect(box.x, box.y, box.w, box.h);
        ctx.setLineDash([]);

        const label = `ROI ${this.roiRectSource[2] - this.roiRectSource[0]}×${this.roiRectSource[3] - this.roiRectSource[1]}`;
        this.drawCornerBadge(ctx, label, box.x, Math.max(8, box.y - 26), "left", "#82B8EE");
        ctx.restore();
      }
    }
    this.callbacks.onRoiScreenBox?.(screenRoiBox, this.dragKind === "roi");
  }

  private drawAnnotations(ctx: CanvasRenderingContext2D): void {
    this.annotations.forEach((ann, idx) => {
      const num = String(idx + 1);
      const pal = ANN_COLORS[ann.kind] ?? ANN_COLORS.info;
      const isSelected = this.activeAnnotationId === ann.id;

      if (ann.rect) {
        const box = this.sourceRectToScreen(ann.rect);
        if (!box) return;
        ctx.save();
        ctx.fillStyle = pal.fill;
        ctx.fillRect(box.x, box.y, box.w, box.h);
        ctx.strokeStyle = pal.stroke;
        ctx.lineWidth = isSelected ? 2 : 1.3;
        ctx.setLineDash(isSelected ? [] : [5, 4]);
        ctx.strokeRect(box.x, box.y, box.w, box.h);
        ctx.setLineDash([]);
        ctx.restore();

        const tag = this.drawCalloutTag(ctx, num, ann.label, box.x, Math.max(10, box.y - 24), pal.badge, isSelected);
        this.annotationHits.push({
          ann,
          x: tag.x,
          y: tag.y,
          w: tag.w,
          h: tag.h,
          anchorX: tag.x + tag.w * 0.5,
          anchorY: tag.y + tag.h,
        });
        return;
      }

      if (typeof ann.x === "number" && typeof ann.y === "number") {
        const pt = this.sourcePointToScreen(ann.x, ann.y);
        if (!pt) return;
        ctx.save();
        // Subtle target ring
        ctx.strokeStyle = pal.stroke;
        ctx.lineWidth = isSelected ? 2.2 : 1.5;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, isSelected ? 14 : 11, 0, Math.PI * 2);
        ctx.stroke();

        ctx.fillStyle = "rgba(9, 13, 20, 0.88)";
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 9, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = pal.badge;
        ctx.lineWidth = 1.6;
        ctx.stroke();

        ctx.fillStyle = "#F8FAFC";
        ctx.font = "700 10px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(num, pt.x, pt.y + 0.5);
        ctx.restore();

        const tag = this.drawCalloutTag(ctx, num, ann.label, pt.x + 14, pt.y - 10, pal.badge, isSelected, true);
        // Hit box covers both pin circle and label pill
        this.annotationHits.push({
          ann,
          x: Math.min(pt.x - 13, tag.x),
          y: Math.min(pt.y - 13, tag.y),
          w: Math.max(pt.x + 13, tag.x + tag.w) - Math.min(pt.x - 13, tag.x),
          h: Math.max(pt.y + 13, tag.y + tag.h) - Math.min(pt.y - 13, tag.y),
          anchorX: pt.x,
          anchorY: pt.y + 14,
        });
      }
    });
  }

  private drawCalloutTag(
    ctx: CanvasRenderingContext2D,
    num: string,
    label: string,
    x: number,
    y: number,
    accent: string,
    selected: boolean,
    omitNum = false,
  ): { x: number; y: number; w: number; h: number } {
    ctx.save();
    ctx.font = "600 11px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
    const text = omitNum ? label : `${num} · ${label}`;
    const tw = ctx.measureText(text).width;
    const bh = 20;
    const bw = tw + 16;
    const cw = this.canvas.clientWidth || 640;
    const clampedX = Math.max(8, Math.min(cw - bw - 8, x));
    const clampedY = Math.max(8, y);

    ctx.fillStyle = selected ? "rgba(44, 58, 76, 0.94)" : "rgba(33, 33, 38, 0.88)";
    ctx.strokeStyle = selected ? accent : "rgba(255, 255, 255, 0.18)";
    ctx.lineWidth = selected ? 1.4 : 1;
    ctx.beginPath();
    ctx.roundRect(clampedX, clampedY, bw, bh, 6);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = accent;
    ctx.fillRect(clampedX + 1, clampedY + 3, 2.5, bh - 6);

    ctx.fillStyle = "#F8FAFC";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(text, clampedX + 8, clampedY + bh * 0.5 + 0.5);
    ctx.restore();
    return { x: clampedX, y: clampedY, w: bw, h: bh };
  }

  private drawCornerBadge(
    ctx: CanvasRenderingContext2D,
    text: string,
    x: number,
    y: number,
    align: "left" | "right",
    accent: string,
  ): void {
    ctx.save();
    const cw = this.canvas.clientWidth || 640;
    const compact = cw < 420;
    ctx.font = `${compact ? "600 10px" : "600 11px"} ui-monospace, SFMono-Regular, Menlo, monospace`;
    const maxBw = Math.max(88, Math.floor(cw * 0.46));
    let label = text;
    while (label.length > 6 && ctx.measureText(label).width + 24 > maxBw) {
      label = `${label.slice(0, -2)}…`;
    }
    const tw = ctx.measureText(label).width;
    const padX = compact ? 6 : 8;
    const bh = compact ? 18 : 20;
    const bw = tw + padX * 2 + 8;
    const rawBx = align === "right" ? x - bw : x;
    const bx = Math.max(6, Math.min(cw - bw - 6, rawBx));

    ctx.shadowColor = "rgba(0, 0, 0, 0.44)";
    ctx.shadowBlur = 10;
    ctx.fillStyle = "rgba(33, 33, 38, 0.88)";
    ctx.strokeStyle = "rgba(255, 255, 255, 0.16)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(bx, y, bw, bh, 6);
    ctx.fill();
    ctx.stroke();
    ctx.shadowBlur = 0;

    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(bx + 8, y + bh * 0.5, 3, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = "#F0F0F5";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(label, bx + 15, y + bh * 0.5 + 0.5);
    ctx.restore();
  }
}

export function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Failed to decode rendered image"));
    img.src = src;
  });
}
