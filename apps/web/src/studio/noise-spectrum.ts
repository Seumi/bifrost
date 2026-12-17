// Perceptual Multi-Scale Wavelet Noise Analyzer (CIE L*a*b* ΔE + Human CSF + Star Suppression + Flat-Sky Masking + Anisotropy).
// Converts display sRGB into perceptually uniform CIE 1976 L*a*b* (D65), automatically selects the quietest flat dark-sky
// tiles (or analyzes a user-selected ROI), suppresses point-source stars before mid/low-frequency À Trous wavelets so stars
// and bright nebula edges cannot bleed into 6–24px bands, reports TRUE visible octave contrast in CIE ΔE units (no 24x
// white-noise low-frequency blow-up), measures 2D structure-tensor banding/walking-noise anisotropy, and computes a
// CSF-weighted subjective visual noise score (0–100).
import type {
  NoiseBandKey,
  NoisePatternKind,
  NoiseRegionSource,
  NoiseSpectrumBand,
  NoiseSpectrumData,
  NoiseSpectrumVerdict,
} from "./types.js";

const ATROUS_STEPS = [1, 2, 4, 8] as const;
const BAND_KEYS: readonly NoiseBandKey[] = ["hf", "shf", "mf", "lf"];
const BASE_BAND_RANGES: readonly (readonly [number, number])[] = [
  [1, 2],
  [3, 4],
  [6, 10],
  [12, 24],
];

// Human Contrast Sensitivity Function (CSF) relative gain across [HF 1-2px, SHF 3-4px, MF 6-10px, LF 12-24px]:
// Luma sensitivity peaks at mid-high spatial frequencies (3–10px); Chroma sensitivity is strongly low-pass (6–24px).
const CSF_LUMA_GAINS = [0.85, 1.15, 1.10, 0.75] as const;
const CSF_CHROMA_GAINS = [0.45, 0.85, 1.25, 1.15] as const;

const MAD_TO_SIGMA = 1.4826;

// CIE D65 reference white
const INV_XN = 1 / 0.95047;
const INV_ZN = 1 / 1.08883;
const LAB_EPS = 216 / 24389;
const LAB_KAPPA_DIV_116 = (24389 / 27) / 116;
const LAB_OFFSET = 16 / 116;

