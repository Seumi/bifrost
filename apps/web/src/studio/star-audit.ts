// Client-side RGB Star Post-Processing Artifact Analyzer (zero dependencies).
// Detects isolated stars on any display frame (PixInsight, Siril, or external reference image)
// and quantifies post-processing star defects: core clipping/bleaching, dark ringing moats,
// chromatic fringing, azimuthal chroma blotches, non-Planckian magenta/green stars, and hard cutout edges.
import type {
  StarArtifactKind,
  StarColorSample,
  StarFringeKind,
  StarOffenderReport,
  StarPostAuditData,
} from "./types.js";

const FRINGE_NAMES: StarFringeKind[] = ["purple", "magenta", "green", "cyan", "blue", "red", "amber"];

function quantileOf(arr: number[], q: number): number {
  if (arr.length === 0) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const idx = Math.max(0, Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1))));
  return sorted[idx]!;
}

function trimmedBgMedian(arr: number[]): number {
  if (arr.length === 0) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const keep = Math.max(1, Math.floor((sorted.length * 4) / 5));
  return sorted[Math.floor(keep / 2)]!;
}

function computeMad(arr: number[], med: number): number {
  if (arr.length === 0) return 0;
  const dev = arr.map((v) => Math.abs(v - med));
  return 1.4826 * quantileOf(dev, 0.5);
}

function rgbToHsv(r: number, g: number, b: number): { h: number; s: number; v: number } {
  const maxC = r > g ? (r > b ? r : b) : (g > b ? g : b);
  const minC = r < g ? (r < b ? r : b) : (g < b ? g : b);
  const delta = maxC - minC;
  const s = maxC > 1e-6 ? delta / maxC : 0;
  if (delta <= 1e-7) return { h: 0, s, v: maxC };
  let h = 0;
  if (maxC === r) h = 60 * (((g - b) / delta) % 6);
  else if (maxC === g) h = 60 * ((b - r) / delta + 2);
  else h = 60 * ((r - g) / delta + 4);
  if (h < 0) h += 360;
  return { h, s, v: maxC };
}

function isMagentaHue(h: number): boolean {
  return h >= 265 && h <= 342;
}

function isGreenHue(h: number): boolean {
  return h >= 78 && h <= 175;
}

function isNonPlanckianHue(h: number): boolean {
  return isMagentaHue(h) || isGreenHue(h);
}

function classifyFringeHue(h: number): StarFringeKind {
  if (h >= 265 && h < 305) return "purple";
  if (h >= 305 && h <= 342) return "magenta";
  if (h >= 78 && h < 155) return "green";
  if (h >= 155 && h < 205) return "cyan";
  if (h >= 205 && h < 265) return "blue";
  if (h >= 35 && h < 78) return "amber";
  return "red";
}

function interpolateCrossing(profile: number[], target: number): number {
  if (profile.length < 2) return 1;
  for (let r = 1; r < profile.length; ++r) {
    const prev = profile[r - 1]!;
    const cur = profile[r]!;
    if (cur <= target) {
      const denom = prev - cur;
      const frac = denom > 1e-7 ? Math.max(0, Math.min(1, (prev - target) / denom)) : 0;
      return (r - 1) + frac;
    }
  }
  return profile.length - 1;
}

function makeThumbFromRgba(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  cx: number,
  cy: number,
  half = 11,
): string | undefined {
  if (typeof document === "undefined") return undefined;
  const size = half * 2 + 1;
  const off = document.createElement("canvas");
  off.width = size;
  off.height = size;
  const ctx = off.getContext("2d");
  if (!ctx) return undefined;
  const out = ctx.createImageData(size, size);
  const dst = out.data;
  const xStart = Math.round(cx) - half;
  const yStart = Math.round(cy) - half;
  for (let dy = 0; dy < size; ++dy) {
    const sy = Math.max(0, Math.min(h - 1, yStart + dy));
    for (let dx = 0; dx < size; ++dx) {
      const sx = Math.max(0, Math.min(w - 1, xStart + dx));
      const si = (sy * w + sx) * 4;
      const di = (dy * size + dx) * 4;
      dst[di] = rgba[si]!;
      dst[di + 1] = rgba[si + 1]!;
      dst[di + 2] = rgba[si + 2]!;
      dst[di + 3] = 255;
    }
  }
  ctx.putImageData(out, 0, 0);
  return off.toDataURL("image/png");
}

