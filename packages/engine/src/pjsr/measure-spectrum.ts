/**
 * Pure ES5-compatible PixInsight PJSR builders for perceptual quantitative diagnostics:
 *  - noiseSpectrumScript: 4-scale CIE L*a*b* A Trous wavelet spatial frequency spectrum
 *    (1-3px fine grain, 4-12px micro-texture, 16-48px mid-scale dark-pits/mottle, >64px LF gradient)
 *    with star suppression, luma vs chroma separation, per-band negative skewness & dark-pit fraction,
 *    and optional baselineViewId before/after band retention (>35% 4-12px drop -> over-smoothing alert).
 *  - colorSpectrumScript: 12-sector (30 deg) astro hue/saturation/lightness distribution over signal
 *    pixels + perceptual colorimetry (Muddy-Chroma Index, C*(L*) highlight washout curve,
 *    hue discontinuity / banding rate ∇h°) + optional disk reference image (.jpg/.png/.tif) spectral diff.
 */

export function noiseSpectrumScript(
  viewId: string,
  rect: [number, number, number, number] | null = null,
  baselineViewId: string | null = null,
): string {
  return `(function(){
  var v = View.viewById(${JSON.stringify(viewId)});
  if (!v || v.isNull) return JSON.stringify({ error: "View not found: " + ${JSON.stringify(viewId)} });
  var baseId = ${JSON.stringify(baselineViewId)};
  var bv = null;
  if (baseId) {
    bv = View.viewById(baseId);
    if (!bv || bv.isNull) return JSON.stringify({ error: "Baseline view not found: " + baseId });
  }
  var img = v.image;
  var w = img.width, h = img.height, isColor = !!img.isColor;
  if (bv && (bv.image.width !== w || bv.image.height !== h)) {
    return JSON.stringify({ error: "Baseline view dimensions (" + bv.image.width + "x" + bv.image.height + ") do not match target (" + w + "x" + h + ")" });
  }
  var reqRect = ${JSON.stringify(rect)};

  var x0 = 0, y0 = 0, x1 = w, y1 = h;
  if (reqRect && reqRect.length === 4) {
    x0 = Math.max(0, Math.min(w - 1, Math.round(reqRect[0])));
    y0 = Math.max(0, Math.min(h - 1, Math.round(reqRect[1])));
    x1 = Math.max(x0 + 1, Math.min(w, Math.round(reqRect[2])));
    y1 = Math.max(y0 + 1, Math.min(h, Math.round(reqRect[3])));
  }

  var pw = x1 - x0, ph = y1 - y0;
  var regionSource = reqRect ? "roi" : "auto";
  if (!reqRect && (w > 420 || h > 420)) {
    var mx = Math.floor(w * 0.08), my = Math.floor(h * 0.08);
    var tileW = Math.min(320, Math.max(128, Math.floor((w - 2 * mx) / 3)));
    var tileH = Math.min(320, Math.max(128, Math.floor((h - 2 * my) / 3)));
    var bestScore = 1e18, bestX = mx, bestY = my;
    img.pushSelections();
    try {
      for (var gy = 0; gy < 3; ++gy) {
        var cy = my + Math.floor(((h - 2 * my - tileH) * gy) / 2);
        for (var gx = 0; gx < 3; ++gx) {
          var cx = mx + Math.floor(((w - 2 * mx - tileW) * gx) / 2);
          img.selectedRect = new Rect(cx, cy, cx + tileW, cy + tileH);
          img.selectedChannel = isColor ? 1 : 0;
          var medT = img.median();
          var madT = img.MAD();
          var score = medT + 2.0 * madT;
          if (medT > 1e-5 && score < bestScore) {
            bestScore = score; bestX = cx; bestY = cy;
          }
        }
      }
    } finally {
      img.popSelections();
    }
    x0 = bestX; y0 = bestY; x1 = bestX + tileW; y1 = bestY + tileH;
    pw = tileW; ph = tileH;
  } else if (pw > 384 || ph > 384) {
    var cxm = Math.floor((x0 + x1) / 2), cym = Math.floor((y0 + y1) / 2);
    pw = Math.min(384, pw); ph = Math.min(384, ph);
    x0 = Math.max(0, cxm - Math.floor(pw / 2));
    y0 = Math.max(0, cym - Math.floor(ph / 2));
    x1 = x0 + pw; y1 = y0 + ph;
  }
  if (pw < 32 || ph < 32) return JSON.stringify({ error: "Patch too small for multiscale noise_spectrum (" + pw + "x" + ph + ")" });

  function mtf(x, m) {
    if (x <= 0) return 0; if (x >= 1) return 1;
    return ((m - 1) * x) / (((2 * m - 1) * x) - m);
  }
  function srgbToLin(s) { return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); }
  function labF(t) { return t > 0.0088564516 ? Math.pow(t, 1 / 3) : 7.787037037 * t + 16 / 116; }
  function medianArr(vals) {
    if (!vals.length) return 0;
    vals.sort(function(a, b) { return a - b; });
    return vals[vals.length >> 1];
  }
  function b3Smooth(src, tmp, dst, step) {
    var s1 = step, s2 = step * 2, maxX = pw - 1, maxY = ph - 1;
    for (var y = 0; y < ph; ++y) {
      var r = y * pw;
      for (var x = 0; x < pw; ++x) {
        var xm2 = x >= s2 ? x - s2 : 0, xm1 = x >= s1 ? x - s1 : 0;
        var xp1 = x + s1 <= maxX ? x + s1 : maxX, xp2 = x + s2 <= maxX ? x + s2 : maxX;
        tmp[r + x] = (src[r + xm2] + 4 * src[r + xm1] + 6 * src[r + x] + 4 * src[r + xp1] + src[r + xp2]) * 0.0625;
      }
    }
    for (var y = 0; y < ph; ++y) {
      var ym2 = (y >= s2 ? y - s2 : 0) * pw, ym1 = (y >= s1 ? y - s1 : 0) * pw, ry = y * pw;
      var yp1 = (y + s1 <= maxY ? y + s1 : maxY) * pw, yp2 = (y + s2 <= maxY ? y + s2 : maxY) * pw;
      for (var x = 0; x < pw; ++x) {
        dst[ry + x] = (tmp[ym2 + x] + 4 * tmp[ym1 + x] + 6 * tmp[ry + x] + 4 * tmp[yp1 + x] + tmp[yp2 + x]) * 0.0625;
      }
    }
  }

  function calibrateImage(targetImg) {
    var col = !!targetImg.isColor;
    targetImg.pushSelections();
    var gMed = 0, gMad = 0;
    try {
      targetImg.resetSelections();
      targetImg.selectedChannel = col ? 1 : 0;
      gMed = targetImg.median();
      gMad = targetImg.MAD();
    } finally {
      targetImg.popSelections();
    }
    var lin = gMed < 0.08;
    var c0 = 0, m = 0.5;
    if (lin && gMad > 1e-7) {
      c0 = Math.max(0, Math.min(1, gMed - 2.8 * 1.4826 * gMad));
      var xn = Math.max(1e-5, Math.min(0.9999, (gMed - c0) / Math.max(1e-7, 1 - c0)));
      var tb = 0.22;
      var den = 2 * tb * xn - tb - xn;
      m = Math.abs(den) > 1e-9 ? Math.max(1e-5, Math.min(0.9999, (xn * (tb - 1)) / den)) : 0.5;
    }
    return { isColor: col, isLinear: lin, c0: c0, m: m };
  }

  function analyzePatch(targetImg, cal) {
    var col = cal.isColor, lin = cal.isLinear, c0 = cal.c0, m = cal.m;
    function toDisplay(val) {
      var c = val < 0 ? 0 : (val > 1 ? 1 : val);
      if (!lin) return c;
      var nv = (c - c0) / Math.max(1e-7, 1 - c0);
      return mtf(nv < 0 ? 0 : (nv > 1 ? 1 : nv), m);
    }
    var n = pw * ph;
    var l0 = new Float32Array(n);
    var a0 = col ? new Float32Array(n) : null;
    var b0 = col ? new Float32Array(n) : null;
    for (var py = 0; py < ph; ++py) {
      var row = py * pw;
      var iy = y0 + py;
      for (var px = 0; px < pw; ++px) {
        var ix = x0 + px;
        var idx = row + px;
        if (col) {
          var rl = srgbToLin(toDisplay(targetImg.sample(ix, iy, 0)));
          var gl = srgbToLin(toDisplay(targetImg.sample(ix, iy, 1)));
          var bl = srgbToLin(toDisplay(targetImg.sample(ix, iy, 2)));
          var Y = 0.2126729 * rl + 0.7151522 * gl + 0.0721750 * bl;
          var fy = labF(Y);
          l0[idx] = 116 * fy - 16;
          var X = (0.4124564 * rl + 0.3575761 * gl + 0.1804375 * bl) / 0.95047;
          var Z = (0.0193339 * rl + 0.1191920 * gl + 0.9503041 * bl) / 1.08883;
          a0[idx] = 500 * (labF(X) - fy);
          b0[idx] = 200 * (fy - labF(Z));
        } else {
          var Ym = srgbToLin(toDisplay(targetImg.sample(ix, iy, 0)));
          l0[idx] = 116 * labF(Ym) - 16;
        }
      }
    }

    var tmp = new Float32Array(n);
    var l1 = new Float32Array(n), l2 = new Float32Array(n), l3 = new Float32Array(n), l4 = new Float32Array(n);
    b3Smooth(l0, tmp, l1, 1);
    b3Smooth(l1, tmp, l2, 3);

    var spikeVals = [];
    for (var i = 0; i < n; i += 4) spikeVals.push(l0[i] - l2[i]);
    var medSp = medianArr(spikeVals);
    var devSp = [];
    for (var i = 0; i < spikeVals.length; ++i) devSp.push(Math.abs(spikeVals[i] - medSp));
    var sigSp = Math.max(0.8, medianArr(devSp) * 1.4826);
    var cutSp = medSp + Math.max(3.5, 4.0 * sigSp);
    var mask = new Uint8Array(n);
    var lClean = new Float32Array(l0);
    var aClean = col ? new Float32Array(a0) : null;
    var bClean = col ? new Float32Array(b0) : null;
    for (var i = 0; i < n; ++i) {
      if ((l0[i] - l2[i]) > cutSp || l0[i] > 88) {
        mask[i] = 1;
        lClean[i] = l2[i];
      }
    }
    var maskD = new Uint8Array(n);
    for (var y = 2; y < ph - 2; ++y) {
      var ry = y * pw;
      for (var x = 2; x < pw - 2; ++x) {
        if (mask[ry + x]) {
          for (var dy = -2; dy <= 2; ++dy) for (var dx = -2; dx <= 2; ++dx) maskD[(y + dy) * pw + (x + dx)] = 1;
        }
      }
    }
    var cl1 = new Float32Array(n), cl2 = new Float32Array(n);
    b3Smooth(lClean, tmp, cl1, 1);
    b3Smooth(cl1, tmp, cl2, 3);
    b3Smooth(cl2, tmp, l3, 10);
    b3Smooth(l3, tmp, l4, 24);

    var a1 = null, a2 = null, a3 = null, a4 = null, b1 = null, b2 = null, b3 = null, b4 = null;
    if (col) {
      a1 = new Float32Array(n); a2 = new Float32Array(n); a3 = new Float32Array(n); a4 = new Float32Array(n);
      b1 = new Float32Array(n); b2 = new Float32Array(n); b3 = new Float32Array(n); b4 = new Float32Array(n);
      b3Smooth(a0, tmp, a1, 1); b3Smooth(a1, tmp, a2, 3);
      b3Smooth(b0, tmp, b1, 1); b3Smooth(b1, tmp, b2, 3);
      for (var i = 0; i < n; ++i) {
        if (maskD[i]) { aClean[i] = a2[i]; bClean[i] = b2[i]; }
      }
      var ca1 = new Float32Array(n), ca2 = new Float32Array(n), cb1 = new Float32Array(n), cb2 = new Float32Array(n);
      b3Smooth(aClean, tmp, ca1, 1); b3Smooth(ca1, tmp, ca2, 3); b3Smooth(ca2, tmp, a3, 10); b3Smooth(a3, tmp, a4, 24);
      b3Smooth(bClean, tmp, cb1, 1); b3Smooth(cb1, tmp, cb2, 3); b3Smooth(cb2, tmp, b3, 10); b3Smooth(b3, tmp, b4, 24);
    }

    var bandMeta = [
      { key: "hf", scale: "1-3px", label: "Fine grain", lp: [l0, l1], ap: col ? [a0, a1] : null, bp: col ? [b0, b1] : null, margin: 4 },
      { key: "shf", scale: "4-12px", label: "Micro-texture", lp: [l1, l2], ap: col ? [a1, a2] : null, bp: col ? [b1, b2] : null, margin: 8 },
      { key: "mf", scale: "16-48px", label: "Mid-scale mottle / dark-pits", lp: [cl2, l3], ap: col ? [a2, a3] : null, bp: col ? [b2, b3] : null, margin: 22 },
      { key: "lf", scale: ">64px", label: "Large-scale gradient", lp: [l3, l4], ap: col ? [a3, a4] : null, bp: col ? [b3, b4] : null, margin: 36 }
    ];

    var bands = [];
    for (var bi = 0; bi < bandMeta.length; ++bi) {
      var bm = bandMeta[bi];
      var mrg = Math.min(Math.floor(Math.min(pw, ph) * 0.25), bm.margin);
      var lSigned = [], lAbs = [], cSamples = [], negSamples = [];
      var sumL = 0;
      for (var py = mrg; py < ph - mrg; py += 2) {
        var ry = py * pw;
        for (var px = mrg; px < pw - mrg; px += 2) {
          var idx = ry + px;
          if (maskD[idx]) continue;
          var dl = bm.lp[0][idx] - bm.lp[1][idx];
          lSigned.push(dl);
          sumL += dl;
          lAbs.push(Math.abs(dl));
          if (dl < 0) negSamples.push(-dl);
          if (bm.ap && bm.bp) {
            var da = bm.ap[0][idx] - bm.ap[1][idx];
            var db = bm.bp[0][idx] - bm.bp[1][idx];
            cSamples.push(Math.sqrt(da * da + db * db));
          }
        }
      }
      var lumaDE = Number((medianArr(lAbs) * 1.4826).toFixed(4));
      var chromaDE = col ? Number((medianArr(cSamples) * 1.4826).toFixed(4)) : 0;
      var totalDE = Number(Math.sqrt(lumaDE * lumaDE + chromaDE * chromaDE).toFixed(4));
      var darkDipP90 = 0;
      if (negSamples.length > 16) {
        negSamples.sort(function(a, b) { return a - b; });
        darkDipP90 = Number(negSamples[Math.floor(negSamples.length * 0.90)].toFixed(4));
      }
      var cntL = lSigned.length;
      var skewness = 0, darkPitFracPct = 0;
      if (cntL > 16) {
        var meanL = sumL / cntL;
        var m2 = 0, m3 = 0, deepNeg = 0;
        var pitThresh = -Math.max(0.4, 2.0 * lumaDE);
        for (var si = 0; si < cntL; ++si) {
          var d = lSigned[si] - meanL;
          var d2 = d * d;
          m2 += d2;
          m3 += d2 * d;
          if (lSigned[si] < pitThresh) deepNeg++;
        }
        var stdL = Math.sqrt(m2 / cntL);
        if (stdL > 1e-6) skewness = Number(((m3 / cntL) / (stdL * stdL * stdL)).toFixed(3));
        darkPitFracPct = Number(((deepNeg * 100.0) / cntL).toFixed(2));
      }
      bands.push({
        key: bm.key,
        scale: bm.scale,
        label: bm.label,
        lumaDeltaE: lumaDE,
        chromaDeltaE: chromaDE,
        totalDeltaE: totalDE,
        darkDipP90: darkDipP90,
        skewness: skewness,
        darkPitFractionPct: darkPitFracPct
      });
    }
    return bands;
  }

  // When comparing baseline vs candidate, use the SAME display MTF calibration (from baseline if present)
  // so band retention ratios reflect true pixel changes rather than STF drift!
  var cal = bv ? calibrateImage(bv.image) : calibrateImage(img);
  var bands = analyzePatch(img, cal);

  var hfL = bands[0].lumaDeltaE, mfL = bands[2].lumaDeltaE, mfC = bands[2].chromaDeltaE;
  var mfToHfRatio = Number((mfL / Math.max(0.15, hfL)).toFixed(3));
  var chromaToLumaMf = Number((mfC / Math.max(0.15, mfL)).toFixed(3));
  var overSmoothedRisk = hfL < 0.35 && (mfL > 0.75 || bands[1].lumaDeltaE > 0.6);
  var darkPitRisk = (mfL > 1.35 && mfToHfRatio > 1.15) || bands[2].darkDipP90 > 2.8;
  var chromaBlotchRisk = isColor && mfC > 1.4 && chromaToLumaMf > 1.1;

  var retention = null;
  var warnings = [];
  if (bv) {
    var baseBands = analyzePatch(bv.image, cal);
    var retBands = [];
    for (var ri = 0; ri < bands.length; ++ri) {
      var bb = baseBands[ri], cb = bands[ri];
      var lRet = Number((cb.lumaDeltaE / Math.max(0.05, bb.lumaDeltaE)).toFixed(3));
      var cRet = isColor ? Number((cb.chromaDeltaE / Math.max(0.05, bb.chromaDeltaE)).toFixed(3)) : 1.0;
      retBands.push({
        key: cb.key,
        scale: cb.scale,
        baselineLumaDeltaE: bb.lumaDeltaE,
        candidateLumaDeltaE: cb.lumaDeltaE,
        lumaRetentionRatio: lRet,
        chromaRetentionRatio: cRet,
        deltaPct: Number(((lRet - 1.0) * 100.0).toFixed(1))
      });
    }
    var texDropPct = Number(((1.0 - retBands[1].lumaRetentionRatio) * 100.0).toFixed(1));
    var hfRedPct = Number(((1.0 - retBands[0].lumaRetentionRatio) * 100.0).toFixed(1));
    var mfChgPct = retBands[2].deltaPct;
    var overSmoothByRet = texDropPct > 35.0;
    if (overSmoothByRet) {
      overSmoothedRisk = true;
      warnings.push("Over-smoothing alert: 4-12px micro-texture dropped by " + texDropPct + "% (>35% threshold) relative to '" + baseId + "'");
    }
    retention = {
      baselineViewId: baseId,
      hfNoiseReductionPct: hfRedPct,
      textureDropPct: texDropPct,
      midPitChangePct: mfChgPct,
      overSmoothingAlert: overSmoothByRet,
      bands: retBands
    };
  }

  var verdict = "balanced";
  if (darkPitRisk) {
    verdict = "mottled-dark-pits";
    warnings.push("Elevated 16-48px mid-scale dark-pit/mottle energy (lumaDeltaE=" + mfL + ", mf/hf=" + mfToHfRatio + ", darkDipP90=" + bands[2].darkDipP90 + ")");
  }
  if (overSmoothedRisk) {
    if (verdict === "balanced") verdict = "over-smoothed";
    if (!retention || !retention.overSmoothingAlert) {
      warnings.push("Possible plastic/waxy over-smoothing: 1-3px fine grain (" + hfL + ") is suppressed far below mid-scale energy (" + mfL + ")");
    }
  }
  if (chromaBlotchRisk) {
    if (verdict === "balanced") verdict = "chroma-blotchy";
    warnings.push("Mid-scale 16-48px chrominance blotches detected (chromaDeltaE=" + mfC + ")");
  }
  if (verdict === "balanced" && hfL > 2.4) {
    verdict = "noisy";
    warnings.push("High 1-3px fine luminance noise (lumaDeltaE=" + hfL + ")");
  }

  var result = {
    viewId: ${JSON.stringify(viewId)},
    regionSource: regionSource,
    sampleRect: [x0, y0, x1, y1],
    isColor: isColor,
    inputAssumedLinear: cal.isLinear,
    bands: bands,
    mfToHfRatio: mfToHfRatio,
    chromaToLumaMf: chromaToLumaMf,
    darkPitRisk: darkPitRisk,
    overSmoothedRisk: overSmoothedRisk,
    chromaBlotchRisk: chromaBlotchRisk,
    verdict: verdict,
    warnings: warnings
  };
  if (retention) result.retention = retention;
  return JSON.stringify(result);
})()`;
}

