// Interactive 60fps SVG crosshair cursor & floating tooltip engine for Bifrost Studio diagnostics.
// Works identically on compact drawer charts AND enlarged popout modal charts via event delegation.
import type { StudioStrings } from "./i18n.js";
import {
  escapeHtml,
  type FrameDiagnostics,
  type HistogramChannelStats,
  type MetricsBundle,
  type NoiseSpectrumData,
  type PsfZoneStats,
  type RoiLiveStats,
  type StarPostAuditData,
} from "./types.js";

const SVG_NS = "http://www.w3.org/2000/svg";
const CH_COLORS = ["#FF4D57", "#34D888", "#489BFF"];
const CH_NAMES = ["R", "G", "B"];
const STAR_COLORS = ["#F5A623", "#489BFF", "#34D888", "#FF4D57", "#B48CFF"];
const HUE_SWATCHES = [
  "#FF4B4B", "#FF7F32", "#F5B82E", "#A3D93B",
  "#34D87A", "#1FD4AC", "#22C8EA", "#489BFF",
  "#6B7BFF", "#9E6BFF", "#DB5BF2", "#FF4F9A",
];

const CDF_KNOTS: Array<{ key: keyof HistogramChannelStats; q: number }> = [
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

export interface ChartInteractData {
  diagA: FrameDiagnostics | null;
  noiseSpecA: NoiseSpectrumData | null;
  noiseSpecB: NoiseSpectrumData | null;
  roi: RoiLiveStats | null;
  bundle: MetricsBundle | null;
  starAuditA: StarPostAuditData | null;
  pdfLogY: boolean;
  histLogAxis: boolean;
  gradChannelIdx: number;
  t: StudioStrings;
}

interface PlotBox {
  padL: number;
  padT: number;
  plotW: number;
  plotH: number;
}

function parsePlotBox(el: Element): PlotBox | null {
  const raw = el.getAttribute("data-plot");
  if (!raw) return null;
  const parts = raw.split(",").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return null;
  return { padL: parts[0]!, padT: parts[1]!, plotW: parts[2]!, plotH: parts[3]! };
}

function clientToSvg(svg: SVGSVGElement, clientX: number, clientY: number): { x: number; y: number } | null {
  const rect = svg.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const vb = svg.viewBox.baseVal;
  const vbW = vb && vb.width > 0 ? vb.width : rect.width;
  const vbH = vb && vb.height > 0 ? vb.height : rect.height;
  const vbX = vb ? vb.x : 0;
  const vbY = vb ? vb.y : 0;
  return {
    x: vbX + ((clientX - rect.left) / rect.width) * vbW,
    y: vbY + ((clientY - rect.top) / rect.height) * vbH,
  };
}

function ensureCursorGroup(svg: SVGSVGElement): SVGGElement {
  let g = svg.querySelector<SVGGElement>(":scope > g.chart-cursor");
  if (!g) {
    g = document.createElementNS(SVG_NS, "g");
    g.setAttribute("class", "chart-cursor");
    g.setAttribute("pointer-events", "none");
    svg.appendChild(g);
  }
  return g;
}

function clearSvgCursor(svg: SVGSVGElement | null): void {
  if (!svg) return;
  const g = svg.querySelector<SVGGElement>(":scope > g.chart-cursor");
  if (g) g.innerHTML = "";
}

function svgEl(tag: string, attrs: Record<string, string | number>): SVGElement {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

function fmtSci(v: number): string {
  if (!Number.isFinite(v)) return "--";
  if (v === 0) return "0.0000";
  if (Math.abs(v) < 0.001) return v.toExponential(2);
  return v.toFixed(4);
}

function interpolateCdfPercentile(stats: HistogramChannelStats, intensity: number): number {
  const first = Number(stats[CDF_KNOTS[0]!.key] ?? 0);
  if (intensity <= first) return 0;
  for (let i = 1; i < CDF_KNOTS.length; ++i) {
    const prevK = CDF_KNOTS[i - 1]!;
    const curK = CDF_KNOTS[i]!;
    const x0 = Number(stats[prevK.key] ?? 0);
    const x1 = Number(stats[curK.key] ?? 0);
    if (intensity <= x1) {
      const span = x1 - x0;
      const frac = span > 1e-12 ? Math.max(0, Math.min(1, (intensity - x0) / span)) : 1;
      return prevK.q + frac * (curK.q - prevK.q);
    }
  }
  return 1;
}

function toneZoneName(level: number, t: StudioStrings): string {
  if (level < 0.08) return t.toneBlackLabel;
  if (level < 0.25) return t.toneDustLabel;
  if (level < 0.78) return t.toneMidLabel;
  return t.toneHighLabel;
}

function renderTipRow(color: string | null, label: string, value: string, cls = ""): string {
  const sw = color ? `<i class="ct-dot" style="background:${color}"></i>` : "";
  return `<div class="ct-row"><span class="ct-k">${sw}${escapeHtml(label)}</span><span class="ct-v mono${cls ? ` ${cls}` : ""}">${escapeHtml(value)}</span></div>`;
}

export function attachChartInteractivity(
  containers: HTMLElement[],
  tooltipEl: HTMLElement,
  getData: () => ChartInteractData,
): { hide: () => void } {
  let activeSvg: SVGSVGElement | null = null;

  const hideTooltip = (): void => {
    if (activeSvg) {
      clearSvgCursor(activeSvg);
      activeSvg = null;
    }
    tooltipEl.classList.remove("is-open");
    tooltipEl.setAttribute("aria-hidden", "true");
  };

  const showTooltip = (html: string, clientX: number, clientY: number): void => {
    tooltipEl.innerHTML = html;
    tooltipEl.classList.add("is-open");
    tooltipEl.setAttribute("aria-hidden", "false");
    const tw = tooltipEl.offsetWidth || 168;
    const th = tooltipEl.offsetHeight || 72;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const pad = 10;
    const offset = 14;
    let left = clientX + offset;
    if (left + tw > vw - pad) left = Math.max(pad, clientX - tw - offset);
    let top = clientY + offset;
    if (top + th > vh - pad) top = Math.max(pad, clientY - th - offset);
    tooltipEl.style.left = `${Math.round(left)}px`;
    tooltipEl.style.top = `${Math.round(top)}px`;
  };

  const handleSvgHover = (svg: SVGSVGElement, e: PointerEvent, data: ChartInteractData): boolean => {
    const kind = svg.getAttribute("data-chart-kind");
    if (!kind) return false;
    const pt = clientToSvg(svg, e.clientX, e.clientY);
    if (!pt) return false;
    const { t } = data;

    if (activeSvg && activeSvg !== svg) {
      clearSvgCursor(activeSvg);
    }
    activeSvg = svg;

    // 1. Sensor Tilt Square: inspect zone node under pointer
    if (kind === "tilt") {
      clearSvgCursor(svg);
      const psf = data.bundle?.psf;
      const node = (e.target as Element | null)?.closest<SVGElement>("[data-inspect-zone]");
      const key = node?.getAttribute("data-inspect-zone") as "tl" | "tr" | "center" | "bl" | "br" | null;
      if (!psf || !key) return false;
      const zone: PsfZoneStats = psf.zones[key];
      const labels: Record<typeof key, string> = {
        tl: t.psfZoneTL,
        tr: t.psfZoneTR,
        center: t.psfZoneCenter,
        bl: t.psfZoneBL,
        br: t.psfZoneBR,
      };
      const centerRef = psf.zones.center.fwhmPx ?? psf.summary.fwhmPx;
      const delta = zone.fwhmPx !== null && centerRef !== null && key !== "center"
        ? `${zone.fwhmPx - centerRef >= 0 ? "+" : ""}${(zone.fwhmPx - centerRef).toFixed(2)} px`
        : null;
      const html = `<div class="ct-head">${escapeHtml(labels[key])}</div>` +
        renderTipRow(null, "FWHM", zone.fwhmPx !== null ? `${zone.fwhmPx.toFixed(2)} px` : "--") +
        (delta ? renderTipRow(null, "Δ Center", delta) : "") +
        renderTipRow(null, "e", zone.eccentricity !== null ? zone.eccentricity.toFixed(2) : "--") +
        (zone.thetaDeg !== null && zone.thetaDeg !== undefined ? renderTipRow(null, "θ", `${zone.thetaDeg.toFixed(0)}°`) : "") +
        renderTipRow(null, "Stars", String(zone.count)) +
        `<div class="ct-foot">${escapeHtml(t.chartHoverClickJump)}</div>`;
      showTooltip(html, e.clientX, e.clientY);
      return true;
    }

    // 1.5 Rec.709 Pixel-Cloud Vectorscope (polar reticle crosshair + BT.709 Cb/Cr/Hue/Sat readout)
    if (kind === "vectorscope" && data.diagA) {
      const vecRaw = svg.getAttribute("data-vec")?.split(",").map(Number);
      if (!vecRaw || vecRaw.length < 3 || !vecRaw.every((n) => Number.isFinite(n))) return false;
      const vcx = vecRaw[0]!;
      const vcy = vecRaw[1]!;
      const vr = vecRaw[2]!;
      const zoom = vecRaw[3] && vecRaw[3] > 0 ? vecRaw[3] : 1;
      const dx = pt.x - vcx;
      const dy = pt.y - vcy;
      const dist = Math.hypot(dx, dy);
      if (dist > vr + 10) return false;

      const g = ensureCursorGroup(svg);
      g.innerHTML = "";
      const clampedDist = Math.min(vr, dist);
      const ang = Math.atan2(dy, dx);
      const px = vcx + Math.cos(ang) * clampedDist;
      const py = vcy + Math.sin(ang) * clampedDist;

      g.appendChild(svgEl("line", { x1: vcx.toFixed(1), y1: vcy.toFixed(1), x2: px.toFixed(1), y2: py.toFixed(1), class: "chart-crosshair" }));
      g.appendChild(svgEl("circle", { cx: px.toFixed(1), cy: py.toFixed(1), r: 3.2, fill: "var(--text-strong)", class: "chart-cursor-dot" }));

      // Inverse BT.709 (Cb, Cr) -> approximate RGB -> exact HSV Hue & Saturation
      const cb = ((px - vcx) / (vr * zoom)) * 0.54;
      const cr = -((py - vcy) / (vr * zoom)) * 0.54;
      const satPct = Math.min(100, Math.round((clampedDist / (vr * zoom)) * 100));
      const rr = Math.max(0, 0.5 + 1.5748 * cr);
      const gg = Math.max(0, 0.5 - 0.1873 * cb - 0.4681 * cr);
      const bb = Math.max(0, 0.5 + 1.8556 * cb);
      const maxC = Math.max(rr, gg, bb);
      const minC = Math.min(rr, gg, bb);
      const delta = maxC - minC;
      let hDeg = 0;
      if (delta > 1e-4) {
        if (maxC === rr) hDeg = 60 * (((gg - bb) / delta) % 6);
        else if (maxC === gg) hDeg = 60 * ((bb - rr) / delta + 2);
        else hDeg = 60 * ((rr - gg) / delta + 4);
        if (hDeg < 0) hDeg += 360;
      }
      const secIdx = Math.floor(((hDeg % 360) + 360) % 360 / 30) % 12;
      const secName = t.chartHueSectorNames[secIdx] ?? `${Math.round(hDeg)}°`;
      const dotCol = satPct < 6 ? "var(--scope-neutral-dot)" : `hsl(${Math.round(hDeg)} 86% 58%)`;
      const html = `<div class="ct-head">${escapeHtml(secName)} <span class="muted">· ${Math.round(hDeg)}°</span></div>` +
        renderTipRow(dotCol, "Sat", `${satPct}%`) +
        renderTipRow(null, "Cb / Cr", `${cb >= 0 ? "+" : ""}${cb.toFixed(2)} / ${cr >= 0 ? "+" : ""}${cr.toFixed(2)}`);
      showTooltip(html, e.clientX, e.clientY);
      return true;
    }

    const box = parsePlotBox(svg);
    if (!box) return false;
    const { padL, padT, plotW, plotH } = box;
    if (pt.x < padL - 6 || pt.x > padL + plotW + 6 || pt.y < padT - 6 || pt.y > padT + plotH + 6) {
      return false;
    }
    const cx = Math.max(padL, Math.min(padL + plotW, pt.x));
    const cy = Math.max(padT, Math.min(padT + plotH, pt.y));
    const xFrac = (cx - padL) / Math.max(1, plotW);
    const yFrac = 1 - (cy - padT) / Math.max(1, plotH);

    const g = ensureCursorGroup(svg);
    g.innerHTML = "";

    // 2. Live 256-Bin Additive RGB Histogram
    if (kind === "pdf" && data.diagA) {
      const d = data.diagA;
      const tel = d.telemetry;
      const arrR: ArrayLike<number> = tel ? tel.bins256.r : d.bins.r;
      const arrG: ArrayLike<number> = tel ? tel.bins256.g : d.bins.g;
      const arrB: ArrayLike<number> = tel ? tel.bins256.b : d.bins.b;
      const arrL: ArrayLike<number> = tel ? tel.bins256.l : d.bins.l;
      const nBins = arrR.length;
      const idx = Math.max(0, Math.min(nBins - 1, Math.round(xFrac * (nBins - 1))));
      const sx = padL + ((idx + 0.5) / nBins) * plotW;

      let rawMax = 1;
      let totalL = 0;
      const interior: number[] = [];
      for (let i = 0; i < nBins; ++i) {
        const m = Math.max(arrR[i] ?? 0, arrG[i] ?? 0, arrB[i] ?? 0);
        if (m > rawMax) rawMax = m;
        totalL += arrL[i] ?? 0;
        if (i >= 3 && i <= nBins - 4) interior.push(m);
      }
      totalL = Math.max(1, totalL);
      interior.sort((a, bVal) => a - bVal);
      const p98 = interior[Math.min(interior.length - 1, Math.floor(interior.length * 0.985))] ?? rawMax;
      const maxInt = interior[interior.length - 1] ?? rawMax;
      const linPeak = Math.max(1, Math.min(maxInt, Math.max(p98 * 1.18, maxInt * 0.85))) * 1.14;
      const logDenom = Math.log1p(rawMax * 0.25) * 1.12;
      const scaleY = (v: number) =>
        v <= 0 ? 0 : data.pdfLogY ? Math.min(1, Math.log1p(v * 0.25) / Math.max(1e-6, logDenom)) : Math.min(1, v / linPeak);
      const yFor = (v: number) => padT + plotH * (1 - scaleY(v));

      g.appendChild(svgEl("line", { x1: sx.toFixed(1), y1: padT, x2: sx.toFixed(1), y2: padT + plotH, class: "chart-crosshair" }));
      const vr = arrR[idx] ?? 0;
      const vg = arrG[idx] ?? 0;
      const vb = arrB[idx] ?? 0;
      const vl = arrL[idx] ?? 0;
      const dots: Array<[number, string]> = [
        [yFor(vl), "var(--scope-lum-stroke)"],
        [yFor(vr), CH_COLORS[0]!],
        [yFor(vg), CH_COLORS[1]!],
        [yFor(vb), CH_COLORS[2]!],
      ];
      for (const [dy, col] of dots) {
        g.appendChild(svgEl("circle", { cx: sx.toFixed(1), cy: dy.toFixed(1), r: 2.8, fill: col, class: "chart-cursor-dot" }));
      }
      const level = idx / Math.max(1, nBins - 1);
      const level8 = Math.round(level * 255);
      const html = `<div class="ct-head">${escapeHtml(t.chartHoverIntensity)} ${level.toFixed(3)} <span class="muted">(${level8}/255 · ${escapeHtml(toneZoneName(level, t))})</span></div>` +
        renderTipRow(CH_COLORS[0]!, "R", `${((vr / totalL) * 100).toFixed(2)}%`) +
        renderTipRow(CH_COLORS[1]!, "G", `${((vg / totalL) * 100).toFixed(2)}%`) +
        renderTipRow(CH_COLORS[2]!, "B", `${((vb / totalL) * 100).toFixed(2)}%`) +
        renderTipRow("var(--scope-lum-stroke)", "L*", `${((vl / totalL) * 100).toFixed(2)}%`);
      showTooltip(html, e.clientX, e.clientY);
      return true;
    }

    // 2.5 Luma Waveform & 3-Bay RGB Parade IRE Crosshair
    if ((kind === "waveform" || kind === "parade") && data.diagA) {
      g.appendChild(svgEl("line", { x1: cx.toFixed(1), y1: padT, x2: cx.toFixed(1), y2: padT + plotH, class: "chart-crosshair" }));
      g.appendChild(svgEl("line", { x1: padL, y1: cy.toFixed(1), x2: padL + plotW, y2: cy.toFixed(1), class: "chart-crosshair" }));
      const ire = Math.round(yFrac * 100);
      if (kind === "parade") {
        const bayIdx = Math.min(2, Math.max(0, Math.floor(xFrac * 3)));
        const bayXFrac = (xFrac * 3) - bayIdx;
        const chName = CH_NAMES[bayIdx] ?? "R";
        const chCol = CH_COLORS[bayIdx] ?? "#ff4d57";
        const html = `<div class="ct-head">RGB Parade · ${chName}</div>` +
          renderTipRow(chCol, "Level", `${ire} IRE (${(ire / 100).toFixed(2)})`) +
          renderTipRow(null, "Frame X", `${Math.round(bayXFrac * 100)}%`);
        showTooltip(html, e.clientX, e.clientY);
      } else {
        const html = `<div class="ct-head">Luma Waveform</div>` +
          renderTipRow("#34d888", "Level", `${ire} IRE (${(ire / 100).toFixed(2)})`) +
          renderTipRow(null, "Frame X", `${Math.round(xFrac * 100)}%`);
        showTooltip(html, e.clientX, e.clientY);
      }
      return true;
    }

    // 3. ROI Local 128-Bin Histogram
    if (kind === "roi" && data.roi) {
      const roi = data.roi;
      const nBins = roi.bins.r.length;
      const idx = Math.max(0, Math.min(nBins - 1, Math.round(xFrac * (nBins - 1))));
      const sx = padL + ((idx + 0.5) / nBins) * plotW;
      const maxBin = Math.max(1, ...roi.bins.r, ...roi.bins.g, ...roi.bins.b) * 1.14;
      const totalR = Math.max(1, roi.bins.r.reduce((a, b) => a + b, 0));
      const yFor = (v: number) => padT + plotH * (1 - Math.min(1, v / maxBin));

      g.appendChild(svgEl("line", { x1: sx.toFixed(1), y1: padT, x2: sx.toFixed(1), y2: padT + plotH, class: "chart-crosshair" }));
      const vr = roi.bins.r[idx] ?? 0;
      const vg = roi.bins.g[idx] ?? 0;
      const vb = roi.bins.b[idx] ?? 0;
      for (const [v, col] of [[vr, CH_COLORS[0]!], [vg, CH_COLORS[1]!], [vb, CH_COLORS[2]!]] as const) {
        g.appendChild(svgEl("circle", { cx: sx.toFixed(1), cy: yFor(v).toFixed(1), r: 2.8, fill: col, class: "chart-cursor-dot" }));
      }
      const level = idx / Math.max(1, nBins - 1);
      const html = `<div class="ct-head">ROI ${escapeHtml(t.chartHoverIntensity)} ${level.toFixed(3)} <span class="muted">(${Math.round(level * 255)}/255)</span></div>` +
        renderTipRow(CH_COLORS[0]!, "R", `${((vr / totalR) * 100).toFixed(2)}%`) +
        renderTipRow(CH_COLORS[1]!, "G", `${((vg / totalR) * 100).toFixed(2)}%`) +
        renderTipRow(CH_COLORS[2]!, "B", `${((vb / totalR) * 100).toFixed(2)}%`);
      showTooltip(html, e.clientX, e.clientY);
      return true;
    }

    // 4. 32-bit Float Quantile CDF
    if (kind === "cdf" && data.bundle?.histogram) {
      const hist = data.bundle.histogram;
      const k = 1000;
      const intensity = data.histLogAxis ? Math.expm1(xFrac * Math.log1p(k)) / k : xFrac;
      g.appendChild(svgEl("line", { x1: cx.toFixed(1), y1: padT, x2: cx.toFixed(1), y2: padT + plotH, class: "chart-crosshair" }));
      const rows: string[] = [];
      hist.perChannel.forEach((st, idx) => {
        const q = interpolateCdfPercentile(st, intensity);
        const col = hist.channels === 1 ? "var(--text-primary)" : (CH_COLORS[idx] ?? "#469CE0");
        const label = hist.channels === 1 ? "K" : (CH_NAMES[idx] ?? `C${idx}`);
        const dy = padT + plotH * (1 - q);
        g.appendChild(svgEl("circle", { cx: cx.toFixed(1), cy: dy.toFixed(1), r: 3.1, fill: col, class: "chart-cursor-dot" }));
        rows.push(renderTipRow(col, label, `${(q * 100).toFixed(1)}%`));
      });
      if (hist.luminance) {
        const q = interpolateCdfPercentile(hist.luminance, intensity);
        const dy = padT + plotH * (1 - q);
        g.appendChild(svgEl("circle", { cx: cx.toFixed(1), cy: dy.toFixed(1), r: 3.1, fill: "var(--chart-lum-stroke)", class: "chart-cursor-dot" }));
        rows.push(renderTipRow("var(--chart-lum-stroke)", "L*", `${(q * 100).toFixed(1)}%`));
      }
      const html = `<div class="ct-head">${escapeHtml(t.chartHoverIntensity)} ${fmtSci(intensity)} · ${escapeHtml(t.chartHoverCdfPct)}</div>${rows.join("")}`;
      showTooltip(html, e.clientX, e.clientY);
      return true;
    }

    // 5. Bright-Star Radial Profiles
    if (kind === "radial" && data.bundle?.psf?.brightestStars?.length) {
      const stars = data.bundle.psf.brightestStars;
      const maxR = Math.max(1, ...stars.map((s) => Math.max(1, s.radialProfile.length - 1)));
      const maxVal = Math.max(0.05, ...stars.flatMap((s) => s.radialProfile.filter((v): v is number => typeof v === "number")));
      const rIdx = Math.max(0, Math.min(maxR, Math.round(xFrac * maxR)));
      const sx = padL + (rIdx / maxR) * plotW;
      g.appendChild(svgEl("line", { x1: sx.toFixed(1), y1: padT, x2: sx.toFixed(1), y2: padT + plotH, class: "chart-crosshair" }));
      const rows: string[] = [];
      stars.forEach((star, idx) => {
        const v = star.radialProfile[rIdx];
        if (v === null || v === undefined || !Number.isFinite(v)) return;
        const col = STAR_COLORS[idx % STAR_COLORS.length]!;
        const dy = padT + plotH * (1 - Math.max(0, Math.min(1, v / maxVal)));
        g.appendChild(svgEl("circle", { cx: sx.toFixed(1), cy: dy.toFixed(1), r: 3.1, fill: col, class: "chart-cursor-dot" }));
        rows.push(renderTipRow(col, `#${idx + 1} (${Math.round(star.x)},${Math.round(star.y)})`, v.toFixed(3)));
      });
      const html = `<div class="ct-head">${escapeHtml(t.chartHoverRadius)} r = ${rIdx} px</div>${rows.join("")}`;
      showTooltip(html, e.clientX, e.clientY);
      return true;
    }

    // 6. Mini Star Evidence RGB Radial Profile
    if (kind === "star-mini" && data.starAuditA) {
      const starIdx = Number(svg.getAttribute("data-star-idx"));
      const star = Number.isInteger(starIdx) ? data.starAuditA.worstStars[starIdx] : undefined;
      if (!star) return false;
      const isColor = data.starAuditA.isColor;
      const n = Math.max(2, star.radialL.length);
      const rIdx = Math.max(0, Math.min(n - 1, Math.round(xFrac * (n - 1))));
      const sx = padL + (rIdx / Math.max(1, n - 1)) * plotW;
      const allVals = isColor
        ? [...star.radialR, ...star.radialG, ...star.radialB, star.localBgL]
        : [...star.radialL, star.localBgL];
      const minV = Math.max(0, Math.min(...allVals) - 0.02);
      const maxV = Math.min(1.02, Math.max(minV + 0.15, ...allVals, star.peak));
      const span = Math.max(0.05, maxV - minV);
      const yFor = (v: number) => padT + plotH * (1 - Math.max(0, Math.min(1, (v - minV) / span)));

      g.appendChild(svgEl("line", { x1: sx.toFixed(1), y1: padT, x2: sx.toFixed(1), y2: padT + plotH, class: "chart-crosshair" }));
      const vl = star.radialL[rIdx] ?? star.localBgL;
      const deltaBg = vl - star.localBgL;
      const rows: string[] = [];
      if (isColor) {
        const vr = star.radialR[rIdx] ?? vl;
        const vg = star.radialG[rIdx] ?? vl;
        const vb = star.radialB[rIdx] ?? vl;
        for (const [v, col, lbl] of [[vr, CH_COLORS[0]!, "R"], [vg, CH_COLORS[1]!, "G"], [vb, CH_COLORS[2]!, "B"]] as const) {
          g.appendChild(svgEl("circle", { cx: sx.toFixed(1), cy: yFor(v).toFixed(1), r: 2.8, fill: col, class: "chart-cursor-dot" }));
          rows.push(renderTipRow(col, lbl, v.toFixed(3)));
        }
      }
      g.appendChild(svgEl("circle", { cx: sx.toFixed(1), cy: yFor(vl).toFixed(1), r: 2.6, fill: "var(--chart-lum-stroke)", class: "chart-cursor-dot" }));
      rows.push(renderTipRow("var(--chart-lum-stroke)", "L*", vl.toFixed(3)));
      const dSign = deltaBg >= 0 ? "+" : "";
      rows.push(renderTipRow(null, t.chartHoverDeltaBg, `${dSign}${deltaBg.toFixed(3)}`, deltaBg < -0.003 ? "bad" : ""));
      const html = `<div class="ct-head">${escapeHtml(t.chartHoverRadius)} r = ${rIdx} px</div>${rows.join("")}`;
      showTooltip(html, e.clientX, e.clientY);
      return true;
    }

    // 7.5 Multi-Scale Wavelet Noise Spectrum (4 spatial frequency bands: HF / SHF / MF / LF)
    if (kind === "noise_spec" && data.noiseSpecA) {
      const spec = data.noiseSpecA;
      const bef = data.noiseSpecB;
      const bandIdx = Math.max(0, Math.min(3, Math.floor(xFrac * 4)));
      const b = spec.bands[bandIdx]!;
      const bb = bef?.bands[bandIdx] ?? null;
      const slotW = plotW / 4;
      const bandX = padL + slotW * bandIdx;
      const cxSlot = bandX + slotW * 0.5;
      const allVals = [
        ...spec.bands.flatMap((it) => (spec.isColor ? [it.luma, it.chroma] : [it.luma])),
        ...(bef ? bef.bands.flatMap((it) => (bef.isColor ? [it.luma, it.chroma] : [it.luma])) : []),
      ];
      const yMax = Math.max(1.2, ...allVals) * 1.18;
      const yFor = (v: number) => padT + plotH * (1 - Math.max(0, Math.min(1, v / yMax)));

      g.appendChild(svgEl("rect", {
        x: bandX.toFixed(1),
        y: padT,
        width: slotW.toFixed(1),
        height: plotH,
        class: "chart-band-hi",
      }));
      g.appendChild(svgEl("circle", { cx: cxSlot.toFixed(1), cy: yFor(b.luma).toFixed(1), r: 3.4, fill: "var(--scope-ns-luma)", class: "chart-cursor-dot" }));
      if (spec.isColor) {
        g.appendChild(svgEl("circle", { cx: cxSlot.toFixed(1), cy: yFor(b.chroma).toFixed(1), r: 3.4, fill: "var(--scope-ns-chroma)", class: "chart-cursor-dot" }));
      }
      const dL = bb && bb.luma > 0.02 ? ((b.luma - bb.luma) / bb.luma) * 100 : null;
      const dC = bb && bb.chroma > 0.02 ? ((b.chroma - bb.chroma) / bb.chroma) * 100 : null;
      const fmtD = (d: number | null) => d === null ? "" : ` (${d >= 0 ? "+" : ""}${d.toFixed(0)}%)`;
      const html = `<div class="ct-head">${escapeHtml(t.noiseSpecBandLabels[b.key])} <span class="muted">· ${escapeHtml(b.scalePx)} (CIE ΔE)</span></div>` +
        renderTipRow("var(--scope-ns-luma)", t.noiseSpecLumaLegend, `${b.luma.toFixed(2)} ΔE${fmtD(dL)}`) +
        (spec.isColor ? renderTipRow("var(--scope-ns-chroma)", t.noiseSpecChromaLegend, `${b.chroma.toFixed(2)} ΔE${fmtD(dC)}`) : "") +
        (spec.isColor ? renderTipRow(null, "C / L", b.ratioCL.toFixed(2), b.ratioCL > 1.25 && b.chroma > 0.65 ? "bad" : b.ratioCL < 0.85 ? "good" : "") : "");
      showTooltip(html, e.clientX, e.clientY);
      return true;
    }

    // 7. Planckian Star Color Scatter (snap to nearest star dot or show H/S crosshair)
    if (kind === "planck" && data.starAuditA) {
      const samples = data.starAuditA.colorSamples;
      let nearest = null as (typeof samples)[number] | null;
      let bestDist2 = 16 * 16;
      for (const s of samples) {
        const sx = padL + (Math.max(0, Math.min(360, s.h)) / 360) * plotW;
        const sy = padT + plotH * (1 - Math.max(0, Math.min(1, s.s)));
        const d2 = (sx - cx) * (sx - cx) + (sy - cy) * (sy - cy);
        if (d2 < bestDist2) {
          bestDist2 = d2;
          nearest = s;
        }
      }
      if (nearest) {
        const sx = padL + (Math.max(0, Math.min(360, nearest.h)) / 360) * plotW;
        const sy = padT + plotH * (1 - Math.max(0, Math.min(1, nearest.s)));
        g.appendChild(svgEl("line", { x1: sx.toFixed(1), y1: padT, x2: sx.toFixed(1), y2: padT + plotH, class: "chart-crosshair" }));
        g.appendChild(svgEl("line", { x1: padL, y1: sy.toFixed(1), x2: padL + plotW, y2: sy.toFixed(1), class: "chart-crosshair" }));
        g.appendChild(svgEl("circle", {
          cx: sx.toFixed(1),
          cy: sy.toFixed(1),
          r: 6.5,
          fill: "none",
          stroke: nearest.nonPlanckian ? "var(--accent-red)" : "var(--accent-blue)",
          "stroke-width": 1.6,
        }));
        const secIdx = Math.floor((((nearest.h % 360) + 360) % 360) / 30) % 12;
        const secName = t.chartHueSectorNames[secIdx] ?? `${Math.round(nearest.h)}°`;
        const col = nearest.s < 0.14 ? "var(--chart-neutral-dot)" : `hsl(${Math.round(nearest.h)} 82% 54%)`;
        const html = `<div class="ct-head">★ (${nearest.x}, ${nearest.y})</div>` +
          renderTipRow(col, "Hue", `${Math.round(nearest.h)}° (${secName})`) +
          renderTipRow(null, "Sat", `${Math.round(nearest.s * 100)}%`) +
          renderTipRow(
            nearest.nonPlanckian ? "var(--accent-red)" : "var(--accent-teal)",
            "Locus",
            nearest.nonPlanckian ? t.starPlanckForbidden : t.starPlanckNormal,
            nearest.nonPlanckian ? "bad" : "good",
          ) +
          `<div class="ct-foot">${escapeHtml(t.chartHoverClickJump)}</div>`;
        showTooltip(html, e.clientX, e.clientY);
        return true;
      }

      // Empty plot area: show live Hue / Sat cursor coordinates
      g.appendChild(svgEl("line", { x1: cx.toFixed(1), y1: padT, x2: cx.toFixed(1), y2: padT + plotH, class: "chart-crosshair" }));
      g.appendChild(svgEl("line", { x1: padL, y1: cy.toFixed(1), x2: padL + plotW, y2: cy.toFixed(1), class: "chart-crosshair" }));
      const deg = Math.round(xFrac * 360);
      const sat = Math.round(yFrac * 100);
      const secIdx = Math.floor((deg % 360) / 30) % 12;
      const secName = t.chartHueSectorNames[secIdx] ?? `${deg}°`;
      const html = `<div class="ct-head">H ${deg}° (${escapeHtml(secName)}) · S ${sat}%</div>`;
      showTooltip(html, e.clientX, e.clientY);
      return true;
    }

    return false;
  };

  const handleHtmlHover = (target: Element, e: PointerEvent, data: ChartInteractData): boolean => {
    const { t } = data;
    // 5x5 Background Gradient cell hover
    const gradCell = target.closest<HTMLElement>(".grad-cell[data-grad-pos]");
    if (gradCell && data.bundle?.gradient) {
      const grad = data.bundle.gradient;
      const safeIdx = Math.max(0, Math.min(data.gradChannelIdx, Math.max(0, grad.channels.length - 1)));
      const ch = grad.channels[safeIdx];
      const pos = gradCell.dataset.gradPos?.split(",").map(Number);
      if (ch && pos && pos.length === 2) {
        if (activeSvg) { clearSvgCursor(activeSvg); activeSvg = null; }
        const box = grad.boxes.find((b) => b.i === pos[0] && b.j === pos[1]);
        const v = box?.medians[safeIdx] ?? ch.centerMedian;
        const pctDelta = ch.centerMedian > 1e-9 ? ((v - ch.centerMedian) / ch.centerMedian) * 100 : 0;
        const sign = pctDelta >= 0 ? "+" : "";
        const html = `<div class="ct-head">${escapeHtml(ch.name)} · Grid (${pos[0]}, ${pos[1]})</div>` +
          renderTipRow(null, t.histColMedian, fmtSci(v)) +
          renderTipRow(null, "Δ Center", `${sign}${pctDelta.toFixed(2)}%`);
        showTooltip(html, e.clientX, e.clientY);
        return true;
      }
    }

    return false;
  };

  for (const container of containers) {
    container.addEventListener("pointermove", (e) => {
      const target = e.target as Element | null;
      if (!target) { hideTooltip(); return; }
      const data = getData();
      const svg = target.closest<SVGSVGElement>("svg[data-chart-kind]");
      if (svg) {
        if (!handleSvgHover(svg, e, data)) hideTooltip();
        return;
      }
      if (!handleHtmlHover(target, e, data)) {
        hideTooltip();
      }
    });
    container.addEventListener("pointerleave", () => {
      hideTooltip();
    });
  }

  return { hide: hideTooltip };
}
