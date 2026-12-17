import test from "node:test";
import assert from "node:assert/strict";
import { analyzeNoiseSpectrumFromRgba, compareNoiseSpectra } from "../apps/web/src/studio/noise-spectrum.ts";

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussianRng(seed) {
  const rnd = mulberry32(seed);
  return () => {
    const u1 = Math.max(1e-7, rnd());
    const u2 = rnd();
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  };
}

function clamp8(v) {
  return Math.max(0, Math.min(255, Math.round(v * 255)));
}

test("CIE L*a*b* visible 4-scale spectrum tapers cleanly for pure white RGB noise without LF amplification", () => {
  const w = 192;
  const h = 192;
  const rgba = new Uint8ClampedArray(w * h * 4);
  const g = gaussianRng(42);
  const sigma = 0.015;
  for (let i = 0; i < w * h; ++i) {
    const p = i * 4;
    rgba[p] = clamp8(0.20 + g() * sigma);
    rgba[p + 1] = clamp8(0.20 + g() * sigma);
    rgba[p + 2] = clamp8(0.20 + g() * sigma);
    rgba[p + 3] = 255;
  }

  const res = analyzeNoiseSpectrumFromRgba(rgba, w, h, 1);
  assert.ok(res);
  assert.equal(res.isColor, true);
  assert.equal(res.regionSource, "auto");
  assert.equal(res.patternKind, "isotropic");
  assert.ok(res.patternAnisotropy < 0.18, `expected isotropic anisotropy < 0.18, got ${res.patternAnisotropy}`);
  // Visible octave ΔE must taper monotonically from HF down to LF for white noise (no 24x LF blow-up)
  assert.ok(res.bands[0].luma > res.bands[1].luma && res.bands[1].luma > res.bands[2].luma);
  assert.ok(res.bands[3].luma < 0.25, `LF visible ΔE ${res.bands[3].luma} should stay tiny for white noise`);
  assert.equal(res.verdict, "balanced");
  assert.ok(res.subjectiveScore >= 20 && res.subjectiveScore <= 55, `natural grain score ${res.subjectiveScore} in sweet zone`);
});

test("star suppression & nebula gradient masking prevent dense starfields from inflating MF/LF bands", () => {
  const w = 256;
  const h = 256;
  const rgba = new Uint8ClampedArray(w * h * 4);
  const g = gaussianRng(11);
  const rnd = mulberry32(22);
  for (let y = 0; y < h; ++y) {
    for (let x = 0; x < w; ++x) {
      const neb = 0.12 + 0.18 * (x / w);
      const p = (y * w + x) * 4;
      rgba[p] = clamp8(neb + g() * 0.012);
      rgba[p + 1] = clamp8(neb + g() * 0.012);
      rgba[p + 2] = clamp8(neb + g() * 0.012);
      rgba[p + 3] = 255;
    }
  }
  for (let s = 0; s < 80; ++s) {
    const sx = Math.floor(rnd() * (w - 12)) + 6;
    const sy = Math.floor(rnd() * (h - 12)) + 6;
    const amp = 0.40 + rnd() * 0.60;
    for (let dy = -3; dy <= 3; ++dy) {
      for (let dx = -3; dx <= 3; ++dx) {
        const val = amp * Math.exp(-(dx * dx + dy * dy) / 2.2);
        const p = ((sy + dy) * w + (sx + dx)) * 4;
        rgba[p] = Math.min(255, rgba[p] + Math.round(val * 255));
        rgba[p + 1] = Math.min(255, rgba[p + 1] + Math.round(val * 255));
        rgba[p + 2] = Math.min(255, rgba[p + 2] + Math.round(val * 255));
      }
    }
  }

  const res = analyzeNoiseSpectrumFromRgba(rgba, w, h, 1);
  assert.ok(res);
  assert.equal(res.verdict, "balanced");
  assert.ok(res.bands[2].luma < 0.35, `star-suppressed MF luma ${res.bands[2].luma} should not be polluted by stars`);
  assert.ok(res.bands[3].luma < 0.35, `star-suppressed LF luma ${res.bands[3].luma} should not be polluted by stars/gradient`);
});