// Precomputed 8-bit sRGB -> linear light LUT (exact IEC 61966-2-1)
const SRGB_TO_LIN = new Float32Array(256);
for (let i = 0; i < 256; ++i) {
  const s = i / 255;
  SRGB_TO_LIN[i] = s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function labF(t: number): number {
  return t > LAB_EPS ? Math.cbrt(t) : LAB_KAPPA_DIV_116 * t + LAB_OFFSET;
}

export interface NoiseAnalysisRegion {
  x0: number;
  y0: number;
  w: number;
  h: number;
}

interface TileCandidate extends NoiseAnalysisRegion {
  p50L: number;
  iqrL: number;
  validFrac: number;
  darkScore: number;
}

function formatBandScale(lo: number, hi: number, pxScale: number): string {
  if (pxScale <= 1.2) return `${lo}–${hi}px`;
  const sLo = Math.max(1, Math.round(lo * pxScale));
  const sHi = Math.max(sLo + 1, Math.round(hi * pxScale));
  return `~${sLo}–${sHi}px`;
}

/** Single 2D separable À Trous B3-spline pass ([1,4,6,4,1]/16) with step stride `step`. */
function b3SplineSmooth(
  src: Float32Array,
  tmp: Float32Array,
  dst: Float32Array,
  w: number,
  h: number,
  step: number,
): void {
  const s1 = step;
  const s2 = step * 2;
  const maxX = w - 1;
  const maxY = h - 1;

  for (let y = 0; y < h; ++y) {
    const row = y * w;
    for (let x = 0; x < w; ++x) {
      const xm2 = x >= s2 ? x - s2 : 0;
      const xm1 = x >= s1 ? x - s1 : 0;
      const xp1 = x + s1 <= maxX ? x + s1 : maxX;
      const xp2 = x + s2 <= maxX ? x + s2 : maxX;
      tmp[row + x] =
        (src[row + xm2]! + 4 * src[row + xm1]! + 6 * src[row + x]! + 4 * src[row + xp1]! + src[row + xp2]!) * 0.0625;
    }
  }

  for (let y = 0; y < h; ++y) {
    const ym2 = (y >= s2 ? y - s2 : 0) * w;
    const ym1 = (y >= s1 ? y - s1 : 0) * w;
    const y0 = y * w;
    const yp1 = (y + s1 <= maxY ? y + s1 : maxY) * w;
    const yp2 = (y + s2 <= maxY ? y + s2 : maxY) * w;
    for (let x = 0; x < w; ++x) {
      dst[y0 + x] =
        (tmp[ym2 + x]! + 4 * tmp[ym1 + x]! + 6 * tmp[y0 + x]! + 4 * tmp[yp1 + x]! + tmp[yp2 + x]!) * 0.0625;
    }
  }
}

function robustSigmaFromAbs(values: number[]): number {
  const n = values.length;
  if (n < 16) return 0;
  const arr = Float32Array.from(values);
  arr.sort();
  return arr[n >> 1]! * MAD_TO_SIGMA;
}

function medianOf(values: number[]): number {
  const n = values.length;
  if (n === 0) return 0;
  const arr = Float32Array.from(values);
  arr.sort();
  return arr[n >> 1]!;
}

function clampRegion(r: NoiseAnalysisRegion, width: number, height: number): NoiseAnalysisRegion | null {
  const x0 = Math.max(0, Math.min(width - 1, Math.floor(r.x0)));
  const y0 = Math.max(0, Math.min(height - 1, Math.floor(r.y0)));
  const x1 = Math.max(x0, Math.min(width, Math.ceil(r.x0 + r.w)));
  const y1 = Math.max(y0, Math.min(height, Math.ceil(r.y0 + r.h)));
  let w = x1 - x0;
  let h = y1 - y0;
  if (w < 24 || h < 24) return null;
  // Cap huge ROIs around center so runtime stays under ~6ms
  const maxPixels = 420_000;
  if (w * h > maxPixels) {
    const scale = Math.sqrt(maxPixels / (w * h));
    const nw = Math.max(24, Math.floor(w * scale));
    const nh = Math.max(24, Math.floor(h * scale));
    return {
      x0: x0 + Math.floor((w - nw) * 0.5),
      y0: y0 + Math.floor((h - nh) * 0.5),
      w: nw,
      h: nh,
    };
  }
  return { x0, y0, w, h };
}

function selectAdaptivePatches(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  roi?: NoiseAnalysisRegion | null,
): {
  darkPatches: NoiseAnalysisRegion[];
  brightOnlyPatches: NoiseAnalysisRegion[];
  sampleRect: [number, number, number, number];
  regionSource: NoiseRegionSource;
} {
  if (roi) {
    const clamped = clampRegion(roi, width, height);
    if (clamped) {
      return {
        darkPatches: [clamped],
        brightOnlyPatches: [],
        sampleRect: [clamped.x0, clamped.y0, clamped.x0 + clamped.w, clamped.y0 + clamped.h],
        regionSource: "roi",
      };
    }
  }

  if (width * height <= 110_000 || width < 260 || height < 260) {
    const full = { x0: 0, y0: 0, w: width, h: height };
    return {
      darkPatches: [full],
      brightOnlyPatches: [],
      sampleRect: [0, 0, width, height],
      regionSource: "auto",
    };
  }

  // Scan a 5x5 grid of tiles (excluding 4% border margin to avoid stacking edges) to find the darkest, flattest sky
  const gridN = 5;
  const mx = Math.floor(width * 0.04);
  const my = Math.floor(height * 0.04);
  const usableW = Math.max(64, width - mx * 2);
  const usableH = Math.max(64, height - my * 2);
  const pw = Math.min(224, Math.max(96, Math.floor(usableW / gridN)));
  const ph = Math.min(224, Math.max(96, Math.floor(usableH / gridN)));

  const candidates: TileCandidate[] = [];
  const hist = new Uint32Array(101);

  for (let gy = 0; gy < gridN; ++gy) {
    const y0 = my + Math.floor(((usableH - ph) * gy) / Math.max(1, gridN - 1));
    for (let gx = 0; gx < gridN; ++gx) {
      const x0 = mx + Math.floor(((usableW - pw) * gx) / Math.max(1, gridN - 1));
      hist.fill(0);
      let valid = 0;
      let total = 0;
      const step = Math.max(2, Math.floor(Math.sqrt((pw * ph) / 900)));
      for (let py = y0; py < y0 + ph; py += step) {
        const rowOff = py * width * 4;
        for (let px = x0; px < x0 + pw; px += step) {
          const idx = rowOff + px * 4;
          const yLin =
            0.2126729 * SRGB_TO_LIN[rgba[idx]!]! +
            0.7151522 * SRGB_TO_LIN[rgba[idx + 1]!]! +
            0.0721750 * SRGB_TO_LIN[rgba[idx + 2]!]!;
          const lStar = 116 * labF(yLin) - 16;
          total++;
          if (lStar > 0.5 && lStar < 98.5) {
            hist[Math.max(0, Math.min(100, Math.round(lStar)))]!++;
            valid++;
          }
        }
      }
      const validFrac = total > 0 ? valid / total : 0;
      const q = (frac: number): number => {
        if (valid === 0) return 50;
        const target = valid * frac;
        let acc = 0;
        for (let i = 0; i <= 100; ++i) {
          acc += hist[i]!;
          if (acc >= target) return i;
        }
        return 100;
      };
      const p25 = q(0.25);
      const p50 = q(0.50);
      const p75 = q(0.75);
      const iqrL = Math.max(0, p75 - p25);
      candidates.push({
        x0,
        y0,
        w: pw,
        h: ph,
        p50L: p50,
        iqrL,
        validFrac,
        // Prefer tiles that are BOTH dark and flat (penalizes bright nebula cores and sharp dust boundaries)
        darkScore: p50 + 1.45 * iqrL,
      });
    }
  }

  const usable = candidates.filter((c) => c.validFrac >= 0.70);
  const pool = usable.length >= 4 ? usable : candidates;
  const byDark = [...pool].sort((a, b) => a.darkScore - b.darkScore);
  const darkPatches = byDark.slice(0, Math.min(4, byDark.length));

  const darkSet = new Set(darkPatches);
  const byBright = [...pool].filter((c) => !darkSet.has(c)).sort((a, b) => b.p50L - a.p50L);
  const brightOnlyPatches = byBright.slice(0, Math.min(2, byBright.length));

  const best = darkPatches[0]!;
  return {
    darkPatches,
    brightOnlyPatches,
    sampleRect: [best.x0, best.y0, best.x0 + best.w, best.y0 + best.h],
    regionSource: "auto",
  };
}

function estimateLightnessThresholds(
  rgba: Uint8ClampedArray,
  width: number,
  darkPatches: NoiseAnalysisRegion[],
  brightPatches: NoiseAnalysisRegion[],
  regionSource: NoiseRegionSource,
): { bgMaxL: number; brightMinL: number; brightMaxL: number; isColor: boolean } {
  const darkBins = new Uint32Array(101);
  let darkTotal = 0;
  let colorDiffCount = 0;
  let totalChecked = 0;

  const scan = (patches: NoiseAnalysisRegion[], bins: Uint32Array): number => {
    let cnt = 0;
    for (const p of patches) {
      const step = Math.max(1, Math.floor(Math.sqrt((p.w * p.h) / 3600)));
      for (let y = p.y0; y < p.y0 + p.h; y += step) {
        const rowOff = y * width * 4;
        for (let x = p.x0; x < p.x0 + p.w; x += step) {
          const idx = rowOff + x * 4;
          const r8 = rgba[idx]!;
          const g8 = rgba[idx + 1]!;
          const b8 = rgba[idx + 2]!;
          totalChecked++;
          if (Math.abs(r8 - g8) > 2 || Math.abs(g8 - b8) > 2) colorDiffCount++;
          const yLin = 0.2126729 * SRGB_TO_LIN[r8]! + 0.7151522 * SRGB_TO_LIN[g8]! + 0.0721750 * SRGB_TO_LIN[b8]!;
          const lStar = 116 * labF(yLin) - 16;
          if (lStar > 0.5 && lStar < 98.5) {
            bins[Math.max(0, Math.min(100, Math.round(lStar)))]!++;
            cnt++;
          }
        }
      }
    }
    return cnt;
  };

  darkTotal = scan(darkPatches, darkBins);

  const brightBins = new Uint32Array(101);
  const brightTotal = brightPatches.length > 0 ? scan(brightPatches, brightBins) : 0;

  const quantile = (bins: Uint32Array, total: number, q: number): number => {
    if (total === 0) return q * 100;
    const target = total * q;
    let acc = 0;
    for (let i = 0; i <= 100; ++i) {
      acc += bins[i]!;
      if (acc >= target) return i;
    }
    return 100;
  };

  // Inside a user-drawn ROI, trust the user's selected region (exclude only top 20% stars/highlights);
  // in auto mode, we already chose the quietest dark tiles so keep up to p65 of those dark tiles.
  const bgQuantile = regionSource === "roi" ? 0.80 : 0.65;
  const bgMaxL = Math.max(8, quantile(darkBins, darkTotal, bgQuantile));

  let brightMinL: number;
  let brightMaxL: number;
  if (brightTotal >= 64) {
    brightMinL = Math.max(bgMaxL + 4, quantile(brightBins, brightTotal, 0.30));
    brightMaxL = Math.min(96, Math.max(brightMinL + 6, quantile(brightBins, brightTotal, 0.95)));
  } else {
    brightMinL = Math.max(bgMaxL + 4, quantile(darkBins, darkTotal, 0.68));
    brightMaxL = Math.min(96, Math.max(brightMinL + 6, quantile(darkBins, darkTotal, 0.96)));
  }

  return {
    bgMaxL,
    brightMinL,
    brightMaxL,
    isColor: colorDiffCount > Math.max(12, totalChecked * 0.005),
  };
}

/**
 * Detects point-source stars (sharp positive excess above smooth local background c2) and bright star halos,
 * dilates the mask to cover PSF wings, and creates star-inpainted copies of L*, a*, b* via fast masked diffusion
 * so 16–32px mid/low-frequency wavelet kernels cannot bleed nearby stars onto dark sky background pixels.
 */
function suppressStarsForMidLow(
  l0: Float32Array,
  a0: Float32Array | null,
  b0: Float32Array | null,
  c2: Float32Array,
  w: number,
  h: number,
  bgMaxL: number,
  pxScale: number,
): {
  starDilated: Uint8Array;
  lClean: Float32Array;
  aClean: Float32Array | null;
  bClean: Float32Array | null;
} {
  const n = w * h;
  const excessSamples: number[] = [];
  const bgLValues: number[] = [];
  const bgAValues: number[] = [];
  const bgBValues: number[] = [];
  const step = Math.max(1, Math.floor(Math.sqrt(n / 4000)));

  for (let py = 2; py < h - 2; py += step) {
    const row = py * w;
    for (let px = 2; px < w - 2; px += step) {
      const i = row + px;
      const lv = l0[i]!;
      if (lv > 0.5 && lv <= bgMaxL + 20) {
        excessSamples.push(lv - c2[i]!);
      }
      if (lv > 0.5 && lv <= bgMaxL) {
        bgLValues.push(lv);
        if (a0 && b0) {
          bgAValues.push(a0[i]!);
          bgBValues.push(b0[i]!);
        }
      }
    }
  }

  const medEx = medianOf(excessSamples);
  const absDev = excessSamples.map((v) => Math.abs(v - medEx));
  const sigEx = Math.max(0.8, robustSigmaFromAbs(absDev));
  // Require BOTH 4.2-sigma positive spike AND at least +3.5 ΔE above local 6px background (zero false hits on Gaussian noise)
  const spikeCut = medEx + Math.max(3.5, 4.2 * sigEx);
  const brightCut = bgMaxL + 16;

  const coreMask = new Uint8Array(n);
  let coreCount = 0;
  for (let i = 0; i < n; ++i) {
    const lv = l0[i]!;
    if (lv - c2[i]! > spikeCut || lv > brightCut) {
      coreMask[i] = 1;
      coreCount++;
    }
  }

  // Skip dilation/inpainting if no stars exist or if >55% of the patch is bright
  if (coreCount === 0 || coreCount > n * 0.55) {
    return { starDilated: new Uint8Array(n), lClean: l0, aClean: a0, bClean: b0 };
  }

  // Separable dilation of star cores to mask PSF wings (r=3 at 1:1, r=2 on downsampled previews)
  const rad = pxScale <= 1.35 ? 3 : 2;
  const dilTmp = new Uint8Array(n);
  for (let y = 0; y < h; ++y) {
    const row = y * w;
    for (let x = 0; x < w; ++x) {
      const x0 = Math.max(0, x - rad);
      const x1 = Math.min(w - 1, x + rad);
      let hit = 0;
      for (let xx = x0; xx <= x1; ++xx) {
        if (coreMask[row + xx] === 1) {
          hit = 1;
          break;
        }
      }
      dilTmp[row + x] = hit;
    }
  }

  const starDilated = new Uint8Array(n);
  let dilatedCount = 0;
  for (let y = 0; y < h; ++y) {
    const y0 = Math.max(0, y - rad);
    const y1 = Math.min(h - 1, y + rad);
    const row = y * w;
    for (let x = 0; x < w; ++x) {
      let hit = 0;
      for (let yy = y0; yy <= y1; ++yy) {
        if (dilTmp[yy * w + x] === 1) {
          hit = 1;
          break;
        }
      }
      starDilated[row + x] = hit;
      if (hit) dilatedCount++;
    }
  }

  if (dilatedCount > n * 0.65) {
    return { starDilated: new Uint8Array(n), lClean: l0, aClean: a0, bClean: b0 };
  }

  // Fast masked neighbor diffusion fill: replaces masked star holes with surrounding background sky
  const lClean = Float32Array.from(l0);
  const aClean = a0 ? Float32Array.from(a0) : null;
  const bClean = b0 ? Float32Array.from(b0) : null;
  const valid = new Uint8Array(n);
  for (let i = 0; i < n; ++i) valid[i] = starDilated[i] === 1 ? 0 : 1;

  const fallbackL = bgLValues.length > 0 ? medianOf(bgLValues) : 12;
  const fallbackA = bgAValues.length > 0 ? medianOf(bgAValues) : 0;
  const fallbackB = bgBValues.length > 0 ? medianOf(bgBValues) : 0;

  const nextValid = Uint8Array.from(valid);
  const strides = [2, 2, 1, 1, 1, 1];
  for (const st of strides) {
    let filledAny = false;
    for (let y = 0; y < h; ++y) {
      const row = y * w;
      const ym = Math.max(0, y - st) * w;
      const yp = Math.min(h - 1, y + st) * w;
      for (let x = 0; x < w; ++x) {
        const i = row + x;
        if (valid[i] === 1) continue;
        const xm = Math.max(0, x - st);
        const xp = Math.min(w - 1, x + st);
        const nbrs = [
          ym + xm, ym + x, ym + xp,
          row + xm, row + xp,
          yp + xm, yp + x, yp + xp,
        ];
        let sumL = 0;
        let sumA = 0;
        let sumB = 0;
        let cnt = 0;
        for (let k = 0; k < 8; ++k) {
          const ni = nbrs[k]!;
          if (valid[ni] === 1) {
            sumL += lClean[ni]!;
            if (aClean && bClean) {
              sumA += aClean[ni]!;
              sumB += bClean[ni]!;
            }
            cnt++;
          }
        }
        if (cnt > 0) {
          const inv = 1 / cnt;
          lClean[i] = sumL * inv;
          if (aClean && bClean) {
            aClean[i] = sumA * inv;
            bClean[i] = sumB * inv;
          }
          nextValid[i] = 1;
          filledAny = true;
        }
      }
    }
    valid.set(nextValid);
    if (!filledAny) break;
  }

  for (let i = 0; i < n; ++i) {
    if (valid[i] === 0) {
      lClean[i] = fallbackL;
      if (aClean && bClean) {
        aClean[i] = fallbackA;
        bClean[i] = fallbackB;
      }
    }
  }

  return { starDilated, lClean, aClean, bClean };
}

/**
 * Analyzes perceptual multi-scale background Lightness (L*) and Chrominance (a*b*) noise in true
 * visible CIE 1976 ΔE units across 4 dyadic wavelet scales, with adaptive quiet dark-sky tile selection
 * (or user ROI targeting), point-source star suppression, flat-sky texture masking, CSF RSS weighting,
 * 2D structure-tensor banding/walking-noise anisotropy detection, and bright-detail selectivity.
 */
export function analyzeNoiseSpectrumFromRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  pxScale = 1,
  roi?: NoiseAnalysisRegion | null,
  overrideRegionSource?: NoiseRegionSource,
): NoiseSpectrumData | null {
  if (width < 24 || height < 24 || rgba.length < width * height * 4) return null;

  const effScale = Math.max(1, pxScale);
  const { darkPatches, brightOnlyPatches, sampleRect, regionSource: detectedSource } = selectAdaptivePatches(
    rgba,
    width,
    height,
    roi,
  );
  const regionSource = overrideRegionSource ?? detectedSource;
  const { bgMaxL, brightMinL, brightMaxL, isColor } = estimateLightnessThresholds(
    rgba,
    width,
    darkPatches,
    brightOnlyPatches,
    regionSource,
  );

  const lumaSamples: [number[], number[], number[], number[]] = [[], [], [], []];
  const aSamples: [number[], number[], number[], number[]] = [[], [], [], []];
  const bSamples: [number[], number[], number[], number[]] = [[], [], [], []];
  const brightHfSamples: number[] = [];

  // 2D structure tensor accumulators on star-cleaned mid-high frequency (w1 + w2) flat background
  let jxx = 0;
  let jyy = 0;
  let jxy = 0;
  let jCount = 0;

  const totalPatchArea = darkPatches.reduce((acc, p) => acc + p.w * p.h, 0);
  const targetSamples = 18_000;
  const stride = Math.max(1, Math.floor(Math.sqrt(totalPatchArea / targetSamples)));

  for (const p of darkPatches) {
    const n = p.w * p.h;
    const l0 = new Float32Array(n);
    const a0 = isColor ? new Float32Array(n) : null;
    const b0 = isColor ? new Float32Array(n) : null;
    const bgMask = new Uint8Array(n);
    const brightMask = new Uint8Array(n);

    for (let py = 0; py < p.h; ++py) {
      const srcRow = (p.y0 + py) * width * 4;
      const dstRow = py * p.w;
      for (let px = 0; px < p.w; ++px) {
        const sIdx = srcRow + (p.x0 + px) * 4;
        const rLin = SRGB_TO_LIN[rgba[sIdx]!]!;
        const gLin = SRGB_TO_LIN[rgba[sIdx + 1]!]!;
        const bLin = SRGB_TO_LIN[rgba[sIdx + 2]!]!;

        const y = 0.2126729 * rLin + 0.7151522 * gLin + 0.0721750 * bLin;
        const fy = labF(y);
        const lStar = 116 * fy - 16;
        const dIdx = dstRow + px;
        l0[dIdx] = lStar;

        if (a0 && b0) {
          const x = (0.4124564 * rLin + 0.3575761 * gLin + 0.1804375 * bLin) * INV_XN;
          const z = (0.0193339 * rLin + 0.1191920 * gLin + 0.9503041 * bLin) * INV_ZN;
          a0[dIdx] = 500 * (labF(x) - fy);
          b0[dIdx] = 200 * (fy - labF(z));
        }

        if (lStar > 0.5 && lStar <= bgMaxL) {
          bgMask[dIdx] = 1;
        } else if (lStar >= brightMinL && lStar <= brightMaxL) {
          brightMask[dIdx] = 1;
        }
      }
    }

    const tmp = new Float32Array(n);

    // 1. Compute untouched HF/SHF smoothed planes l1, l2 on raw pixels (no smoothing bias for 1–4px grain)
    const rawL1 = new Float32Array(n);
    const rawL2 = new Float32Array(n);
    b3SplineSmooth(l0, tmp, rawL1, p.w, p.h, ATROUS_STEPS[0]);
    b3SplineSmooth(rawL1, tmp, rawL2, p.w, p.h, ATROUS_STEPS[1]);

    // 2. Detect & suppress point-source stars before MF/LF (6–24px) wavelets so stars don't bleed into dark sky
    const { starDilated, lClean, aClean, bClean } = suppressStarsForMidLow(
      l0,
      a0,
      b0,
      rawL2,
      p.w,
      p.h,
      bgMaxL,
      effScale,
    );

    const cl1 = lClean === l0 ? rawL1 : new Float32Array(n);
    const cl2 = lClean === l0 ? rawL2 : new Float32Array(n);
    if (lClean !== l0) {
      b3SplineSmooth(lClean, tmp, cl1, p.w, p.h, ATROUS_STEPS[0]);
      b3SplineSmooth(cl1, tmp, cl2, p.w, p.h, ATROUS_STEPS[1]);
    }
    const cl3 = new Float32Array(n);
    const cl4 = new Float32Array(n);
    b3SplineSmooth(cl2, tmp, cl3, p.w, p.h, ATROUS_STEPS[2]);
    b3SplineSmooth(cl3, tmp, cl4, p.w, p.h, ATROUS_STEPS[3]);

    // 3. Flat-sky texture mask on star-cleaned low-frequency smooth plane cl3 (excludes large-scale nebula slopes >12px
    // without accidentally masking out 6–10px mid-frequency mottling or banding)
    const gradVals: number[] = [];
    const gradMap = new Float32Array(n);
    const gOff = Math.min(4, Math.max(2, Math.floor(Math.min(p.w, p.h) * 0.05)));
    for (let py = gOff; py < p.h - gOff; ++py) {
      const row = py * p.w;
      for (let px = gOff; px < p.w - gOff; ++px) {
        const i = row + px;
        if (bgMask[i] !== 1 || starDilated[i] === 1) continue;
        const gx = Math.abs(cl3[i + gOff]! - cl3[i - gOff]!);
        const gy = Math.abs(cl3[i + p.w * gOff]! - cl3[i - p.w * gOff]!);
        const gm = gx + gy;
        gradMap[i] = gm;
        if (px % stride === 0 && py % stride === 0) gradVals.push(gm);
      }
    }
    let flatGradCut = Infinity;
    if (gradVals.length >= 32) {
      const sorted = Float32Array.from(gradVals);
      sorted.sort();
      // Keep the quietest 65% of non-star dark-background pixels
      flatGradCut = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.65))]! + 1e-4;
    }
    const flatBgMask = new Uint8Array(n);
    for (let i = 0; i < n; ++i) {
      if (bgMask[i] === 1 && starDilated[i] === 0 && gradMap[i]! <= flatGradCut) {
        flatBgMask[i] = 1;
      }
    }

    // 4. Compute chroma wavelet planes: raw a0/b0 for HF/SHF (levels 0–1), star-cleaned aClean/bClean for MF/LF (levels 2–3)
    let rawA1: Float32Array | null = null;
    let rawA2: Float32Array | null = null;
    let rawB1: Float32Array | null = null;
    let rawB2: Float32Array | null = null;
    let ca2: Float32Array | null = null;
    let ca3: Float32Array | null = null;
    let ca4: Float32Array | null = null;
    let cb2: Float32Array | null = null;
    let cb3: Float32Array | null = null;
    let cb4: Float32Array | null = null;

    if (a0 && b0 && aClean && bClean) {
      rawA1 = new Float32Array(n);
      rawA2 = new Float32Array(n);
      rawB1 = new Float32Array(n);
      rawB2 = new Float32Array(n);
      b3SplineSmooth(a0, tmp, rawA1, p.w, p.h, ATROUS_STEPS[0]);
      b3SplineSmooth(rawA1, tmp, rawA2, p.w, p.h, ATROUS_STEPS[1]);
      b3SplineSmooth(b0, tmp, rawB1, p.w, p.h, ATROUS_STEPS[0]);
      b3SplineSmooth(rawB1, tmp, rawB2, p.w, p.h, ATROUS_STEPS[1]);

      if (aClean === a0) {
        ca2 = rawA2;
        cb2 = rawB2;
      } else {
        const ca1 = new Float32Array(n);
        const cb1 = new Float32Array(n);
        ca2 = new Float32Array(n);
        cb2 = new Float32Array(n);
        b3SplineSmooth(aClean, tmp, ca1, p.w, p.h, ATROUS_STEPS[0]);
        b3SplineSmooth(ca1, tmp, ca2, p.w, p.h, ATROUS_STEPS[1]);
        b3SplineSmooth(bClean, tmp, cb1, p.w, p.h, ATROUS_STEPS[0]);
        b3SplineSmooth(cb1, tmp, cb2, p.w, p.h, ATROUS_STEPS[1]);
      }
      ca3 = new Float32Array(n);
      ca4 = new Float32Array(n);
      cb3 = new Float32Array(n);
      cb4 = new Float32Array(n);
      b3SplineSmooth(ca2, tmp, ca3, p.w, p.h, ATROUS_STEPS[2]);
      b3SplineSmooth(ca3, tmp, ca4, p.w, p.h, ATROUS_STEPS[3]);
      b3SplineSmooth(cb2, tmp, cb3, p.w, p.h, ATROUS_STEPS[2]);
      b3SplineSmooth(cb3, tmp, cb4, p.w, p.h, ATROUS_STEPS[3]);
    }

    const lPairs: readonly [Float32Array, Float32Array][] = [
      [l0, rawL1],
      [rawL1, rawL2],
      [cl2, cl3],
      [cl3, cl4],
    ];
    const aPairs: readonly ([Float32Array, Float32Array] | null)[] =
      a0 && rawA1 && rawA2 && ca2 && ca3 && ca4
        ? [[a0, rawA1], [rawA1, rawA2], [ca2, ca3], [ca3, ca4]]
        : [null, null, null, null];
    const bPairs: readonly ([Float32Array, Float32Array] | null)[] =
      b0 && rawB1 && rawB2 && cb2 && cb3 && cb4
        ? [[b0, rawB1], [rawB1, rawB2], [cb2, cb3], [cb3, cb4]]
        : [null, null, null, null];

    for (let level = 0; level < 4; ++level) {
      const step = ATROUS_STEPS[level]!;
      const margin = Math.min(Math.floor(Math.min(p.w, p.h) * 0.25), step * 2);
      const [pCurL, pNextL] = lPairs[level]!;
      const ap = aPairs[level];
      const bp = bPairs[level];
      const lArr = lumaSamples[level]!;
      const aArr = aSamples[level]!;
      const bArr = bSamples[level]!;

      for (let py = margin; py < p.h - margin; py += stride) {
        const row = py * p.w;
        for (let px = margin; px < p.w - margin; px += stride) {
          const i = row + px;
          const dwL = Math.abs(pCurL[i]! - pNextL[i]!);
          if (flatBgMask[i] === 1) {
            lArr.push(dwL);
            if (ap && bp) {
              aArr.push(Math.abs(ap[0][i]! - ap[1][i]!));
              bArr.push(Math.abs(bp[0][i]! - bp[1][i]!));
            }
          } else if (level === 0 && brightMask[i] === 1) {
            brightHfSamples.push(dwL);
          }
        }
      }
    }

    // 5. Evaluate 2D structure tensor on star-cleaned mid-high frequency detail (w1 + w2) inside flat background
    const midDetail = new Float32Array(n);
    for (let i = 0; i < n; ++i) {
      midDetail[i] = (cl1[i]! - cl2[i]!) + (cl2[i]! - cl3[i]!);
    }
    const m = Math.min(Math.floor(Math.min(p.w, p.h) * 0.25), 10);
    const tStep = Math.max(1, stride);
    for (let py = m; py < p.h - m; py += tStep) {
      const row = py * p.w;
      for (let px = m; px < p.w - m; px += tStep) {
        const i = row + px;
        if (flatBgMask[i] !== 1) continue;
        const gx = (midDetail[i + 1]! - midDetail[i - 1]!) * 0.5;
        const gy = (midDetail[i + p.w]! - midDetail[i - p.w]!) * 0.5;
        if (gx * gx + gy * gy > 144) continue;
        jxx += gx * gx;
        jyy += gy * gy;
        jxy += gx * gy;
        jCount++;
      }
    }
  }

  // Also sample HF detail energy from dedicated bright nebula tiles for accurate Ref B detail-preservation checks
  for (const p of brightOnlyPatches) {
    const n = p.w * p.h;
    const l0 = new Float32Array(n);
    for (let py = 0; py < p.h; ++py) {
      const srcRow = (p.y0 + py) * width * 4;
      const dstRow = py * p.w;
      for (let px = 0; px < p.w; ++px) {
        const sIdx = srcRow + (p.x0 + px) * 4;
        const yLin =
          0.2126729 * SRGB_TO_LIN[rgba[sIdx]!]! +
          0.7151522 * SRGB_TO_LIN[rgba[sIdx + 1]!]! +
          0.0721750 * SRGB_TO_LIN[rgba[sIdx + 2]!]!;
        l0[dstRow + px] = 116 * labF(yLin) - 16;
      }
    }
    const tmp = new Float32Array(n);
    const l1 = new Float32Array(n);
    b3SplineSmooth(l0, tmp, l1, p.w, p.h, ATROUS_STEPS[0]);
    const bStride = Math.max(1, Math.floor(Math.sqrt(n / 3500)));
    for (let py = 2; py < p.h - 2; py += bStride) {
      const row = py * p.w;
      for (let px = 2; px < p.w - 2; px += bStride) {
        const i = row + px;
        const lv = l0[i]!;
        if (lv >= brightMinL && lv <= brightMaxL) {
          brightHfSamples.push(Math.abs(lv - l1[i]!));
        }
      }
    }
  }

  // True visible octave ΔE per scale (NO 1/0.0413 white-noise amplification of real low-frequency structure!)
  const bands = BAND_KEYS.map((key, idx): NoiseSpectrumBand => {
    const [lo, hi] = BASE_BAND_RANGES[idx]!;
    const luma = robustSigmaFromAbs(lumaSamples[idx]!);
    let chroma = 0;
    if (isColor) {
      const sa = robustSigmaFromAbs(aSamples[idx]!);
      const sb = robustSigmaFromAbs(bSamples[idx]!);
      chroma = Math.sqrt((sa * sa + sb * sb) * 0.5);
    }
    const ratioCL = luma > 1e-4 ? chroma / luma : (chroma > 1e-4 ? 2 : 0);
    return {
      key,
      scalePx: formatBandScale(lo, hi, effScale),
      luma,
      chroma,
      ratioCL,
    };
  }) as [NoiseSpectrumBand, NoiseSpectrumBand, NoiseSpectrumBand, NoiseSpectrumBand];

  // Directional pattern coherence (0 = isotropic random grain, 1 = pure 1D stripes/streaks)
  let patternAnisotropy = 0;
  let patternKind: NoisePatternKind = "isotropic";
  if (jCount >= 32) {
    const mxx = jxx / jCount;
    const myy = jyy / jCount;
    const mxy = jxy / jCount;
    const trace = mxx + myy;
    if (trace > 1e-5) {
      const diff = (mxx - myy) * 0.5;
      const disc = Math.sqrt(diff * diff + mxy * mxy);
      const lam1 = trace * 0.5 + disc;
      const lam2 = Math.max(0, trace * 0.5 - disc);
      patternAnisotropy = Math.max(0, Math.min(1, (lam1 - lam2) / (lam1 + lam2 + 1e-12)));
      if (patternAnisotropy >= 0.24) {
        // Principal gradient direction theta: vertical gradient => horizontal stripes; horizontal gradient => vertical stripes
        const gradAngleDeg = ((Math.atan2(2 * mxy, mxx - myy) * 0.5) * 180) / Math.PI;
        const absDeg = Math.abs(gradAngleDeg);
        if (absDeg <= 22) patternKind = "vertical";
        else if (absDeg >= 68) patternKind = "horizontal";
        else patternKind = "diagonal";
      }
    }
  }

  // CSF-weighted quadrature (RSS) perceptual ΔE across all 4 visible wavelet octaves
  let lumaSq = 0;
  let chromaSq = 0;
  for (let i = 0; i < 4; ++i) {
    const wl = CSF_LUMA_GAINS[i]! * bands[i]!.luma;
    const wc = CSF_CHROMA_GAINS[i]! * bands[i]!.chroma;
    lumaSq += wl * wl;
    chromaSq += wc * wc;
  }
  const perceptualLumaDE = Math.sqrt(lumaSq);
  const perceptualChromaDE = Math.sqrt(chromaSq);
  const baseDE = Math.sqrt(
    perceptualLumaDE * perceptualLumaDE + (1.10 * perceptualChromaDE) * (1.10 * perceptualChromaDE),
  );
  const patternFactor = 1 + 0.85 * Math.max(0, patternAnisotropy - 0.18);
  const perceptualDE = baseDE * patternFactor;
  // Calibrated exponential perceptual scale: ~0.5–1.8 ΔE => 15–45 (sweet spot), <0.45 ΔE => <14 (over-smooth), >2.8 ΔE => 60+ (noisy)
  const subjectiveScore = Math.max(0, Math.min(100, Math.round(100 * (1 - Math.exp(-perceptualDE / 3.0)))));

  const [hf, shf, mf, lf] = bands;
  const bgHfLuma = hf.luma;
  const brightHfLuma = robustSigmaFromAbs(brightHfSamples);
  const hfMfRatio = mf.luma > 0.02 ? hf.luma / mf.luma : 1;
  const midLowLuma = (mf.luma + lf.luma) * 0.5;
  const midLowChroma = (mf.chroma + lf.chroma) * 0.5;
  const chromaLumaMidLow = isColor && midLowLuma > 0.02 ? midLowChroma / midLowLuma : 0;

  const isDownsampled = effScale > 1.35;
  const peakMid = Math.max(shf.luma, mf.luma);
  const peakMidChroma = Math.max(mf.chroma, lf.chroma);
  let verdict: NoiseSpectrumVerdict = "balanced";
  let tone: "good" | "info" | "warn" | "bad" = "good";

  // 1. Directional CMOS banding / diagonal walking noise takes priority when clearly coherent
  if (patternAnisotropy >= 0.34 && peakMid > 0.32) {
    verdict = "banding";
    tone = patternAnisotropy >= 0.50 ? "bad" : "warn";
  } else if (
    // 2. Over-denoised plastic cliff: HF collapsed while visible SHF/MF lumpiness exceeds fine grain
    hf.luma < (isDownsampled ? 0.35 : 0.48) &&
    peakMid > (isDownsampled ? 0.65 : 0.42) &&
    hf.luma / Math.max(0.02, peakMid) < (isDownsampled ? 0.50 : 0.78)
  ) {
    verdict = "over_denoised";
    tone = hfMfRatio < 0.45 || mf.luma > 0.95 ? "bad" : "warn";
  } else if (isColor && peakMidChroma > 0.65 && chromaLumaMidLow > 1.25) {
    // 3. Mid/low-frequency color blotches dominating over luma grain
    verdict = "chroma_blotch";
    tone = chromaLumaMidLow > 2.0 || peakMidChroma > 1.45 ? "bad" : "warn";
  } else if (hf.luma > 2.2 || subjectiveScore >= 60) {
    // 4. Noticeable raw / under-denoised grain
    verdict = "under_denoised";
    tone = hf.luma > 3.5 || subjectiveScore >= 74 ? "bad" : "warn";
  } else if (mf.luma > 0.95 && hfMfRatio < 0.90) {
    // 5. Lumpy mid-frequency background without full HF collapse
    verdict = "mottled_mf";
    tone = "warn";
  } else if (perceptualDE < 0.42 && hf.luma < 0.25) {
    // 6. Ultra-smooth / near-zero grain across all bands (clean, no blotches — inform user it is glass-smooth)
    verdict = "over_smooth";
    tone = "info";
  }

  return {
    isColor,
    pxScale: effScale,
    regionSource,
    sampleRect,
    bands,
    hfMfRatio,
    chromaLumaMidLow,
    bgHfLuma,
    brightHfLuma,
    perceptualLumaDE,
    perceptualChromaDE,
    perceptualDE,
    subjectiveScore,
    patternAnisotropy,
    patternKind,
    verdict,
    tone,
  };
}

