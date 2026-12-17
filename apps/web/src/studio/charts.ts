// Pure-SVG Observatory Diagnostics Dashboard (zero external dependencies).
// Combines instant client-side pixel telemetry (PDF histogram, tone zones, hue/sat, dark chroma cast, Before->After delta)
// with stage-focused 32-bit native host measurements (MRS noise/SNR, 65536-bin CDF, gradient, neutrality, 5-zone PSF).
import type { StudioStrings } from "./i18n.js";
import { compareNoiseSpectra } from "./noise-spectrum.js";
import {
  escapeHtml,
  type DensityMode,
  type DiagnosticsStage,
  type FrameDiagnostics,
  type GradientData,
  type HeroScopeMode,
  type HistogramChannelStats,
  type HistogramData,
  type MetricsBundle,
  type NeutralityData,
  type NoiseData,
  type NoiseSpectrumData,
  type PsfData,
  type PsfZoneStats,
  type RoiLiveStats,
  type StarArtifactKind,
  type StarOffenderReport,
  type StarPostAuditData,
  type WcsData,
} from "./types.js";

const CH_COLORS = ["#FF4D57", "#34D888", "#489BFF"];
const CH_NAMES = ["R", "G", "B"];
const STAR_COLORS = ["#F5A623", "#489BFF", "#34D888", "#FF4D57", "#B48CFF"];
const HUE_SWATCHES = [
  "#FF4B4B", "#FF7F32", "#F5B82E", "#A3D93B",
  "#34D87A", "#1FD4AC", "#22C8EA", "#489BFF",
  "#6B7BFF", "#9E6BFF", "#DB5BF2", "#FF4F9A",
];

function smoothCurvePath(pts: ReadonlyArray<readonly [number, number]>): string {
  if (pts.length === 0) return "";
  if (pts.length === 1) return `M${pts[0]![0].toFixed(1)},${pts[0]![1].toFixed(1)}`;
  let d = `M${pts[0]![0].toFixed(1)},${pts[0]![1].toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; ++i) {
    const p0 = pts[i]!;
    const p1 = pts[i + 1]!;
    const mx = (p0[0] + p1[0]) * 0.5;
    d += ` C${mx.toFixed(1)},${p0[1].toFixed(1)} ${mx.toFixed(1)},${p1[1].toFixed(1)} ${p1[0].toFixed(1)},${p1[1].toFixed(1)}`;
  }
  return d;
}

function rgbGradientDefs(prefix: string): string {
  const stops = [
    ["r", "var(--scope-roi-r)"],
    ["g", "var(--scope-roi-g)"],
    ["b", "var(--scope-roi-b)"],
  ] as const;
  return `<defs>${stops.map(([id, col]) =>
    `<linearGradient id="${prefix}-${id}" x1="0" y1="0" x2="0" y2="1">` +
    `<stop offset="0%" stop-color="${col}" stop-opacity="0.92"/>` +
    `<stop offset="100%" stop-color="${col}" stop-opacity="0.72"/>` +
    `</linearGradient>`,
  ).join("")}<linearGradient id="${prefix}-ramp" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="#0b0d12"/><stop offset="50%" stop-color="#838a96"/><stop offset="100%" stop-color="#f7f8fb"/></linearGradient></defs>`;
}

function fmtNum(v: number | null | undefined, digits = 2): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "--";
  return v.toFixed(digits);
}

function fmtSci(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "--";
  if (v === 0) return "0.0000";
  if (Math.abs(v) < 0.001) return v.toExponential(2);
  return v.toFixed(4);
}

function fmtPct(frac: number | null | undefined, digits = 3): string {
  if (frac === null || frac === undefined || !Number.isFinite(frac)) return "--";
  return `${(frac * 100).toFixed(digits)}%`;
}

function healthBadge(tone: "good" | "info" | "warn" | "bad", t: StudioStrings, customText?: string): string {
  const text = customText ?? (tone === "good" ? t.healthGood : tone === "warn" ? t.healthWarn : tone === "bad" ? t.healthBad : t.healthGood);
  return `<span class="health-pill health-${tone}">${escapeHtml(text)}</span>`;
}

export type ChartModalKind =
  | "pdf"
  | "hue"
  | "roi"
  | "cdf"
  | "tilt"
  | "planck"
  | "radial"
  | "gradient"
  | "noise"
  | "noise_spec"
  | "neutrality";

const EXPAND_ICON_SVG = `<svg viewBox="0 0 14 14" aria-hidden="true"><polyline points="8.5,2 12,2 12,5.5"/><line x1="7.5" y1="6.5" x2="12" y2="2"/><polyline points="5.5,12 2,12 2,8.5"/><line x1="6.5" y1="7.5" x2="2" y2="12"/></svg>`;

function expandTrigger(kind: ChartModalKind, t: StudioStrings, expanded: boolean): string {
  if (expanded) return "";
  return `<button type="button" class="chart-expand-btn" data-expand-chart="${kind}" title="${escapeHtml(t.chartExpandTitle)}" aria-label="${escapeHtml(t.chartExpandTitle)}">${EXPAND_ICON_SVG}</button>`;
}

function tipTrigger(density: DensityMode, tipText: string): string {
  if (density !== "guided" || !tipText) return "";
  return `<button type="button" class="tip-btn" data-tip-toggle="true" aria-expanded="false" title="${escapeHtml(tipText)}">?</button>`;
}

function tipBlock(density: DensityMode, tipText: string): string {
  if (density !== "guided" || !tipText) return "";
  return `<div class="guide-tip">${escapeHtml(tipText)}</div>`;
}

function mapIntensityX(value: number, useLog: boolean): number {
  const clamped = Math.max(0, Math.min(1, value));
  if (!useLog) return clamped;
  const k = 1000;
  return Math.log1p(clamped * k) / Math.log1p(k);
}

// --- Compact 1-Line WCS Strip (only shown when plate-solved so unsolved frames stay uncluttered) ---

export function renderCompactWcsBar(wcs: WcsData | undefined, _t: StudioStrings): string {
  if (!wcs || !wcs.hasSolution) return "";
  const scale = `${fmtNum(wcs.resolutionArcsecPerPx, 2)}"/px`;
  const fov = wcs.fovDeg ? `${fmtNum(wcs.fovDeg.width, 2)}°×${fmtNum(wcs.fovDeg.height, 2)}°` : "";
  const pa = wcs.rotationDeg !== undefined ? `PA ${fmtNum(wcs.rotationDeg, 1)}°` : "";
  const parts = ["WCS", scale, fov, pa, wcs.referenceSystem ?? "ICRS"].filter(Boolean);
  return `<div class="wcs-strip solved mono">${escapeHtml(parts.join(" · "))}</div>`;
}

// --- Compact Single-Row Before -> Current Delta Strip ---

export function renderBeforeAfterDeltaCard(
  cur: FrameDiagnostics,
  before: FrameDiagnostics,
  beforeLabel: string,
  t: StudioStrings,
): string {
  const mkItem = (
    label: string,
    bVal: string,
    cVal: string,
    diff: number,
    unit: string,
    preferLower: boolean | null,
    eps: number,
  ) => {
    const sign = diff > eps ? "+" : "";
    const diffTxt = Math.abs(diff) <= eps ? "=" : `${sign}${diff.toFixed(unit === "%" ? 2 : 3)}${unit}`;
    let cls = "neutral";
    if (preferLower !== null && Math.abs(diff) > eps) {
      cls = (preferLower ? diff < 0 : diff > 0) ? "good" : "warn";
    }
    return `<div class="delta-cell" title="${escapeHtml(`${label}: ${bVal} → ${cVal}`)}">
      <div class="delta-k">${escapeHtml(label)}</div>
      <div class="delta-v mono"><strong>${escapeHtml(cVal)}</strong></div>
      <div class="delta-d mono delta-${cls}">${escapeHtml(diffTxt)}</div>
    </div>`;
  };

  return `<section class="metric-card delta-card">
    <div class="metric-head">
      <h3 class="delta-head-title" title="${escapeHtml(t.deltaTitle(beforeLabel))}">${escapeHtml(t.deltaTitle(beforeLabel))}</h3>
    </div>
    <div class="delta-grid delta-grid-4">
      ${mkItem(t.deltaBlackPt, before.p01L.toFixed(3), cur.p01L.toFixed(3), cur.p01L - before.p01L, "", null, 0.004)}
      ${mkItem(t.deltaHighClip, `${before.highlightClipPct.toFixed(2)}%`, `${cur.highlightClipPct.toFixed(2)}%`, cur.highlightClipPct - before.highlightClipPct, "%", true, 0.02)}
      ${mkItem(t.deltaSatMed, before.satMedian.toFixed(2), cur.satMedian.toFixed(2), cur.satMedian - before.satMedian, "", null, 0.01)}
      ${mkItem(t.deltaDarkChroma, before.darkChromaMean.toFixed(3), cur.darkChromaMean.toFixed(3), cur.darkChromaMean - before.darkChromaMean, "", true, 0.002)}
    </div>
  </section>`;
}

// --- Live Instant PDF Histogram + Tone Zones (Hero Scope) ---

// --- Retina Canvas Pro Scopes: 256-Bin Additive RGB Histogram / Luma Waveform / 3-Bay RGB Parade ---

export function renderLivePdfToneCard(
  diag: FrameDiagnostics,
  t: StudioStrings,
  density: DensityMode,
  useLogY = false,
  expanded = false,
  heroScope: HeroScopeMode = "histogram",
): string {
  const w = expanded ? 720 : 340;
  const h = expanded ? 320 : 158;
  const isWave = heroScope === "waveform" || heroScope === "parade";
  const padL = isWave ? (expanded ? 28 : 22) : (expanded ? 12 : 6);
  const padR = isWave ? (expanded ? 28 : 22) : (expanded ? 12 : 6);
  const padT = expanded ? 14 : 10;
  const padB = isWave ? (expanded ? 16 : 12) : (expanded ? 24 : 18);
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const overlayKind = heroScope === "histogram" ? "pdf" : heroScope;

  const grayLift = diag.p01L > 0.14;
  const crushed = diag.shadowClipPct > 0.5;
  const hiClipped = diag.highlightClipPct > 0.2;
  const badgeTone: "good" | "warn" | "bad" = hiClipped || crushed ? "bad" : grayLift ? "warn" : "good";
  const badgeLabel = crushed
    ? t.toneShadowClipBadge
    : grayLift
      ? t.toneGrayLiftBadge
      : hiClipped
        ? t.healthBad
        : t.toneBalancedBadge;

  const { blackPct, dustPct, midPct, highPct } = diag.tones;

  const scaleToggleHtml = heroScope === "histogram"
    ? `<div class="scope-seg">
        <button type="button" class="scope-seg-btn${!useLogY ? " active" : ""}" data-pdf-scale="linear">${escapeHtml(t.pdfLinY)}</button>
        <button type="button" class="scope-seg-btn${useLogY ? " active" : ""}" data-pdf-scale="log">${escapeHtml(t.pdfLogY)}</button>
      </div>`
    : "";

  return `<section class="metric-card${expanded ? " modal-chart-card" : ""}">
    <div class="metric-head">
      <div class="metric-title-row">
        <h3>${escapeHtml(t.pdfTitle)}</h3>
        ${density === "guided" || expanded ? healthBadge(badgeTone, t, badgeLabel) : ""}
        ${expanded ? "" : tipTrigger(density, t.guideToneTip)}
      </div>
      <div class="metric-pills">
        <div class="scope-seg">
          <button type="button" class="scope-seg-btn${heroScope === "histogram" ? " active" : ""}" data-hero-scope="histogram">${escapeHtml(t.scopeHistLabel)}</button>
          <button type="button" class="scope-seg-btn${heroScope === "waveform" ? " active" : ""}" data-hero-scope="waveform">${escapeHtml(t.scopeWaveLabel)}</button>
          <button type="button" class="scope-seg-btn${heroScope === "parade" ? " active" : ""}" data-hero-scope="parade">${escapeHtml(t.scopeParadeLabel)}</button>
        </div>
        ${scaleToggleHtml}
        ${expandTrigger("pdf", t, expanded)}
      </div>
    </div>
    ${expanded ? "" : tipBlock(density, t.guideToneTip)}
    <div class="scope-frame-box pro-scope-stage">
      <canvas class="pro-scope-canvas" data-pro-scope="${heroScope}" data-expanded="${expanded ? "1" : "0"}" style="aspect-ratio:${w}/${h}"></canvas>
      <svg viewBox="0 0 ${w} ${h}" class="pro-scope-overlay chart-interactive" data-chart-kind="${overlayKind}" data-plot="${padL},${padT},${plotW},${plotH}" data-expand-dbl="pdf" role="img" aria-label="${escapeHtml(t.pdfTitle)}"></svg>
    </div>
    <div class="tone-bar" title="${escapeHtml(`${t.toneBlackLabel} ${blackPct.toFixed(0)}% · ${t.toneDustLabel} ${dustPct.toFixed(0)}% · ${t.toneMidLabel} ${midPct.toFixed(0)}% · ${t.toneHighLabel} ${highPct.toFixed(0)}%`)}">
      <div class="tone-seg tone-black" style="width:${blackPct.toFixed(1)}%"></div>
      <div class="tone-seg tone-dust" style="width:${dustPct.toFixed(1)}%"></div>
      <div class="tone-seg tone-mid" style="width:${midPct.toFixed(1)}%"></div>
      <div class="tone-seg tone-high" style="width:${highPct.toFixed(1)}%"></div>
    </div>
    <div class="tone-legend mono">
      <span title="${escapeHtml(t.toneBlackLabel)}"><i></i>${expanded ? `${escapeHtml(t.toneBlackLabel)} ` : ""}${blackPct.toFixed(0)}%</span>
      <span title="${escapeHtml(t.toneDustLabel)}"><i class="d"></i>${expanded ? `${escapeHtml(t.toneDustLabel)} ` : ""}${dustPct.toFixed(0)}%</span>
      <span title="${escapeHtml(t.toneMidLabel)}"><i class="m"></i>${expanded ? `${escapeHtml(t.toneMidLabel)} ` : ""}${midPct.toFixed(0)}%</span>
      <span title="${escapeHtml(t.toneHighLabel)}"><i class="h"></i>${expanded ? `${escapeHtml(t.toneHighLabel)} ` : ""}${highPct.toFixed(0)}%</span>
    </div>
    <div class="kpi-strip">
      <div class="kpi-item"><span class="k">${escapeHtml(t.toneBlackPtLabel)}</span><span class="v mono${grayLift ? " warn" : ""}">${diag.p01L.toFixed(3)}</span></div>
      <div class="kpi-item"><span class="k">L* p50</span><span class="v mono">${diag.p50L.toFixed(3)}</span></div>
      <div class="kpi-item"><span class="k">${escapeHtml(t.histColZeroClip)}</span><span class="v mono${crushed ? " bad" : ""}">${diag.shadowClipPct.toFixed(2)}%</span></div>
      <div class="kpi-item"><span class="k">${escapeHtml(t.histColSat)}</span><span class="v mono${hiClipped ? " bad" : ""}">${diag.highlightClipPct.toFixed(2)}%</span></div>
    </div>
    ${expanded ? `<div class="guide-tip is-open">${escapeHtml(t.guideToneTip)}</div>` : ""}
  </section>`;
}

