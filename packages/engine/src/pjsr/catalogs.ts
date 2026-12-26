/**
 * Offline astronomical catalog field-object query & publication-grade vector annotation overlay
 * using PixInsight's built-in ExtendedSources (.xesd) databases (40 catalogs: Sh2, LDN, LBN,
 * Barnard, vdB, OpenNGC-Outlines, Open-Clusters, PN-SEC, SNR-Green, RN-Magakian, Arp, Ced,
 * PGC, BSC5, HD-HIP, WDS, GCVS, ...) plus Messier.csv and NGC-IC.csv.
 */

export interface QueryFieldObjectsOptions {
  viewId?: string;
  listCatalogs?: boolean;
  catalogs?: string[];
  includeStars?: boolean;
  maxMagnitude?: number;
  minDiameterArcmin?: number;
  maxObjects?: number;
  includeOutsideMarginPx?: number;
  renderAnnotatedPath?: string;
  stf?: "auto" | "auto_unlinked" | "asis" | "view";
  maxEdge?: number;
  quality?: number;
}

export const DEFAULT_DEEP_SKY_CATALOGS = [
  "Messier",
  "NGC-IC",
  "Sh2",
  "LDN",
  "LBN",
  "Barnard",
  "vdB",
  "Open-Clusters",
  "PN-SEC",
  "SNR-Green",
  "RN-Magakian",
];

