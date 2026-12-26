/**
 * Pure ES5-compatible PixInsight PJSR fallbacks for scientific diagnostics when running against
 * an older Bifrost-pxm module that does not advertise the native C++20 PCL operations:
 *  - diffAuditScript (native.image.diff_audit fallback)
 *  - channelRegressionScript (native.image.channel_regression fallback)
 *  - artifactScanScript (native.image.artifact_scan fallback)
 */

export function diffAuditScript(
  viewId: string,
  baselineViewId: string,
  options: { truthViewId?: string | null; rect?: [number, number, number, number] | null } = {},
): string {
  return `(function(){
  var cv = View.viewById(${JSON.stringify(viewId)});
  if (!cv || cv.isNull) return JSON.stringify({ error: "View not found: " + ${JSON.stringify(viewId)} });
  var bv = View.viewById(${JSON.stringify(baselineViewId)});
  if (!bv || bv.isNull) return JSON.stringify({ error: "Baseline view not found: " + ${JSON.stringify(baselineViewId)} });
  var truthId = ${JSON.stringify(options.truthViewId ?? null)};
  var tv = null;
  if (truthId) {
    tv = View.viewById(truthId);
    if (!tv || tv.isNull) return JSON.stringify({ error: "Truth view not found: " + truthId });
  }
  var cImg = cv.image, bImg = bv.image;
  var W = bImg.width, H = bImg.height;
  if (cImg.width !== W || cImg.height !== H) return JSON.stringify({ error: "Dimensions mismatch between candidate and baseline" });
  if (tv && (tv.image.width !== W || tv.image.height !== H)) return JSON.stringify({ error: "Dimensions mismatch with truthViewId" });

  var reqRect = ${JSON.stringify(options.rect ?? null)};
  var x0 = 0, y0 = 0, x1 = W, y1 = H;
  if (reqRect && reqRect.length === 4) {
    x0 = Math.max(0, Math.min(W - 1, Math.round(reqRect[0])));
    y0 = Math.max(0, Math.min(H - 1, Math.round(reqRect[1])));
    x1 = Math.max(x0 + 1, Math.min(W, Math.round(reqRect[2])));
    y1 = Math.max(y0 + 1, Math.min(H, Math.round(reqRect[3])));
  }
  var rw = x1 - x0, rh = y1 - y0;
  var maxE = 512;
  var stride = Math.max(1, Math.ceil(Math.max(rw, rh) / maxE));
  var gw = Math.max(16, Math.floor(rw / stride)), gh = Math.max(16, Math.floor(rh / stride));
  var n = gw * gh;

  function sampleLum(img) {
    var col = !!img.isColor && img.numberOfChannels >= 3;
    var out = new Float32Array(n);
    for (var y = 0; y < gh; ++y) {
      var iy = Math.min(H - 1, y0 + y * stride);
      var r = y * gw;
      for (var x = 0; x < gw; ++x) {
        var ix = Math.min(W - 1, x0 + x * stride);
        var v = col ? (0.2126 * img.sample(ix, iy, 0) + 0.7152 * img.sample(ix, iy, 1) + 0.0722 * img.sample(ix, iy, 2)) : img.sample(ix, iy, 0);
        out[r + x] = v < 0 ? 0 : (v > 1 ? 1 : v);
      }
    }
    return out;
  }
  function medianArr(a) { if (!a.length) return 0; a.sort(function(x, y){ return x - y; }); return a[a.length >> 1]; }
  function pctArr(a, p) { if (!a.length) return 0; a.sort(function(x, y){ return x - y; }); return a[Math.min(a.length - 1, Math.floor(a.length * p))]; }
  function b3s(src) {
    var tmp = new Float32Array(n), dst = new Float32Array(n);
    for (var y = 0; y < gh; ++y) {
      var r = y * gw;
      for (var x = 0; x < gw; ++x) {
        var xm2 = x > 1 ? x - 2 : 0, xm1 = x > 0 ? x - 1 : 0, xp1 = x + 1 < gw ? x + 1 : gw - 1, xp2 = x + 2 < gw ? x + 2 : gw - 1;
        tmp[r + x] = (src[r + xm2] + 4 * src[r + xm1] + 6 * src[r + x] + 4 * src[r + xp1] + src[r + xp2]) * 0.0625;
      }
    }
    for (var y = 0; y < gh; ++y) {
      var ym2 = (y > 1 ? y - 2 : 0) * gw, ym1 = (y > 0 ? y - 1 : 0) * gw, ry = y * gw;
      var yp1 = (y + 1 < gh ? y + 1 : gh - 1) * gw, yp2 = (y + 2 < gh ? y + 2 : gh - 1) * gw;
      for (var x = 0; x < gw; ++x) {
        dst[ry + x] = (tmp[ym2 + x] + 4 * tmp[ym1 + x] + 6 * tmp[ry + x] + 4 * tmp[yp1 + x] + tmp[yp2 + x]) * 0.0625;
      }
    }
    return dst;
  }
  function sobel(L) {
    var g = new Float32Array(n);
    for (var y = 1; y < gh - 1; ++y) {
      for (var x = 1; x < gw - 1; ++x) {
        var i = y * gw + x;
        var gx = -L[i - gw - 1] + L[i - gw + 1] - 2 * L[i - 1] + 2 * L[i + 1] - L[i + gw - 1] + L[i + gw + 1];
        var gy = -L[i - gw - 1] - 2 * L[i - gw] - L[i - gw + 1] + L[i + gw - 1] + 2 * L[i + gw] + L[i + gw + 1];
        g[i] = 0.25 * Math.sqrt(gx * gx + gy * gy);
      }
    }
    return g;
  }
  function corr(a, b) {
    if (a.length < 16) return 0;
    var ma = 0, mb = 0;
    for (var i = 0; i < a.length; ++i) { ma += a[i]; mb += b[i]; }
    ma /= a.length; mb /= a.length;
    var num = 0, da2 = 0, db2 = 0;
    for (var i = 0; i < a.length; ++i) { var da = a[i] - ma, db = b[i] - mb; num += da * db; da2 += da * da; db2 += db * db; }
    var d = Math.sqrt(da2 * db2);
    return d > 1e-12 ? Math.max(-1, Math.min(1, num / d)) : 0;
  }

  var Lb = sampleLum(bImg), Lc = sampleLum(cImg);
  var ls = [];
  for (var i = 0; i < n; i += 2) ls.push(Lb[i]);
  var bgMed = medianArr(ls);
  var devs = [];
  for (var i = 0; i < ls.length; ++i) devs.push(Math.abs(ls[i] - bgMed));
  var bgMad = Math.max(1e-6, medianArr(devs) * 1.4826);
  var bgCut = bgMed + 1.5 * bgMad, nebCut = bgMed + 2.5 * bgMad;

  var bSm = b3s(Lb), cSm = b3s(Lc);
  var bgB = [], bgC = [], bgCount = 0, nebCount = 0;
  for (var y = 2; y < gh - 2; ++y) {
    for (var x = 2; x < gw - 2; ++x) {
      var i = y * gw + x;
      if (Lb[i] <= bgCut) { bgCount++; bgB.push(Math.abs(Lb[i] - bSm[i])); bgC.push(Math.abs(Lc[i] - cSm[i])); }
      else if (Lb[i] >= nebCut && Lb[i] < 0.95) nebCount++;
    }
  }
  var hfB = medianArr(bgB) * 1.4826, hfC = medianArr(bgC) * 1.4826;
  var snrGain = hfB > 1e-7 ? (20.0 * Math.log(hfB / Math.max(1e-7, hfC)) / Math.LN10) : 0;

  var gB = sobel(Lb), gC = sobel(Lc);
  var ngB = [], ngC = [];
  for (var y = 2; y < gh - 2; ++y) {
    for (var x = 2; x < gw - 2; ++x) {
      var i = y * gw + x;
      var ok = nebCount > 64 ? (Lb[i] >= nebCut && Lb[i] < 0.95) : (Lb[i] < 0.95);
      if (ok) { ngB.push(gB[i]); ngC.push(gC[i]); }
    }
  }
  var mGb = medianArr(ngB), mGc = medianArr(ngC);
  var gradRet = mGb > 1e-7 ? (mGc / mGb) : 1.0;

  var C1 = 0.0001, C2 = 0.0009, ssimSum = 0, ssimTiles = 0;
  for (var ty = 0; ty + 8 <= gh; ty += 8) {
    for (var tx = 0; tx + 8 <= gw; tx += 8) {
      var mb = 0, mc = 0, nIn = 0;
      for (var dy = 0; dy < 8; ++dy) for (var dx = 0; dx < 8; ++dx) {
        var idx = (ty + dy) * gw + (tx + dx);
        mb += Lb[idx]; mc += Lc[idx];
        if (Lb[idx] >= nebCut) nIn++;
      }
      if (nebCount > 64 && nIn < 12) continue;
      mb /= 64; mc /= 64;
      var vb = 0, vc = 0, cov = 0;
      for (var dy = 0; dy < 8; ++dy) for (var dx = 0; dx < 8; ++dx) {
        var idx = (ty + dy) * gw + (tx + dx);
        var db = Lb[idx] - mb, dc = Lc[idx] - mc;
        vb += db * db; vc += dc * dc; cov += db * dc;
      }
      vb /= 63; vc /= 63; cov /= 63;
      var ss = ((2 * mb * mc + C1) * (2 * cov + C2)) / ((mb * mb + mc * mc + C1) * (vb + vc + C2));
      if (isFinite(ss)) { ssimSum += ss; ssimTiles++; }
    }
  }
  var nebSsim = ssimTiles > 0 ? Math.max(0, Math.min(1, ssimSum / ssimTiles)) : 1.0;

  var gSamp = [];
  for (var i = 0; i < n; i += 4) gSamp.push(gB[i]);
  var edgeThresh = Math.max(0.015, pctArr(gSamp, 0.97));
  var dipThresh = -Math.max(0.008, 1.8 * bgMad);
  var dxs = [3, -3, 0, 0, 3, -3, 3, -3], dys = [0, 0, 3, -3, 3, 3, -3, -3];
  var haloTot = 0, haloNeg = 0, haloDips = [];
  for (var y = 6; y < gh - 6; ++y) {
    for (var x = 6; x < gw - 6; ++x) {
      var i = y * gw + x;
      if (gB[i] < edgeThresh) continue;
      for (var k = 0; k < 8; ++k) {
        var j = (y + dys[k]) * gw + (x + dxs[k]);
        if (Lb[j] >= Lb[i] - 0.01) continue;
        var d = Lc[j] - Lb[j];
        haloTot++;
        if (d < dipThresh) haloNeg++;
        if (d < 0) haloDips.push(-d);
      }
    }
  }
  var negTroughPct = haloTot > 0 ? (100 * haloNeg / haloTot) : 0;
  var p90Dip = haloDips.length >= 16 ? pctArr(haloDips, 0.90) : 0;
  var ringRisk = (negTroughPct > 18 || p90Dip > Math.max(0.035, 5 * bgMad)) ? "high"
               : (negTroughPct > 8 || p90Dip > Math.max(0.018, 3 * bgMad)) ? "moderate" : "low";

  var truthObj = null, hallRisk = false;
  if (tv) {
    var Lt = sampleLum(tv.image);
    var Ld = new Float32Array(n);
    for (var i = 0; i < n; ++i) Ld[i] = Lc[i] - Lb[i];
    var gT = sobel(Lt), gD = sobel(Ld);
    var vb = [], vc = [], vt = [], vd = [];
    for (var y = 2; y < gh - 2; y += 2) for (var x = 2; x < gw - 2; x += 2) {
      var i = y * gw + x;
      if (nebCount > 64 && (Lb[i] < nebCut || Lb[i] >= 0.95)) continue;
      vb.push(gB[i]); vc.push(gC[i]); vt.push(gT[i]); vd.push(gD[i]);
    }
    var bc = corr(vb, vt), cc = corr(vc, vt), ac = corr(vd, vt);
    hallRisk = (gradRet > 1.15 && (ac < 0.12 || cc < bc - 0.08));
    truthObj = {
      truthViewId: truthId,
      baseCorr: Number(bc.toFixed(4)),
      candCorr: Number(cc.toFixed(4)),
      corrDelta: Number((cc - bc).toFixed(4)),
      addedDetailTruthCorr: Number(ac.toFixed(4)),
      hallucinationRisk: hallRisk
    };
  }

  var score = 50 + Math.max(-20, Math.min(30, snrGain * 4.5));
  if (nebSsim < 0.92) score -= (0.92 - nebSsim) * 180;
  if (gradRet < 0.65) score -= (0.65 - gradRet) * 90;
  if (ringRisk === "high") score -= 28;
  else if (ringRisk === "moderate") score -= 12;
  if (hallRisk) score -= 25;
  score = Math.max(0, Math.min(100, score));

  var warnings = [], verdict = "improved";
  if (hallRisk) { verdict = "hallucinated-detail"; warnings.push("Sharpened detail weakly correlated with truth channel"); }
  else if (ringRisk === "high") { verdict = "ringing-degraded"; warnings.push("Dark ringing moats detected around bright edges"); }
  else if (gradRet < 0.65 || nebSsim < 0.85) { verdict = "over-smoothed"; warnings.push("Nebula texture fidelity degraded"); }
  else if (snrGain < 0.3 && Math.abs(gradRet - 1.0) < 0.03) verdict = "neutral";

  var res = {
    viewId: ${JSON.stringify(viewId)},
    baselineViewId: ${JSON.stringify(baselineViewId)},
    precision: "float32_pjsr",
    rect: [x0, y0, x1, y1],
    analysisSize: [gw, gh],
    bgPixelCount: bgCount,
    nebulaPixelCount: nebCount,
    bgHfNoiseBase: Number(hfB.toFixed(6)),
    bgHfNoiseCand: Number(hfC.toFixed(6)),
    bgSnrGainDb: Number(snrGain.toFixed(2)),
    nebulaSsim: Number(nebSsim.toFixed(4)),
    nebulaGradRetention: Number(gradRet.toFixed(3)),
    paretoScore: Number(score.toFixed(1)),
    darkRinging: {
      sampledEdgeHaloPx: haloTot,
      negativeTroughFractionPct: Number(negTroughPct.toFixed(2)),
      p90NegativeDip: Number(p90Dip.toFixed(5)),
      ringingRisk: ringRisk
    },
    verdict: verdict,
    warnings: warnings
  };
  if (truthObj) res.truthCorrelation = truthObj;
  return JSON.stringify(res);
})()`;
}