// --- Retina Canvas Rec.709 Pixel-Cloud Vectorscope ---

export function renderColorHealthCard(
  diag: FrameDiagnostics,
  t: StudioStrings,
  density: DensityMode,
  expanded = false,
  vecGain2x = false,
): string {
  const w = expanded ? 720 : 340;
  const h = expanded ? 340 : 196;
  const cx = w * 0.5;
  const cy = h * 0.5;
  const radius = Math.min(w, h) * (expanded ? 0.43 : 0.42);

  const overSatWarn = diag.overSatPct > 2.5;
  const darkCastWarn = diag.darkCast.kind !== "neutral" || diag.darkHighSatPct > 12;
  const tone: "good" | "warn" | "bad" =
    diag.overSatPct > 8 || diag.darkHighSatPct > 25 ? "bad" : (overSatWarn || darkCastWarn) ? "warn" : "good";
  const castText = t.darkCastLabels[diag.darkCast.kind];
  const castBadgeTone: "good" | "warn" = diag.darkCast.kind === "neutral" ? "good" : "warn";

  return `<section class="metric-card${expanded ? " modal-chart-card" : ""}">
    <div class="metric-head">
      <div class="metric-title-row">
        <h3>${escapeHtml(t.colorHealthTitle)}</h3>
        ${density === "guided" || expanded ? healthBadge(tone, t) : ""}
        ${expanded ? "" : tipTrigger(density, t.guideColorTip)}
      </div>
      <div class="metric-pills">
        <span class="health-pill health-${castBadgeTone}" title="${escapeHtml(`${t.darkCastPrefix}: ${castText} (${diag.darkHighSatPct.toFixed(1)}% S>35%)`)}">${escapeHtml(castText)}</span>
        <div class="scope-seg">
          <button type="button" class="scope-seg-btn${!vecGain2x ? " active" : ""}" data-vec-gain="1">1×</button>
          <button type="button" class="scope-seg-btn${vecGain2x ? " active" : ""}" data-vec-gain="2">2×</button>
        </div>
        ${expandTrigger("hue", t, expanded)}
      </div>
    </div>
    ${expanded ? "" : tipBlock(density, t.guideColorTip)}
    <div class="scope-frame-box pro-scope-stage">
      <canvas class="pro-scope-canvas" data-pro-scope="vectorscope" data-expanded="${expanded ? "1" : "0"}" style="aspect-ratio:${w}/${h}"></canvas>
      <svg viewBox="0 0 ${w} ${h}" class="pro-scope-overlay chart-interactive" data-chart-kind="vectorscope" data-vec="${cx.toFixed(1)},${cy.toFixed(1)},${radius.toFixed(1)},${vecGain2x ? 2 : 1}" data-expand-dbl="hue" role="img" aria-label="${escapeHtml(t.colorHealthTitle)}"></svg>
    </div>
    <div class="kpi-strip">
      <div class="kpi-item"><span class="k">${escapeHtml(t.satMedLabel)}</span><span class="v mono">${Math.round(diag.satMedian * 100)}%</span></div>
      <div class="kpi-item"><span class="k">${escapeHtml(t.satP95Label)}</span><span class="v mono">${Math.round(diag.satP95 * 100)}%</span></div>
      <div class="kpi-item"><span class="k">${escapeHtml(t.overSatLabel)}</span><span class="v mono${overSatWarn ? " warn" : ""}">${diag.overSatPct.toFixed(1)}%</span></div>
      <div class="kpi-item"><span class="k">${escapeHtml(t.darkNoiseLabel)}</span><span class="v mono${diag.darkHighSatPct > 12 ? " warn" : ""}">${diag.darkChromaMean.toFixed(3)}</span></div>
    </div>
    ${expanded ? `<div class="guide-tip is-open">${escapeHtml(t.guideColorTip)}</div>` : ""}
  </section>`;
}

// --- Live ROI Local 128-Bin Additive RGB Scope ---

export function renderRoiLiveCard(
  roi: RoiLiveStats,
  t: StudioStrings,
  density: DensityMode,
  measuring32 = false,
  canMeasure32 = true,
  hostName = "PixInsight",
  expanded = false,
): string {
  const w = expanded ? 720 : 340;
  const h = expanded ? 300 : 142;
  const padL = expanded ? 12 : 6;
  const padR = expanded ? 12 : 6;
  const padT = expanded ? 14 : 10;
  const padB = expanded ? 24 : 16;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const nBins = roi.bins.r.length;
  const maxBin = Math.max(1, ...roi.bins.r, ...roi.bins.g, ...roi.bins.b) * 1.14;
  const uid = expanded ? "roim" : "roid";

  const channelBars = (arr: number[], gradId: string, strokeCol: string) => {
    const colW = plotW / Math.max(1, nBins);
    let d = `M${padL.toFixed(1)},${(padT + plotH).toFixed(1)}`;
    for (let i = 0; i < nBins; ++i) {
      const x0 = padL + i * colW;
      const x1 = x0 + colW;
      const y = padT + plotH * (1 - Math.min(1, arr[i]! / maxBin));
      d += ` L${x0.toFixed(1)},${y.toFixed(1)} L${x1.toFixed(1)},${y.toFixed(1)}`;
    }
    d += ` L${(padL + plotW).toFixed(1)},${(padT + plotH).toFixed(1)} Z`;
    return `<path class="scope-ch-screen" d="${d}" fill="url(#${gradId})" stroke="${strokeCol}" stroke-width="${expanded ? 1.1 : 0.8}"/>`;
  };

  let gridLines = "";
  for (const f of [0.25, 0.5, 0.75]) {
    const gx = padL + plotW * f;
    const gy = padT + plotH * (1 - f);
    gridLines += `<line x1="${gx.toFixed(1)}" y1="${padT}" x2="${gx.toFixed(1)}" y2="${padT + plotH}" class="scope-grid-minor"/>` +
      `<line x1="${padL}" y1="${gy.toFixed(1)}" x2="${padL + plotW}" y2="${gy.toFixed(1)}" class="scope-grid-minor"/>`;
  }

  const coords = `[${roi.rect.join(", ")}]`;
  const dims = `${roi.rect[2] - roi.rect[0]}×${roi.rect[3] - roi.rect[1]}`;
  const clipTone: "good" | "warn" | "bad" =
    roi.highlightClipPct > 1 || roi.shadowClipPct > 2 ? "bad"
      : roi.highlightClipPct > 0.1 || roi.shadowClipPct > 0.5 ? "warn"
        : "good";

  return `<section class="metric-card roi-live-card${expanded ? " modal-chart-card" : ""}">
    <div class="metric-head">
      <div class="metric-title-row">
        <h3 title="${escapeHtml(t.roiLiveSub(coords, dims))}">ROI ${escapeHtml(dims)}${expanded ? ` · ${escapeHtml(coords)}` : ""}</h3>
        ${density === "guided" || expanded ? healthBadge(clipTone, t) : ""}
        ${expanded ? "" : tipTrigger(density, t.guideRoiTip)}
      </div>
      <div class="metric-pills">
        ${canMeasure32 ? `<button type="button" class="mini-pill active" data-measure-roi="true"${measuring32 ? " disabled" : ""}>${escapeHtml(measuring32 ? t.roiMeasure32Busy : t.roiMeasure32Host(hostName))}</button>` : ""}
        ${expandTrigger("roi", t, expanded)}
      </div>
    </div>
    ${expanded ? "" : tipBlock(density, t.guideRoiTip)}
    <div class="scope-frame-box">
      <svg viewBox="0 0 ${w} ${h}" class="chart-svg chart-interactive" data-chart-kind="roi" data-plot="${padL},${padT},${plotW},${plotH}" data-expand-dbl="roi" role="img" aria-label="${escapeHtml(t.roiLiveTitle)}">
        ${rgbGradientDefs(uid)}
        ${gridLines}
        <g class="scope-iso">
          ${channelBars(roi.bins.r, `${uid}-r`, "var(--scope-roi-stroke-r)")}
          ${channelBars(roi.bins.g, `${uid}-g`, "var(--scope-roi-stroke-g)")}
          ${channelBars(roi.bins.b, `${uid}-b`, "var(--scope-roi-stroke-b)")}
        </g>
        <rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="none" class="chart-frame"/>
        <rect x="${padL}" y="${(padT + plotH + 2).toFixed(1)}" width="${plotW}" height="${expanded ? 4 : 3}" fill="url(#${uid}-ramp)"/>
        <text x="${padL}" y="${h - 2.5}" class="scope-axis-in">0</text>
        <text x="${padL + plotW * 0.5}" y="${h - 2.5}" text-anchor="middle" class="scope-axis-in">128</text>
        <text x="${padL + plotW}" y="${h - 2.5}" text-anchor="end" class="scope-axis-in">255</text>
      </svg>
    </div>
    <div class="table-scroll"><table class="metric-table">
      <thead><tr><th>${escapeHtml(t.histColCh)}</th><th class="num">${escapeHtml(t.roiMeanLabel)}</th><th class="num">${escapeHtml(t.roiStdLabel)}</th><th class="num">${escapeHtml(t.histColZeroClip)}</th><th class="num">${escapeHtml(t.histColSat)}</th></tr></thead>
      <tbody>
        <tr><td><span class="swatch" style="background:${CH_COLORS[0]}"></span>R</td><td class="num">${roi.mean.r.toFixed(3)}</td><td class="num">${roi.stdDev.r.toFixed(3)}</td><td class="num" rowspan="4">${roi.shadowClipPct.toFixed(2)}%</td><td class="num" rowspan="4">${roi.highlightClipPct.toFixed(2)}%</td></tr>
        <tr><td><span class="swatch" style="background:${CH_COLORS[1]}"></span>G</td><td class="num">${roi.mean.g.toFixed(3)}</td><td class="num">${roi.stdDev.g.toFixed(3)}</td></tr>
        <tr><td><span class="swatch" style="background:${CH_COLORS[2]}"></span>B</td><td class="num">${roi.mean.b.toFixed(3)}</td><td class="num">${roi.stdDev.b.toFixed(3)}</td></tr>
        <tr><td><span class="swatch" style="background:var(--chart-neutral-dot)"></span>L*</td><td class="num">${roi.mean.l.toFixed(3)}</td><td class="num">${roi.stdDev.l.toFixed(3)}</td></tr>
      </tbody>
    </table></div>
    ${expanded ? `<div class="guide-tip is-open">${escapeHtml(t.guideRoiTip)}</div>` : ""}
  </section>`;
}

// --- Broadcast RTA Multi-Scale Wavelet Noise Spectrum + Fairlight PPM Meter ---

const LUMA_SPEC_COLOR = "var(--scope-ns-luma)";
const LUMA_SPEC_CAP = "var(--scope-ns-luma-cap)";
const CHROMA_SPEC_COLOR = "var(--scope-ns-chroma)";
const CHROMA_SPEC_CAP = "var(--scope-ns-chroma-cap)";