test("CIE L*a*b* perceptual chroma ΔE weighs dark-sky color noise higher than bright-region color noise", () => {
  const makeChromaPatch = (base) => {
    const w = 160;
    const h = 160;
    const rgba = new Uint8ClampedArray(w * h * 4);
    const g = gaussianRng(19);
    for (let i = 0; i < w * h; ++i) {
      const c = g() * 0.014;
      const p = i * 4;
      rgba[p] = clamp8(base + c);
      rgba[p + 1] = clamp8(base - c * 0.45);
      rgba[p + 2] = clamp8(base + c * 0.55);
      rgba[p + 3] = 255;
    }
    return analyzeNoiseSpectrumFromRgba(rgba, w, h, 1);
  };

  const darkRes = makeChromaPatch(0.14);
  const brightRes = makeChromaPatch(0.68);
  assert.ok(darkRes && brightRes);
  assert.ok(
    darkRes.perceptualChromaDE > brightRes.perceptualChromaDE * 1.15,
    `expected dark perceptual chroma ΔE (${darkRes.perceptualChromaDE.toFixed(2)}) > bright (${brightRes.perceptualChromaDE.toFixed(2)})`,
  );
});

test("detects HF collapse ('over_denoised' plastic cliff) when 1-2px noise is wiped while mid-freq mottling remains", () => {
  const w = 192;
  const h = 192;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; ++y) {
    for (let x = 0; x < w; ++x) {
      const mottle = 0.022 * Math.sin((x / 16) * Math.PI * 2) * Math.cos((y / 16) * Math.PI * 2);
      const v = clamp8(0.18 + mottle);
      const p = (y * w + x) * 4;
      rgba[p] = v;
      rgba[p + 1] = v;
      rgba[p + 2] = v;
      rgba[p + 3] = 255;
    }
  }
  const res = analyzeNoiseSpectrumFromRgba(rgba, w, h, 1);
  assert.ok(res);
  assert.ok(res.hfMfRatio < 0.50, `expected HF/MF < 0.50, got ${res.hfMfRatio}`);
  assert.equal(res.verdict, "over_denoised");
});

test("classifies ultra-smooth near-zero grain cleanly as 'over_smooth' (info) instead of noisy red", () => {
  const w = 192;
  const h = 192;
  const rgba = new Uint8ClampedArray(w * h * 4);
  const g = gaussianRng(5);
  for (let i = 0; i < w * h; ++i) {
    const v = clamp8(0.16 + g() * 0.001);
    const p = i * 4;
    rgba[p] = v;
    rgba[p + 1] = v;
    rgba[p + 2] = v;
    rgba[p + 3] = 255;
  }
  const res = analyzeNoiseSpectrumFromRgba(rgba, w, h, 1);
  assert.ok(res);
  assert.equal(res.verdict, "over_smooth");
  assert.equal(res.tone, "info");
  assert.ok(res.subjectiveScore < 14, `expected smooth score < 14, got ${res.subjectiveScore}`);
});

test("detects mid/low-frequency chroma blotches in CIE L*a*b* ΔE space", () => {
  const w = 192;
  const h = 192;
  const rgba = new Uint8ClampedArray(w * h * 4);
  const g = gaussianRng(7);
  for (let y = 0; y < h; ++y) {
    for (let x = 0; x < w; ++x) {
      const wave = 0.022 * Math.sin((x / 20) * Math.PI * 2) * Math.sin((y / 20) * Math.PI * 2);
      const grain = g() * 0.005;
      const p = (y * w + x) * 4;
      rgba[p] = clamp8(0.18 + grain + wave);
      rgba[p + 1] = clamp8(0.18 + grain - wave * 0.45);
      rgba[p + 2] = clamp8(0.18 + grain + wave * 0.55);
      rgba[p + 3] = 255;
    }
  }
  const res = analyzeNoiseSpectrumFromRgba(rgba, w, h, 1);
  assert.ok(res);
  assert.equal(res.isColor, true);
  assert.ok(res.chromaLumaMidLow > 1.25, `expected Mid-LF C/L > 1.25, got ${res.chromaLumaMidLow}`);
  assert.equal(res.verdict, "chroma_blotch");
});