export function channelRegressionScript(
  viewId: string,
  referenceViewId: string,
  options: { mode?: "pcs_continuum" | "hdr_scale"; rect?: [number, number, number, number] | null; targetSamples?: number } = {},
): string {
  const mode = options.mode ?? "pcs_continuum";
  const targetSamples = options.targetSamples ?? 100000;
  return `(function(){
  var tv = View.viewById(${JSON.stringify(viewId)});
  if (!tv || tv.isNull) return JSON.stringify({ error: "View not found: " + ${JSON.stringify(viewId)} });
  var rv = View.viewById(${JSON.stringify(referenceViewId)});
  if (!rv || rv.isNull) return JSON.stringify({ error: "Reference view not found: " + ${JSON.stringify(referenceViewId)} });
  var tImg = tv.image, rImg = rv.image;
  var W = tImg.width, H = tImg.height;
  if (rImg.width !== W || rImg.height !== H) return JSON.stringify({ error: "Dimensions mismatch between target and referenceViewId" });

  var reqRect = ${JSON.stringify(options.rect ?? null)};
  var x0 = 0, y0 = 0, x1 = W, y1 = H;
  if (reqRect && reqRect.length === 4) {
    x0 = Math.max(0, Math.min(W - 1, Math.round(reqRect[0])));
    y0 = Math.max(0, Math.min(H - 1, Math.round(reqRect[1])));
    x1 = Math.max(x0 + 1, Math.min(W, Math.round(reqRect[2])));
    y1 = Math.max(y0 + 1, Math.min(H, Math.round(reqRect[3])));
  }
  var stride = Math.max(1, Math.floor(Math.sqrt(((x1 - x0) * (y1 - y0)) / ${JSON.stringify(targetSamples)})));
  var tCol = !!tImg.isColor && tImg.numberOfChannels >= 3;
  var rCol = !!rImg.isColor && rImg.numberOfChannels >= 3;
  var xAll = [], yAll = [];
  for (var y = y0; y < y1; y += stride) {
    for (var x = x0; x < x1; x += stride) {
      var xv = rCol ? (0.2126 * rImg.sample(x, y, 0) + 0.7152 * rImg.sample(x, y, 1) + 0.0722 * rImg.sample(x, y, 2)) : rImg.sample(x, y, 0);
      var yv = tCol ? (0.2126 * tImg.sample(x, y, 0) + 0.7152 * tImg.sample(x, y, 1) + 0.0722 * tImg.sample(x, y, 2)) : tImg.sample(x, y, 0);
      if (isFinite(xv) && isFinite(yv)) { xAll.push(xv); yAll.push(yv); }
    }
  }
  function medianArr(a) { var c = a.slice().sort(function(u, v){ return u - v; }); return c.length ? c[c.length >> 1] : 0; }
  function pctArr(a, p) { var c = a.slice().sort(function(u, v){ return u - v; }); return c.length ? c[Math.min(c.length - 1, Math.floor(c.length * p))] : 0; }
  var xMed = medianArr(xAll), yMed = medianArr(yAll);
  var dx = [], dy = [];
  for (var i = 0; i < xAll.length; ++i) { dx.push(Math.abs(xAll[i] - xMed)); dy.push(Math.abs(yAll[i] - yMed)); }
  var madX = Math.max(1e-7, medianArr(dx) * 1.4826), madY = Math.max(1e-7, medianArr(dy) * 1.4826);
  var isPcs = (${JSON.stringify(mode)} === "pcs_continuum");

  var xs = [], ys = [];
  var loX = isPcs ? (xMed + 1.5 * madX) : (xMed + 2.5 * madX);
  var loY = isPcs ? (yMed - 3.0 * madY) : (yMed + 2.5 * madY);
  for (var i = 0; i < xAll.length; ++i) {
    if (xAll[i] >= loX && xAll[i] <= 0.78 && yAll[i] >= loY && yAll[i] <= 0.78) {
      xs.push(xAll[i] - xMed); ys.push(yAll[i] - yMed);
    }
  }
  if (xs.length < 40) {
    xs = []; ys = [];
    for (var i = 0; i < xAll.length; ++i) if (xAll[i] <= 0.85 && yAll[i] <= 0.85) { xs.push(xAll[i] - xMed); ys.push(yAll[i] - yMed); }
  }

  var ns = xs.length, slopes = [];
  if (ns >= 4) {
    var st = Math.max(1, Math.floor(ns / 60));
    for (var i = 0; i < ns && slopes.length < 2500; i += st) {
      for (var j = i + st; j < ns && slopes.length < 2500; j += st * 2 + 1) {
        var d = xs[j] - xs[i];
        if (Math.abs(d) > 2 * madX) {
          var sl = (ys[j] - ys[i]) / d;
          if (isFinite(sl) && sl > 0 && sl < 100) slopes.push(sl);
        }
      }
    }
  }
  var k = slopes.length ? (isPcs ? pctArr(slopes, 0.35) : medianArr(slopes)) : 1.0;
  var b = 0.0, resMad = madY;
  for (var it = 0; it < 12 && ns >= 4; ++it) {
    var res = [], ares = [];
    for (var i = 0; i < ns; ++i) { var r = ys[i] - (k * xs[i] + b); res.push(r); ares.push(Math.abs(r)); }
    resMad = Math.max(1e-7, medianArr(ares) * 1.4826);
    var delta = 1.345 * resMad;
    var sw = 0, swx = 0, swy = 0, swxx = 0, swxy = 0;
    for (var i = 0; i < ns; ++i) {
      var r = res[i], w = 1.0;
      if (isPcs && r > 1.8 * resMad) w = (0.35 * resMad) / Math.max(1e-9, r * r / resMad);
      else if (Math.abs(r) > delta) w = delta / Math.abs(r);
      sw += w; swx += w * xs[i]; swy += w * ys[i]; swxx += w * xs[i] * xs[i]; swxy += w * xs[i] * ys[i];
    }
    var det = sw * swxx - swx * swx;
    if (det > 1e-18) {
      var nk = (sw * swxy - swx * swy) / det, nb = (swy - nk * swx) / sw;
      if (isFinite(nk) && isFinite(nb)) { k = nk; b = nb; }
    }
  }
  var bAbs = (yMed + b) - k * xMed;
  var yInSum = 0, inCnt = 0;
  for (var i = 0; i < ns; ++i) if (Math.abs(ys[i] - (k * xs[i] + b)) <= 3 * resMad) { yInSum += ys[i]; inCnt++; }
  var ssTot = 0, ssRes = 0;
  if (inCnt >= 8) {
    var yM = yInSum / inCnt;
    for (var i = 0; i < ns; ++i) {
      var r = ys[i] - (k * xs[i] + b);
      if (Math.abs(r) <= 3 * resMad) { ssRes += r * r; var d = ys[i] - yM; ssTot += d * d; }
    }
  }
  var r2 = ssTot > 1e-18 ? Math.max(0, Math.min(1, 1 - ssRes / ssTot)) : 0;

  function evalNeg(kt) {
    var neg = 0, th = -2.5 * madY;
    for (var i = 0; i < xAll.length; ++i) if ((yAll[i] - yMed) - kt * (xAll[i] - xMed) < th) neg++;
    return xAll.length ? Number((100 * neg / xAll.length).toFixed(2)) : 0;
  }
  var predNeg = evalNeg(k);
  var overSub = isPcs && predNeg > 1.5;
  var refName = ${JSON.stringify(referenceViewId)};
  var pmExpr = isPcs
    ? ("$T - " + k.toFixed(4) + " * (" + refName + " - med(" + refName + "))")
    : (k.toFixed(5) + " * " + refName + (bAbs >= 0 ? " + " : " - ") + Math.abs(bAbs).toFixed(6));
  var warnings = [];
  if (r2 < 0.70) warnings.push("Moderate/low inlier linear fit R^2=" + r2.toFixed(3));
  if (overSub) warnings.push("Predicted PCS dark-ring over-subtraction on " + predNeg + "% of pixels");

  return JSON.stringify({
    viewId: ${JSON.stringify(viewId)},
    referenceViewId: refName,
    mode: ${JSON.stringify(mode)},
    precision: "float32_pjsr",
    rect: [x0, y0, x1, y1],
    totalSamples: xAll.length,
    fitSampleCount: ns,
    inlierCount: inCnt,
    slopeK: Number(k.toFixed(5)),
    interceptB: Number(bAbs.toFixed(6)),
    r2: Number(r2.toFixed(4)),
    residualMad: Number(resMad.toFixed(6)),
    targetSkyMedian: Number(yMed.toFixed(6)),
    referenceSkyMedian: Number(xMed.toFixed(6)),
    predictedNegClipPct: predNeg,
    overSubtractionRisk: overSub,
    pixelMathExpression: pmExpr,
    sensitivity: [0.85, 0.92, 1.0, 1.08].map(function(f){ return { factor: f, k: Number((k * f).toFixed(5)), predictedNegClipPct: evalNeg(k * f) }; }),
    warnings: warnings
  });
})()`;
}