export function renderNoiseSpectrumCard(
  spec: NoiseSpectrumData,
  beforeSpec: NoiseSpectrumData | null,
  t: StudioStrings,
  density: DensityMode = "guided",
  expanded = false,
  probeOptions?: { canProbeNative?: boolean; probingNative?: boolean },
): string {
  const w = expanded ? 720 : 340;
  const h = expanded ? 334 : 166;
  const padL = expanded ? 44 : 32;
  const padR = expanded ? 18 : 8;
  const padT = expanded ? 18 : 12;
  const padB = expanded ? 36 : 27;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const uid = expanded ? "nsm" : "nsd";

  const allVals = [
    ...spec.bands.flatMap((b) => (spec.isColor ? [b.luma, b.chroma] : [b.luma])),
    ...(beforeSpec ? beforeSpec.bands.flatMap((b) => (beforeSpec.isColor ? [b.luma, b.chroma] : [b.luma])) : []),
  ];
  const rawMax = Math.max(1.2, ...allVals);
  const yMax = rawMax * 1.18;
  const mapY = (v: number) => padT + plotH * (1 - Math.max(0, Math.min(1, v / yMax)));

  const yGrid = [0.25, 0.5, 0.75, 1].map((f) => {
    const y = padT + plotH * (1 - f);
    const val = f * yMax;
    const lbl = val >= 10 ? val.toFixed(0) : val.toFixed(1);
    return `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${padL + plotW}" y2="${y.toFixed(1)}" class="scope-grid-major" stroke-dasharray="2 2"/>` +
      `<text x="${padL - 5}" y="${(y + 3).toFixed(1)}" text-anchor="end" class="scope-axis-in">${lbl}</text>`;
  }).join("");

  // Human 1.0 ΔE JND reference line inside the optical scope
  const jndLine = yMax >= 1.12
    ? (() => {
        const jy = mapY(1.0);
        return `<line x1="${padL}" y1="${jy.toFixed(1)}" x2="${padL + plotW}" y2="${jy.toFixed(1)}" stroke="var(--scope-jnd)" stroke-width="0.85" stroke-dasharray="4 3" stroke-opacity="0.68"/>` +
          `<text x="${(padL + plotW - 3).toFixed(1)}" y="${(jy - 2.5).toFixed(1)}" text-anchor="end" class="scope-axis-in" fill="var(--scope-jnd)" opacity="0.9">1.0 ΔE · JND</text>`;
      })()
    : "";

  const slotW = plotW / 4;
  const stemW = expanded ? 5 : 3;
  const stemGap = spec.isColor ? (expanded ? 8 : 5) : 0;

  // Vertical slot dividers for crisp RTA band separation
  const slotDivs = [1, 2, 3].map((idx) => {
    const sx = padL + slotW * idx;
    return `<line x1="${sx.toFixed(1)}" y1="${padT}" x2="${sx.toFixed(1)}" y2="${padT + plotH}" class="scope-grid-minor"/>`;
  }).join("");

  const lumaCoords: Array<readonly [number, number]> = [];
  const chromaCoords: Array<readonly [number, number]> = [];
  const befLumaCoords: Array<readonly [number, number]> = [];
  const befChromaCoords: Array<readonly [number, number]> = [];
  let befDiamonds = "";
  let stemsHtml = "";
  let nodesHtml = "";
  let labelsHtml = "";

  spec.bands.forEach((b, idx) => {
    const cx = padL + slotW * (idx + 0.5);
    const lCenter = spec.isColor ? cx - stemGap * 0.5 : cx;
    const lTop = mapY(b.luma);
    const lH = Math.max(1, padT + plotH - lTop);
    lumaCoords.push([cx, lTop]);

    stemsHtml += `<rect x="${(lCenter - stemW * 0.5).toFixed(1)}" y="${lTop.toFixed(1)}" width="${stemW}" height="${lH.toFixed(1)}" fill="${LUMA_SPEC_COLOR}" fill-opacity="0.30"/>`;
    nodesHtml += `<circle cx="${cx.toFixed(1)}" cy="${lTop.toFixed(1)}" r="${expanded ? 3.2 : 2.3}" fill="var(--scope-bg)" stroke="${LUMA_SPEC_CAP}" stroke-width="1.4"/>`;

    if (spec.isColor) {
      const cCenter = cx + stemGap * 0.5;
      const cTop = mapY(b.chroma);
      const cH = Math.max(1, padT + plotH - cTop);
      chromaCoords.push([cx, cTop]);
      stemsHtml += `<rect x="${(cCenter - stemW * 0.5).toFixed(1)}" y="${cTop.toFixed(1)}" width="${stemW}" height="${cH.toFixed(1)}" fill="${CHROMA_SPEC_COLOR}" fill-opacity="0.30"/>`;
      nodesHtml += `<circle cx="${cx.toFixed(1)}" cy="${cTop.toFixed(1)}" r="${expanded ? 3.2 : 2.3}" fill="var(--scope-bg)" stroke="${CHROMA_SPEC_CAP}" stroke-width="1.4"/>`;
    }

    if (beforeSpec) {
      const bb = beforeSpec.bands[idx]!;
      const blTop = mapY(bb.luma);
      befLumaCoords.push([cx, blTop]);
      befDiamonds += `<rect x="${(cx - 2.2).toFixed(1)}" y="${(blTop - 2.2).toFixed(1)}" width="4.4" height="4.4" transform="rotate(45 ${cx.toFixed(1)} ${blTop.toFixed(1)})" fill="var(--scope-bg)" stroke="${LUMA_SPEC_CAP}" stroke-width="1"/>`;
      if (spec.isColor && beforeSpec.isColor) {
        const bcTop = mapY(bb.chroma);
        befChromaCoords.push([cx, bcTop]);
        befDiamonds += `<rect x="${(cx - 2.2).toFixed(1)}" y="${(bcTop - 2.2).toFixed(1)}" width="4.4" height="4.4" transform="rotate(45 ${cx.toFixed(1)} ${bcTop.toFixed(1)})" fill="var(--scope-bg)" stroke="${CHROMA_SPEC_CAP}" stroke-width="1"/>`;
      }
    }

    const name = t.noiseSpecBandLabels[b.key];
    labelsHtml += `<text x="${cx.toFixed(1)}" y="${(padT + plotH + (expanded ? 14 : 11)).toFixed(1)}" text-anchor="middle" class="scope-axis-in" font-weight="600" fill="var(--scope-label-strong)">${escapeHtml(name)}</text>` +
      `<text x="${cx.toFixed(1)}" y="${(padT + plotH + (expanded ? 26 : 21)).toFixed(1)}" text-anchor="middle" class="scope-axis-in" opacity="0.68">${escapeHtml(b.scalePx)}</text>`;
  });

  const makeArea = (coords: ReadonlyArray<readonly [number, number]>, gradId: string) => {
    if (coords.length < 2) return "";
    const curve = smoothCurvePath(coords);
    const first = coords[0]!;
    const last = coords[coords.length - 1]!;
    return `<path class="scope-ch-screen" d="${curve} L${last[0].toFixed(1)},${(padT + plotH).toFixed(1)} L${first[0].toFixed(1)},${(padT + plotH).toFixed(1)} Z" fill="url(#${gradId})"/>`;
  };

  const beforeLinesHtml = beforeSpec
    ? `<path fill="none" stroke="${LUMA_SPEC_CAP}" stroke-width="${expanded ? 1.35 : 1.05}" stroke-dasharray="3 2.5" stroke-opacity="0.65" d="${smoothCurvePath(befLumaCoords)}"/>` +
      (befChromaCoords.length === 4 ? `<path fill="none" stroke="${CHROMA_SPEC_CAP}" stroke-width="${expanded ? 1.35 : 1.05}" stroke-dasharray="3 2.5" stroke-opacity="0.65" d="${smoothCurvePath(befChromaCoords)}"/>` : "") +
      befDiamonds
    : "";

  const curLinesHtml =
    `<g class="scope-iso">${makeArea(lumaCoords, `${uid}-l`)}${chromaCoords.length === 4 ? makeArea(chromaCoords, `${uid}-c`) : ""}</g>` +
    `<path fill="none" stroke="${LUMA_SPEC_CAP}" stroke-width="${expanded ? 1.85 : 1.4}" d="${smoothCurvePath(lumaCoords)}"/>` +
    (chromaCoords.length === 4 ? `<path fill="none" stroke="${CHROMA_SPEC_CAP}" stroke-width="${expanded ? 1.85 : 1.4}" d="${smoothCurvePath(chromaCoords)}"/>` : "") +
    nodesHtml;

  const barsHtml = stemsHtml;

  const nsDefs = `<defs>
    <linearGradient id="${uid}-l" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${LUMA_SPEC_COLOR}" stop-opacity="0.44"/>
      <stop offset="100%" stop-color="${LUMA_SPEC_COLOR}" stop-opacity="0.02"/>
    </linearGradient>
    <linearGradient id="${uid}-c" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${CHROMA_SPEC_COLOR}" stop-opacity="0.44"/>
      <stop offset="100%" stop-color="${CHROMA_SPEC_COLOR}" stop-opacity="0.02"/>
    </linearGradient>
  </defs>`;

  // Selectivity comparison against Ref B (Background HF attenuation vs Bright Nebula detail retention)
  const selectivity = beforeSpec ? compareNoiseSpectra(spec, beforeSpec) : null;
  let badgeTone = spec.tone;
  let badgeText = t.noiseSpecVerdicts[spec.verdict];
  if (selectivity?.detailLossWarn && spec.verdict === "balanced") {
    badgeTone = selectivity.tone === "bad" ? "bad" : "warn";
    badgeText = t.noiseSpecSelectivityWarn;
  }

  const fmtDelta = (d: number) => `${d >= 0 ? "+" : ""}${d.toFixed(0)}%`;
  const selectivityHtml = selectivity
    ? `<div class="ns-selectivity">
        <span class="mono">${escapeHtml(t.noiseSpecBgDeltaLabel)} <strong class="${selectivity.bgHfDeltaPct <= -15 ? "delta-good" : selectivity.bgHfDeltaPct >= 15 ? "delta-warn" : ""}">${fmtDelta(selectivity.bgHfDeltaPct)}</strong></span>
        <span class="mono">${escapeHtml(t.noiseSpecDetailDeltaLabel)} <strong class="${selectivity.detailLossWarn ? "delta-warn" : "delta-good"}">${fmtDelta(selectivity.brightDetailDeltaPct)}</strong></span>
        <span class="health-pill health-${selectivity.detailLossWarn ? (selectivity.tone === "bad" ? "bad" : "warn") : "good"}">${escapeHtml(selectivity.detailLossWarn ? t.noiseSpecSelectivityWarn : t.noiseSpecSelectivityOk)}</span>
      </div>`
    : "";

  const hfMfWarn = spec.verdict === "over_denoised";
  const clWarn = spec.verdict === "chroma_blotch";
  const patternWarn = spec.patternKind !== "isotropic" && spec.patternAnisotropy >= 0.24;
  const patternText = patternWarn
    ? `${t.noiseSpecPatternLabels[spec.patternKind]} ${Math.round(spec.patternAnisotropy * 100)}%`
    : t.noiseSpecPatternLabels.isotropic;

  const scopeLabel = spec.regionSource === "roi" ? t.noiseSpecScopeRoi : t.noiseSpecScopeAuto;
  const scaleLabel = spec.isNativeProbe || spec.pxScale <= 1.2
    ? t.noiseSpecScaleNative
    : t.noiseSpecScalePreview(spec.pxScale.toFixed(1));
  const showProbeBtn = Boolean(probeOptions?.canProbeNative && spec.pxScale > 1.25 && !spec.isNativeProbe);
  const probeBtnHtml = showProbeBtn
    ? `<button type="button" class="ns-probe-btn${probeOptions?.probingNative ? " is-busy" : ""}" data-noise-probe="1x1" ${probeOptions?.probingNative ? "disabled" : ""}>${escapeHtml(probeOptions?.probingNative ? t.noiseSpecProbingBtn : t.noiseSpecProbeBtn)}</button>`
    : "";

  const scorePct = Math.max(1, Math.min(99, spec.subjectiveScore));
  const beforeScorePct = beforeSpec ? Math.max(1, Math.min(99, beforeSpec.subjectiveScore)) : null;
  const scoreTone: "good" | "info" | "warn" | "bad" = spec.verdict === "over_smooth"
    ? "info"
    : spec.verdict === "over_denoised" || spec.subjectiveScore >= 60
      ? (spec.tone === "bad" ? "bad" : "warn")
      : spec.subjectiveScore >= 46
        ? "warn"
        : "good";

  // 40-segment DaVinci Fairlight / FCP micro-LED PPM meter
  const litSegs = Math.max(1, Math.round((spec.subjectiveScore / 100) * 40));
  let ppmSegsHtml = "";
  for (let i = 0; i < 40; ++i) {
    const pct = ((i + 0.5) / 40) * 100;
    const zone = pct < 15 ? "z-smooth" : pct <= 45 ? "z-ideal" : pct <= 62 ? "z-mild" : "z-noisy";
    ppmSegsHtml += `<span class="ns-ppm-seg ${zone}${i < litSegs ? " is-lit" : ""}"></span>`;
  }

  const gaugeHtml = `<div class="ns-gauge">
    <div class="ns-gauge-head">
      <span class="ns-gauge-score">${escapeHtml(t.noiseSpecSubjLabel)} <strong class="mono ${scoreTone}">${spec.subjectiveScore}</strong><span class="mono muted">/100 · ${spec.perceptualDE.toFixed(2)} ΔE${beforeSpec ? ` (B ${beforeSpec.subjectiveScore})` : ""}</span></span>
      <span class="ns-scope-meta">
        <span class="ns-scope-tag mono">${escapeHtml(scopeLabel)} · ${escapeHtml(scaleLabel)}</span>
        ${probeBtnHtml}
        <span class="${patternWarn ? "health-pill health-warn" : "ns-pattern-ok"}">${escapeHtml(patternText)}</span>
      </span>
    </div>
    <div class="ns-ppm-wrap" title="${escapeHtml(`${t.noiseSpecZoneSmooth} (0–14) · ${t.noiseSpecZoneIdeal} (15–45) · ${t.noiseSpecZoneNoisy} (60+)`)}">
      <div class="ns-ppm-track">
        ${ppmSegsHtml}
        ${beforeScorePct !== null ? `<span class="ns-ppm-pin-b" style="left:${beforeScorePct}%" title="Ref B: ${beforeSpec!.subjectiveScore}"></span>` : ""}
        <span class="ns-ppm-needle" style="left:${scorePct}%"></span>
      </div>
      <div class="ns-ppm-ruler">
        <span style="left:0%">0</span>
        <span style="left:15%">15</span>
        <span style="left:45%">45</span>
        <span style="left:62%">62</span>
        <span style="left:100%">100</span>
      </div>
    </div>
  </div>`;

  const modalTableHtml = expanded
    ? `<div class="table-scroll"><table class="metric-table">
        <thead><tr>
          <th>Band</th>
          <th>Scale</th>
          <th class="num">${escapeHtml(t.noiseSpecLumaLegend)} (ΔE)</th>
          ${spec.isColor ? `<th class="num">${escapeHtml(t.noiseSpecChromaLegend)} (ΔE)</th><th class="num">C / L</th>` : ""}
          ${beforeSpec ? `<th class="num">Δ L* (vs B)</th>${spec.isColor ? `<th class="num">Δ C (vs B)</th>` : ""}` : ""}
        </tr></thead>
        <tbody>${spec.bands.map((b, idx) => {
          const bb = beforeSpec?.bands[idx];
          const dL = bb && bb.luma > 0.02 ? ((b.luma - bb.luma) / bb.luma) * 100 : null;
          const dC = bb && bb.chroma > 0.02 ? ((b.chroma - bb.chroma) / bb.chroma) * 100 : null;
          return `<tr>
            <td>${escapeHtml(t.noiseSpecBandLabels[b.key])}</td>
            <td class="mono muted">${escapeHtml(b.scalePx)}</td>
            <td class="num mono">${b.luma.toFixed(2)}</td>
            ${spec.isColor ? `<td class="num mono">${b.chroma.toFixed(2)}</td><td class="num mono${b.ratioCL > 1.25 && b.chroma > 0.65 ? " warn" : ""}">${b.ratioCL.toFixed(2)}</td>` : ""}
            ${beforeSpec ? `<td class="num mono">${dL !== null ? fmtDelta(dL) : "--"}</td>${spec.isColor ? `<td class="num mono">${dC !== null ? fmtDelta(dC) : "--"}</td>` : ""}` : ""}
          </tr>`;
        }).join("")}</tbody>
      </table></div>`
    : "";

  return `<section class="metric-card${expanded ? " modal-chart-card" : ""}">
    <div class="metric-head">
      <div class="metric-title-row">
        <h3>${escapeHtml(t.noiseSpecTitle)}</h3>
        ${density === "guided" || expanded ? healthBadge(badgeTone, t, badgeText) : ""}
        ${expanded ? "" : tipTrigger(density, t.guideNoiseSpecTip)}
      </div>
      <div class="metric-pills">
        <span class="ns-legend">
          <span><i style="background:${LUMA_SPEC_COLOR}"></i>${escapeHtml(t.noiseSpecLumaLegend)}</span>
          ${spec.isColor ? `<span><i style="background:${CHROMA_SPEC_COLOR}"></i>${escapeHtml(t.noiseSpecChromaLegend)}</span>` : ""}
          ${beforeSpec ? `<span class="ns-leg-b"><i></i>${escapeHtml(t.noiseSpecBeforeLegend)}</span>` : ""}
        </span>
        ${expandTrigger("noise_spec", t, expanded)}
      </div>
    </div>
    ${expanded ? "" : tipBlock(density, t.guideNoiseSpecTip)}
    ${gaugeHtml}
    <div class="scope-frame-box">
      <svg viewBox="0 0 ${w} ${h}" class="chart-svg chart-interactive" data-chart-kind="noise_spec" data-plot="${padL},${padT},${plotW},${plotH}" data-expand-dbl="noise_spec" role="img" aria-label="${escapeHtml(t.noiseSpecTitle)}">
        ${nsDefs}
        ${yGrid}
        ${slotDivs}
        ${jndLine}
        ${barsHtml}
        ${beforeLinesHtml}
        ${curLinesHtml}
        <rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="none" class="chart-frame"/>
        ${labelsHtml}
      </svg>
    </div>
    <div class="kpi-strip">
      <div class="kpi-item"><span class="k">${escapeHtml(t.noiseSpecKpiHf)}</span><span class="v mono${spec.bands[0].luma > 2.2 ? " warn" : ""}">${spec.bands[0].luma.toFixed(2)} ΔE</span></div>
      <div class="kpi-item"><span class="k">${escapeHtml(t.noiseSpecKpiMf)}</span><span class="v mono${spec.bands[2].luma > 0.95 ? " warn" : ""}">${spec.bands[2].luma.toFixed(2)} ΔE</span></div>
      <div class="kpi-item"><span class="k">${escapeHtml(t.noiseSpecKpiHfMf)}</span><span class="v mono${hfMfWarn ? " bad" : ""}">${spec.hfMfRatio.toFixed(2)}</span></div>
      <div class="kpi-item"><span class="k">${escapeHtml(t.noiseSpecKpiCL)}</span><span class="v mono${clWarn ? " bad" : ""}">${spec.isColor ? spec.chromaLumaMidLow.toFixed(2) : "--"}</span></div>
    </div>
    ${selectivityHtml}
    ${modalTableHtml}
    ${expanded ? `<div class="guide-tip is-open">${escapeHtml(t.guideNoiseSpecTip)}</div>` : ""}
  </section>`;
}