export interface NoiseSelectivityComparison {
  bgHfDeltaPct: number;
  brightDetailDeltaPct: number;
  bgChromaMidDeltaPct: number;
  detailLossWarn: boolean;
  tone: "good" | "warn" | "bad" | "neutral";
}

export function compareNoiseSpectra(
  cur: NoiseSpectrumData,
  before: NoiseSpectrumData,
): NoiseSelectivityComparison {
  const pct = (a: number, b: number) => (b > 0.02 ? ((a - b) / b) * 100 : 0);
  const bgHfDeltaPct = pct(cur.bgHfLuma, before.bgHfLuma);
  const brightDetailDeltaPct = pct(cur.brightHfLuma, before.brightHfLuma);
  const curC = (cur.bands[2].chroma + cur.bands[3].chroma) * 0.5;
  const befC = (before.bands[2].chroma + before.bands[3].chroma) * 0.5;
  const bgChromaMidDeltaPct = pct(curC, befC);

  const bgReduced = -bgHfDeltaPct;
  const detailLost = -brightDetailDeltaPct;
  const detailLossWarn = bgReduced >= 20 && detailLost >= 20 && detailLost >= bgReduced * 0.5;
  let tone: "good" | "warn" | "bad" | "neutral" = "neutral";
  if (detailLossWarn) tone = detailLost >= 35 ? "bad" : "warn";
  else if (bgReduced >= 25 && detailLost <= 15) tone = "good";
  else if (bgReduced <= -15) tone = "warn";

  return {
    bgHfDeltaPct,
    brightDetailDeltaPct,
    bgChromaMidDeltaPct,
    detailLossWarn,
    tone,
  };
}