export function artifactScanScript(
  viewId: string,
  options: { maxTrails?: number; trailSnrThreshold?: number; maxHaloStars?: number; maxHaloRadiusPx?: number } = {},
): string {
  const maxTrails = options.maxTrails ?? 8;
  const snrThresh = options.trailSnrThreshold ?? 6.0;
  const maxHaloStars = options.maxHaloStars ?? 8;
  const maxHaloR = options.maxHaloRadiusPx ?? 120;
  return `(function(){
  var v = View.viewById(${JSON.stringify(viewId)});
  if (!v || v.isNull) return JSON.stringify({ error: "View not found: " + ${JSON.stringify(viewId)} });
  var img = v.image;
  var W = img.width, H = img.height, col = !!img.isColor && img.numberOfChannels >= 3;
  function lumAt(x, y) {
    return col ? (0.2126 * img.sample(x, y, 0) + 0.7152 * img.sample(x, y, 1) + 0.0722 * img.sample(x, y, 2)) : img.sample(x, y, 0);
  }
  function medianArr(a) { if (!a.length) return 0; a.sort(function(u, v){ return u - v; }); return a[a.length >> 1]; }

  // Working grid <= 384px for fast PJSR Radon sweep
  var maxWork = 384;
  var scale = Math.max(W, H) > maxWork ? (maxWork / Math.max(W, H)) : 1.0;
  var ww = Math.max(32, Math.round(W * scale)), wh = Math.max(32, Math.round(H * scale));
  var sx = W / ww, sy = H / wh;
  var work = new Float32Array(ww * wh);
  for (var y = 0; y < wh; ++y) {
    var iy = Math.min(H - 1, Math.floor((y + 0.5) * sy));
    for (var x = 0; x < ww; ++x) {
      work[y * ww + x] = lumAt(Math.min(W - 1, Math.floor((x + 0.5) * sx)), iy);
    }
  }
  // Box blur r=4
  var tmp = new Float32Array(ww * wh), bg = new Float32Array(ww * wh), r = 4;
  for (var y = 0; y < wh; ++y) {
    var row = y * ww;
    for (var x = 0; x < ww; ++x) {
      var s = 0, c = 0;
      for (var dx = -r; dx <= r; ++dx) { var xx = Math.max(0, Math.min(ww - 1, x + dx)); s += work[row + xx]; c++; }
      tmp[row + x] = s / c;
    }
  }
  for (var x = 0; x < ww; ++x) {
    for (var y = 0; y < wh; ++y) {
      var s = 0, c = 0;
      for (var dy = -r; dy <= r; ++dy) { var yy = Math.max(0, Math.min(wh - 1, y + dy)); s += tmp[yy * ww + x]; c++; }
      bg[y * ww + x] = s / c;
    }
  }
  var hp = new Float32Array(ww * wh), hps = [];
  for (var i = 0; i < work.length; ++i) { hp[i] = work[i] - bg[i]; if ((i & 3) === 0) hps.push(hp[i]); }
  var hpMed = medianArr(hps);
  var hpd = [];
  for (var i = 0; i < hps.length; ++i) hpd.push(Math.abs(hps[i] - hpMed));
  var hpSig = Math.max(1e-6, medianArr(hpd) * 1.4826);
  for (var i = 0; i < hp.length; ++i) {
    var z = (hp[i] - hpMed) / hpSig;
    hp[i] = z < -3 ? -3 : (z > 3.5 ? 3.5 : z);
  }

  var maxRho = Math.ceil(Math.sqrt(ww * ww + wh * wh));
  var numRho = 2 * maxRho + 1;
  var minLen = Math.max(32, Math.floor(Math.min(ww, wh) * 0.35));
  var cx = ww * 0.5, cy = wh * 0.5;
  var snrThresh = ${JSON.stringify(snrThresh)};
  var rawCands = [];
  var rhoSum = new Float64Array(numRho), rhoCnt = new Int32Array(numRho);
  for (var th = 0; th < 180; th += 2) {
    var rad = th * Math.PI / 180.0, ct = Math.cos(rad), st = Math.sin(rad);
    for (var k = 0; k < numRho; ++k) { rhoSum[k] = 0; rhoCnt[k] = 0; }
    for (var y = 2; y < wh - 2; ++y) {
      var dy = (y - cy) * st, row = y * ww;
      for (var x = 2; x < ww - 2; ++x) {
        var ri = Math.round((x - cx) * ct + dy) + maxRho;
        if (ri >= 0 && ri < numRho) { rhoSum[ri] += hp[row + x]; rhoCnt[ri]++; }
      }
    }
    for (var ri = 1; ri < numRho - 1; ++ri) {
      if (rhoCnt[ri] < minLen) continue;
      if (rhoSum[ri] < rhoSum[ri - 1] || rhoSum[ri] < rhoSum[ri + 1]) continue;
      var s3 = rhoSum[ri] + 0.5 * rhoSum[ri - 1] + 0.5 * rhoSum[ri + 1];
      var c3 = rhoCnt[ri] + 0.5 * rhoCnt[ri - 1] + 0.5 * rhoCnt[ri + 1];
      var snr = s3 / Math.sqrt(Math.max(1, c3));
      if (snr < snrThresh) continue;
      var rhoVal = ri - maxRho, dirX = -st, dirY = ct, p0x = cx + rhoVal * ct, p0y = cy + rhoVal * st;
      var segTot = 0, segPos = 0, firstT = 1e9, lastT = -1e9, cs = 0, cc = 0;
      for (var t = -maxRho; t <= maxRho; ++t) {
        var px = Math.round(p0x + t * dirX), py = Math.round(p0y + t * dirY);
        if (px < 2 || px >= ww - 2 || py < 2 || py >= wh - 2) continue;
        cs += hp[py * ww + px]; cc++;
        if (cc >= 8) {
          segTot++;
          if (cs / cc > 0.65) { segPos++; if (t - 7 < firstT) firstT = t - 7; if (t > lastT) lastT = t; }
          cs = 0; cc = 0;
        }
      }
      if (segTot < 3) continue;
      var cont = segPos / segTot;
      if (cont < 0.60 || lastT <= firstT) continue;
      var fx0 = Math.max(0, Math.min(W - 1, (p0x + firstT * dirX) * sx));
      var fy0 = Math.max(0, Math.min(H - 1, (p0y + firstT * dirY) * sy));
      var fx1 = Math.max(0, Math.min(W - 1, (p0x + lastT * dirX) * sx));
      var fy1 = Math.max(0, Math.min(H - 1, (p0y + lastT * dirY) * sy));
      var lenPx = Math.sqrt((fx1 - fx0) * (fx1 - fx0) + (fy1 - fy0) * (fy1 - fy0));
      if (lenPx < Math.min(W, H) * 0.30) continue;
      rawCands.push({ th: th, rho: rhoVal, snr: snr, cont: cont, x0: fx0, y0: fy0, x1: fx1, y1: fy1, len: lenPx });
    }
  }
  rawCands.sort(function(a, b){ return b.snr * b.cont - a.snr * a.cont; });
  var trails = [];
  for (var i = 0; i < rawCands.length && trails.length < ${JSON.stringify(maxTrails)}; ++i) {
    var c = rawCands[i], dup = false;
    for (var j = 0; j < trails.length; ++j) {
      var k = trails[j], dth = Math.abs(c.th - k.th);
      if (dth > 90) dth = 180 - dth;
      var dr = Math.abs(c.th - k.th) > 90 ? Math.abs(c.rho + k.rho) : Math.abs(c.rho - k.rho);
      if (dth <= 14 && dr <= 28) { dup = true; break; }
    }
    if (!dup) trails.push({
      x0: Number(c.x0.toFixed(1)), y0: Number(c.y0.toFixed(1)),
      x1: Number(c.x1.toFixed(1)), y1: Number(c.y1.toFixed(1)),
      angleDeg: c.th, lengthPx: Number(c.len.toFixed(1)),
      snr: Number(c.snr.toFixed(2)), continuity: Number(c.cont.toFixed(3)),
      confidence: Number(Math.min(1, (c.snr / (snrThresh * 1.5)) * c.cont).toFixed(3))
    });
  }

  // Extended bright star halo scan (15..maxHaloR)
  var haloR = Math.max(30, Math.min(${JSON.stringify(maxHaloR)}, Math.floor(Math.min(W, H) / 4)));
  var skySamp = [];
  var stS = Math.max(1, Math.floor(Math.sqrt((W * H) / 40000)));
  for (var y = 0; y < H; y += stS) for (var x = 0; x < W; x += stS) skySamp.push(lumAt(x, y));
  var skyMed = medianArr(skySamp);
  var skyDev = [];
  for (var i = 0; i < skySamp.length; ++i) skyDev.push(Math.abs(skySamp[i] - skyMed));
  var skySig = Math.max(1e-6, medianArr(skyDev) * 1.4826);
  var peakCut = Math.min(0.85, skyMed + Math.max(0.18, 25 * skySig));

  var peaks = [], pStep = Math.max(2, Math.floor(Math.max(W, H) / 600));
  for (var y = 16; y < H - 16; y += pStep) {
    for (var x = 16; x < W - 16; x += pStep) {
      var lv = lumAt(x, y);
      if (lv >= peakCut) peaks.push({ x: x, y: y, peak: lv });
    }
  }
  peaks.sort(function(a, b){ return b.peak - a.peak; });
  var topStars = [];
  for (var i = 0; i < peaks.length && topStars.length < ${JSON.stringify(maxHaloStars)}; ++i) {
    var p = peaks[i], near = false;
    for (var j = 0; j < topStars.length; ++j) {
      var dx = p.x - topStars[j].x, dy = p.y - topStars[j].y;
      if (Math.sqrt(dx * dx + dy * dy) < Math.max(25, haloR * 0.45)) { near = true; break; }
    }
    if (!near) topStars.push(p);
  }
  var haloStars = [];
  var nBins = Math.floor(haloR / 2);
  for (var si = 0; si < topStars.length; ++si) {
    var st = topStars[si];
    var rMed = [];
    for (var b = 0; b <= nBins; ++b) rMed.push(skyMed);
    for (var b = 1; b <= nBins; ++b) {
      var rad = b * 2.0, nAng = Math.max(16, Math.min(48, Math.floor(2 * Math.PI * rad)));
      var rv = [];
      for (var a = 0; a < nAng; ++a) {
        var ang = (2 * Math.PI * a) / nAng;
        var px = Math.round(st.x + rad * Math.cos(ang)), py = Math.round(st.y + rad * Math.sin(ang));
        if (px >= 0 && px < W && py >= 0 && py < H) rv.push(lumAt(px, py));
      }
      if (rv.length >= 8) rMed[b] = medianArr(rv);
    }
    var bgStart = Math.max(10, Math.floor(nBins * 0.85)), obg = [];
    for (var b = bgStart; b <= nBins; ++b) obg.push(rMed[b]);
    var locBg = medianArr(obg);
    var w6 = Math.max(1e-6, rMed[3] - locBg), w12 = Math.max(1e-6, rMed[6] - locBg);
    var alpha = Math.max(2.2, Math.min(4.5, Math.log(w6 / w12) / Math.LN2));
    var bestBin = 0, extBin = 0, maxEx = 0, maxWr = 1;
    for (var b = 8; b < bgStart; ++b) {
      var rad = b * 2.0, ex = rMed[b] - locBg;
      var expW = w12 * Math.pow(12.0 / rad, alpha);
      var wr = ex / Math.max(expW, skySig * 0.5);
      if (ex > Math.max(0.008, 3 * skySig) && wr > 2.2) {
        extBin = b;
        if (ex > maxEx) { maxEx = ex; maxWr = wr; bestBin = b; }
      }
    }
    if (extBin >= 8 && bestBin >= 8) {
      var cSig = maxEx / skySig;
      haloStars.push({
        x: st.x, y: st.y, peak: Number(st.peak.toFixed(4)),
        haloRadiusPx: extBin * 2, outerPeakRadiusPx: bestBin * 2,
        haloExcessAboveBg: Number(maxEx.toFixed(5)), haloContrastSigma: Number(cSig.toFixed(2)),
        wingExcessRatio: Number(maxWr.toFixed(2)),
        severity: (cSig > 12 || maxEx > 0.04) ? "high" : (cSig > 5 ? "moderate" : "mild")
      });
    }
  }
  var warnings = [];
  if (trails.length) warnings.push("Detected " + trails.length + " linear satellite/airplane trail(s)");
  if (haloStars.length) warnings.push("Detected " + haloStars.length + " bright star(s) with extended halo overflow");
  var verdict = (trails.length && haloStars.length) ? "trails-and-halos" : (trails.length ? "trails-detected" : (haloStars.length ? "halos-detected" : "clean"));
  return JSON.stringify({
    viewId: ${JSON.stringify(viewId)},
    precision: "float32_pjsr",
    width: W, height: H,
    trailCount: trails.length, haloStarCount: haloStars.length,
    trails: trails, haloStars: haloStars, verdict: verdict, warnings: warnings
  });
})()`;
}