export function queryFieldObjectsScript(options: QueryFieldObjectsOptions): string {
  const listOnly = Boolean(options.listCatalogs);
  const catalogs = options.catalogs && options.catalogs.length > 0
    ? options.catalogs
    : (options.includeStars ? [...DEFAULT_DEEP_SKY_CATALOGS, "BSC5"] : DEFAULT_DEEP_SKY_CATALOGS);
  const maxObjects = Math.max(1, Math.min(500, Math.trunc(options.maxObjects ?? 80)));
  const marginPx = Number.isFinite(options.includeOutsideMarginPx) ? Number(options.includeOutsideMarginPx) : 0;
  const maxMag = options.maxMagnitude !== undefined && Number.isFinite(options.maxMagnitude) ? options.maxMagnitude : null;
  const minDiam = options.minDiameterArcmin !== undefined && Number.isFinite(options.minDiameterArcmin) ? options.minDiameterArcmin : null;
  const renderPath = options.renderAnnotatedPath ?? null;
  const stfMode = options.stf ?? "auto";
  const maxEdge = Math.max(256, Math.min(4096, Math.trunc(options.maxEdge ?? 2000)));
  const quality = Math.max(40, Math.min(100, Math.trunc(options.quality ?? 93)));

  return `(function(){
  var hasES = (typeof ExtendedSources !== "undefined");
  var astromDir = (typeof CoreApplication !== "undefined" && CoreApplication.includeDirPath)
    ? (CoreApplication.includeDirPath + "/pjsr/astrometry")
    : "";
  var messierPath = astromDir ? (astromDir + "/Messier.csv") : "";
  var ngcIcPath = astromDir ? (astromDir + "/NGC-IC.csv") : "";

  function discoverCatalogs() {
    var out = [];
    if (messierPath && File.exists(messierPath)) {
      out.push({ id: "Messier", title: "Messier Deep-Sky Catalog (built-in CSV)", source: "csv", objects: 110 });
    }
    if (ngcIcPath && File.exists(ngcIcPath)) {
      out.push({ id: "NGC-IC", title: "NGC/IC Catalog (built-in CSV)", source: "csv", objects: 12309 });
    }
    if (hasES) {
      var P = new ExtendedSources;
      P.command = "get-info";
      P.useDistributionDatabases = true;
      P.verbosity = 0;
      P.executeGlobal();
      var rows = P.databases || [];
      for (var i = 0; i < rows.length; ++i) {
        var r = rows[i];
        out.push({
          id: String(r[0]),
          title: String(r[1] || r[0]),
          source: "xesd",
          objects: Number(r[4] || 0),
          sizeRangeDeg: [Number((r[6] || 0).toFixed(4)), Number((r[7] || 0).toFixed(4))]
        });
      }
    }
    return out;
  }

  var available = discoverCatalogs();
  if (${JSON.stringify(listOnly)}) {
    return JSON.stringify({
      catalogCount: available.length,
      defaultDeepSkyCatalogs: ${JSON.stringify(DEFAULT_DEEP_SKY_CATALOGS)},
      catalogs: available
    });
  }

  var vid = ${JSON.stringify(options.viewId ?? "")};
  if (!vid) throw new Error("viewId is required unless listCatalogs:true");
  var win = ImageWindow.windowById(vid);
  if (!win || win.isNull) {
    var vv = View.viewById(vid);
    if (!vv || vv.isNull) throw new Error("View not found: " + vid);
    win = vv.window;
  }
  if (!win.hasAstrometricSolution) {
    throw new Error("View '" + win.mainView.id + "' has no astrometric WCS solution. Plate-solve with ImageSolver or copy WCS with manage_metadata(action='copy') first.");
  }

  var img = win.mainView.image;
  var W = img.width, H = img.height;

  function angSepDeg(ra1, dec1, ra2, dec2) {
    var d2r = Math.PI / 180.0;
    var a1 = ra1 * d2r, d1 = dec1 * d2r, a2 = ra2 * d2r, d2 = dec2 * d2r;
    var s1 = Math.sin((d2 - d1) * 0.5);
    var s2 = Math.sin((a2 - a1) * 0.5);
    var h = s1 * s1 + Math.cos(d1) * Math.cos(d2) * s2 * s2;
    return 2.0 * Math.asin(Math.min(1.0, Math.sqrt(Math.max(0.0, h)))) / d2r;
  }

  var cCenter = win.imageToCelestial(W * 0.5, H * 0.5);
  var cCorners = [
    win.imageToCelestial(0, 0),
    win.imageToCelestial(W - 1, 0),
    win.imageToCelestial(0, H - 1),
    win.imageToCelestial(W - 1, H - 1)
  ];
  var maxCornerDeg = 0;
  for (var ci = 0; ci < cCorners.length; ++ci) {
    var sep = angSepDeg(cCenter.x, cCenter.y, cCorners[ci].x, cCorners[ci].y);
    if (sep > maxCornerDeg) maxCornerDeg = sep;
  }
  var cStep = win.imageToCelestial(W * 0.5 + 10, H * 0.5);
  var arcsecPerPx = angSepDeg(cCenter.x, cCenter.y, cStep.x, cStep.y) * 3600.0 / 10.0;
  var searchRadiusDeg = Math.min(45.0, maxCornerDeg * 1.15 + 0.15);
  var fovW = angSepDeg(cCorners[0].x, cCorners[0].y, cCorners[1].x, cCorners[1].y);
  var fovH = angSepDeg(cCorners[0].x, cCorners[0].y, cCorners[2].x, cCorners[2].y);

  var availByLower = {};
  for (var ai = 0; ai < available.length; ++ai) {
    availByLower[available[ai].id.toLowerCase()] = available[ai];
  }
  var requested = ${JSON.stringify(catalogs)};
  var queriedCatalogs = [];
  var unknownCatalogs = [];
  var maxMag = ${JSON.stringify(maxMag)};
  var minDiam = ${JSON.stringify(minDiam)};
  var marginPx = ${JSON.stringify(marginPx)};
  var rawObjects = [];

  function tryProject(ra, dec) {
    try {
      var p = win.celestialToImage(ra, dec);
      if (!p || !isFinite(p.x) || !isFinite(p.y)) return null;
      return { x: p.x, y: p.y };
    } catch (_e) {
      return null;
    }
  }

  function pushIfVisible(obj) {
    if (maxMag !== null && obj.magnitude !== null && obj.magnitude > maxMag) return;
    if (minDiam !== null && obj.diameterArcmin < minDiam) return;
    var p = tryProject(obj.raDeg, obj.decDeg);
    if (!p) return;
    var radPx = (obj.diameterArcmin > 0 && arcsecPerPx > 0) ? ((obj.diameterArcmin * 60.0) / arcsecPerPx * 0.5) : 0;
    var inFrame = (p.x >= -marginPx && p.x <= W + marginPx && p.y >= -marginPx && p.y <= H + marginPx);
    var overlaps = (p.x + radPx >= 0 && p.x - radPx <= W && p.y + radPx >= 0 && p.y - radPx <= H);
    if (!inFrame && !overlaps) return;
    var dcx = p.x - W * 0.5, dcy = p.y - H * 0.5;
    obj.x = Number(p.x.toFixed(1));
    obj.y = Number(p.y.toFixed(1));
    obj.normX = Number((p.x / W).toFixed(4));
    obj.normY = Number((p.y / H).toFixed(4));
    obj.radiusPx = Number(radPx.toFixed(1));
    obj.distanceFromCenterPx = Number(Math.sqrt(dcx * dcx + dcy * dcy).toFixed(1));
    obj.inFrame = inFrame;
    obj.overlapsFrame = overlaps;
    rawObjects.push(obj);
  }

  function parseCsvCatalog(filePath, catName) {
    if (!filePath || !File.exists(filePath)) return;
    var lines = File.readLines(filePath);
    if (!lines || lines.length < 2) return;
    var header = lines[0].split(",");
    var col = {};
    for (var hi = 0; hi < header.length; ++hi) col[header[hi].trim().toLowerCase()] = hi;
    var iId = col["id"] !== undefined ? col["id"] : 0;
    var iRa = col["alpha"] !== undefined ? col["alpha"] : 1;
    var iDec = col["delta"] !== undefined ? col["delta"] : 2;
    var iMag = col["magnitude"] !== undefined ? col["magnitude"] : 3;
    var iDiam = col["diameter"] !== undefined ? col["diameter"] : 4;
    var iAxis = col["axisratio"] !== undefined ? col["axisratio"] : 5;
    var iPa = col["posangle"] !== undefined ? col["posangle"] : 6;
    var iType = col["type"];
    var iCommon = col["common name"];
    var iNgc = col["ngc/ic"];

    for (var li = 1; li < lines.length; ++li) {
      var line = lines[li];
      if (!line || line.length < 5) continue;
      var parts = line.split(",");
      var ra = parseFloat(parts[iRa]);
      var dec = parseFloat(parts[iDec]);
      if (!isFinite(ra) || !isFinite(dec)) continue;
      if (Math.abs(dec - cCenter.y) > searchRadiusDeg + 4.0) continue;
      var diam = parseFloat(parts[iDiam]);
      if (!isFinite(diam) || diam < 0) diam = 0;
      var sep = angSepDeg(cCenter.x, cCenter.y, ra, dec);
      if (sep > searchRadiusDeg + (diam / 120.0)) continue;
      var mag = parseFloat(parts[iMag]);
      var axisRatio = parseFloat(parts[iAxis]);
      var pa = parseFloat(parts[iPa]);
      var idStr = String(parts[iId] || "").trim();
      var common = (iCommon !== undefined && parts[iCommon]) ? String(parts[iCommon]).trim() : "";
      var ngcAlias = (iNgc !== undefined && parts[iNgc]) ? String(parts[iNgc]).trim() : "";
      var typeStr = (iType !== undefined && parts[iType]) ? String(parts[iType]).trim() : (catName === "Messier" ? "Messier" : "");
      var minor = (isFinite(axisRatio) && axisRatio > 1 && diam > 0) ? (diam / axisRatio) : diam;
      pushIfVisible({
        id: idStr,
        name: common ? (idStr + " (" + common + ")") : idStr,
        commonName: common || null,
        alias: ngcAlias || null,
        catalog: catName,
        type: typeStr || null,
        raDeg: Number(ra.toFixed(6)),
        decDeg: Number(dec.toFixed(6)),
        diameterArcmin: Number(diam.toFixed(2)),
        minorAxisArcmin: Number(minor.toFixed(2)),
        positionAngleDeg: isFinite(pa) ? Number(pa.toFixed(1)) : null,
        magnitude: isFinite(mag) ? Number(mag.toFixed(2)) : null
      });
    }
  }

  for (var ri = 0; ri < requested.length; ++ri) {
    var reqName = String(requested[ri]).trim();
    var meta = availByLower[reqName.toLowerCase()];
    if (!meta) {
      unknownCatalogs.push(reqName);
      continue;
    }
    queriedCatalogs.push(meta.id);
    if (meta.source === "csv") {
      parseCsvCatalog(meta.id === "Messier" ? messierPath : ngcIcPath, meta.id);
    } else if (hasES) {
      var Q = new ExtendedSources;
      Q.command = "search";
      Q.useDistributionDatabases = true;
      Q.database = meta.id;
      Q.centerRA = cCenter.x;
      Q.centerDec = cCenter.y;
      Q.radius = searchRadiusDeg;
      Q.sourceLimit = 600;
      Q.exactIntersection = true;
      Q.verbosity = 0;
      if (maxMag !== null) Q.magnitudeHigh = maxMag;
      Q.executeGlobal();
      var objs = Q.objects || [];
      for (var oi = 0; oi < objs.length; ++oi) {
        var row = objs[oi];
        var ra = Number(row[1]), dec = Number(row[2]);
        if (!isFinite(ra) || !isFinite(dec)) continue;
        var br = Number(row[3] || 0);
        var aDeg = Number(row[5] || 0);
        var bDeg = Number(row[6] || 0);
        var pa = Number(row[7]);
        var magVal = (row[10] !== null && row[10] !== undefined && isFinite(Number(row[10]))) ? Number(row[10]) : null;
        var majDeg = aDeg > 0 ? (2.0 * aDeg) : (br > 0 ? (2.0 * br) : 0);
        var minDeg = bDeg > 0 ? (2.0 * bDeg) : majDeg;
        var objName = String(row[12] || (meta.id + "-" + row[0])).trim();
        pushIfVisible({
          id: objName,
          name: objName,
          commonName: null,
          alias: null,
          catalog: String(row[15] || meta.id),
          type: row[8] !== undefined && row[8] !== null ? String(row[8]) : null,
          raDeg: Number(ra.toFixed(6)),
          decDeg: Number(dec.toFixed(6)),
          diameterArcmin: Number((majDeg * 60.0).toFixed(2)),
          minorAxisArcmin: Number((minDeg * 60.0).toFixed(2)),
          positionAngleDeg: (isFinite(pa) && (aDeg > 0 || bDeg > 0)) ? Number(pa.toFixed(1)) : null,
          magnitude: magVal !== null ? Number(magVal.toFixed(2)) : null
        });
      }
    }
  }

  // Deduplicate identical catalog+name entries (e.g. multi-contour OpenNGC-Outlines), keeping largest angular size
  var dedupMap = {};
  var deduped = [];
  for (var di = 0; di < rawObjects.length; ++di) {
    var it = rawObjects[di];
    var dk = (it.catalog + "::" + it.id).toLowerCase().replace(/\\s+/g, "");
    if (dedupMap[dk] === undefined) {
      dedupMap[dk] = deduped.length;
      deduped.push(it);
    } else if (it.diameterArcmin > deduped[dedupMap[dk]].diameterArcmin) {
      deduped[dedupMap[dk]] = it;
    }
  }

  var catPriority = {
    "messier": 1, "ngc-ic": 2, "openngc-outlines": 3, "sh2": 4, "vdb": 5, "lbn": 6,
    "ldn": 7, "barnard": 8, "rn-magakian": 9, "pn-sec": 10, "snr-green": 11, "open-clusters": 12
  };
  deduped.sort(function(a, b) {
    if (a.inFrame !== b.inFrame) return a.inFrame ? -1 : 1;
    var pa = catPriority[a.catalog.toLowerCase()] || 50;
    var pb = catPriority[b.catalog.toLowerCase()] || 50;
    if (pa !== pb) return pa - pb;
    if (b.diameterArcmin !== a.diameterArcmin) return b.diameterArcmin - a.diameterArcmin;
    return a.distanceFromCenterPx - b.distanceFromCenterPx;
  });

  var totalFound = deduped.length;
  var objects = deduped.slice(0, ${JSON.stringify(maxObjects)});

  var byCatalog = {};
  for (var bi = 0; bi < objects.length; ++bi) {
    var ck = objects[bi].catalog;
    byCatalog[ck] = (byCatalog[ck] || 0) + 1;
  }

  // Optional clean annotated JPEG overlay render via pure PixInsight Bitmap + Graphics
  var annotated = null;
  var outPath = ${JSON.stringify(renderPath)};
  if (outPath) {
    var mode = ${JSON.stringify(stfMode)};
    var maxEdge = ${JSON.stringify(maxEdge)};
    var q = ${JSON.stringify(quality)};
    var mtf = function(m, x){ if (x <= 0) return 0; if (x >= 1) return 1; return ((m - 1)*x)/(((2*m - 1)*x) - m); };
    var tw = null;
    try {
      img.pushSelections();
      var htRows = null;
      try {
        img.resetSelections();
        var nch = img.isColor ? Math.min(img.numberOfChannels, 3) : 1;
        // Auto-detect linear vs post-stretch when mode==='auto'
        var meds = [], mads = [];
        for (var ch = 0; ch < nch; ++ch) {
          img.selectedChannel = ch;
          meds.push(img.median());
          mads.push(img.MAD() * 1.4826);
        }
        var isLinear = (meds[nch > 1 ? 1 : 0] < 0.08);
        if ((mode === "auto" && isLinear) || mode === "auto_unlinked") {
          htRows = [];
          var c0a = 0, ma = 0;
          for (var ch2 = 0; ch2 < nch; ++ch2) {
            var c0 = Math.max(0, Math.min(1, meds[ch2] - 2.8 * mads[ch2]));
            var m = mtf(0.25, Math.max(1e-7, meds[ch2] - c0));
            c0a += c0; ma += m;
            htRows.push([c0, m, 1, 0, 1]);
          }
          if (mode === "auto") {
            var lc0 = c0a / nch, lm = ma / nch;
            htRows = [[lc0, lm, 1, 0, 1], [lc0, lm, 1, 0, 1], [lc0, lm, 1, 0, 1], [0, 0.5, 1, 0, 1], [0, 0.5, 1, 0, 1]];
          } else {
            while (htRows.length < 5) htRows.push([0, 0.5, 1, 0, 1]);
          }
        } else if (mode === "view" && win.mainView.stf && win.mainView.stf.length >= 4) {
          htRows = [];
          for (var si = 0; si < 4; ++si) {
            var r = win.mainView.stf[si];
            htRows.push([r[1], r[0], r[2], r[3], r[4]]);
          }
          htRows.push([0, 0.5, 1, 0, 1]);
        }
      } finally { img.popSelections(); }

      var tmpId = "_bifrost_ann_tmp", idx = 0;
      for (;;) {
        var ex = ImageWindow.windowById(tmpId);
        if (!ex || ex.isNull) break;
        tmpId = "_bifrost_ann_tmp_" + (++idx);
      }
      tw = new ImageWindow(W, H, img.numberOfChannels, 32, true, img.isColor, tmpId);
      img.pushSelections();
      try {
        img.resetSelections();
        tw.mainView.beginProcess();
        try { tw.mainView.image.assign(img); } finally { tw.mainView.endProcess(); }
      } finally { img.popSelections(); }
      if (htRows) {
        var HT = new HistogramTransformation;
        HT.H = htRows;
        HT.executeOn(tw.mainView, false);
      }
      var longE = Math.max(W, H);
      var scale = longE > maxEdge ? (maxEdge / longE) : 1.0;
      if (scale < 1.0) {
        var RS = new Resample;
        RS.xSize = scale; RS.ySize = scale;
        RS.mode = Resample.RelativeDimensions;
        RS.interpolation = Resample.Auto;
        RS.noGUIMessages = true;
        RS.executeOn(tw.mainView, false);
      }
      var bmp = tw.mainView.image.render();
      var bw = bmp.width, bh = bmp.height;
      var sx = bw / W, sy = bh / H;

      var g = new Graphics(bmp);
      g.antialiasing = true;
      g.textAntialiasing = true;
      var fontSize = Math.max(10, Math.min(16, Math.round(bw / 115)));
      g.font = new Font("Helvetica", fontSize);

      function colorForCatalog(cat) {
        var c = cat.toLowerCase();
        if (c === "messier" || c === "ngc-ic" || c === "openngc-outlines") return 0xFFE8C56B; // warm gold
        if (c === "sh2" || c === "lbn") return 0xFFFF8A80; // soft Ha coral
        if (c === "ldn" || c === "barnard") return 0xFFA5B4FC; // pale violet-slate
        if (c === "vdb" || c === "rn-magakian") return 0xFF67E8F9; // ice cyan
        if (c === "open-clusters") return 0xFF86EFAC; // soft mint
        return 0xFFE2E8F0; // neutral silver
      }

      var placedBoxes = [];
      function collides(bx, by, bwBox, bhBox) {
        for (var pi = 0; pi < placedBoxes.length; ++pi) {
          var b = placedBoxes[pi];
          if (bx < b[2] && bx + bwBox > b[0] && by < b[3] && by + bhBox > b[1]) return true;
        }
        return false;
      }

      var drawn = 0;
      for (var oi2 = 0; oi2 < objects.length; ++oi2) {
        var ob = objects[oi2];
        if (!ob.inFrame) continue;
        var px = ob.x * sx, py = ob.y * sy;
        var rPx = ob.radiusPx * sx;
        var col = colorForCatalog(ob.catalog);
        g.pen = new Pen(col, 1.4);
        if (rPx >= 8 && rPx <= Math.max(bw, bh) * 0.45) {
          g.strokeCircle(px, py, rPx);
        } else {
          // Crisp open reticle crosshair
          g.drawLine(px - 8, py, px - 3, py);
          g.drawLine(px + 3, py, px + 8, py);
          g.drawLine(px, py - 8, px, py - 3);
          g.drawLine(px, py + 3, px, py + 8);
        }
        var label = ob.commonName ? (ob.id + " · " + ob.commonName) : ob.id;
        var twTxt = Math.max(36, Math.round(label.length * fontSize * 0.60)) + 10;
        var thTxt = fontSize + 8;
        var offsetR = (rPx >= 8 && rPx <= Math.max(bw, bh) * 0.35) ? (rPx + 5) : 11;
        var candidates = [
          [px + offsetR, py - thTxt * 0.5],
          [px - twTxt - offsetR, py - thTxt * 0.5],
          [px - twTxt * 0.5, py - offsetR - thTxt],
          [px - twTxt * 0.5, py + offsetR],
          [px + offsetR, py + offsetR * 0.6]
        ];
        for (var ci2 = 0; ci2 < candidates.length; ++ci2) {
          var lx = Math.max(4, Math.min(bw - twTxt - 4, Math.round(candidates[ci2][0])));
          var ly = Math.max(4, Math.min(bh - thTxt - 4, Math.round(candidates[ci2][1])));
          if (!collides(lx, ly, twTxt, thTxt)) {
            placedBoxes.push([lx - 2, ly - 2, lx + twTxt + 2, ly + thTxt + 2]);
            g.fillRect(lx, ly, lx + twTxt, ly + thTxt, new Brush(0xB80B1018));
            g.pen = new Pen(col, 1);
            g.drawText(lx + 5, ly + fontSize + 2, label);
            drawn++;
            break;
          }
        }
      }
      g.end();
      if (!bmp.save(outPath, q)) throw new Error("Failed to save annotated JPEG: " + outPath);
      annotated = { path: outPath, width: bw, height: bh, labeledCount: drawn };
    } finally {
      if (tw && !tw.isNull) tw.forceClose();
    }
  }

  return JSON.stringify({
    viewId: win.mainView.id,
    width: W,
    height: H,
    center: { raDeg: Number(cCenter.x.toFixed(6)), decDeg: Number(cCenter.y.toFixed(6)) },
    fovDeg: { width: Number(fovW.toFixed(4)), height: Number(fovH.toFixed(4)) },
    resolutionArcsecPerPx: Number(arcsecPerPx.toFixed(4)),
    searchRadiusDeg: Number(searchRadiusDeg.toFixed(4)),
    queriedCatalogs: queriedCatalogs,
    unknownCatalogs: unknownCatalogs,
    totalFound: totalFound,
    returnedCount: objects.length,
    countsByCatalog: byCatalog,
    objects: objects,
    annotated: annotated
  });
})()`;
}