// --- 32-bit Per-Channel MRS Noise & SNR Card ---

export function renderNoiseCard(
  data: NoiseData,
  hist: HistogramData | undefined,
  t: StudioStrings,
  density: DensityMode = "guided",
  expanded = false,
): string {
  const valid = data.channels.filter((c) => typeof c.sigma === "number" && Number.isFinite(c.sigma) && c.sigma > 0);
  if (valid.length === 0) return "";
  const maxSig = Math.max(...valid.map((c) => c.sigma));
  const minSig = Math.min(...valid.map((c) => c.sigma));
  const worst = valid.reduce((a, b) => (b.sigma > a.sigma ? b : a), valid[0]!);
  const ratio = minSig > 0 ? maxSig / minSig : 1;

  const rows = valid.map((ch, idx) => {
    const color = valid.length === 1 ? "var(--chart-neutral-dot)" : (CH_COLORS[idx] ?? "#469CE0");
    const wPct = Math.max(8, Math.min(100, (ch.sigma / maxSig) * 100));
    const hStat = hist?.perChannel[ch.channel];
    const snrProxy = hStat && ch.sigma > 1e-9 ? Math.max(0, (hStat.p95 - hStat.p50) / ch.sigma) : null;
    const rel = minSig > 0 && valid.length > 1 ? ` · ${(ch.sigma / minSig).toFixed(2)}×` : "";
    return `<div class="bar-row">
      <span class="bar-label">${escapeHtml(ch.name)}</span>
      <div class="bar-track"><div class="bar-fill" style="width:${wPct.toFixed(1)}%;background:${color}"></div></div>
      <span class="bar-val-wide num mono">${fmtSci(ch.sigma)}${snrProxy !== null ? ` · SNR ${snrProxy.toFixed(0)}` : rel}</span>
    </div>`;
  }).join("");

  const tone: "good" | "warn" | "bad" = ratio > 1.8 ? "warn" : "good";
  const ratioChip = valid.length > 1 && ratio >= 1.25
    ? `<span class="health-pill health-warn" title="${escapeHtml(t.noiseWeakestCallout(worst.name, ratio.toFixed(2)))}">${escapeHtml(worst.name)} ${ratio.toFixed(1)}×</span>`
    : `<span class="mono muted" style="font-size:9.5px">${escapeHtml(data.method)}</span>`;

  return `<section class="metric-card${expanded ? " modal-chart-card" : ""}" data-expand-dbl="noise">
    <div class="metric-head">
      <div class="metric-title-row">
        <h3>${escapeHtml(t.noiseTitle)}</h3>
        ${density === "guided" || expanded ? healthBadge(tone, t) : ""}
        ${expanded ? "" : tipTrigger(density, t.guideNoiseTip)}
      </div>
      <div class="metric-pills">
        ${ratioChip}
        ${expandTrigger("noise", t, expanded)}
      </div>
    </div>
    ${expanded ? "" : tipBlock(density, t.guideNoiseTip)}
    <div class="bars-wrap">${rows}</div>
    ${expanded ? `<div class="guide-tip is-open">${escapeHtml(t.guideNoiseTip)}</div>` : ""}
  </section>`;
}

// --- 65536-Bin Exact Float Quantile CDF Card ---

