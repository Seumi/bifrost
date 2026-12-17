// Retina HTML5 Canvas Broadcast Optical Scopes — Dual-Theme Native Engine.
// Dark Mode: DaVinci Resolve / Final Cut Pro obsidian optical glass (#0a0c10) with `screen` additive phosphor glow.
// Light Mode: Photoshop Light / Apple Photos / PixInsight calibrated optical paper (#f2f4f8) with symmetric
// `multiply` subtractive RGB blending (R+G+B -> exact neutral charcoal-graphite) and optical-ink density scopes.
import type { FrameDiagnostics } from "./types.js";

const MONO_FONT = "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";

interface ScopePalette {
  light: boolean;
  bg: string;
  gridMinor: string;
  gridMajor: string;
  gridStrong: string;
  axisInk: string;
  p01Color: string;
  p01PillBg: string;
  p01PillInk: string;
  iLineColor: string;
  neutralLock: string;
  castWarn: string;
}

const DARK_PALETTE: ScopePalette = {
  light: false,
  bg: "#0a0c10",
  gridMinor: "rgba(255, 255, 255, 0.055)",
  gridMajor: "rgba(255, 255, 255, 0.11)",
  gridStrong: "rgba(255, 255, 255, 0.18)",
  axisInk: "rgba(196, 208, 226, 0.64)",
  p01Color: "rgba(245, 166, 35, 0.78)",
  p01PillBg: "rgba(10, 12, 16, 0.84)",
  p01PillInk: "#f5b856",
  iLineColor: "rgba(245, 190, 110, 0.24)",
  neutralLock: "#34d888",
  castWarn: "#f5a623",
};

const LIGHT_PALETTE: ScopePalette = {
  light: true,
  bg: "#f2f4f8",
  gridMinor: "rgba(15, 23, 42, 0.06)",
  gridMajor: "rgba(15, 23, 42, 0.11)",
  gridStrong: "rgba(15, 23, 42, 0.19)",
  axisInk: "#5a6375",
  p01Color: "rgba(180, 96, 12, 0.78)",
  p01PillBg: "rgba(242, 244, 248, 0.92)",
  p01PillInk: "#9a4d08",
  iLineColor: "rgba(168, 108, 24, 0.30)",
  neutralLock: "#15803d",
  castWarn: "#b45309",
};

function isLightTheme(): boolean {
  const dt = document.documentElement.dataset.theme;
  if (dt === "light") return true;
  if (dt === "dark") return false;
  return document.documentElement.style.colorScheme === "light";
}

function activePalette(): ScopePalette {
  return isLightTheme() ? LIGHT_PALETTE : DARK_PALETTE;
}

// Exact ITU-R BT.709 75% saturation broadcast Vectorscope targets in (Cb, Cr) space (max |Cb|,|Cr| = 0.50)
const BT709_TARGETS: ReadonlyArray<{ lbl: string; cb: number; cr: number; darkCol: string; lightCol: string }> = [
  { lbl: "R", cb: -0.1146 * 0.75, cr: 0.5000 * 0.75, darkCol: "#ff5555", lightCol: "#c8232c" },
  { lbl: "Yl", cb: -0.5000 * 0.75, cr: 0.0458 * 0.75, darkCol: "#f5c542", lightCol: "#a87206" },
  { lbl: "G", cb: -0.3854 * 0.75, cr: -0.4542 * 0.75, darkCol: "#34d87a", lightCol: "#148040" },
  { lbl: "Cy", cb: 0.1146 * 0.75, cr: -0.5000 * 0.75, darkCol: "#2ad4f0", lightCol: "#0c7c96" },
  { lbl: "B", cb: 0.5000 * 0.75, cr: -0.0458 * 0.75, darkCol: "#4d9bff", lightCol: "#1d58c4" },
  { lbl: "Mg", cb: 0.3854 * 0.75, cr: 0.4542 * 0.75, darkCol: "#df62f5", lightCol: "#9624b0" },
];