interface DetectedStar {
  cx: number;
  cy: number;
  fwhm: number;
  amp: number;
  peak: number;
}

export function analyzeStarsFromRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  cropRect: [number, number, number, number] = [0, 0, width, height],
  maxAnalyze = 100,
): StarPostAuditData {
  const empty: StarPostAuditData = {
    precision: "display8",
    starCount: 0,
    isColor: true,
    clippedPct: 0,
    bleachedCorePct: 0,
    darkRingPct: 0,
    worstDarkRingDepth: 0,
    colorFringePct: 0,
    dominantFringe: "none",
    meanHaloChroma: 0,
    chromaBlotchPct: 0,
    meanAzimChromaStd: 0,
    nonPlanckianPct: 0,
    magentaStarPct: 0,
    greenStarPct: 0,
    hardEdgePct: 0,
    colorSamples: [],
    worstStars: [],
  };
  if (width < 32 || height < 32) return empty;

  const total = width * height;
  const lum = new Float32Array(total);
  let colorDiffSum = 0;
  const sampleStep = Math.max(1, Math.floor(total / 16000));
  const bgSample: number[] = [];

  for (let i = 0; i < total; ++i) {
    const p = i * 4;
    const r = rgba[p]! / 255;
    const g = rgba[p + 1]! / 255;
    const b = rgba[p + 2]! / 255;
    const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    lum[i] = l;
    if (i % sampleStep === 0) {
      bgSample.push(l);
      colorDiffSum += Math.abs(r - g) + Math.abs(g - b);
    }
  }

  const isColor = bgSample.length > 0 && colorDiffSum / bgSample.length > 0.004;
  const globalMed = quantileOf(bgSample, 0.45);
  const globalMad = Math.max(0.005, computeMad(bgSample, globalMed));
  const peakFloor = Math.min(0.92, globalMed + Math.max(0.14, 4.5 * globalMad));

  // Detect isolated compact stellar peaks (rejecting broad nebula knots)
  const margin = 12;
  const rawPeaks: Array<{ x: number; y: number; v: number }> = [];
  const ring12Offsets: Array<[number, number]> = [
    [6, 0], [-6, 0], [0, 6], [0, -6],
    [4, 4], [-4, 4], [4, -4], [-4, -4],
    [7, 2], [-7, -2], [2, -7], [-2, 7],
  ];

  for (let y = margin; y < height - margin; ++y) {
    const rowOff = y * width;
    for (let x = margin; x < width - margin; ++x) {
      const v = lum[rowOff + x]!;
      if (v < peakFloor) continue;

      // Must be local maximum in 5x5 neighborhood
      let isMax = true;
      for (let dy = -2; dy <= 2 && isMax; ++dy) {
        const rOff = (y + dy) * width;
        for (let dx = -2; dx <= 2; ++dx) {
          if (dx === 0 && dy === 0) continue;
          const nv = lum[rOff + x + dx]!;
          if (nv > v || (nv === v && (dy < 0 || (dy === 0 && dx < 0)))) {
            isMax = false;
            break;
          }
        }
      }
      if (!isMax) continue;

      // Reject extended nebula ridges by requiring sharp contrast over r=6 annulus
      const ringVals = ring12Offsets.map(([ox, oy]) => lum[(y + oy) * width + (x + ox)]!);
      const localRingMed = trimmedBgMedian(ringVals);
      const amp = v - localRingMed;
      if (amp < Math.max(0.12, 4.0 * globalMad)) continue;

      // Require compact falloff (mean at r=3 must drop meaningfully below peak)
      const r3Mean = 0.25 * (
        lum[(y - 3) * width + x]! +
        lum[(y + 3) * width + x]! +
        lum[y * width + (x - 3)]! +
        lum[y * width + (x + 3)]!
      );
      if (r3Mean - localRingMed > amp * 0.78) continue;

      rawPeaks.push({ x, y, v: amp });
    }
  }

  rawPeaks.sort((a, b) => b.v - a.v);

  const detected: DetectedStar[] = [];
  const minSepSq = 10 * 10;
  for (const p of rawPeaks) {
    if (detected.length >= maxAnalyze) break;
    let tooClose = false;
    for (const kept of detected) {
      const dx = p.x - kept.cx;
      const dy = p.y - kept.cy;
      if (dx * dx + dy * dy < minSepSq) {
        tooClose = true;
        break;
      }
    }
    if (tooClose) continue;

    // Sub-pixel brightness-weighted centroid in 5x5
    let wSum = 0;
    let sx = 0;
    let sy = 0;
    const base = Math.max(0, lum[p.y * width + p.x]! - p.v);
    for (let dy = -2; dy <= 2; ++dy) {
      for (let dx = -2; dx <= 2; ++dx) {
        const wgt = Math.max(0, lum[(p.y + dy) * width + (p.x + dx)]! - base);
        wSum += wgt;
        sx += (p.x + dx) * wgt;
        sy += (p.y + dy) * wgt;
      }
    }
    const cx = wSum > 1e-6 ? sx / wSum : p.x;
    const cy = wSum > 1e-6 ? sy / wSum : p.y;

    // Estimate FWHM in canvas px from 1..6 radial samples
    const peakL = lum[p.y * width + p.x]!;
    let halfCross = 1.6;
    for (let r = 1; r <= 6; ++r) {
      const m = 0.25 * (
        lum[(p.y - r) * width + p.x]! +
        lum[(p.y + r) * width + p.x]! +
        lum[p.y * width + (p.x - r)]! +
        lum[p.y * width + (p.x + r)]!
      );
      if (m - base <= p.v * 0.5) {
        halfCross = Math.max(0.75, r - 0.35);
        break;
      }
      halfCross = r;
    }
    detected.push({
      cx,
      cy,
      fwhm: Math.max(1.4, Math.min(7.5, halfCross * 2)),
      amp: p.v,
      peak: peakL,
    });
  }

  if (detected.length === 0) return { ...empty, isColor };

  const scaleX = (cropRect[2] - cropRect[0]) / Math.max(1, width);
  const scaleY = (cropRect[3] - cropRect[1]) / Math.max(1, height);
  const scaleAvg = 0.5 * (scaleX + scaleY);
  const kMaxR = 11;

  interface EvalStar {
    rep: StarOffenderReport;
    clipped: boolean;
    bleached: boolean;
    darkRing: boolean;
    colorFringe: boolean;
    chromaBlotch: boolean;
    hardEdge: boolean;
    darkRingScore: number;
    fringeScore: number;
    blotchScore: number;
    clipScore: number;
    edgeScore: number;
    amp: number;
  }

  const evaluated: EvalStar[] = [];
  const colorSamples: StarColorSample[] = [];
  let clippedCount = 0;
  let bleachedCount = 0;
  let darkRingCount = 0;
  let worstDarkRingDepth = 0;
  let fringeCount = 0;
  let blotchCount = 0;
  let nonPlanckianCount = 0;
  let magentaCount = 0;
  let greenCount = 0;
  let hardEdgeCount = 0;
  let haloChromaSum = 0;
  let haloChromaN = 0;
  let azimStdSum = 0;
  let azimStdN = 0;
  const fringeHist = new Map<StarFringeKind, number>();

  for (const st of detected) {
    const fwhm = st.fwhm;
    const rCore = Math.max(1.15, 0.55 * fwhm);
    const rSkirtIn = Math.max(1.85, 1.0 * fwhm);
    const rSkirtOut = Math.min(kMaxR - 1, Math.max(3.8, 2.25 * fwhm));
    const rMoatOut = Math.min(kMaxR, Math.max(5.2, 3.1 * fwhm));
    const rBgIn = Math.max(rMoatOut + 0.5, 6.2);
    const rBgOut = Math.min(13, rBgIn + 2.6);
    const boxR = Math.ceil(rBgOut);
    const cxI = Math.round(st.cx);
    const cyI = Math.round(st.cy);
    if (cxI - boxR < 0 || cxI + boxR >= width || cyI - boxR < 0 || cyI + boxR >= height) continue;

    const bgLVec: number[] = [];
    const bgRVec: number[] = [];
    const bgGVec: number[] = [];
    const bgBVec: number[] = [];
    const secBgL: number[][] = Array.from({ length: 8 }, () => []);
    const secMoatL: number[][] = Array.from({ length: 8 }, () => []);
    const ringL: number[][] = Array.from({ length: kMaxR + 1 }, () => []);
    const ringRSum = new Array<number>(kMaxR + 1).fill(0);
    const ringGSum = new Array<number>(kMaxR + 1).fill(0);
    const ringBSum = new Array<number>(kMaxR + 1).fill(0);
    const ringCnt = new Array<number>(kMaxR + 1).fill(0);

    let corePeakL = 0;
    let corePeakRGB = 0;
    let coreRSum = 0, coreGSum = 0, coreBSum = 0, coreCnt = 0;
    let clippedPx = 0;
    const clipSearchR = Math.max(2.2, fwhm);

    let haloRSum = 0, haloGSum = 0, haloBSum = 0, haloCnt = 0;
    let starRSum = 0, starGSum = 0, starBSum = 0, starCnt = 0;
    const secHaloR = new Array<number>(8).fill(0);
    const secHaloG = new Array<number>(8).fill(0);
    const secHaloB = new Array<number>(8).fill(0);
    const secHaloN = new Array<number>(8).fill(0);

    for (let y = cyI - boxR; y <= cyI + boxR; ++y) {
      const rowOff = y * width;
      for (let x = cxI - boxR; x <= cxI + boxR; ++x) {
        const dx = x - st.cx;
        const dy = y - st.cy;
        const dist = Math.hypot(dx, dy);
        if (dist > rBgOut) continue;

        const p = (rowOff + x) * 4;
        const r = rgba[p]! / 255;
        const g = rgba[p + 1]! / 255;
        const b = rgba[p + 2]! / 255;
        const l = lum[rowOff + x]!;
        const maxRgb = r > g ? (r > b ? r : b) : (g > b ? g : b);

        const rBin = Math.round(dist);
        if (rBin >= 0 && rBin <= kMaxR) {
          ringL[rBin]!.push(l);
          ringRSum[rBin]! += r;
          ringGSum[rBin]! += g;
          ringBSum[rBin]! += b;
          ringCnt[rBin]! += 1;
        }

        let ang = Math.atan2(dy, dx);
        if (ang < 0) ang += Math.PI * 2;
        const sec = Math.max(0, Math.min(7, Math.floor(ang / (Math.PI * 0.25))));

        if (dist <= clipSearchR) {
          if (l > corePeakL) corePeakL = l;
          if (maxRgb > corePeakRGB) corePeakRGB = maxRgb;
          if (maxRgb >= 0.985) clippedPx += 1;
        }
        if (dist <= rCore) {
          coreRSum += r; coreGSum += g; coreBSum += b; coreCnt += 1;
        }
        if (dist <= rSkirtOut) {
          starRSum += r; starGSum += g; starBSum += b; starCnt += 1;
        }
        if (dist >= rSkirtIn && dist <= rSkirtOut) {
          haloRSum += r; haloGSum += g; haloBSum += b; haloCnt += 1;
        }
        if (dist >= Math.max(1.25, 0.72 * fwhm) && dist <= rSkirtOut) {
          secHaloR[sec]! += r; secHaloG[sec]! += g; secHaloB[sec]! += b; secHaloN[sec]! += 1;
        }
        if (dist >= rSkirtIn && dist <= rMoatOut) {
          secMoatL[sec]!.push(l);
        }
        if (dist >= rBgIn && dist <= rBgOut) {
          bgLVec.push(l); bgRVec.push(r); bgGVec.push(g); bgBVec.push(b);
          secBgL[sec]!.push(l);
        }
      }
    }

    if (bgLVec.length < 16 || coreCnt === 0 || haloCnt < 4) continue;
    const bgL = trimmedBgMedian(bgLVec);
    const bgR = trimmedBgMedian(bgRVec);
    const bgG = trimmedBgMedian(bgGVec);
    const bgB = trimmedBgMedian(bgBVec);
    const bgMadL = computeMad(bgLVec, bgL);
    const ampL = corePeakL - bgL;
    if (ampL < Math.max(0.08, 4.5 * bgMadL)) continue;

    const radL = new Array<number>(kMaxR + 1).fill(bgL);
    const radR = new Array<number>(kMaxR + 1).fill(bgR);
    const radG = new Array<number>(kMaxR + 1).fill(bgG);
    const radB = new Array<number>(kMaxR + 1).fill(bgB);
    for (let r = 0; r <= kMaxR; ++r) {
      if (ringL[r]!.length > 0) radL[r] = quantileOf(ringL[r]!, 0.5);
      if (ringCnt[r]! > 0) {
        const inv = 1 / ringCnt[r]!;
        radR[r] = ringRSum[r]! * inv;
        radG[r] = ringGSum[r]! * inv;
        radB[r] = ringBSum[r]! * inv;
      }
    }

    const srcX = cropRect[0] + st.cx * scaleX;
    const srcY = cropRect[1] + st.cy * scaleY;
    const rep: StarOffenderReport = {
      kind: "healthy",
      x: srcX,
      y: srcY,
      fwhm: fwhm * scaleAvg,
      peak: corePeakRGB,
      localBgL: bgL,
      severity: 0,
      darkRingDepth: 0,
      haloSat: 0,
      fringeKind: "none",
      azimChromaStd: 0,
      clippedPx,
      edgeRatio: 2.0,
      radialL: radL,
      radialR: radR,
      radialG: radG,
      radialB: radB,
    };

    const coreHsv = rgbToHsv(
      Math.max(0, coreRSum / coreCnt - bgR),
      Math.max(0, coreGSum / coreCnt - bgG),
      Math.max(0, coreBSum / coreCnt - bgB),
    );
    const dHaloR = Math.max(0, haloRSum / haloCnt - bgR);
    const dHaloG = Math.max(0, haloGSum / haloCnt - bgG);
    const dHaloB = Math.max(0, haloBSum / haloCnt - bgB);
    const haloSignal = Math.max(dHaloR, dHaloG, dHaloB);
    const haloHsv = rgbToHsv(dHaloR, dHaloG, dHaloB);
    rep.haloSat = haloSignal > Math.max(0.015, 2.0 * bgMadL) ? haloHsv.s : 0;

    // 1) Core clipping / bleached white core
    const clipped = corePeakRGB >= 0.985 && clippedPx >= 2;
    const bleached = isColor && corePeakRGB >= 0.94 && coreHsv.s < 0.09 && haloHsv.s > 0.22 && haloSignal > Math.max(0.018, 2.4 * bgMadL);
    let clipScore = 0;
    if (clipped) {
      clippedCount += 1;
      clipScore = Math.max(0.25, Math.min(1, clippedPx / 12));
    }
    if (bleached) bleachedCount += 1;

    // 2) Dark Ring / Moat (with 8-sector check to resist nebula dust edges)
    const moatStart = Math.max(2, Math.round(rSkirtIn));
    const moatEnd = Math.min(kMaxR, Math.round(rMoatOut));
    let maxDip = 0;
    for (let r = moatStart; r <= moatEnd; ++r) {
      const dip = bgL - radL[r]!;
      if (dip > maxDip) maxDip = dip;
    }
    const dipThresh = Math.max(0.010, Math.max(1.8 * bgMadL, 0.04 * bgL));
    let dipSectors = 0;
    let validBgSectors = 0;
    for (let sec = 0; sec < 8; ++sec) {
      if (secMoatL[sec]!.length === 0 || secBgL[sec]!.length === 0) continue;
      validBgSectors += 1;
      const sBg = trimmedBgMedian(secBgL[sec]!);
      const sMoat = quantileOf(secMoatL[sec]!, 0.35);
      if (sBg - sMoat > dipThresh * 0.85) dipSectors += 1;
    }
    rep.darkRingDepth = Math.max(0, maxDip);
    const darkRing = maxDip > dipThresh && (validBgSectors >= 6 ? dipSectors >= 5 : dipSectors >= 4);
    let darkRingScore = 0;
    if (darkRing) {
      darkRingCount += 1;
      if (maxDip > worstDarkRingDepth) worstDarkRingDepth = maxDip;
      darkRingScore = Math.max(0.2, Math.min(1, maxDip / Math.max(0.03, 0.25 * bgL)));
    }

    // 3) Chromatic Fringe
    let colorFringe = false;
    let fringeScore = 0;
    if (isColor && haloSignal > Math.max(0.018, 2.4 * bgMadL)) {
      haloChromaSum += haloHsv.s;
      haloChromaN += 1;
      const halfRadius = (radC: number[], bgC: number) => {
        const pk = Math.max(1e-5, radC[0]! - bgC);
        return interpolateCrossing(radC.map((v) => (v - bgC) / pk), 0.5);
      };
      const rR = halfRadius(radR, bgR);
      const rG = halfRadius(radG, bgG);
      const rB = halfRadius(radB, bgB);
      const chSpread = Math.max(rR, rG, rB) - Math.min(rR, rG, rB);
      const nonPlanckHalo = isNonPlanckianHue(haloHsv.h);

      colorFringe = (haloHsv.s > 0.46 && (haloHsv.s - coreHsv.s > 0.20 || chSpread > 0.35)) ||
        (haloHsv.s > 0.30 && nonPlanckHalo);
      if (colorFringe) {
        fringeCount += 1;
        rep.fringeKind = classifyFringeHue(haloHsv.h);
        fringeHist.set(rep.fringeKind, (fringeHist.get(rep.fringeKind) ?? 0) + 1);
        fringeScore = Math.max(0.2, Math.min(1, haloHsv.s * (nonPlanckHalo ? 1.25 : 0.9) + 0.25 * chSpread));
      }
    }

    // 4) Azimuthal Chroma Blotch & Planckian Locus Check
    let chromaBlotch = false;
    let blotchScore = 0;
    if (isColor) {
      const secChrom: Array<[number, number, number]> = [];
      for (let sec = 0; sec < 8; ++sec) {
        if (secHaloN[sec]! === 0) continue;
        const inv = 1 / secHaloN[sec]!;
        const dr = Math.max(0, secHaloR[sec]! * inv - bgR);
        const dg = Math.max(0, secHaloG[sec]! * inv - bgG);
        const db = Math.max(0, secHaloB[sec]! * inv - bgB);
        const sum = dr + dg + db;
        if (sum > Math.max(0.03, 4.0 * bgMadL)) {
          secChrom.push([dr / sum, dg / sum, db / sum]);
        }
      }
      if (secChrom.length >= 6) {
        let mr = 0, mg = 0, mb = 0;
        for (const c of secChrom) { mr += c[0]; mg += c[1]; mb += c[2]; }
        const inv = 1 / secChrom.length;
        mr *= inv; mg *= inv; mb *= inv;
        let varSum = 0;
        for (const c of secChrom) {
          const er = c[0] - mr, eg = c[1] - mg, eb = c[2] - mb;
          varSum += er * er + eg * eg + eb * eb;
        }
        const azimStd = Math.sqrt(varSum * inv);
        rep.azimChromaStd = azimStd;
        azimStdSum += azimStd;
        azimStdN += 1;
        if (azimStd > 0.068) {
          chromaBlotch = true;
          blotchCount += 1;
          blotchScore = Math.max(0.2, Math.min(1, azimStd / 0.16));
        }
      }

      if (starCnt > 0) {
        const inv = 1 / starCnt;
        const netR = Math.max(0, starRSum * inv - bgR);
        const netG = Math.max(0, starGSum * inv - bgG);
        const netB = Math.max(0, starBSum * inv - bgB);
        if (Math.max(netR, netG, netB) > Math.max(0.018, 3.0 * bgMadL)) {
          const shsv = rgbToHsv(netR, netG, netB);
          const isMag = shsv.s >= 0.22 && isMagentaHue(shsv.h);
          const isGrn = shsv.s >= 0.22 && isGreenHue(shsv.h);
          const nonP = isMag || isGrn;
          if (isMag) magentaCount += 1;
          if (isGrn) greenCount += 1;
          if (nonP) nonPlanckianCount += 1;
          if (colorSamples.length < 80) {
            colorSamples.push({
              h: shsv.h,
              s: shsv.s,
              l: Math.max(0, Math.min(1, corePeakL)),
              x: Math.round(srcX),
              y: Math.round(srcY),
              nonPlanckian: nonP,
            });
          }
        }
      }
    }

    // 5) Hard Cutout Edge
    const normL = radL.map((v) => (v - bgL) / ampL);
    let maxDrop = 0;
    for (let r = 1; r <= kMaxR; ++r) {
      const drop = normL[r - 1]! - normL[r]!;
      if (drop > maxDrop) maxDrop = drop;
    }
    const r50 = interpolateCrossing(normL, 0.50);
    const r10 = interpolateCrossing(normL, 0.10);
    const edgeRatio = r50 > 0.35 ? r10 / r50 : 2.0;
    rep.edgeRatio = edgeRatio;
    let hardEdge = false;
    let edgeScore = 0;
    if (fwhm >= 2.0 && ampL >= 0.15 && (edgeRatio < 1.38 || (maxDrop > 0.72 && clippedPx >= 2))) {
      hardEdge = true;
      hardEdgeCount += 1;
      edgeScore = Math.max(0.2, Math.min(1, (1.55 - edgeRatio) / 0.55 + (maxDrop > 0.72 ? 0.35 : 0)));
    }

    evaluated.push({
      rep,
      clipped,
      bleached,
      darkRing,
      colorFringe,
      chromaBlotch,
      hardEdge,
      darkRingScore,
      fringeScore,
      blotchScore,
      clipScore,
      edgeScore,
      amp: st.amp,
    });
  }

  const n = evaluated.length;
  if (n === 0) return { ...empty, isColor };

  let dominantFringe: StarFringeKind = "none";
  let bestFringeCnt = 0;
  for (const fk of FRINGE_NAMES) {
    const cnt = fringeHist.get(fk) ?? 0;
    if (cnt > bestFringeCnt) {
      bestFringeCnt = cnt;
      dominantFringe = fk;
    }
  }

  const worstStars: StarOffenderReport[] = [];
  const used = new Set<number>();
  const pickBest = (kind: StarArtifactKind, scoreFn: (e: EvalStar) => number) => {
    if (worstStars.length >= 4) return;
    let bestIdx = -1;
    let bestScore = 0;
    for (let i = 0; i < evaluated.length; ++i) {
      if (used.has(i)) continue;
      const sc = scoreFn(evaluated[i]!);
      if (sc > bestScore) {
        bestScore = sc;
        bestIdx = i;
      }
    }
    if (bestIdx >= 0) {
      used.add(bestIdx);
      const chosen = evaluated[bestIdx]!;
      const canvasX = (chosen.rep.x - cropRect[0]) / Math.max(1e-6, scaleX);
      const canvasY = (chosen.rep.y - cropRect[1]) / Math.max(1e-6, scaleY);
      worstStars.push({
        ...chosen.rep,
        kind,
        severity: bestScore,
        thumbDataUrl: makeThumbFromRgba(rgba, width, height, canvasX, canvasY, 11),
      });
    }
  };

  pickBest("dark_ring", (e) => (e.darkRing ? e.darkRingScore : 0));
  pickBest("color_fringe", (e) => (e.colorFringe ? e.fringeScore : 0));
  pickBest("chroma_blotch", (e) => (e.chromaBlotch ? e.blotchScore : 0));
  pickBest("clipped_core", (e) => (e.clipped ? e.clipScore : 0));
  pickBest("hard_edge", (e) => (e.hardEdge ? e.edgeScore : 0));

  while (worstStars.length < 2) {
    let bestIdx = -1;
    let bestAmp = -1;
    for (let i = 0; i < evaluated.length; ++i) {
      if (used.has(i)) continue;
      if (evaluated[i]!.amp > bestAmp) {
        bestAmp = evaluated[i]!.amp;
        bestIdx = i;
      }
    }
    if (bestIdx < 0) break;
    used.add(bestIdx);
    const chosen = evaluated[bestIdx]!;
    const canvasX = (chosen.rep.x - cropRect[0]) / Math.max(1e-6, scaleX);
    const canvasY = (chosen.rep.y - cropRect[1]) / Math.max(1e-6, scaleY);
    worstStars.push({
      ...chosen.rep,
      kind: "healthy",
      severity: 0,
      thumbDataUrl: makeThumbFromRgba(rgba, width, height, canvasX, canvasY, 11),
    });
  }

  const pct = 100 / n;
  return {
    precision: "display8",
    starCount: n,
    isColor,
    clippedPct: clippedCount * pct,
    bleachedCorePct: bleachedCount * pct,
    darkRingPct: darkRingCount * pct,
    worstDarkRingDepth,
    colorFringePct: fringeCount * pct,
    dominantFringe,
    meanHaloChroma: haloChromaN > 0 ? haloChromaSum / haloChromaN : 0,
    chromaBlotchPct: blotchCount * pct,
    meanAzimChromaStd: azimStdN > 0 ? azimStdSum / azimStdN : 0,
    nonPlanckianPct: nonPlanckianCount * pct,
    magentaStarPct: magentaCount * pct,
    greenStarPct: greenCount * pct,
    hardEdgePct: hardEdgeCount * pct,
    colorSamples,
    worstStars,
  };
}