test("detects horizontal CMOS banding and diagonal walking noise via 2D structure tensor", () => {
  const w = 192;
  const h = 192;
  const makeDirectional = (fn) => {
    const rgba = new Uint8ClampedArray(w * h * 4);
    const g = gaussianRng(23);
    for (let y = 0; y < h; ++y) {
      for (let x = 0; x < w; ++x) {
        const v = clamp8(0.18 + fn(x, y) + g() * 0.005);
        const p = (y * w + x) * 4;
        rgba[p] = v;
        rgba[p + 1] = v;
        rgba[p + 2] = v;
        rgba[p + 3] = 255;
      }
    }
    return analyzeNoiseSpectrumFromRgba(rgba, w, h, 1);
  };

  const horiz = makeDirectional((_x, y) => 0.016 * Math.sin((y / 9) * Math.PI * 2));
  assert.ok(horiz);
  assert.equal(horiz.patternKind, "horizontal");
  assert.ok(horiz.patternAnisotropy >= 0.40);
  assert.equal(horiz.verdict, "banding");

  const diag = makeDirectional((x, y) => 0.016 * Math.sin(((x + y) / 11) * Math.PI * 2));
  assert.ok(diag);
  assert.equal(diag.patternKind, "diagonal");
  assert.ok(diag.patternAnisotropy >= 0.40);
  assert.equal(diag.verdict, "banding");
});

test("targets user ROI exclusively and scales effective pixel band labels when downsampled", () => {
  const w = 240;
  const h = 240;
  const rgba = new Uint8ClampedArray(w * h * 4);
  const g = gaussianRng(31);
  for (let y = 0; y < h; ++y) {
    for (let x = 0; x < w; ++x) {
      // Left half: smooth; right half: heavy noise
      const sig = x < w / 2 ? 0.002 : 0.036;
      const v = clamp8(0.18 + g() * sig);
      const p = (y * w + x) * 4;
      rgba[p] = v;
      rgba[p + 1] = v;
      rgba[p + 2] = v;
      rgba[p + 3] = 255;
    }
  }

  const smoothRoi = analyzeNoiseSpectrumFromRgba(rgba, w, h, 2.5, { x0: 8, y0: 8, w: 100, h: 200 });
  const noisyRoi = analyzeNoiseSpectrumFromRgba(rgba, w, h, 2.5, { x0: 132, y0: 8, w: 100, h: 200 });
  assert.ok(smoothRoi && noisyRoi);
  assert.equal(smoothRoi.regionSource, "roi");
  assert.equal(noisyRoi.regionSource, "roi");
  assert.ok(smoothRoi.bands[0].scalePx.startsWith("~"), `downsampled scalePx should indicate approximate source scale: ${smoothRoi.bands[0].scalePx}`);
  assert.ok(noisyRoi.subjectiveScore > smoothRoi.subjectiveScore + 35, `noisy ROI (${noisyRoi.subjectiveScore}) should score far higher than smooth ROI (${smoothRoi.subjectiveScore})`);
});

test("compareNoiseSpectra distinguishes selective sky denoise from blanket bright-detail destruction", () => {
  const w = 192;
  const h = 192;
  const makeFrame = (bgNoise, brightTex) => {
    const rgba = new Uint8ClampedArray(w * h * 4);
    const g = gaussianRng(101);
    for (let y = 0; y < h; ++y) {
      for (let x = 0; x < w; ++x) {
        const isBright = y >= h / 2;
        const p = (y * w + x) * 4;
        if (!isBright) {
          const n = g() * bgNoise;
          const v = clamp8(0.14 + n);
          rgba[p] = v; rgba[p + 1] = v; rgba[p + 2] = v; rgba[p + 3] = 255;
        } else {
          const tex = brightTex * ((x + y) % 2 === 0 ? 1 : -1);
          const v = clamp8(0.68 + tex);
          rgba[p] = v; rgba[p + 1] = v; rgba[p + 2] = v; rgba[p + 3] = 255;
        }
      }
    }
    return analyzeNoiseSpectrumFromRgba(rgba, w, h, 1);
  };

  const before = makeFrame(0.030, 0.040);
  const goodDenoise = makeFrame(0.010, 0.038);
  const badDenoise = makeFrame(0.010, 0.014);
  assert.ok(before && goodDenoise && badDenoise);

  const goodCmp = compareNoiseSpectra(goodDenoise, before);
  assert.equal(goodCmp.detailLossWarn, false);
  assert.equal(goodCmp.tone, "good");

  const badCmp = compareNoiseSpectra(badDenoise, before);
  assert.equal(badCmp.detailLossWarn, true);
  assert.equal(badCmp.tone, "bad");
});