function setupRetinaCanvas(
  canvas: HTMLCanvasElement,
  logicalW: number,
  logicalH: number,
): CanvasRenderingContext2D | null {
  const dpr = Math.min(2.5, Math.max(1, window.devicePixelRatio || 1));
  const pw = Math.max(1, Math.round(logicalW * dpr));
  const ph = Math.max(1, Math.round(logicalH * dpr));
  if (canvas.width !== pw || canvas.height !== ph) {
    canvas.width = pw;
    canvas.height = ph;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

function robustPeak256(r: Uint32Array, g: Uint32Array, b: Uint32Array): { linPeak: number; rawMax: number } {
  const interior: number[] = [];
  let rawMax = 1;
  for (let i = 0; i < 256; ++i) {
    const m = Math.max(r[i]!, g[i]!, b[i]!);
    if (m > rawMax) rawMax = m;
    if (i >= 3 && i <= 252) interior.push(m);
  }
  interior.sort((a, bVal) => a - bVal);
  const p98 = interior[Math.min(interior.length - 1, Math.floor(interior.length * 0.985))] ?? rawMax;
  const maxInterior = interior[interior.length - 1] ?? rawMax;
  const ref = Math.max(1, Math.min(maxInterior, Math.max(p98 * 1.18, maxInterior * 0.85)));
  return { linPeak: ref * 1.14, rawMax };
}

/**
 * 1. 256-Bin Precision RGB Histogram (Photoshop / Lightroom / Apple Photos / Resolve)
 * Dark Mode: `screen` additive overlap (R+G+B -> bright silver-white).
 * Light Mode: symmetric `multiply` subtractive overlap (R+G+B -> exact neutral charcoal-graphite).
 */
export function paintHistogramCanvas(
  canvas: HTMLCanvasElement,
  diag: FrameDiagnostics,
  options: { logY: boolean; expanded: boolean },
): void {
  const tel = diag.telemetry;
  if (!tel) return;
  const pal = activePalette();
  const w = options.expanded ? 720 : 340;
  const h = options.expanded ? 320 : 158;
  const ctx = setupRetinaCanvas(canvas, w, h);
  if (!ctx) return;

  const padL = options.expanded ? 12 : 6;
  const padR = options.expanded ? 12 : 6;
  const padT = options.expanded ? 14 : 10;
  const padB = options.expanded ? 24 : 18;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  ctx.fillStyle = pal.bg;
  ctx.fillRect(0, 0, w, h);

  // Subtle whisper-quiet 4x4 hairline graticule
  ctx.lineWidth = 0.75;
  for (const frac of [0.25, 0.5, 0.75]) {
    const gx = Math.round(padL + plotW * frac) + 0.5;
    ctx.strokeStyle = frac === 0.5 ? pal.gridMajor : pal.gridMinor;
    ctx.beginPath();
    ctx.moveTo(gx, padT);
    ctx.lineTo(gx, padT + plotH);
    ctx.stroke();

    const gy = Math.round(padT + plotH * (1 - frac)) + 0.5;
    ctx.strokeStyle = pal.gridMinor;
    ctx.beginPath();
    ctx.moveTo(padL, gy);
    ctx.lineTo(padL + plotW, gy);
    ctx.stroke();
  }

  const { r, g, b, l } = tel.bins256;
  const { linPeak, rawMax } = robustPeak256(r, g, b);
  const logDenom = Math.log1p(rawMax * 0.25) * 1.12;
  const scaleY = (v: number): number => {
    if (v <= 0) return 0;
    if (options.logY) {
      return Math.min(1, Math.log1p(v * 0.25) / Math.max(1e-6, logDenom));
    }
    return Math.min(1, v / linPeak);
  };

  // Offscreen optical compositing buffer
  const off = document.createElement("canvas");
  const dpr = Math.min(2.5, Math.max(1, window.devicePixelRatio || 1));
  off.width = Math.max(1, Math.round(plotW * dpr));
  off.height = Math.max(1, Math.round(plotH * dpr));
  const octx = off.getContext("2d");
  if (octx) {
    octx.setTransform(dpr, 0, 0, dpr, 0, 0);
    octx.fillStyle = pal.light ? "#ffffff" : "#000000";
    octx.fillRect(0, 0, plotW, plotH);

    const drawChannel256 = (
      arr: Uint32Array,
      fillCol: string,
      strokeCol: string,
      blend: GlobalCompositeOperation,
    ) => {
      octx.save();
      octx.globalCompositeOperation = blend;
      octx.fillStyle = fillCol;
      const colW = plotW / 256;
      const barW = Math.max(1, colW + 0.35);
      for (let i = 0; i < 256; ++i) {
        const bh = scaleY(arr[i]!) * plotH;
        if (bh < 0.4) continue;
        octx.fillRect(i * colW, plotH - bh, barW, bh);
      }
      octx.globalCompositeOperation = "source-over";
      octx.strokeStyle = strokeCol;
      octx.lineWidth = options.expanded ? 1.05 : 0.8;
      octx.beginPath();
      for (let i = 0; i < 256; ++i) {
        const x = (i + 0.5) * colW;
        const y = plotH - scaleY(arr[i]!) * plotH;
        if (i === 0) octx.moveTo(x, y);
        else octx.lineTo(x, y);
      }
      octx.stroke();
      octx.restore();
    };

    if (pal.light) {
      // Symmetric multiply primaries -> R*G*B = exact neutral charcoal-graphite (#46484d) on light paper
      drawChannel256(r, "rgb(238, 138, 138)", "rgba(204, 43, 49, 0.78)", "multiply");
      drawChannel256(g, "rgb(138, 228, 138)", "rgba(22, 138, 72, 0.78)", "multiply");
      drawChannel256(b, "rgb(138, 138, 238)", "rgba(32, 92, 200, 0.78)", "multiply");
    } else {
      // Calibrated pure additive primaries -> R+G+B = clean neutral silver-white (#dce2ea) on dark glass
      drawChannel256(r, "rgba(224, 42, 46, 0.82)", "rgba(255, 92, 96, 0.90)", "screen");
      drawChannel256(g, "rgba(32, 202, 78, 0.82)", "rgba(86, 240, 128, 0.90)", "screen");
      drawChannel256(b, "rgba(44, 114, 246, 0.82)", "rgba(104, 168, 255, 0.92)", "screen");
    }

    // Subtle neutral Luminance crest outline
    octx.save();
    octx.strokeStyle = pal.light ? "rgba(24, 32, 46, 0.42)" : "rgba(255, 255, 255, 0.24)";
    octx.lineWidth = 0.8;
    const colW = plotW / 256;
    octx.beginPath();
    for (let i = 0; i < 256; ++i) {
      const x = (i + 0.5) * colW;
      const y = plotH - scaleY(l[i]!) * plotH;
      if (i === 0) octx.moveTo(x, y);
      else octx.lineTo(x, y);
    }
    octx.stroke();
    octx.restore();

    ctx.save();
    ctx.globalCompositeOperation = pal.light ? "multiply" : "screen";
    ctx.drawImage(off, padL, padT, plotW, plotH);
    ctx.restore();
  }

  // Crisp 1px plot border
  ctx.strokeStyle = pal.gridMajor;
  ctx.lineWidth = 0.8;
  ctx.strokeRect(padL + 0.5, padT + 0.5, plotW - 1, plotH - 1);

  // Photoshop / Capture One 0..255 tonal gradient ramp directly beneath baseline
  const rampY = padT + plotH + 2;
  const rampH = options.expanded ? 4 : 3;
  const rampGrad = ctx.createLinearGradient(padL, 0, padL + plotW, 0);
  rampGrad.addColorStop(0, "#0b0d12");
  rampGrad.addColorStop(0.5, "#838a96");
  rampGrad.addColorStop(1, "#f7f8fb");
  ctx.fillStyle = rampGrad;
  ctx.fillRect(padL, rampY, plotW, rampH);
  if (pal.light) {
    ctx.strokeStyle = "rgba(15, 23, 42, 0.14)";
    ctx.lineWidth = 0.6;
    ctx.strokeRect(padL + 0.3, rampY + 0.3, plotW - 0.6, rampH - 0.6);
  }

  // Black-point p01 lift vertical guide + bottom triangular pointer
  const p01X = padL + Math.max(0, Math.min(1, diag.p01L)) * plotW;
  ctx.save();
  ctx.strokeStyle = pal.p01Color;
  ctx.lineWidth = 0.85;
  ctx.setLineDash([2.5, 2.5]);
  ctx.beginPath();
  ctx.moveTo(p01X, padT + 1);
  ctx.lineTo(p01X, padT + plotH);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = pal.light ? "#b8640b" : "#f5a623";
  ctx.beginPath();
  ctx.moveTo(p01X, padT + plotH + 1);
  ctx.lineTo(p01X - 3, padT + plotH + 6);
  ctx.lineTo(p01X + 3, padT + plotH + 6);
  ctx.closePath();
  ctx.fill();
  if (options.expanded) {
    const lbl = `p01 ${diag.p01L.toFixed(3)}`;
    ctx.font = `500 9.5px ${MONO_FONT}`;
    const tw = ctx.measureText(lbl).width;
    const lx = Math.min(padL + plotW - tw - 10, p01X + 5);
    ctx.fillStyle = pal.p01PillBg;
    ctx.fillRect(lx - 3, padT + 3, tw + 6, 13);
    ctx.fillStyle = pal.p01PillInk;
    ctx.textBaseline = "top";
    ctx.fillText(lbl, lx, padT + 4.5);
  }
  ctx.restore();

  // Unobtrusive top-corner shadow/highlight clipping indicator triangles
  if (diag.shadowClipPct > 0.15) {
    ctx.fillStyle = pal.light ? "#2563c4" : "#489bff";
    ctx.beginPath();
    ctx.moveTo(padL + 2, padT + 2);
    ctx.lineTo(padL + 8, padT + 2);
    ctx.lineTo(padL + 2, padT + 8);
    ctx.closePath();
    ctx.fill();
  }
  if (diag.highlightClipPct > 0.05) {
    ctx.fillStyle = pal.light ? "#c4302b" : "#ff4d57";
    ctx.beginPath();
    ctx.moveTo(padL + plotW - 2, padT + 2);
    ctx.lineTo(padL + plotW - 8, padT + 2);
    ctx.lineTo(padL + plotW - 2, padT + 8);
    ctx.closePath();
    ctx.fill();
  }

  // Clean bottom numeric labels
  ctx.font = `500 ${options.expanded ? 9.5 : 8}px ${MONO_FONT}`;
  ctx.fillStyle = pal.axisInk;
  ctx.textBaseline = "alphabetic";
  const tickY = h - (options.expanded ? 4 : 2.5);
  for (const frac of [0, 0.25, 0.5, 0.75, 1]) {
    const x = padL + frac * plotW;
    ctx.textAlign = frac === 0 ? "left" : frac === 1 ? "right" : "center";
    const lbl = options.expanded ? frac.toFixed(2) : String(Math.round(frac * 255));
    ctx.fillText(lbl, x, tickY);
  }
}

function renderDensityGridToCanvas(
  grid: Uint16Array,
  gw: number,
  gh: number,
  ramp: (t: number) => [number, number, number],
  minAlpha = 45,
): HTMLCanvasElement {
  const off = document.createElement("canvas");
  off.width = gw;
  off.height = gh;
  const octx = off.getContext("2d")!;
  const img = octx.createImageData(gw, gh);
  const dst = img.data;

  const nonZero: number[] = [];
  for (let i = 0; i < grid.length; ++i) {
    const v = grid[i]!;
    if (v > 0) nonZero.push(v);
  }
  if (nonZero.length === 0) return off;
  nonZero.sort((a, b) => a - b);
  const pRef = Math.max(2, nonZero[Math.min(nonZero.length - 1, Math.floor(nonZero.length * 0.992))] ?? 2);
  const logRef = Math.log1p(pRef * 1.6);

  for (let i = 0; i < grid.length; ++i) {
    const v = grid[i]!;
    if (v === 0) continue;
    const t = Math.min(1, Math.pow(Math.log1p(v * 1.6) / logRef, 0.78));
    const [r, g, b] = ramp(t);
    const p = i * 4;
    dst[p] = r;
    dst[p + 1] = g;
    dst[p + 2] = b;
    dst[p + 3] = Math.min(255, Math.round(minAlpha + t * (255 - minAlpha)));
  }
  octx.putImageData(img, 0, 0);
  return off;
}

function drawIreGraticule(
  ctx: CanvasRenderingContext2D,
  pal: ScopePalette,
  padL: number,
  padT: number,
  plotW: number,
  plotH: number,
  expanded: boolean,
): void {
  const ires = [0, 20, 40, 60, 80, 100];
  ctx.font = `500 ${expanded ? 9 : 7.5}px ${MONO_FONT}`;
  ctx.textBaseline = "middle";
  for (const ire of ires) {
    const y = Math.round(padT + plotH * (1 - ire / 100)) + 0.5;
    ctx.strokeStyle = ire === 0 || ire === 100 ? pal.gridStrong : ire === 50 ? pal.gridMajor : pal.gridMinor;
    ctx.lineWidth = 0.75;
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(padL + plotW, y);
    ctx.stroke();

    ctx.fillStyle = pal.axisInk;
    ctx.textAlign = "right";
    ctx.fillText(String(ire), padL - 4, y);
    ctx.textAlign = "left";
    ctx.fillText(String(ire), padL + plotW + 4, y);
  }
}

/**
 * 2. Luma Waveform Monitor (0–100 IRE)
 * Dark Mode: luminous emerald-cyan-white phosphor persistence.
 * Light Mode: high-contrast deep ocean-teal -> obsidian precision optical ink.
 */
export function paintWaveformCanvas(
  canvas: HTMLCanvasElement,
  diag: FrameDiagnostics,
  options: { expanded: boolean },
): void {
  const tel = diag.telemetry;
  if (!tel) return;
  const pal = activePalette();
  const w = options.expanded ? 720 : 340;
  const h = options.expanded ? 320 : 158;
  const ctx = setupRetinaCanvas(canvas, w, h);
  if (!ctx) return;

  const padL = options.expanded ? 28 : 22;
  const padR = options.expanded ? 28 : 22;
  const padT = options.expanded ? 14 : 10;
  const padB = options.expanded ? 16 : 12;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  ctx.fillStyle = pal.bg;
  ctx.fillRect(0, 0, w, h);

  ctx.lineWidth = 0.65;
  ctx.strokeStyle = pal.gridMinor;
  for (const frac of [0.25, 0.5, 0.75]) {
    const gx = Math.round(padL + plotW * frac) + 0.5;
    ctx.beginPath();
    ctx.moveTo(gx, padT);
    ctx.lineTo(gx, padT + plotH);
    ctx.stroke();
  }

  const lumaRamp = pal.light
    ? (t: number): [number, number, number] => {
        if (t < 0.45) {
          const f = t / 0.45;
          return [Math.round(138 - f * 96), Math.round(172 - f * 66), Math.round(182 - f * 60)];
        }
        const f = (t - 0.45) / 0.55;
        return [Math.round(42 - f * 32), Math.round(106 - f * 80), Math.round(122 - f * 84)];
      }
    : (t: number): [number, number, number] => {
        if (t < 0.45) {
          const f = t / 0.45;
          return [Math.round(14 + f * 30), Math.round(86 + f * 124), Math.round(78 + f * 92)];
        }
        const f = (t - 0.45) / 0.55;
        return [Math.round(44 + f * 211), Math.round(210 + f * 45), Math.round(170 + f * 85)];
      };

  const trace = renderDensityGridToCanvas(tel.waveformL, tel.waveW, tel.waveH, lumaRamp, pal.light ? 52 : 45);
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.globalCompositeOperation = pal.light ? "source-over" : "lighter";
  ctx.drawImage(trace, padL, padT, plotW, plotH);
  ctx.restore();

  drawIreGraticule(ctx, pal, padL, padT, plotW, plotH, options.expanded);
  ctx.strokeStyle = pal.gridMajor;
  ctx.lineWidth = 0.8;
  ctx.strokeRect(padL + 0.5, padT + 0.5, plotW - 1, plotH - 1);
}

/**
 * 3. 3-Bay RGB Parade (0–100 IRE)
 * Dark Mode: luminous R/G/B broadcast phosphor bays.
 * Light Mode: crisp crimson / forest / sapphire high-contrast optical ink bays.
 */
export function paintParadeCanvas(
  canvas: HTMLCanvasElement,
  diag: FrameDiagnostics,
  options: { expanded: boolean },
): void {
  const tel = diag.telemetry;
  if (!tel) return;
  const pal = activePalette();
  const w = options.expanded ? 720 : 340;
  const h = options.expanded ? 320 : 158;
  const ctx = setupRetinaCanvas(canvas, w, h);
  if (!ctx) return;

  const padL = options.expanded ? 28 : 22;
  const padR = options.expanded ? 28 : 22;
  const padT = options.expanded ? 14 : 10;
  const padB = options.expanded ? 16 : 12;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  ctx.fillStyle = pal.bg;
  ctx.fillRect(0, 0, w, h);

  const bayW = plotW / 3;
  const channels: ReadonlyArray<{
    lbl: string;
    col: string;
    grid: Uint16Array;
    ramp: (t: number) => [number, number, number];
  }> = pal.light
    ? [
        {
          lbl: "R",
          col: "#c2272d",
          grid: tel.paradeR,
          ramp: (t) => [Math.round(234 - t * 88), Math.round(138 - t * 116), Math.round(138 - t * 112)],
        },
        {
          lbl: "G",
          col: "#157f42",
          grid: tel.paradeG,
          ramp: (t) => [Math.round(118 - t * 104), Math.round(196 - t * 94), Math.round(142 - t * 94)],
        },
        {
          lbl: "B",
          col: "#1e59c2",
          grid: tel.paradeB,
          ramp: (t) => [Math.round(126 - t * 108), Math.round(162 - t * 102), Math.round(232 - t * 82)],
        },
      ]
    : [
        {
          lbl: "R",
          col: "#ff5c5c",
          grid: tel.paradeR,
          ramp: (t) => t < 0.5
            ? [Math.round(90 + (t / 0.5) * 165), Math.round(16 + (t / 0.5) * 48), Math.round(20 + (t / 0.5) * 44)]
            : [255, Math.round(64 + ((t - 0.5) / 0.5) * 182), Math.round(64 + ((t - 0.5) / 0.5) * 182)],
        },
        {
          lbl: "G",
          col: "#38df7c",
          grid: tel.paradeG,
          ramp: (t) => t < 0.5
            ? [Math.round(14 + (t / 0.5) * 42), Math.round(86 + (t / 0.5) * 144), Math.round(28 + (t / 0.5) * 76)]
            : [Math.round(56 + ((t - 0.5) / 0.5) * 190), Math.round(230 + ((t - 0.5) / 0.5) * 25), Math.round(104 + ((t - 0.5) / 0.5) * 144)],
        },
        {
          lbl: "B",
          col: "#4da2ff",
          grid: tel.paradeB,
          ramp: (t) => t < 0.5
            ? [Math.round(18 + (t / 0.5) * 48), Math.round(48 + (t / 0.5) * 100), Math.round(110 + (t / 0.5) * 145)]
            : [Math.round(66 + ((t - 0.5) / 0.5) * 182), Math.round(148 + ((t - 0.5) / 0.5) * 102), 255],
        },
      ];

  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  channels.forEach((ch, idx) => {
    const bx = padL + idx * bayW;
    const trace = renderDensityGridToCanvas(ch.grid, tel.paradeW, tel.waveH, ch.ramp, pal.light ? 56 : 45);
    ctx.globalCompositeOperation = pal.light ? "source-over" : "lighter";
    ctx.drawImage(trace, bx + 1, padT, bayW - 2, plotH);
    ctx.globalCompositeOperation = "source-over";
    if (idx > 0) {
      const dx = Math.round(bx) + 0.5;
      ctx.strokeStyle = pal.gridStrong;
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.moveTo(dx, padT);
      ctx.lineTo(dx, padT + plotH);
      ctx.stroke();
    }
    ctx.font = `600 ${options.expanded ? 9.5 : 8}px ${MONO_FONT}`;
    ctx.fillStyle = ch.col;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText(ch.lbl, bx + 5, padT + 3);
  });
  ctx.restore();

  drawIreGraticule(ctx, pal, padL, padT, plotW, plotH, options.expanded);
  ctx.strokeStyle = pal.gridMajor;
  ctx.lineWidth = 0.8;
  ctx.strokeRect(padL + 0.5, padT + 0.5, plotW - 1, plotH - 1);
}

/**
 * 4. Rec.709 Pixel-Cloud Vectorscope
 * Dark Mode: luminous phosphor scatter cloud on obsidian glass.
 * Light Mode: rich saturated pigment-ink scatter cloud on precision studio paper.
 */
export function paintVectorscopeCanvas(
  canvas: HTMLCanvasElement,
  diag: FrameDiagnostics,
  options: { gain2x: boolean; expanded: boolean },
): void {
  const tel = diag.telemetry;
  if (!tel) return;
  const pal = activePalette();
  const w = options.expanded ? 720 : 340;
  const h = options.expanded ? 340 : 196;
  const ctx = setupRetinaCanvas(canvas, w, h);
  if (!ctx) return;

  ctx.fillStyle = pal.bg;
  ctx.fillRect(0, 0, w, h);

  const cx = w * 0.5;
  const cy = h * 0.5;
  const radius = Math.min(w, h) * (options.expanded ? 0.43 : 0.42);
  const vecSpan = 0.54;
  const zoom = options.gain2x ? 2.0 : 1.0;

  ctx.save();
  // Subtle recessed inner dial circle in light mode for instrument precision
  if (pal.light) {
    ctx.fillStyle = "#eceff5";
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fill();
  }

  // Concentric rings (25%, 50%, 75% broadcast legal, 100% outer)
  for (const [frac, stroke, dashed] of [
    [0.25, pal.gridMinor, true],
    [0.50, pal.gridMinor, true],
    [0.75, pal.gridMajor, true],
    [1.00, pal.gridStrong, false],
  ] as const) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = frac === 1 ? 0.95 : 0.7;
    ctx.setLineDash(dashed ? [2, 2.5] : []);
    ctx.beginPath();
    ctx.arc(cx, cy, radius * frac, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.setLineDash([]);

  // Outer perimeter precision degree ticks (every 10 deg, slightly longer every 30 deg)
  for (let deg = 0; deg < 360; deg += 10) {
    const a = (deg * Math.PI) / 180;
    const tickLen = deg % 30 === 0 ? (options.expanded ? 6 : 4) : (options.expanded ? 3 : 2);
    ctx.strokeStyle = deg % 90 === 0 ? pal.gridStrong : pal.gridMajor;
    ctx.lineWidth = deg % 30 === 0 ? 0.8 : 0.6;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * radius, cy + Math.sin(a) * radius);
    ctx.lineTo(cx + Math.cos(a) * (radius - tickLen), cy + Math.sin(a) * (radius - tickLen));
    ctx.stroke();
  }

  // Orthogonal Cb / Cr axes
  ctx.strokeStyle = pal.gridMinor;
  ctx.lineWidth = 0.75;
  ctx.beginPath();
  ctx.moveTo(cx - radius, cy);
  ctx.lineTo(cx + radius, cy);
  ctx.moveTo(cx, cy - radius);
  ctx.lineTo(cx, cy + radius);
  ctx.stroke();

  // Broadcast I-Line (123 deg in Cb/Cr: warm amber <-> cool blue — Planckian OBAFGKM star axis)
  const iLineAngle = (-123 * Math.PI) / 180;
  ctx.strokeStyle = pal.iLineColor;
  ctx.lineWidth = 0.8;
  ctx.setLineDash([3, 3]);
  ctx.beginPath();
  ctx.moveTo(cx - Math.cos(iLineAngle) * radius * 0.95, cy - Math.sin(iLineAngle) * radius * 0.95);
  ctx.lineTo(cx + Math.cos(iLineAngle) * radius * 0.95, cy + Math.sin(iLineAngle) * radius * 0.95);
  ctx.stroke();
  ctx.setLineDash([]);

  // Render REAL 144x144 Pixel-Cloud clipped neatly to the Vectorscope circle
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, radius - 0.5, 0, Math.PI * 2);
  ctx.clip();

  const s = tel.vecSize;
  const off = document.createElement("canvas");
  off.width = s;
  off.height = s;
  const octx = off.getContext("2d")!;
  const img = octx.createImageData(s, s);
  const dst = img.data;

  const centerIdx = Math.floor(s * 0.5);
  const counts: number[] = [];
  for (let y = 0; y < s; ++y) {
    for (let x = 0; x < s; ++x) {
      const c = tel.vecCount[y * s + x]!;
      if (c > 0 && (Math.abs(x - centerIdx) > 2 || Math.abs(y - centerIdx) > 2)) {
        counts.push(c);
      }
    }
  }
  counts.sort((a, b) => a - b);
  const pRef = Math.max(2, counts[Math.min(counts.length - 1, Math.floor(counts.length * 0.985))] ?? 4);
  const logRef = Math.log1p(pRef * 2.2);

  for (let i = 0; i < s * s; ++i) {
    const cnt = tel.vecCount[i]!;
    if (cnt === 0) continue;
    const t = Math.min(1, Math.pow(Math.log1p(cnt * 2.2) / logRef, 0.72));
    const mr = tel.vecR[i]! / cnt;
    const mg = tel.vecG[i]! / cnt;
    const mb = tel.vecB[i]! / cnt;
    const maxCh = Math.max(1, mr, mg, mb);
    const minCh = Math.min(mr, mg, mb);
    const p = i * 4;

    if (pal.light) {
      // Rich pigment-ink mapping on light optical paper: preserve true hue while deepening dense clusters
      const span = maxCh - minCh;
      const satBoost = span > 2 ? 1.35 : 1.0;
      const mean = (mr + mg + mb) / 3;
      const sr = Math.max(0, Math.min(255, mean + (mr - mean) * satBoost));
      const sg = Math.max(0, Math.min(255, mean + (mg - mean) * satBoost));
      const sb = Math.max(0, Math.min(255, mean + (mb - mean) * satBoost));
      const normMax = Math.max(1, sr, sg, sb);
      // Target peak pigment brightness ~190 at low density, deepening to ~105 at dense cores for crisp legibility
      const targetPeak = 192 - t * 88;
      const scale = targetPeak / normMax;
      dst[p] = Math.max(12, Math.min(220, Math.round(sr * scale)));
      dst[p + 1] = Math.max(12, Math.min(220, Math.round(sg * scale)));
      dst[p + 2] = Math.max(12, Math.min(220, Math.round(sb * scale)));
      dst[p + 3] = Math.min(255, Math.round(62 + t * 193));
    } else {
      const boost = 255 / maxCh;
      dst[p] = Math.min(255, Math.round(mr * (0.28 + 0.72 * boost * (0.55 + 0.45 * t)) + t * 48));
      dst[p + 1] = Math.min(255, Math.round(mg * (0.28 + 0.72 * boost * (0.55 + 0.45 * t)) + t * 48));
      dst[p + 2] = Math.min(255, Math.round(mb * (0.28 + 0.72 * boost * (0.55 + 0.45 * t)) + t * 48));
      dst[p + 3] = Math.min(255, Math.round(52 + t * 203));
    }
  }
  octx.putImageData(img, 0, 0);

  const drawSpan = radius * 2 * zoom;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.globalCompositeOperation = pal.light ? "source-over" : "lighter";
  ctx.drawImage(off, cx - drawSpan * 0.5, cy - drawSpan * 0.5, drawSpan, drawSpan);
  ctx.restore();

  // Authentic ITU-R BT.709 75% saturation broadcast target boxes [R][Yl][G][Cy][B][Mg]
  const boxS = options.expanded ? 9 : 6;
  ctx.font = `600 ${options.expanded ? 9 : 7.5}px ${MONO_FONT}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const tg of BT709_TARGETS) {
    const col = pal.light ? tg.lightCol : tg.darkCol;
    const tx = cx + (tg.cb / vecSpan) * radius * zoom;
    const ty = cy - (tg.cr / vecSpan) * radius * zoom;
    const dist = Math.hypot(tx - cx, ty - cy);
    if (dist <= radius - 2) {
      ctx.strokeStyle = col;
      ctx.globalAlpha = pal.light ? 0.82 : 0.78;
      ctx.lineWidth = 0.9;
      ctx.strokeRect(tx - boxS * 0.5, ty - boxS * 0.5, boxS, boxS);
      ctx.beginPath();
      ctx.moveTo(tx - 1.5, ty);
      ctx.lineTo(tx + 1.5, ty);
      ctx.moveTo(tx, ty - 1.5);
      ctx.lineTo(tx, ty + 1.5);
      ctx.stroke();
    }
    const ang = Math.atan2(-tg.cr, tg.cb);
    const lx = cx + Math.cos(ang) * (radius + (options.expanded ? 12 : 9));
    const ly = cy + Math.sin(ang) * (radius + (options.expanded ? 12 : 9));
    ctx.globalAlpha = 0.92;
    ctx.fillStyle = col;
    ctx.fillText(tg.lbl, lx, ly);
  }
  ctx.globalAlpha = 1;

  // Center neutral lock + Dark-Sky Color Cast vector pin
  const { deltaR, deltaG, deltaB, kind } = diag.darkCast;
  const castCb = -0.1146 * deltaR - 0.3854 * deltaG + 0.5 * deltaB;
  const castCr = 0.5 * deltaR - 0.4542 * deltaG - 0.0458 * deltaB;
  const castDx = (castCb / vecSpan) * radius * zoom * 3.0;
  const castDy = -(castCr / vecSpan) * radius * zoom * 3.0;
  const castLen = Math.hypot(castDx, castDy);
  const clampedCast = castLen > radius * 0.65 ? (radius * 0.65) / castLen : 1;
  const px = cx + castDx * clampedCast;
  const py = cy + castDy * clampedCast;

  if (kind !== "neutral" && castLen > 2) {
    ctx.strokeStyle = pal.castWarn;
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(px, py);
    ctx.stroke();
    ctx.fillStyle = pal.castWarn;
    ctx.beginPath();
    ctx.arc(px, py, options.expanded ? 3.5 : 2.5, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.strokeStyle = pal.neutralLock;
    ctx.lineWidth = 1.15;
    ctx.beginPath();
    ctx.arc(cx, cy, options.expanded ? 4 : 3, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Subtle corner calibration tags
  ctx.font = `500 ${options.expanded ? 9 : 7.5}px ${MONO_FONT}`;
  ctx.fillStyle = pal.axisInk;
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillText("REC.709", 7, 6);
  ctx.textAlign = "right";
  ctx.fillText(options.gain2x ? "2× ZOOM" : "1× · 75%", w - 7, 6);
  ctx.restore();
}

/** Hydrates all `<canvas data-pro-scope>` broadcast instruments inside `root`. */
export function hydrateProScopes(
  root: ParentNode,
  diag: FrameDiagnostics | null,
  options: { pdfLogY: boolean; vecGain2x: boolean },
): void {
  if (!diag?.telemetry) return;
  const canvases = root.querySelectorAll<HTMLCanvasElement>("canvas[data-pro-scope]");
  canvases.forEach((canvas) => {
    const mode = canvas.dataset.proScope;
    const expanded = canvas.dataset.expanded === "1";
    if (mode === "histogram") {
      paintHistogramCanvas(canvas, diag, { logY: options.pdfLogY, expanded });
    } else if (mode === "waveform") {
      paintWaveformCanvas(canvas, diag, { expanded });
    } else if (mode === "parade") {
      paintParadeCanvas(canvas, diag, { expanded });
    } else if (mode === "vectorscope") {
      paintVectorscopeCanvas(canvas, diag, { gain2x: options.vecGain2x, expanded });
    }
  });
}