export function renderHistogramCard(
  data: HistogramData,
  t: StudioStrings,
  useLogAxis = true,
  density: DensityMode = "guided",
  expanded = false,
): string {
  const w = expanded ? 720 : 340;
  const h = expanded ? 336 : 158;
  const padL = expanded ? 42 : 30;
  const padR = expanded ? 18 : 8;
  const padT = expanded ? 16 : 10;
  const padB = expanded ? 28 : 18;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const qLevels: Array<{ key: keyof HistogramChannelStats; q: number }> = [
    { key: "min", q: 0 },
    { key: "p001", q: 0.001 },
    { key: "p01", q: 0.01 },
    { key: "p05", q: 0.05 },
    { key: "p25", q: 0.25 },
    { key: "p50", q: 0.5 },
    { key: "p75", q: 0.75 },
    { key: "p95", q: 0.95 },
    { key: "p99", q: 0.99 },
    { key: "p999", q: 0.999 },
    { key: "max", q: 1 },
  ];

  const series: Array<{ label: string; color: string; stats: HistogramChannelStats; dashed?: boolean }> =
    data.perChannel.map((stats, idx) => ({
      label: data.channels === 1 ? "K" : (CH_NAMES[idx] ?? `C${idx}`),
      color: data.channels === 1 ? "var(--text-primary)" : (CH_COLORS[idx] ?? "#469CE0"),
      stats,
    }));
  if (data.luminance) {
    series.push({ label: "L*", color: "var(--chart-lum-stroke)", stats: data.luminance, dashed: true });
  }

  const gridLines = [0.25, 0.5, 0.75].map((q) => {
    const y = padT + plotH * (1 - q);
    return `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${padL + plotW}" y2="${y.toFixed(1)}" class="scope-grid-major" stroke-dasharray="2 2"/>` +
      `<text x="${padL - 5}" y="${(y + 3).toFixed(1)}" text-anchor="end" class="scope-axis-in">${Math.round(q * 100)}%</text>`;
  }).join("");

  const xTicks = useLogAxis ? [0, 0.001, 0.01, 0.1, 1] : [0, 0.25, 0.5, 0.75, 1];
  const xAxisMarks = xTicks.map((val) => {
    const x = padL + mapIntensityX(val, useLogAxis) * plotW;
    return `<line x1="${x.toFixed(1)}" y1="${padT}" x2="${x.toFixed(1)}" y2="${padT + plotH}" class="scope-grid-minor"/>` +
      `<text x="${x.toFixed(1)}" y="${h - 4}" text-anchor="middle" class="scope-axis-in">${val}</text>`;
  }).join("");

  // Subtle diagonal 1:1 linear identity reference curve (classic PixInsight / Resolve tone-transfer guide)
  const diagGuide = !useLogAxis
    ? `<line x1="${padL}" y1="${padT + plotH}" x2="${padL + plotW}" y2="${padT}" stroke="var(--scope-reticle)" stroke-width="0.75" stroke-dasharray="3 3" stroke-opacity="0.5"/>`
    : "";

  const paths = series.map((s) => {
    const pts = qLevels.map(({ key, q }) => {
      const val = Number(s.stats[key] ?? 0);
      const x = padL + mapIntensityX(val, useLogAxis) * plotW;
      const y = padT + plotH * (1 - q);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(" ");
    const medX = padL + mapIntensityX(s.stats.p50, useLogAxis) * plotW;
    const medY = padT + plotH * 0.5;
    return `<line x1="${medX.toFixed(1)}" y1="${medY.toFixed(1)}" x2="${medX.toFixed(1)}" y2="${padT + plotH}" stroke="${s.color}" stroke-width="0.7" stroke-opacity="0.32" stroke-dasharray="2 2"/>` +
      `<polyline class="scope-ch-screen" fill="none" stroke="${s.color}" stroke-width="${s.dashed ? "1.15" : "1.55"}" stroke-linejoin="round" ` +
      `${s.dashed ? 'stroke-dasharray="4 3"' : ""} points="${pts}"/>` +
      `<circle cx="${medX.toFixed(1)}" cy="${medY.toFixed(1)}" r="2.8" fill="var(--scope-bg)" stroke="${s.color}" stroke-width="1.4"/>`;
  }).join("");

  const rows = series.map((s) => {
    const zWarn = s.stats.zeroClippedFrac > 0.005 ? " warn" : "";
    const sWarn = s.stats.satClippedFrac > 0.005 ? " warn" : "";
    return `<tr>
      <td><span class="swatch" style="background:${s.color}"></span>${escapeHtml(s.label)}</td>
      <td class="num">${fmtSci(s.stats.p01)}</td>
      <td class="num">${fmtSci(s.stats.p50)}</td>
      <td class="num">${fmtSci(s.stats.p99)}</td>
      <td class="num${zWarn}">${fmtPct(s.stats.zeroClippedFrac, 2)}</td>
      <td class="num${sWarn}">${fmtPct(s.stats.satClippedFrac, 2)}</td>
    </tr>`;
  }).join("");

  const rectText = `[${data.rect.join(", ")}]`;
  const maxZero = Math.max(0, ...data.perChannel.map((c) => c.zeroClippedFrac));
  const maxSat = Math.max(0, ...data.perChannel.map((c) => c.satClippedFrac));
  const histTone: "good" | "warn" | "bad" =
    maxZero > 0.02 || maxSat > 0.01 ? "bad" : maxZero > 0.002 || maxSat > 0.002 ? "warn" : "good";

  return `<section class="metric-card${expanded ? " modal-chart-card" : ""}">
    <div class="metric-head">
      <div class="metric-title-row">
        <h3 title="${escapeHtml(t.histSub(rectText))}">${escapeHtml(t.histTitle)}</h3>
        ${density === "guided" || expanded ? healthBadge(histTone, t) : ""}
        ${expanded ? "" : tipTrigger(density, t.guideHistTip)}
      </div>
      <div class="metric-pills">
        <div class="scope-seg">
          <button type="button" class="scope-seg-btn${useLogAxis ? " active" : ""}" data-hist-axis="log">${escapeHtml(t.histLogX)}</button>
          <button type="button" class="scope-seg-btn${!useLogAxis ? " active" : ""}" data-hist-axis="linear">${escapeHtml(t.histLinearX)}</button>
        </div>
        ${expandTrigger("cdf", t, expanded)}
      </div>
    </div>
    ${expanded ? "" : tipBlock(density, t.guideHistTip)}
    <div class="scope-frame-box">
      <svg viewBox="0 0 ${w} ${h}" class="chart-svg chart-interactive" data-chart-kind="cdf" data-plot="${padL},${padT},${plotW},${plotH}" data-expand-dbl="cdf" role="img" aria-label="${escapeHtml(t.histTitle)}">
        ${gridLines}${xAxisMarks}${diagGuide}
        <g class="scope-iso">${paths}</g>
        <rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="none" class="chart-frame"/>
      </svg>
    </div>
    <div class="table-scroll"><table class="metric-table">
      <thead><tr><th>${escapeHtml(t.histColCh)}</th><th class="num">p01</th><th class="num">${escapeHtml(t.histColMedian)}</th><th class="num">p99</th><th class="num">${escapeHtml(t.histColZeroClip)}</th><th class="num">${escapeHtml(t.histColSat)}</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
    ${expanded ? `<div class="guide-tip is-open">${escapeHtml(t.guideHistTip)}</div>` : ""}
  </section>`;
}

// --- Classic ASTAP/Siril Sensor Tilt Crosshair Square + 5-Zone PSF + Collapsible Radial Profiles ---

function zoneToneColor(zone: PsfZoneStats, refFwhm: number | null): { tone: "good" | "warn" | "bad" | "neutral"; color: string } {
  const fwhm = zone.fwhmPx;
  const ecc = zone.eccentricity;
  if (fwhm !== null && refFwhm !== null && refFwhm > 0) {
    const ratio = fwhm / refFwhm;
    if (ratio > 1.25 || (ecc !== null && ecc > 0.55)) return { tone: "bad", color: "var(--accent-red)" };
    if (ratio > 1.12 || (ecc !== null && ecc > 0.42)) return { tone: "warn", color: "var(--accent-amber-hi)" };
    return { tone: "good", color: "var(--accent-teal)" };
  }
  return { tone: "neutral", color: "var(--text-muted)" };
}

function renderSensorTiltSquare(data: PsfData, t: StudioStrings, expanded = false): string {
  const { tl, tr, center, bl, br } = data.zones;
  const centerRef = center.fwhmPx ?? data.summary.fwhmPx ?? 3;
  const cornerVals = [tl.fwhmPx, tr.fwhmPx, bl.fwhmPx, br.fwhmPx].filter((v): v is number => v !== null && Number.isFinite(v));
  const avgCorner = cornerVals.length > 0 ? cornerVals.reduce((a, b) => a + b, 0) / cornerVals.length : centerRef;
  const minCorner = cornerVals.length > 0 ? Math.min(...cornerVals) : centerRef;
  const maxCorner = cornerVals.length > 0 ? Math.max(...cornerVals) : centerRef;
  const tiltPct = avgCorner > 1e-6 ? ((maxCorner - minCorner) / avgCorner) * 100 : 0;
  const offAxisDelta = avgCorner - centerRef;

  const tiltSeverity = tiltPct < 5 ? t.tiltNone : tiltPct < 15 ? t.tiltMild : t.tiltSevere;
  const tiltTone: "good" | "warn" | "bad" = tiltPct < 5 ? "good" : tiltPct < 15 ? "warn" : "bad";
  const polyStroke = tiltTone === "good" ? "var(--accent-teal)" : tiltTone === "warn" ? "var(--accent-amber-hi)" : "var(--accent-red)";
  const polyFill = tiltTone === "good"
    ? "rgba(70, 184, 154, 0.14)"
    : tiltTone === "warn"
      ? "rgba(234, 179, 75, 0.15)"
      : "rgba(224, 93, 93, 0.16)";

  // Compute dominant tilt bias direction (Top/Bottom & Left/Right)
  const topAvg = ((tl.fwhmPx ?? avgCorner) + (tr.fwhmPx ?? avgCorner)) * 0.5;
  const botAvg = ((bl.fwhmPx ?? avgCorner) + (br.fwhmPx ?? avgCorner)) * 0.5;
  const leftAvg = ((tl.fwhmPx ?? avgCorner) + (bl.fwhmPx ?? avgCorner)) * 0.5;
  const rightAvg = ((tr.fwhmPx ?? avgCorner) + (br.fwhmPx ?? avgCorner)) * 0.5;
  const vDiff = (botAvg - topAvg) / Math.max(0.1, avgCorner);
  const hDiff = (rightAvg - leftAvg) / Math.max(0.1, avgCorner);
  const dirs: string[] = [];
  if (Math.abs(vDiff) >= 0.04) dirs.push(vDiff > 0 ? t.tiltDirBottom : t.tiltDirTop);
  if (Math.abs(hDiff) >= 0.04) dirs.push(hDiff > 0 ? t.tiltDirRight : t.tiltDirLeft);
  const dirText = dirs.length > 0 ? dirs.join("") : t.tiltDirBalanced;

  // SVG Sensor Tilt Geometry (classic ASTAP/Siril crossed-diagonal square)
  const W = expanded ? 560 : 320;
  const H = expanded ? 372 : 228;
  const sw = expanded ? 286 : 162;
  const sh = expanded ? 286 : 162;
  const sx = Math.round((W - sw) * 0.5);
  const sy = expanded ? 26 : 22;
  const cx = sx + sw * 0.5;
  const cy = sy + sh * 0.5;

  // Map each corner FWHM onto its diagonal: baseline radius 0.68, shifted +/- by deviation from avgCorner
  const diagVertex = (val: number | null, dx: number, dy: number) => {
    const ratio = val !== null && avgCorner > 1e-6 ? (val - avgCorner) / avgCorner : 0;
    const frac = Math.max(0.32, Math.min(0.95, 0.68 + ratio * 1.15));
    return { x: cx + dx * (sw * 0.5) * frac, y: cy + dy * (sh * 0.5) * frac };
  };
  const vTL = diagVertex(tl.fwhmPx, -1, -1);
  const vTR = diagVertex(tr.fwhmPx, 1, -1);
  const vBR = diagVertex(br.fwhmPx, 1, 1);
  const vBL = diagVertex(bl.fwhmPx, -1, 1);
  const polyPts = `${vTL.x.toFixed(1)},${vTL.y.toFixed(1)} ${vTR.x.toFixed(1)},${vTR.y.toFixed(1)} ${vBR.x.toFixed(1)},${vBR.y.toFixed(1)} ${vBL.x.toFixed(1)},${vBL.y.toFixed(1)}`;

  // Draw real star ellipse orientation indicator (thetaDeg + eccentricity) at each zone
  const renderStarEllipse = (x: number, y: number, zone: PsfZoneStats, color: string) => {
    const ecc = zone.eccentricity ?? 0;
    const rx = expanded ? 10 : 6.5;
    const ry = Math.max(expanded ? 4 : 2.6, rx * Math.sqrt(Math.max(0.15, 1 - ecc * ecc)));
    const theta = zone.thetaDeg ?? 0;
    return `<g transform="translate(${x.toFixed(1)},${y.toFixed(1)}) rotate(${theta.toFixed(1)})">
      <ellipse cx="0" cy="0" rx="${rx.toFixed(1)}" ry="${ry.toFixed(1)}" class="tilt-ellipse" stroke="${color}" stroke-width="${expanded ? 2 : 1.5}"/>
      ${ecc >= 0.2 ? `<line x1="${(-rx - 3).toFixed(1)}" y1="0" x2="${(rx + 3).toFixed(1)}" y2="0" stroke="${color}" stroke-width="1.2" stroke-opacity="0.85"/>` : ""}
    </g>`;
  };

  const renderZoneNode = (
    key: "tl" | "tr" | "center" | "bl" | "br",
    label: string,
    zone: PsfZoneStats,
    nx: number,
    ny: number,
    tx: number,
    ty: number,
    anchor: "start" | "middle" | "end",
  ) => {
    const { color } = zoneToneColor(zone, centerRef);
    const valStr = `${fmtNum(zone.fwhmPx, 2)}px`;
    const metaStr = `e=${fmtNum(zone.eccentricity, 2)} · n=${zone.count}`;
    return `<g class="tilt-node" data-inspect-zone="${key}" role="button" tabindex="0">
      ${renderStarEllipse(nx, ny, zone, color)}
      <text x="${tx.toFixed(1)}" y="${ty.toFixed(1)}" text-anchor="${anchor}" class="tilt-val${expanded ? " tilt-val-lg" : ""}" fill="${color}">${escapeHtml(valStr)}</text>
      <text x="${tx.toFixed(1)}" y="${(ty + (expanded ? 15 : 11)).toFixed(1)}" text-anchor="${anchor}" class="tilt-sub${expanded ? " tilt-sub-lg" : ""}">${escapeHtml(`${label} · e=${fmtNum(zone.eccentricity, 2)}`)}</text>
    </g>`;
  };

  const offSign = offAxisDelta >= 0 ? "+" : "";

  // Perimeter optical micrometer tick marks around the sensor frame
  let microTicks = "";
  for (let i = 1; i < 8; ++i) {
    const f = i / 8;
    const tl = i === 4 ? 5 : 2.5;
    const tx = sx + sw * f;
    const ty = sy + sh * f;
    microTicks +=
      `<line x1="${tx.toFixed(1)}" y1="${sy}" x2="${tx.toFixed(1)}" y2="${sy + tl}" stroke="var(--scope-reticle)" stroke-width="0.7"/>` +
      `<line x1="${tx.toFixed(1)}" y1="${sy + sh}" x2="${tx.toFixed(1)}" y2="${sy + sh - tl}" stroke="var(--scope-reticle)" stroke-width="0.7"/>` +
      `<line x1="${sx}" y1="${ty.toFixed(1)}" x2="${sx + tl}" y2="${ty.toFixed(1)}" stroke="var(--scope-reticle)" stroke-width="0.7"/>` +
      `<line x1="${sx + sw}" y1="${ty.toFixed(1)}" x2="${sx + sw - tl}" y2="${ty.toFixed(1)}" stroke="var(--scope-reticle)" stroke-width="0.7"/>`;
  }

  return `<div class="tilt-square-wrap">
    <div class="scope-frame-box">
      <svg viewBox="0 0 ${W} ${H}" class="tilt-svg${expanded ? " tilt-svg-lg" : ""}" data-chart-kind="tilt" data-expand-dbl="tilt" role="img" aria-label="${escapeHtml(t.tiltLabel)}">
        <!-- Outer Sensor Square Frame + Optical Field Circle -->
        <rect x="${sx}" y="${sy}" width="${sw}" height="${sh}" rx="1.5" class="tilt-frame"/>
        ${microTicks}
        <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${(sw * 0.34).toFixed(1)}" fill="none" stroke="var(--scope-grid-minor)" stroke-width="0.8"/>
        <!-- Ideal Neutral Reference Box (dashed) -->
        <rect x="${(cx - sw * 0.34).toFixed(1)}" y="${(cy - sh * 0.34).toFixed(1)}" width="${(sw * 0.68).toFixed(1)}" height="${(sh * 0.68).toFixed(1)}" class="tilt-ref-box"/>
        <!-- Classic Crossed Diagonals + Faint Center Crosshair -->
        <line x1="${sx}" y1="${sy}" x2="${sx + sw}" y2="${sy + sh}" class="tilt-diag"/>
        <line x1="${sx + sw}" y1="${sy}" x2="${sx}" y2="${sy + sh}" class="tilt-diag"/>
        <line x1="${cx}" y1="${sy}" x2="${cx}" y2="${sy + sh}" class="tilt-axis"/>
        <line x1="${sx}" y1="${cy}" x2="${sx + sw}" y2="${cy}" class="tilt-axis"/>
        <!-- Measured Sensor Tilt Polygon -->
        <polygon points="${polyPts}" fill="${polyFill}" stroke="${polyStroke}" stroke-width="${expanded ? 2 : 1.5}" stroke-linejoin="round"/>
        <!-- 5 Interactive Zone Nodes (with real measured star ellipse orientation) -->
        ${renderZoneNode("tl", t.psfZoneTL, tl, vTL.x, vTL.y, sx - (expanded ? 12 : 8), sy + (expanded ? 16 : 11), "end")}
        ${renderZoneNode("tr", t.psfZoneTR, tr, vTR.x, vTR.y, sx + sw + (expanded ? 12 : 8), sy + (expanded ? 16 : 11), "start")}
        ${renderZoneNode("bl", t.psfZoneBL, bl, vBL.x, vBL.y, sx - (expanded ? 12 : 8), sy + sh - (expanded ? 14 : 8), "end")}
        ${renderZoneNode("br", t.psfZoneBR, br, vBR.x, vBR.y, sx + sw + (expanded ? 12 : 8), sy + sh - (expanded ? 14 : 8), "start")}
        ${renderZoneNode("center", t.psfZoneCenter, center, cx, cy, cx, sy + sh + (expanded ? 24 : 17), "middle")}
      </svg>
    </div>
    <div class="tilt-summary-bar">
      <span><strong class="tilt-stat-${tiltTone}">${escapeHtml(t.tiltLabel)} ${tiltPct.toFixed(1)}%</strong> <span class="muted">(${escapeHtml(tiltSeverity)})</span></span>
      <span class="mono muted">${escapeHtml(t.tiltDirLabel)}: ${escapeHtml(dirText)}</span>
      <span class="mono muted">${escapeHtml(t.offAxisLabel)}: ${offSign}${offAxisDelta.toFixed(2)}px</span>
    </div>
  </div>`;
}

export function renderBrightStarsRadialSection(data: PsfData, t: StudioStrings, expanded = false): string {
  const stars = data.brightestStars ?? [];
  if (stars.length === 0) return "";
  const w = expanded ? 720 : 340;
  const h = expanded ? 320 : 150;
  const padL = expanded ? 40 : 30;
  const padR = expanded ? 16 : 8;
  const padT = expanded ? 14 : 8;
  const padB = expanded ? 26 : 18;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const maxR = Math.max(1, ...stars.map((s) => Math.max(1, s.radialProfile.length - 1)));
  const maxVal = Math.max(0.05, ...stars.flatMap((s) => s.radialProfile.filter((v): v is number => typeof v === "number")));

  const yGrid = [0.25, 0.5, 0.75, 1].map((frac) => {
    const y = padT + plotH * (1 - frac);
    return `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${padL + plotW}" y2="${y.toFixed(1)}" class="chart-grid"/>` +
      `<text x="${padL - 5}" y="${(y + 3).toFixed(1)}" text-anchor="end" class="chart-axis">${(frac * maxVal).toFixed(2)}</text>`;
  }).join("");

  const xGrid = [0, 3, 6, 9, 12, maxR].filter((v, idx, arr) => arr.indexOf(v) === idx).map((r) => {
    const x = padL + (r / maxR) * plotW;
    return `<line x1="${x.toFixed(1)}" y1="${padT}" x2="${x.toFixed(1)}" y2="${padT + plotH}" class="chart-grid"/>` +
      `<text x="${x.toFixed(1)}" y="${h - 6}" text-anchor="middle" class="chart-axis">${r}px</text>`;
  }).join("");

  const curves = stars.map((star, idx) => {
    const color = STAR_COLORS[idx % STAR_COLORS.length]!;
    const pts: string[] = [];
    star.radialProfile.forEach((val, r) => {
      if (val === null || !Number.isFinite(val)) return;
      const x = padL + (r / maxR) * plotW;
      const y = padT + plotH * (1 - Math.max(0, Math.min(1, val / maxVal)));
      pts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
    });
    return `<polyline fill="none" stroke="${color}" stroke-width="${expanded ? 2.2 : 1.8}" points="${pts.join(" ")}"/>`;
  }).join("");

  const starButtons = stars.map((star, idx) => {
    const color = STAR_COLORS[idx % STAR_COLORS.length]!;
    const rx = Math.round(star.x);
    const ry = Math.round(star.y);
    return `<button type="button" class="star-chip" data-inspect-star="${rx},${ry}" title="${escapeHtml(t.psfStarTitle(rx, ry))}">
      <span class="swatch" style="background:${color}"></span>
      #${idx + 1} (${rx},${ry}) · ${fmtNum(Math.sqrt(star.fwhmX * star.fwhmY), 2)}px · ${escapeHtml(t.psfStarPeak)} ${fmtNum(star.peak, 2)}
    </button>`;
  }).join("");

  const svgHtml = `<div class="scope-frame-box"><svg viewBox="0 0 ${w} ${h}" class="chart-svg chart-interactive" data-chart-kind="radial" data-plot="${padL},${padT},${plotW},${plotH}" data-expand-dbl="radial" role="img" aria-label="${escapeHtml(t.psfRadialLabel)}">
    ${yGrid}${xGrid}${curves}
    <rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="none" class="chart-frame"/>
  </svg></div>`;

  if (expanded) {
    return `<section class="metric-card modal-chart-card">
      <div class="metric-head"><div class="metric-title-row"><h3>${escapeHtml(t.psfRadialLabel)}</h3></div></div>
      ${svgHtml}
      <div class="star-chips">${starButtons}</div>
    </section>`;
  }

  return `<details class="radial-fold">
    <summary><span>${escapeHtml(t.starRadialFoldTitle(stars.length))}</span>${expandTrigger("radial", t, false)}</summary>
    <div class="radial-block">
      ${svgHtml}
      <div class="star-chips">${starButtons}</div>
    </div>
  </details>`;
}

export function renderPsfCard(data: PsfData, t: StudioStrings, density: DensityMode = "guided", expanded = false): string {
  const stars = data.brightestStars ?? [];
  const satCount = stars.filter((s) => s.peak >= 0.98).length;
  const satRatioText = stars.length > 0 ? `${satCount}/${stars.length}` : "--";
  const radialFoldHtml = expanded ? "" : renderBrightStarsRadialSection(data, t, false);

  const arcsecStr = data.summary.fwhmArcsec !== null ? ` (${fmtNum(data.summary.fwhmArcsec, 2)}")` : "";
  const eccVal = data.summary.eccentricity;
  const psfTone: "good" | "warn" | "bad" =
    eccVal !== null && eccVal > 0.55 ? "bad" : eccVal !== null && eccVal > 0.42 ? "warn" : "good";

  const psfTip = `${t.guidePsfTip} ${t.tiltCornerClickHint}。`;

  return `<section class="metric-card${expanded ? " modal-chart-card" : ""}">
    <div class="metric-head">
      <div class="metric-title-row">
        <h3 title="${escapeHtml(t.psfSub(data.psfType, data.fittedCount, data.detectedTotal, fmtNum(data.summary.fwhmPx, 2), arcsecStr, fmtNum(data.summary.eccentricity, 2)))}">${escapeHtml(t.psfTitle)}</h3>
        ${density === "guided" || expanded ? healthBadge(psfTone, t) : ""}
        ${expanded ? "" : tipTrigger(density, psfTip)}
      </div>
      <div class="metric-pills">
        <button type="button" class="mini-pill active" data-open-aberration="true">${escapeHtml(t.aberrationBtn)}</button>
        ${expandTrigger("tilt", t, expanded)}
      </div>
    </div>
    ${expanded ? "" : tipBlock(density, psfTip)}
    ${renderSensorTiltSquare(data, t, expanded)}
    <div class="kpi-strip">
      <div class="kpi-item"><span class="k">FWHM</span><span class="v mono">${fmtNum(data.summary.fwhmPx, 2)} px</span></div>
      <div class="kpi-item"><span class="k">e</span><span class="v mono">${fmtNum(data.summary.eccentricity, 2)}</span></div>
      <div class="kpi-item"><span class="k">${escapeHtml(t.starSatRatioLabel)}</span><span class="v mono${satCount >= 3 ? " warn" : ""}">${satRatioText}</span></div>
      <div class="kpi-item"><span class="k">Fitted</span><span class="v mono">${data.fittedCount}</span></div>
    </div>
    ${radialFoldHtml}
    ${expanded ? `<div class="guide-tip is-open">${escapeHtml(psfTip)}</div>` : ""}
  </section>`;
}

// --- Star Post-Processing Artifact Audit (Clipping, Dark Ringing, Color Fringing, Blotches, Planckian, Hard Edges) ---

function defectToneColor(pct: number, warnAt = 5, badAt = 18): { cls: "good" | "warn" | "bad"; color: string } {
  if (pct >= badAt) return { cls: "bad", color: "var(--accent-red)" };
  if (pct >= warnAt) return { cls: "warn", color: "var(--accent-amber-hi)" };
  return { cls: "good", color: "var(--accent-teal)" };
}

export function renderPlanckianScatter(audit: StarPostAuditData, t: StudioStrings, expanded = false): string {
  if (!audit.isColor || audit.colorSamples.length === 0) return "";
  const w = expanded ? 720 : 340;
  const h = expanded ? 330 : 140;
  const padL = expanded ? 34 : 22;
  const padR = expanded ? 14 : 6;
  const padT = expanded ? 14 : 8;
  const padB = expanded ? 28 : 18;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const mapX = (deg: number) => padL + (Math.max(0, Math.min(360, deg)) / 360) * plotW;
  const mapY = (sat: number) => padT + plotH * (1 - Math.max(0, Math.min(1, sat)));
  const yFloor22 = mapY(0.22);

  // Non-Planckian forbidden bands: Green (78..175 deg) & Magenta/Purple (265..342 deg) above S=22%
  const greenX0 = mapX(78);
  const greenW = mapX(175) - greenX0;
  const magX0 = mapX(265);
  const magW = mapX(342) - magX0;
  const uid = expanded ? "plm" : "pld";

  // Continuous HSV spectrum ramp + diagonal hatch pattern for forbidden gamut zones
  const planckDefs = `<defs>
    <pattern id="${uid}-hatch-g" width="6" height="6" patternTransform="rotate(45 0 0)" patternUnits="userSpaceOnUse">
      <line x1="0" y1="0" x2="0" y2="6" stroke="rgba(52,216,136,0.28)" stroke-width="1.2"/>
    </pattern>
    <pattern id="${uid}-hatch-m" width="6" height="6" patternTransform="rotate(45 0 0)" patternUnits="userSpaceOnUse">
      <line x1="0" y1="0" x2="0" y2="6" stroke="rgba(219,91,242,0.32)" stroke-width="1.2"/>
    </pattern>
    <linearGradient id="${uid}-hue-bar" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#FF4B4B"/>
      <stop offset="17%" stop-color="#F5B82E"/>
      <stop offset="33%" stop-color="#34D87A"/>
      <stop offset="50%" stop-color="#22C8EA"/>
      <stop offset="67%" stop-color="#489BFF"/>
      <stop offset="83%" stop-color="#DB5BF2"/>
      <stop offset="100%" stop-color="#FF4B4B"/>
    </linearGradient>
  </defs>`;
  const spectrumStrip = `<rect x="${padL}" y="${(padT + plotH + 2).toFixed(1)}" width="${plotW}" height="${expanded ? 4.5 : 3.5}" rx="1" fill="url(#${uid}-hue-bar)" fill-opacity="0.88"/>`;

  const dots = audit.colorSamples.map((pt, idx) => {
    const cx = mapX(pt.h);
    const cy = mapY(pt.s);
    const fill = pt.s < 0.14 ? "var(--scope-neutral-dot)" : `hsl(${Math.round(pt.h)} 88% 58%)`;
    const r = expanded ? (pt.nonPlanckian ? 4.0 : 3.3) : (pt.nonPlanckian ? 2.5 : 2.1);
    const ring = pt.nonPlanckian
      ? `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${(r + 2.3).toFixed(1)}" fill="none" stroke="#FF4D57" stroke-width="1.15" stroke-opacity="0.92"/>`
      : "";
    return `<g class="planck-dot" data-inspect-star="${pt.x},${pt.y}" data-planck-idx="${idx}" role="button" tabindex="0">
      ${ring}
      <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r.toFixed(1)}" fill="${fill}" fill-opacity="0.92"/>
    </g>`;
  }).join("");

  const svgHtml = `<div class="scope-frame-box"><svg viewBox="0 0 ${w} ${h}" class="chart-svg planck-svg chart-interactive" data-chart-kind="planck" data-plot="${padL},${padT},${plotW},${plotH}" data-expand-dbl="planck" role="img" aria-label="${escapeHtml(t.starPlanckTitle)}">
    ${planckDefs}
    <rect x="${greenX0.toFixed(1)}" y="${padT}" width="${greenW.toFixed(1)}" height="${(yFloor22 - padT).toFixed(1)}" fill="url(#${uid}-hatch-g)" stroke="rgba(255,77,87,0.34)" stroke-width="0.7" stroke-dasharray="2.5 2"/>
    <rect x="${magX0.toFixed(1)}" y="${padT}" width="${magW.toFixed(1)}" height="${(yFloor22 - padT).toFixed(1)}" fill="url(#${uid}-hatch-m)" stroke="rgba(255,77,87,0.40)" stroke-width="0.7" stroke-dasharray="2.5 2"/>
    <line x1="${padL}" y1="${mapY(0.5).toFixed(1)}" x2="${padL + plotW}" y2="${mapY(0.5).toFixed(1)}" class="scope-grid-major" stroke-dasharray="2 2"/>
    <line x1="${padL}" y1="${mapY(0.75).toFixed(1)}" x2="${padL + plotW}" y2="${mapY(0.75).toFixed(1)}" class="scope-grid-minor"/>
    <line x1="${padL}" y1="${yFloor22.toFixed(1)}" x2="${padL + plotW}" y2="${yFloor22.toFixed(1)}" stroke="var(--scope-reticle)" stroke-width="0.75" stroke-dasharray="2 2"/>
    ${dots}
    ${spectrumStrip}
    <rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="none" class="chart-frame"/>
    <text x="${padL - 4}" y="${(padT + 5).toFixed(1)}" text-anchor="end" class="scope-axis-in">100</text>
    <text x="${padL - 4}" y="${(mapY(0.5) + 3).toFixed(1)}" text-anchor="end" class="scope-axis-in">50</text>
    <text x="${padL - 4}" y="${(padT + plotH).toFixed(1)}" text-anchor="end" class="scope-axis-in">0%</text>
    <text x="${mapX(25).toFixed(1)}" y="${h - 1.5}" text-anchor="middle" class="scope-axis-in">Warm</text>
    <text x="${mapX(126).toFixed(1)}" y="${h - 1.5}" text-anchor="middle" class="scope-axis-in">Green ✕</text>
    <text x="${mapX(225).toFixed(1)}" y="${h - 1.5}" text-anchor="middle" class="scope-axis-in">Blue</text>
    <text x="${mapX(303).toFixed(1)}" y="${h - 1.5}" text-anchor="middle" class="scope-axis-in">Magenta ✕</text>
  </svg></div>`;

  if (expanded) {
    return `<section class="metric-card modal-chart-card">
      <div class="metric-head">
        <div class="metric-title-row"><h3>${escapeHtml(t.starPlanckTitle)}</h3></div>
        <span class="planck-legend mono">
          <span><i class="ok"></i>${escapeHtml(t.starPlanckNormal)}</span>
          <span><i class="bad"></i>${escapeHtml(t.starPlanckForbidden)} ${audit.nonPlanckianPct.toFixed(0)}%</span>
        </span>
      </div>
      ${svgHtml}
      <div class="guide-tip is-open">${escapeHtml(t.guideStarAuditTip)}</div>
    </section>`;
  }

  return `<div class="planck-block">
    <div class="planck-head">
      <span class="sub-label">${escapeHtml(t.starPlanckTitle)}</span>
      <span class="planck-legend mono">
        <span><i class="ok"></i>${escapeHtml(t.starPlanckNormal)}</span>
        <span><i class="bad"></i>${escapeHtml(t.starPlanckForbidden)} ${audit.nonPlanckianPct.toFixed(0)}%</span>
        ${expandTrigger("planck", t, false)}
      </span>
    </div>
    ${svgHtml}
  </div>`;
}

function renderMiniStarRgbProfile(star: StarOffenderReport, isColor: boolean, starIdx: number): string {
  const w = 180;
  const h = 68;
  const padL = 4;
  const padR = 4;
  const padT = 5;
  const padB = 11;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const n = Math.max(2, star.radialL.length);
  const allVals = isColor
    ? [...star.radialR, ...star.radialG, ...star.radialB, star.localBgL]
    : [...star.radialL, star.localBgL];
  const minV = Math.max(0, Math.min(...allVals) - 0.02);
  const maxV = Math.min(1.02, Math.max(minV + 0.15, ...allVals, star.peak));
  const span = Math.max(0.05, maxV - minV);

  const mapX = (r: number) => padL + (r / Math.max(1, n - 1)) * plotW;
  const mapY = (v: number) => padT + plotH * (1 - Math.max(0, Math.min(1, (v - minV) / span)));
  const bgY = mapY(star.localBgL);

  const poly = (arr: number[], color: string, width = 1.4, opacity = 0.95) => {
    const pts = arr.map((v, r) => `${mapX(r).toFixed(1)},${mapY(v).toFixed(1)}`).join(" ");
    return `<polyline fill="none" stroke="${color}" stroke-width="${width}" stroke-opacity="${opacity}" points="${pts}"/>`;
  };

  // Highlight any dark-ring dip below localBgL with subtle red fill
  let dipFill = "";
  if (star.darkRingDepth > 0.004) {
    const segPts: string[] = [];
    let active = false;
    for (let r = 1; r < n; ++r) {
      const v = star.radialL[r]!;
      if (v < star.localBgL - 0.002) {
        if (!active) {
          segPts.push(`${mapX(r).toFixed(1)},${bgY.toFixed(1)}`);
          active = true;
        }
        segPts.push(`${mapX(r).toFixed(1)},${mapY(v).toFixed(1)}`);
      } else if (active) {
        segPts.push(`${mapX(r - 1).toFixed(1)},${bgY.toFixed(1)}`);
        dipFill += `<polygon fill="rgba(224,93,93,0.36)" points="${segPts.join(" ")}"/>`;
        segPts.length = 0;
        active = false;
      }
    }
    if (active && segPts.length > 1) {
      segPts.push(`${mapX(n - 1).toFixed(1)},${bgY.toFixed(1)}`);
      dipFill += `<polygon fill="rgba(224,93,93,0.36)" points="${segPts.join(" ")}"/>`;
    }
  }

  return `<div class="scope-frame-box" style="flex:1;min-width:0"><svg viewBox="0 0 ${w} ${h}" class="star-mini-svg chart-interactive" data-chart-kind="star-mini" data-star-idx="${starIdx}" data-plot="${padL},${padT},${plotW},${plotH}" aria-hidden="true">
    <line x1="${(padL + plotW * 0.5).toFixed(1)}" y1="${padT}" x2="${(padL + plotW * 0.5).toFixed(1)}" y2="${padT + plotH}" class="scope-grid-minor"/>
    ${dipFill}
    <line x1="${padL}" y1="${bgY.toFixed(1)}" x2="${padL + plotW}" y2="${bgY.toFixed(1)}" stroke="#F5A623" stroke-width="0.9" stroke-dasharray="2.5 2" stroke-opacity="0.88"/>
    <g class="scope-iso">
      ${isColor ? poly(star.radialR, CH_COLORS[0]!, 1.3) : ""}
      ${isColor ? poly(star.radialG, CH_COLORS[1]!, 1.3) : ""}
      ${isColor ? poly(star.radialB, CH_COLORS[2]!, 1.3) : ""}
    </g>
    ${poly(star.radialL, "var(--scope-lum-stroke)", isColor ? 0.85 : 1.4, isColor ? 0.55 : 0.92)}
    <text x="${padL + 2}" y="${h - 1}" class="scope-axis-in">0</text>
    <text x="${(padL + plotW * 0.5).toFixed(1)}" y="${h - 1}" text-anchor="middle" class="scope-axis-in">${Math.round((n - 1) * 0.5)}px</text>
    <text x="${padL + plotW - 1}" y="${h - 1}" text-anchor="end" class="scope-axis-in">${n - 1}px</text>
  </svg></div>`;
}

function starOffenderDetailText(star: StarOffenderReport, t: StudioStrings): string {
  if (star.kind === "dark_ring") return `-${star.darkRingDepth.toFixed(3)} L*`;
  if (star.kind === "color_fringe") return `${t.starFringeLabels[star.fringeKind]} · S=${Math.round(star.haloSat * 100)}%`;
  if (star.kind === "chroma_blotch") return `σ=${star.azimChromaStd.toFixed(3)}`;
  if (star.kind === "clipped_core") return `${star.clippedPx}px ≥0.98`;
  if (star.kind === "hard_edge") return `r10/r50 ${star.edgeRatio.toFixed(2)}`;
  return `FWHM ${star.fwhm.toFixed(1)}px · pk ${star.peak.toFixed(2)}`;
}

export function renderStarPostAuditCard(
  audit: StarPostAuditData,
  beforeAudit: StarPostAuditData | null,
  beforeLabel: string | null,
  nativeThumbs: ReadonlyMap<string, string>,
  t: StudioStrings,
  density: DensityMode = "guided",
): string {
  const precLabel = audit.precision === "float32" ? t.starAuditPrec32 : t.starAuditPrecLive;
  if (audit.starCount === 0) {
    return `<section class="metric-card">
      <div class="metric-head">
        <h3>${escapeHtml(t.starAuditTitle)}</h3>
        <span class="mini-pill">${escapeHtml(precLabel)}</span>
      </div>
      <div class="empty-state">${escapeHtml(t.starAuditEmpty)}</div>
    </section>`;
  }

  const worstScore = Math.max(
    audit.darkRingPct,
    audit.colorFringePct,
    audit.chromaBlotchPct,
    audit.nonPlanckianPct,
    audit.clippedPct * 0.7,
    audit.hardEdgePct,
  );
  const overallTone: "good" | "warn" | "bad" = worstScore >= 20 ? "bad" : worstScore >= 6 ? "warn" : "good";

  // Optional Before -> Current Star Defect Delta Strip
  let deltaHtml = "";
  if (beforeAudit && beforeLabel && beforeAudit.starCount > 0) {
    const mkDelta = (label: string, bVal: number, cVal: number) => {
      const diff = cVal - bVal;
      const diffTxt = Math.abs(diff) < 0.5 ? "=" : `${diff > 0 ? "+" : ""}${diff.toFixed(0)}%`;
      const cls = Math.abs(diff) < 0.5 ? "neutral" : diff < 0 ? "good" : "warn";
      return `<div class="delta-cell" title="${escapeHtml(`${label}: ${bVal.toFixed(0)}% → ${cVal.toFixed(0)}%`)}">
        <div class="delta-k">${escapeHtml(label)}</div>
        <div class="delta-v mono"><strong>${cVal.toFixed(0)}%</strong></div>
        <div class="delta-d mono delta-${cls}">${escapeHtml(diffTxt)}</div>
      </div>`;
    };
    deltaHtml = `<div class="star-delta-wrap">
      <div class="sub-label">${escapeHtml(t.starAuditDeltaTitle(beforeLabel))}</div>
      <div class="delta-grid delta-grid-4">
        ${mkDelta(t.starDefectClip, beforeAudit.clippedPct, audit.clippedPct)}
        ${mkDelta(t.starDefectDarkRing, beforeAudit.darkRingPct, audit.darkRingPct)}
        ${mkDelta(t.starDefectFringe, beforeAudit.colorFringePct, audit.colorFringePct)}
        ${mkDelta(t.starDefectBlotch, beforeAudit.chromaBlotchPct, audit.chromaBlotchPct)}
      </div>
    </div>`;
  }

  // 5-Defect Horizontal Severity Bars
  const mkDefectRow = (label: string, pct: number, note: string, warnAt = 5, badAt = 18) => {
    const { cls, color } = defectToneColor(pct, warnAt, badAt);
    const barW = Math.max(pct > 0 ? 4 : 0, Math.min(100, pct));
    return `<div class="defect-row">
      <span class="defect-name">${escapeHtml(label)}</span>
      <div class="bar-track"><div class="bar-fill" style="width:${barW.toFixed(1)}%;background:${color}"></div></div>
      <span class="defect-val mono ${cls}">${pct.toFixed(0)}%${note ? ` <span class="muted">· ${escapeHtml(note)}</span>` : ""}</span>
    </div>`;
  };

  const defectRows: string[] = [
    mkDefectRow(
      t.starDefectClip,
      audit.clippedPct,
      audit.bleachedCorePct >= 1 ? t.starDefectBleached(audit.bleachedCorePct.toFixed(0)) : "",
      10,
      30,
    ),
    mkDefectRow(
      t.starDefectDarkRing,
      audit.darkRingPct,
      audit.worstDarkRingDepth >= 0.005 ? t.starDefectDarkDepth(audit.worstDarkRingDepth.toFixed(3)) : "",
      4,
      15,
    ),
  ];
  if (audit.isColor) {
    defectRows.push(
      mkDefectRow(
        t.starDefectFringe,
        audit.colorFringePct,
        audit.colorFringePct >= 1 ? t.starFringeLabels[audit.dominantFringe] : "",
        6,
        20,
      ),
      mkDefectRow(
        t.starDefectBlotch,
        Math.max(audit.chromaBlotchPct, audit.nonPlanckianPct),
        audit.nonPlanckianPct >= 1
          ? t.starDefectNonPlanck(audit.magentaStarPct.toFixed(0), audit.greenStarPct.toFixed(0))
          : `σ=${audit.meanAzimChromaStd.toFixed(3)}`,
        6,
        20,
      ),
    );
  }
  defectRows.push(mkDefectRow(t.starDefectHardEdge, audit.hardEdgePct, "", 5, 18));

  // Worst-Offender Star Evidence Gallery (x4 pixelated thumbnail + RGB radial profile + BG dashed line)
  const kindTone = (k: StarArtifactKind): string => {
    if (k === "healthy") return "good";
    if (k === "dark_ring" || k === "chroma_blotch") return "bad";
    return "warn";
  };

  const galleryCards = audit.worstStars.map((star, starIdx) => {
    const rx = Math.round(star.x);
    const ry = Math.round(star.y);
    const coordKey = `${rx},${ry}`;
    const thumbSrc = nativeThumbs.get(coordKey) ?? star.thumbDataUrl ?? "";
    const thumbEl = thumbSrc
      ? `<img src="${thumbSrc}" class="star-px-thumb" data-star-thumb="${coordKey}" alt="${escapeHtml(t.starKindLabels[star.kind])}" draggable="false"/>`
      : `<div class="star-px-thumb star-px-wait" data-star-thumb="${coordKey}">1:1</div>`;
    return `<button type="button" class="star-ev-card" data-inspect-star="${coordKey}" title="${escapeHtml(t.psfStarTitle(rx, ry))}">
      <div class="star-ev-head">
        <span class="health-pill health-${kindTone(star.kind)}">${escapeHtml(t.starKindLabels[star.kind])}</span>
        <span class="star-ev-detail mono">${escapeHtml(starOffenderDetailText(star, t))}</span>
      </div>
      <div class="star-ev-body">
        ${thumbEl}
        ${renderMiniStarRgbProfile(star, audit.isColor, starIdx)}
      </div>
      <div class="star-ev-foot mono muted">(${rx}, ${ry}) · pk ${star.peak.toFixed(2)}</div>
    </button>`;
  }).join("");

  const galleryHtml = audit.worstStars.length > 0
    ? `<div class="star-gallery-wrap">
        <div class="planck-head">
          <span class="sub-label">${escapeHtml(t.starGalleryTitle)}</span>
          <span class="mono muted" style="font-size:9.5px">${escapeHtml(t.starRadialBgLegend)}</span>
        </div>
        <div class="star-gallery">${galleryCards}</div>
      </div>`
    : "";

  return `<section class="metric-card star-audit-card">
    <div class="metric-head">
      <div class="metric-title-row">
        <h3 title="${escapeHtml(t.starAuditSub(audit.starCount, precLabel))}">${escapeHtml(t.starAuditTitle)}</h3>
        ${density === "guided" ? healthBadge(overallTone, t) : ""}
        ${tipTrigger(density, t.guideStarAuditTip)}
      </div>
      <span class="mini-pill${audit.precision === "float32" ? " active" : ""}">${audit.starCount}★ · ${escapeHtml(precLabel)}</span>
    </div>
    ${tipBlock(density, t.guideStarAuditTip)}
    ${renderPlanckianScatter(audit, t)}
    <div class="defect-list">${defectRows.join("")}</div>
    ${deltaHtml}
    ${galleryHtml}
  </section>`;
}

// --- Background Gradient (5x5) ---

export function renderGradientCard(
  data: GradientData,
  t: StudioStrings,
  channelIdx = 0,
  density: DensityMode = "guided",
  expanded = false,
): string {
  const safeIdx = Math.max(0, Math.min(channelIdx, Math.max(0, data.channels.length - 1)));
  const ch = data.channels[safeIdx];
  if (!ch) return "";
  const values = data.boxes.map((b) => b.medians[safeIdx] ?? 0);
  const minV = Math.min(...values);
  const maxV = Math.max(...values);
  const span = Math.max(1e-9, maxV - minV);

  const g = Math.max(2, data.gridSize);
  const cells = new Map<string, number>();
  for (const b of data.boxes) {
    cells.set(`${b.i},${b.j}`, b.medians[safeIdx] ?? 0);
  }

  // Scientific thermal color ramp (deep slate-blue -> ocean teal -> warm gold -> crimson)
  const thermalRgb = (tn: number): string => {
    const stops: ReadonlyArray<readonly [number, number, number]> = [
      [27, 45, 82],
      [31, 107, 122],
      [157, 139, 59],
      [201, 71, 58],
    ];
    const scaled = Math.max(0, Math.min(1, tn)) * (stops.length - 1);
    const i0 = Math.min(stops.length - 2, Math.floor(scaled));
    const f = scaled - i0;
    const c0 = stops[i0]!;
    const c1 = stops[i0 + 1]!;
    const r = Math.round(c0[0] + (c1[0] - c0[0]) * f);
    const gr = Math.round(c0[1] + (c1[1] - c0[1]) * f);
    const b = Math.round(c0[2] + (c1[2] - c0[2]) * f);
    return `rgb(${r},${gr},${b})`;
  };

  let gridHtml = "";
  for (let j = 0; j < g; ++j) {
    for (let i = 0; i < g; ++i) {
      const v = cells.get(`${i},${j}`) ?? ch.centerMedian;
      const tNorm = Math.max(0, Math.min(1, (v - minV) / span));
      const pctDelta = ch.centerMedian > 1e-9 ? ((v - ch.centerMedian) / ch.centerMedian) * 100 : 0;
      const sign = pctDelta >= 0 ? "+" : "";
      const deltaStr = `${sign}${pctDelta.toFixed(1)}%`;
      gridHtml += `<div class="grad-cell" data-grad-pos="${i},${j}" style="background:${thermalRgb(tNorm)}">
        <span>${deltaStr}</span>
        ${expanded ? `<small class="grad-cell-med">${fmtSci(v)}</small>` : ""}
      </div>`;
    }
  }

  const chPills = data.channels.map((item, idx) =>
    `<button type="button" class="mini-pill${idx === safeIdx ? " active" : ""}" data-grad-ch="${idx}">${escapeHtml(item.name)}</button>`,
  ).join("");

  const planeText = ch.plane
    ? t.gradPlaneSlope(fmtSci(ch.plane.bx), fmtSci(ch.plane.by))
    : t.gradPlaneNA;

  const gradTone: "good" | "warn" | "bad" =
    ch.cornerSpreadPctOfCenter > 15 ? "bad" : ch.cornerSpreadPctOfCenter > 5 ? "warn" : "good";

  return `<section class="metric-card${expanded ? " modal-chart-card" : ""}">
    <div class="metric-head">
      <div class="metric-title-row">
        <h3 title="${escapeHtml(t.gradSub(fmtNum(ch.cornerSpreadPctOfCenter, 2), fmtNum(ch.maxDeviationPct, 2), planeText))}">${escapeHtml(t.gradTitle(g))}</h3>
        ${density === "guided" || expanded ? healthBadge(gradTone, t, `${fmtNum(ch.cornerSpreadPctOfCenter, 1)}%`) : ""}
        ${expanded ? "" : tipTrigger(density, t.guideGradTip)}
      </div>
      <div class="metric-pills">
        ${chPills}
        ${expandTrigger("gradient", t, expanded)}
      </div>
    </div>
    ${expanded ? "" : tipBlock(density, t.guideGradTip)}
    <div class="scope-frame-box grad-scope-wrap">
      <div class="grad-grid${expanded ? " grad-grid-lg" : ""}" data-chart-kind="gradient" data-expand-dbl="gradient" style="grid-template-columns:repeat(${g}, minmax(0, 1fr))">${gridHtml}</div>
      <div class="grad-scale-bar">
        <span>${fmtSci(minV)}</span>
        <div class="grad-scale-ramp"></div>
        <span>${fmtSci(maxV)}</span>
      </div>
    </div>
    ${expanded ? `<div class="guide-tip is-open">${escapeHtml(`${t.gradSub(fmtNum(ch.cornerSpreadPctOfCenter, 2), fmtNum(ch.maxDeviationPct, 2), planeText)} · ${t.guideGradTip}`)}</div>` : ""}
  </section>`;
}

// --- Background Neutrality Card ---

export function renderNeutralityCard(
  t: StudioStrings,
  neutrality: NeutralityData,
  density: DensityMode = "guided",
  expanded = false,
): string {
  const med = neutrality.mode === "linear" ? neutrality.perChannelMedian : neutrality.nearNeutral?.perChannelMedian;
  const maxMed = med ? Math.max(1e-9, med.R, med.G, med.B) : 1;
  const bars = med ? (["R", "G", "B"] as const).map((ch, idx) => {
    const val = med[ch];
    const wPct = Math.max(2, Math.min(100, (val / maxMed) * 100));
    return `<div class="bar-row">
      <span class="bar-label">${ch}</span>
      <div class="bar-track"><div class="bar-fill" style="width:${wPct.toFixed(1)}%;background:${CH_COLORS[idx]}"></div></div>
      <span class="bar-val num">${fmtSci(val)}</span>
    </div>`;
  }).join("") : "";

  const modeLabel = neutrality.mode === "linear" ? t.neutModeLinear : t.neutModePost;
  const isNeutral = neutrality.spreadPct !== null && neutrality.spreadPct !== undefined && neutrality.spreadPct <= 1;
  const headline = neutrality.mode === "linear"
    ? t.neutLinearHeadline(fmtNum(neutrality.spreadPct, 2), isNeutral)
    : t.neutPostHeadline(fmtNum(neutrality.nearNeutral?.bgChroma, 4), fmtSci(neutrality.faint?.signalMedian), fmtSci(neutrality.bright?.signalMedian));
  const neutTone: "good" | "warn" | "bad" = neutrality.mode === "linear"
    ? (isNeutral ? "good" : (neutrality.spreadPct ?? 0) > 5 ? "bad" : "warn")
    : ((neutrality.nearNeutral?.bgChroma ?? 0) > 0.04 ? "warn" : "good");

  const neutSummaryChip = neutrality.mode === "linear" && neutrality.spreadPct !== null && neutrality.spreadPct !== undefined
    ? `${fmtNum(neutrality.spreadPct, 2)}%`
    : undefined;

  return `<section class="metric-card${expanded ? " modal-chart-card" : ""}" data-expand-dbl="neutrality">
    <div class="metric-head">
      <div class="metric-title-row">
        <h3 title="${escapeHtml(headline)}">${escapeHtml(t.neutTitle(modeLabel))}</h3>
        ${density === "guided" || expanded ? healthBadge(neutTone, t, neutSummaryChip) : ""}
        ${expanded ? "" : tipTrigger(density, t.guideNeutTip)}
      </div>
      <div class="metric-pills">
        <button type="button" class="mini-pill${neutrality.mode === "linear" ? " active" : ""}" data-neut-mode="linear">${escapeHtml(t.neutModeLinear)}</button>
        <button type="button" class="mini-pill${neutrality.mode === "poststretch" ? " active" : ""}" data-neut-mode="poststretch">${escapeHtml(t.neutModePost)}</button>
        ${expandTrigger("neutrality", t, expanded)}
      </div>
    </div>
    ${expanded ? "" : tipBlock(density, t.guideNeutTip)}
    <div class="bars-wrap">${bars}</div>
    ${expanded ? `<div class="guide-tip is-open">${escapeHtml(`${headline} · ${t.guideNeutTip}`)}</div>` : ""}
  </section>`;
}

// --- Geometry-Matched Diagnostics Skeleton Cards (Prevents Layout & Width Shifts While Loading) ---

type SkeletonCardKind =
  | "scope_hero"
  | "scope_vector"
  | "scope_noise"
  | "cdf"
  | "bars"
  | "gradient"
  | "psf_tilt"
  | "star_audit";

function renderSkeletonKpiStrip(): string {
  const item = `<div class="kpi-item"><span class="skel skel-kpi-k"></span><span class="skel skel-kpi-v"></span></div>`;
  return `<div class="kpi-strip">${item}${item}${item}${item}</div>`;
}

function renderMetricsSkeletonCard(kind: SkeletonCardKind, titleLabel?: string): string {
  const headTitle = titleLabel
    ? `<h3>${escapeHtml(titleLabel)}</h3>`
    : `<span class="skel skel-title"></span>`;
  const head = `<div class="metric-head">
    <div class="metric-title-row">${headTitle}<span class="skel skel-pill"></span></div>
    <div class="metric-pills"><span class="skel skel-seg"></span></div>
  </div>`;

  if (kind === "scope_hero") {
    return `<section class="metric-card skel-card" aria-busy="true">
      ${head}
      <div class="skel-scope" style="aspect-ratio:340/158"></div>
      <div class="skel skel-tone"></div>
      ${renderSkeletonKpiStrip()}
    </section>`;
  }
  if (kind === "scope_vector") {
    return `<section class="metric-card skel-card" aria-busy="true">
      ${head}
      <div class="skel-scope" style="aspect-ratio:340/196"><div class="skel-vec-ring"></div></div>
      ${renderSkeletonKpiStrip()}
    </section>`;
  }
  if (kind === "scope_noise") {
    return `<section class="metric-card skel-card" aria-busy="true">
      ${head}
      <div class="skel skel-ppm"></div>
      <div class="skel-scope" style="aspect-ratio:340/166"></div>
      ${renderSkeletonKpiStrip()}
    </section>`;
  }
  if (kind === "cdf") {
    return `<section class="metric-card skel-card" aria-busy="true">
      ${head}
      <div class="skel-scope" style="aspect-ratio:340/158"></div>
      <div class="skel-table">
        <span class="skel skel-table-row"></span>
        <span class="skel skel-table-row"></span>
        <span class="skel skel-table-row"></span>
        <span class="skel skel-table-row"></span>
      </div>
    </section>`;
  }
  if (kind === "bars") {
    const row = `<div class="skel-bar-row"><span class="skel skel-bar-lbl"></span><span class="skel skel-bar-track"></span><span class="skel skel-bar-val"></span></div>`;
    return `<section class="metric-card skel-card" aria-busy="true">
      ${head}
      <div class="bars-wrap">${row}${row}${row}</div>
    </section>`;
  }
  if (kind === "gradient") {
    const cells = new Array<string>(25).fill(`<span class="skel"></span>`).join("");
    return `<section class="metric-card skel-card" aria-busy="true">
      ${head}
      <div class="skel-grid-5">${cells}</div>
    </section>`;
  }
  if (kind === "psf_tilt") {
    return `<section class="metric-card skel-card" aria-busy="true">
      ${head}
      <div class="skel-scope" style="aspect-ratio:320/228"><div class="skel-tilt-box"></div></div>
      <div class="skel skel-ppm" style="height:24px"></div>
      ${renderSkeletonKpiStrip()}
    </section>`;
  }
  const defect = `<div class="skel-bar-row"><span class="skel skel-bar-lbl" style="width:52px"></span><span class="skel skel-bar-track"></span><span class="skel skel-bar-val" style="width:44px"></span></div>`;
  return `<section class="metric-card skel-card" aria-busy="true">
    ${head}
    <div class="skel-scope" style="aspect-ratio:340/140"></div>
    <div class="bars-wrap">${defect}${defect}${defect}${defect}</div>
  </section>`;
}

// --- Unified Stage-Focused Diagnostics Dashboard ---

export function renderMetricsDashboard(
  bundle: MetricsBundle | null,
  t: StudioStrings,
  options: {
    stage: DiagnosticsStage;
    histLogAxis: boolean;
    pdfLogY: boolean;
    heroScope?: HeroScopeMode;
    vecGain2x?: boolean;
    gradChannelIdx: number;
    density?: DensityMode;
    frameDiagA?: FrameDiagnostics | null;
    frameDiagB?: FrameDiagnostics | null;
    noiseSpecA?: NoiseSpectrumData | null;
    noiseSpecB?: NoiseSpectrumData | null;
    canProbeNoiseNative?: boolean;
    probingNoiseNative?: boolean;
    starAuditA?: StarPostAuditData | null;
    starAuditB?: StarPostAuditData | null;
    starThumbs?: ReadonlyMap<string, string>;
    beforeLabel?: string | null;
    roiStats?: RoiLiveStats | null;
    measuringRoi32?: boolean;
    canMeasure32?: boolean;
    hostName?: string;
    externalNotice?: string | null;
    loadingFrame?: boolean;
    loadingNativeStage?: DiagnosticsStage | null;
  },
): string {
  const density = options.density ?? "guided";
  const cards: string[] = [];
  const loadingFrame = Boolean(options.loadingFrame);
  const loadingNative = options.loadingNativeStage === options.stage;

  if (bundle?.wcs) {
    cards.push(renderCompactWcsBar(bundle.wcs, t));
  }

  if (options.roiStats) {
    cards.push(renderRoiLiveCard(
      options.roiStats,
      t,
      density,
      options.measuringRoi32,
      options.canMeasure32 ?? true,
      options.hostName ?? "PixInsight",
    ));
  }

  if (options.stage === "color") {
    if (options.frameDiagA) {
      cards.push(renderLivePdfToneCard(options.frameDiagA, t, density, options.pdfLogY, false, options.heroScope ?? "histogram"));
    } else if (loadingFrame) {
      cards.push(renderMetricsSkeletonCard("scope_hero", t.pdfTitle));
    }
    if (options.frameDiagA && options.frameDiagB && options.beforeLabel) {
      cards.push(renderBeforeAfterDeltaCard(options.frameDiagA, options.frameDiagB, options.beforeLabel, t));
    }
    if (options.frameDiagA) {
      cards.push(renderColorHealthCard(options.frameDiagA, t, density, false, options.vecGain2x ?? false));
    } else if (loadingFrame) {
      cards.push(renderMetricsSkeletonCard("scope_vector", t.colorHealthTitle));
    }
    if (options.noiseSpecA) {
      cards.push(renderNoiseSpectrumCard(options.noiseSpecA, options.noiseSpecB ?? null, t, density, false, {
        canProbeNative: options.canProbeNoiseNative,
        probingNative: options.probingNoiseNative,
      }));
    } else if (loadingFrame) {
      cards.push(renderMetricsSkeletonCard("scope_noise", t.noiseSpecTitle));
    }
    if (bundle?.histogram) {
      cards.push(renderHistogramCard(bundle.histogram, t, options.histLogAxis, density));
    } else if (loadingNative) {
      cards.push(renderMetricsSkeletonCard("cdf", t.histTitle));
    }
  } else if (options.stage === "linear") {
    if (bundle?.histogram) {
      cards.push(renderHistogramCard(bundle.histogram, t, options.histLogAxis, density));
    } else if (loadingNative) {
      cards.push(renderMetricsSkeletonCard("cdf", t.histTitle));
    }
    if (options.noiseSpecA) {
      cards.push(renderNoiseSpectrumCard(options.noiseSpecA, options.noiseSpecB ?? null, t, density, false, {
        canProbeNative: options.canProbeNoiseNative,
        probingNative: options.probingNoiseNative,
      }));
    } else if (loadingFrame) {
      cards.push(renderMetricsSkeletonCard("scope_noise", t.noiseSpecTitle));
    }
    if (bundle?.noise) {
      cards.push(renderNoiseCard(bundle.noise, bundle.histogram, t, density));
    } else if (loadingNative) {
      cards.push(renderMetricsSkeletonCard("bars", t.noiseTitle));
    }
    if (bundle?.neutrality) {
      cards.push(renderNeutralityCard(t, bundle.neutrality, density));
    } else if (loadingNative) {
      cards.push(renderMetricsSkeletonCard("bars"));
    }
    if (bundle?.gradient) {
      cards.push(renderGradientCard(bundle.gradient, t, options.gradChannelIdx, density));
    } else if (loadingNative) {
      cards.push(renderMetricsSkeletonCard("gradient", t.gradTitle(5)));
    }
    if (options.frameDiagA && options.frameDiagB && options.beforeLabel) {
      cards.push(renderBeforeAfterDeltaCard(options.frameDiagA, options.frameDiagB, options.beforeLabel, t));
    }
    if (!loadingNative && !loadingFrame && !bundle?.noise && !bundle?.histogram && !bundle?.neutrality && !bundle?.gradient && !options.externalNotice) {
      cards.push(`<div class="empty-state">${escapeHtml(t.diagNeedRunStage(t.diagStageLinear))}</div>`);
    }
  } else if (options.stage === "stars") {
    if (options.starAuditA) {
      cards.push(renderStarPostAuditCard(
        options.starAuditA,
        options.starAuditB ?? null,
        options.beforeLabel ?? null,
        options.starThumbs ?? new Map<string, string>(),
        t,
        density,
      ));
    } else if (loadingFrame) {
      cards.push(renderMetricsSkeletonCard("star_audit", t.starAuditTitle));
    }
    if (bundle?.psf) {
      cards.push(renderPsfCard(bundle.psf, t, density));
    } else if (loadingNative) {
      cards.push(renderMetricsSkeletonCard("psf_tilt", t.psfTitle));
    } else if (!loadingFrame && !options.externalNotice) {
      cards.push(`<div class="empty-state">${escapeHtml(t.diagNeedRunStage(t.diagStageStars))}</div>`);
    }
  }

  const errHtml = bundle && bundle.errors.length > 0
    ? `<div class="metric-errors">${bundle.errors.map((e) => `<div><strong>${escapeHtml(e.kind)}:</strong> ${escapeHtml(e.message)}</div>`).join("")}</div>`
    : "";
  const noticeHtml = options.externalNotice
    ? `<div class="guide-tip" style="margin-bottom:8px">${escapeHtml(options.externalNotice)}</div>`
    : "";

  if (cards.length === 0) {
    return `${errHtml}${noticeHtml}<div class="empty-state">${escapeHtml(t.metricsNoData)}</div>`;
  }
  return `${errHtml}${noticeHtml}<div class="metrics-grid">${cards.join("")}</div>`;
}

export function renderExpandedChartModal(
  kind: ChartModalKind,
  bundle: MetricsBundle | null,
  t: StudioStrings,
  options: {
    histLogAxis: boolean;
    pdfLogY: boolean;
    heroScope?: HeroScopeMode;
    vecGain2x?: boolean;
    gradChannelIdx: number;
    density?: DensityMode;
    frameDiagA?: FrameDiagnostics | null;
    noiseSpecA?: NoiseSpectrumData | null;
    noiseSpecB?: NoiseSpectrumData | null;
    canProbeNoiseNative?: boolean;
    probingNoiseNative?: boolean;
    starAuditA?: StarPostAuditData | null;
    roiStats?: RoiLiveStats | null;
    measuringRoi32?: boolean;
    canMeasure32?: boolean;
    hostName?: string;
  },
): string {
  const density = options.density ?? "guided";
  switch (kind) {
    case "pdf":
      return options.frameDiagA
        ? renderLivePdfToneCard(options.frameDiagA, t, density, options.pdfLogY, true, options.heroScope ?? "histogram")
        : "";
    case "hue":
      return options.frameDiagA
        ? renderColorHealthCard(options.frameDiagA, t, density, true, options.vecGain2x ?? false)
        : "";
    case "roi":
      return options.roiStats
        ? renderRoiLiveCard(
            options.roiStats,
            t,
            density,
            options.measuringRoi32,
            options.canMeasure32 ?? true,
            options.hostName ?? "PixInsight",
            true,
          )
        : "";
    case "cdf":
      return bundle?.histogram
        ? renderHistogramCard(bundle.histogram, t, options.histLogAxis, density, true)
        : "";
    case "tilt":
      return bundle?.psf
        ? renderPsfCard(bundle.psf, t, density, true)
        : "";
    case "radial":
      return bundle?.psf
        ? renderBrightStarsRadialSection(bundle.psf, t, true)
        : "";
    case "planck":
      return options.starAuditA
        ? renderPlanckianScatter(options.starAuditA, t, true)
        : "";
    case "gradient":
      return bundle?.gradient
        ? renderGradientCard(bundle.gradient, t, options.gradChannelIdx, density, true)
        : "";
    case "noise":
      return bundle?.noise
        ? renderNoiseCard(bundle.noise, bundle.histogram, t, density, true)
        : "";
    case "noise_spec":
      return options.noiseSpecA
        ? renderNoiseSpectrumCard(options.noiseSpecA, options.noiseSpecB ?? null, t, density, true, {
            canProbeNative: options.canProbeNoiseNative,
            probingNative: options.probingNoiseNative,
          })
        : "";
    case "neutrality":
      return bundle?.neutrality
        ? renderNeutralityCard(t, bundle.neutrality, density, true)
        : "";
  }
}