export function colorSpectrumScript(
  viewId: string,
  options: {
    rect?: [number, number, number, number] | null;
    referencePath?: string | null;
    includeBackground?: boolean;
    targetSamples?: number;
  } = {},
): string {
  return `(function(){
  var v = View.viewById(${JSON.stringify(viewId)});
  if (!v || v.isNull) return JSON.stringify({ error: "View not found: " + ${JSON.stringify(viewId)} });
  var img = v.image;
  if (!img.isColor || img.numberOfChannels < 3) {
    return JSON.stringify({ error: "color_spectrum requires a 3-channel RGB image" });
  }
  var reqRect = ${JSON.stringify(options.rect ?? null)};
  var refPath = ${JSON.stringify(options.referencePath ?? null)};
  var includeBg = ${JSON.stringify(Boolean(options.includeBackground))};
  var targetSamples = ${JSON.stringify(options.targetSamples ?? 120000)};

  var SECTORS = [
    { index: 0, range: "0-30", name: "Red / Ha" },
    { index: 1, range: "30-60", name: "Orange / Gold" },
    { index: 2, range: "60-90", name: "Amber / Yellow" },
    { index: 3, range: "90-120", name: "Yellow-Green" },
    { index: 4, range: "120-150", name: "Green" },
    { index: 5, range: "150-180", name: "Emerald / Teal" },
    { index: 6, range: "180-210", name: "Cyan / OIII" },
    { index: 7, range: "210-240", name: "Azure / Blue" },
    { index: 8, range: "240-270", name: "Indigo" },
    { index: 9, range: "270-300", name: "Violet / Purple" },
    { index: 10, range: "300-330", name: "Magenta" },
    { index: 11, range: "330-360", name: "Crimson-Rose" }
  ];
  var L_BUCKETS = [
    { range: "0-15", lo: 0, hi: 15 },
    { range: "15-30", lo: 15, hi: 30 },
    { range: "30-50", lo: 30, hi: 50 },
    { range: "50-70", lo: 50, hi: 70 },
    { range: "70-85", lo: 70, hi: 85 },
    { range: "85-100", lo: 85, hi: 101 }
  ];

  function srgbToLin(s) { return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); }
  function labF(t) { return t > 0.0088564516 ? Math.pow(t, 1 / 3) : 7.787037037 * t + 16 / 116; }
  function rgbToLabLC(r, g, b) {
    var rl = srgbToLin(r), gl = srgbToLin(g), bl = srgbToLin(b);
    var Y = 0.2126729 * rl + 0.7151522 * gl + 0.0721750 * bl;
    var fy = labF(Y);
    var L = 116 * fy - 16;
    var X = (0.4124564 * rl + 0.3575761 * gl + 0.1804375 * bl) / 0.95047;
    var Z = (0.0193339 * rl + 0.1191920 * gl + 0.9503041 * bl) / 1.08883;
    var a = 500 * (labF(X) - fy);
    var bb = 200 * (fy - labF(Z));
    return [L, Math.sqrt(a * a + bb * bb)];
  }
  function rgbToHsl(r, g, b) {
    var mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
    var mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
    var l = 0.5 * (mx + mn);
    var d = mx - mn;
    if (d <= 1e-6) return [0, 0, l];
    var s = l > 0.5 ? d / Math.max(1e-6, 2 - mx - mn) : d / Math.max(1e-6, mx + mn);
    var h;
    if (mx === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
    else if (mx === g) h = ((b - r) / d + 2) * 60;
    else h = ((r - g) / d + 4) * 60;
    return [((h % 360) + 360) % 360, s, l];
  }
  function medianArr(a) {
    if (!a.length) return 0;
    a.sort(function(x, y) { return x - y; });
    return a[a.length >> 1];
  }
  function percentileArr(a, p) {
    if (!a.length) return 0;
    a.sort(function(x, y) { return x - y; });
    return a[Math.min(a.length - 1, Math.floor(a.length * p))];
  }

  function analyzeRgbSampler(width, height, x0, y0, x1, y1, sampleFn) {
    var area = Math.max(1, (x1 - x0) * (y1 - y0));
    var stride = Math.max(1, Math.floor(Math.sqrt(area / targetSamples)));
    var gw = Math.ceil((x1 - x0) / stride);
    var gh = Math.ceil((y1 - y0) / stride);
    var nTotal = gw * gh;
    var rawR = new Float32Array(nTotal);
    var rawG = new Float32Array(nTotal);
    var rawB = new Float32Array(nTotal);
    var lums = new Float32Array(nTotal);
    var lumCopy = [];
    var idx = 0;
    for (var gy = 0; gy < gh; ++gy) {
      var py = y0 + gy * stride;
      for (var gx = 0; gx < gw; ++gx) {
        var px = x0 + gx * stride;
        var rgb = sampleFn(px, py);
        var r = rgb[0] < 0 ? 0 : (rgb[0] > 1 ? 1 : rgb[0]);
        var g = rgb[1] < 0 ? 0 : (rgb[1] > 1 ? 1 : rgb[1]);
        var b = rgb[2] < 0 ? 0 : (rgb[2] > 1 ? 1 : rgb[2]);
        rawR[idx] = r; rawG[idx] = g; rawB[idx] = b;
        var lm = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        lums[idx] = lm;
        if ((idx & 1) === 0) lumCopy.push(lm);
        idx++;
      }
    }
    var lumSorted = lumCopy.sort(function(a, b) { return a - b; });
    var bgMed = lumSorted.length ? lumSorted[lumSorted.length >> 1] : 0;
    var bgDevs = [];
    for (var i = 0; i < lumSorted.length; i += 2) bgDevs.push(Math.abs(lumSorted[i] - bgMed));
    var bgMad = medianArr(bgDevs) * 1.4826;
    var sigCut = includeBg ? 0.0 : Math.min(0.45, bgMed + Math.max(1.2 * bgMad, 0.025));

    var secCounts = [], secSats = [], secLums = [];
    for (var k = 0; k < 12; ++k) { secCounts.push(0); secSats.push([]); secLums.push([]); }
    var lbCounts = [], lbC = [], lbS = [];
    for (var b = 0; b < L_BUCKETS.length; ++b) { lbCounts.push(0); lbC.push([]); lbS.push([]); }

    var hueGrid = new Float32Array(nTotal);
    var chromFlag = new Uint8Array(nTotal);
    var sigTotal = 0, chromTotal = 0, achromTotal = 0, hiTotal = 0, hiBleach = 0;
    var midDarkTotal = 0, muddyCount = 0;
    var allSats = [], allLums = [];

    for (var i = 0; i < nTotal; ++i) {
      var lm = lums[i];
      if (lm < sigCut) continue;
      sigTotal++;
      var r = rawR[i], g = rawG[i], b = rawB[i];
      var hsl = rgbToHsl(r, g, b);
      var h = hsl[0], s = hsl[1], l = hsl[2];
      var lab = rgbToLabLC(r, g, b);
      var Lstar = lab[0], Cstar = lab[1];
      allSats.push(s); allLums.push(l);

      // L* bucket for C*(L*) highlight washout curve
      for (var bi = 0; bi < L_BUCKETS.length; ++bi) {
        if (Lstar >= L_BUCKETS[bi].lo && Lstar < L_BUCKETS[bi].hi) {
          lbCounts[bi]++;
          lbC[bi].push(Cstar);
          lbS[bi].push(s);
          break;
        }
      }
      // Muddy-Chroma Index: mid-dark L* [15..45] in yellow-brown / olive / murky-green [25..155 deg] with low purity
      if (Lstar >= 15 && Lstar <= 45) {
        midDarkTotal++;
        if (h >= 25 && h <= 155 && s >= 0.06 && s <= 0.42 && Cstar < 28) {
          muddyCount++;
        }
      }
      if (l >= 0.78) {
        hiTotal++;
        if (s < 0.12) hiBleach++;
      }
      if (s >= 0.15 && l >= 0.10 && l <= 0.90) {
        hueGrid[i] = h;
        chromFlag[i] = 1;
      }
      if (s < 0.10) {
        achromTotal++;
        continue;
      }
      chromTotal++;
      var bin = Math.min(11, Math.floor(h / 30));
      secCounts[bin]++;
      secSats[bin].push(s);
      secLums[bin].push(l);
    }

    // Hue discontinuity / color-mask banding rate (∇h° across adjacent sampled pixels)
    var hueSteps = [];
    var edgePairs = 0, cliffPairs = 0;
    for (var gy = 0; gy < gh; ++gy) {
      var row = gy * gw;
      for (var gx = 0; gx < gw; ++gx) {
        var i0 = row + gx;
        if (!chromFlag[i0]) continue;
        var h0 = hueGrid[i0];
        if (gx + 1 < gw && chromFlag[i0 + 1]) {
          var dh = Math.abs(hueGrid[i0 + 1] - h0);
          if (dh > 180) dh = 360 - dh;
          edgePairs++;
          if (dh > 35) cliffPairs++;
          if ((edgePairs & 1) === 0) hueSteps.push(dh);
        }
        if (gy + 1 < gh && chromFlag[i0 + gw]) {
          var dh2 = Math.abs(hueGrid[i0 + gw] - h0);
          if (dh2 > 180) dh2 = 360 - dh2;
          edgePairs++;
          if (dh2 > 35) cliffPairs++;
          if ((edgePairs & 1) === 0) hueSteps.push(dh2);
        }
      }
    }
    var hueDiscontinuityPct = edgePairs > 0 ? Number(((cliffPairs * 100.0) / edgePairs).toFixed(2)) : 0;
    var p95HueStepDeg = hueSteps.length > 16 ? Number(percentileArr(hueSteps, 0.95).toFixed(2)) : 0;

    var sectors = [];
    var emptyHues = [];
    for (var k = 0; k < 12; ++k) {
      var pct = chromTotal > 0 ? Number(((secCounts[k] * 100) / chromTotal).toFixed(2)) : 0;
      var mSat = Number(medianArr(secSats[k]).toFixed(3));
      var mLum = Number(medianArr(secLums[k]).toFixed(3));
      if (pct < 0.5) emptyHues.push(SECTORS[k].name + " (" + SECTORS[k].range + " deg)");
      sectors.push({
        index: k,
        rangeDeg: SECTORS[k].range,
        name: SECTORS[k].name,
        pixelPct: pct,
        medianSat: mSat,
        medianLum: mLum
      });
    }
    var chromaCurve = [];
    for (var bi = 0; bi < L_BUCKETS.length; ++bi) {
      chromaCurve.push({
        rangeL: L_BUCKETS[bi].range,
        pixelPct: sigTotal > 0 ? Number(((lbCounts[bi] * 100.0) / sigTotal).toFixed(2)) : 0,
        medianC: Number(medianArr(lbC[bi]).toFixed(2)),
        medianSat: Number(medianArr(lbS[bi]).toFixed(3))
      });
    }
    var midC = Math.max(chromaCurve[2].medianC, chromaCurve[3].medianC);
    var hiBucket = chromaCurve[4].pixelPct >= 0.5 ? chromaCurve[4] : (chromaCurve[5].pixelPct >= 0.5 ? chromaCurve[5] : null);
    var highlightWashoutRatio = (hiBucket && midC >= 6.0) ? Number((hiBucket.medianC / midC).toFixed(3)) : null;
    var muddyChromaIndexPct = midDarkTotal > 0 ? Number(((muddyCount * 100.0) / midDarkTotal).toFixed(2)) : 0;

    var sortedDom = sectors.slice().sort(function(a, b) { return b.pixelPct - a.pixelPct; });
    var dominantHues = [];
    for (var d = 0; d < Math.min(3, sortedDom.length); ++d) {
      if (sortedDom[d].pixelPct >= 1.0) dominantHues.push(sortedDom[d].name + " (" + sortedDom[d].pixelPct + "%)");
    }

    var colorWarnings = [];
    if (muddyChromaIndexPct > 18.0) {
      colorWarnings.push("Elevated Muddy-Chroma Index (" + muddyChromaIndexPct + "% of mid-dark L* 15-45 pixels sit in murky low-purity yellow-brown/olive)");
    }
    if (highlightWashoutRatio !== null && highlightWashoutRatio < 0.55) {
      colorWarnings.push("Highlight chroma washout: bright ridges (L* " + hiBucket.rangeL + ") retain only " + Math.round(highlightWashoutRatio * 100) + "% of midtone C*");
    }
    if (hueDiscontinuityPct > 8.0) {
      colorWarnings.push("Hue discontinuity/banding detected (" + hueDiscontinuityPct + "% of chromatic edges jump >35 deg; p95 step=" + p95HueStepDeg + " deg)");
    }

    return {
      samples: nTotal,
      signalSamples: sigTotal,
      signalThresholdLum: Number(sigCut.toFixed(4)),
      chromaticPctOfSignal: sigTotal > 0 ? Number(((chromTotal * 100) / sigTotal).toFixed(2)) : 0,
      achromaticPctOfSignal: sigTotal > 0 ? Number(((achromTotal * 100) / sigTotal).toFixed(2)) : 0,
      highlightBleachPct: hiTotal > 0 ? Number(((hiBleach * 100) / hiTotal).toFixed(2)) : 0,
      muddyChromaIndexPct: muddyChromaIndexPct,
      highlightWashoutRatio: highlightWashoutRatio,
      hueDiscontinuityPct: hueDiscontinuityPct,
      p95HueStepDeg: p95HueStepDeg,
      overallMedianSat: Number(medianArr(allSats).toFixed(3)),
      overallMedianLum: Number(medianArr(allLums).toFixed(3)),
      dominantHues: dominantHues,
      emptyHues: emptyHues,
      chromaByLuminance: chromaCurve,
      warnings: colorWarnings,
      sectors: sectors
    };
  }

  var x0 = 0, y0 = 0, x1 = img.width, y1 = img.height;
  if (reqRect && reqRect.length === 4) {
    x0 = Math.max(0, Math.min(img.width - 1, Math.round(reqRect[0])));
    y0 = Math.max(0, Math.min(img.height - 1, Math.round(reqRect[1])));
    x1 = Math.max(x0 + 1, Math.min(img.width, Math.round(reqRect[2])));
    y1 = Math.max(y0 + 1, Math.min(img.height, Math.round(reqRect[3])));
  }

  var primary = analyzeRgbSampler(img.width, img.height, x0, y0, x1, y1, function(px, py) {
    return [img.sample(px, py, 0), img.sample(px, py, 1), img.sample(px, py, 2)];
  });

  var out = {
    viewId: ${JSON.stringify(viewId)},
    rect: [x0, y0, x1, y1],
    samples: primary.samples,
    signalSamples: primary.signalSamples,
    signalThresholdLum: primary.signalThresholdLum,
    chromaticPctOfSignal: primary.chromaticPctOfSignal,
    achromaticPctOfSignal: primary.achromaticPctOfSignal,
    highlightBleachPct: primary.highlightBleachPct,
    muddyChromaIndexPct: primary.muddyChromaIndexPct,
    highlightWashoutRatio: primary.highlightWashoutRatio,
    hueDiscontinuityPct: primary.hueDiscontinuityPct,
    p95HueStepDeg: primary.p95HueStepDeg,
    overallMedianSat: primary.overallMedianSat,
    overallMedianLum: primary.overallMedianLum,
    dominantHues: primary.dominantHues,
    emptyHues: primary.emptyHues,
    chromaByLuminance: primary.chromaByLuminance,
    warnings: primary.warnings,
    sectors: primary.sectors
  };

  if (refPath) {
    if (!File.exists(refPath)) throw new Error("Reference image not found: " + refPath);
    var refBmp = new Bitmap(refPath);
    if (!refBmp || refBmp.width < 4 || refBmp.height < 4) {
      throw new Error("Could not decode reference image via Bitmap: " + refPath);
    }
    var refSpec = analyzeRgbSampler(refBmp.width, refBmp.height, 0, 0, refBmp.width, refBmp.height, function(px, py) {
      var argb = refBmp.pixel(px, py);
      return [((argb >>> 16) & 255) / 255, ((argb >>> 8) & 255) / 255, (argb & 255) / 255];
    });
    var diffSectors = [];
    var l1 = 0;
    for (var k = 0; k < 12; ++k) {
      var a = primary.sectors[k], b = refSpec.sectors[k];
      var dp = Number((a.pixelPct - b.pixelPct).toFixed(2));
      var ds = Number((a.medianSat - b.medianSat).toFixed(3));
      var dl = Number((a.medianLum - b.medianLum).toFixed(3));
      l1 += Math.abs(dp);
      diffSectors.push({
        rangeDeg: a.rangeDeg, name: a.name,
        viewPct: a.pixelPct, refPct: b.pixelPct, deltaPct: dp,
        viewSat: a.medianSat, refSat: b.medianSat, deltaSat: ds,
        viewLum: a.medianLum, refLum: b.medianLum, deltaLum: dl
      });
    }
    var byMissing = diffSectors.slice().sort(function(x, y) { return x.deltaPct - y.deltaPct; });
    var byExcess = diffSectors.slice().sort(function(x, y) { return y.deltaPct - x.deltaPct; });
    var missingList = [], excessList = [];
    for (var i = 0; i < 3; ++i) {
      if (byMissing[i].deltaPct <= -2.0) missingList.push(byMissing[i].name + " (" + byMissing[i].deltaPct + "%)");
      if (byExcess[i].deltaPct >= 2.0) excessList.push(byExcess[i].name + " (+" + byExcess[i].deltaPct + "%)");
    }
    out.reference = {
      path: refPath,
      width: refBmp.width,
      height: refBmp.height,
      overallMedianSat: refSpec.overallMedianSat,
      overallMedianLum: refSpec.overallMedianLum,
      muddyChromaIndexPct: refSpec.muddyChromaIndexPct,
      dominantHues: refSpec.dominantHues,
      sectors: refSpec.sectors
    };
    out.diff = {
      l1DistancePct: Number(l1.toFixed(2)),
      saturationDelta: Number((primary.overallMedianSat - refSpec.overallMedianSat).toFixed(3)),
      luminanceDelta: Number((primary.overallMedianLum - refSpec.overallMedianLum).toFixed(3)),
      muddyDeltaPct: Number((primary.muddyChromaIndexPct - refSpec.muddyChromaIndexPct).toFixed(2)),
      topMissingHues: missingList,
      topExcessHues: excessList,
      sectors: diffSectors
    };
  }

  return JSON.stringify(out);
})()`;
}
