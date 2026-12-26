/**
 * Advanced PixInsight workflow PJSR builders (API-verified against live PixInsight 1.9):
 *  - managePreviewsScript: create / modify / list / delete local ROI Previews
 *  - processIconsScript: list / inspect / execute desktop Process Icons
 *  - manageMetadataScript: read/write FITS keywords, copy WCS + keywords + RGBWorkingSpace across views
 *  - exportDeliverableScript: non-destructive bit-depth + ICC profile conversion & export (.tif/.jpg/.png/.xisf)
 *  - renderCompareScript: pure-PixInsight Bitmap + Graphics side-by-side comparison plate (zero external deps!)
 */

export function managePreviewsScript(
  viewId: string,
  options: {
    action: "list" | "create" | "modify" | "delete" | "delete_all";
    previewId?: string;
    newId?: string;
    rect?: [number, number, number, number];
  },
): string {
  return `(function(){
  var win = ImageWindow.windowById(${JSON.stringify(viewId)});
  if (!win || win.isNull) {
    var v = View.viewById(${JSON.stringify(viewId)});
    if (!v || v.isNull) throw new Error("Image window not found: " + ${JSON.stringify(viewId)});
    win = v.window;
  }
  var action = ${JSON.stringify(options.action)};
  function dumpPreviews() {
    var list = win.previews;
    var out = [];
    for (var i = 0; i < list.length; ++i) {
      var pv = list[i];
      var r = win.previewRect(pv);
      out.push({ id: pv.id, fullId: pv.fullId, rect: [r.x0, r.y0, r.x1, r.y1], width: r.width, height: r.height });
    }
    return out;
  }
  if (action === "list") {
    return JSON.stringify({ viewId: win.mainView.id, previews: dumpPreviews() });
  }
  if (action === "create") {
    var r = ${JSON.stringify(options.rect ?? null)};
    if (!r) throw new Error("rect [x0,y0,x1,y1] is required for create");
    var pid = ${JSON.stringify(options.previewId ?? "")};
    var pv = win.createPreview(new Rect(r[0], r[1], r[2], r[3]), pid);
    if (!pv || pv.isNull) throw new Error("Failed to create preview");
    var pr = win.previewRect(pv);
    return JSON.stringify({ viewId: win.mainView.id, created: { id: pv.id, fullId: pv.fullId, rect: [pr.x0, pr.y0, pr.x1, pr.y1] }, previews: dumpPreviews() });
  }
  if (action === "modify") {
    var pid = ${JSON.stringify(options.previewId ?? "")};
    var r = ${JSON.stringify(options.rect ?? null)};
    if (!pid || !r) throw new Error("previewId and rect are required for modify");
    var pv = win.previewById(pid);
    if (!pv || pv.isNull) throw new Error("Preview not found: " + pid);
    var newId = ${JSON.stringify(options.newId ?? "")};
    win.modifyPreview(pv, new Rect(r[0], r[1], r[2], r[3]), newId);
    return JSON.stringify({ viewId: win.mainView.id, previews: dumpPreviews() });
  }
  if (action === "delete") {
    var pid = ${JSON.stringify(options.previewId ?? "")};
    if (!pid) throw new Error("previewId is required for delete");
    var pv = win.previewById(pid);
    if (!pv || pv.isNull) throw new Error("Preview not found: " + pid);
    win.deletePreview(pv);
    return JSON.stringify({ viewId: win.mainView.id, deleted: pid, previews: dumpPreviews() });
  }
  if (action === "delete_all") {
    win.deletePreviews();
    return JSON.stringify({ viewId: win.mainView.id, previews: [] });
  }
  throw new Error("Unsupported preview action: " + action);
})()`;
}

export function processIconsScript(options: {
  action: "list" | "inspect" | "execute";
  iconId?: string;
  processId?: string;
  viewId?: string;
}): string {
  return `(function(){
  var action = ${JSON.stringify(options.action)};
  if (action === "list") {
    var filterProc = ${JSON.stringify(options.processId ?? null)};
    var ids = filterProc ? ProcessInstance.iconsByProcessId(filterProc) : ProcessInstance.icons();
    var out = [];
    for (var i = 0; i < ids.length; ++i) {
      var id = ids[i];
      var inst = ProcessInstance.fromIcon(id);
      var procId = inst ? inst.processId() : null;
      var desc = "";
      try { if (inst && typeof inst.description === "string") desc = inst.description; } catch (_e) {}
      out.push({ iconId: id, processId: procId, description: desc });
    }
    return JSON.stringify({ count: out.length, icons: out });
  }
  var iconId = ${JSON.stringify(options.iconId ?? "")};
  if (!iconId) throw new Error("iconId is required");
  var inst = ProcessInstance.fromIcon(iconId);
  if (!inst) throw new Error("Process icon not found: " + iconId);
  if (action === "inspect") {
    var jsSource = "";
    try { jsSource = inst.toSource("JavaScript", "P"); } catch (_e) {}
    return JSON.stringify({ iconId: iconId, processId: inst.processId(), description: inst.description || "", source: jsSource });
  }
  if (action === "execute") {
    var vid = ${JSON.stringify(options.viewId ?? null)};
    var started = Date.now();
    var ok;
    if (vid) {
      var v = View.viewById(vid);
      if (!v || v.isNull) throw new Error("Target view not found: " + vid);
      ok = inst.executeOn(v);
    } else {
      ok = inst.executeGlobal();
    }
    if (ok !== true) throw new Error("Process icon '" + iconId + "' execution returned false");
    return JSON.stringify({ iconId: iconId, processId: inst.processId(), viewId: vid, executed: true, durationMs: Date.now() - started });
  }
  throw new Error("Unsupported icon action: " + action);
})()`;
}

export function manageMetadataScript(options: {
  action: "get" | "set_keywords" | "copy";
  viewId: string;
  sourceViewId?: string;
  copyKeywords?: boolean;
  copyWcs?: boolean;
  copyRgbWorkingSpace?: boolean;
  keywords?: Array<{ name: string; value: string; comment?: string }>;
}): string {
  return `(function(){
  function getWin(id) {
    var w = ImageWindow.windowById(id);
    if (w && !w.isNull) return w;
    var v = View.viewById(id);
    if (v && !v.isNull) return v.window;
    throw new Error("Image window not found: " + id);
  }
  var win = getWin(${JSON.stringify(options.viewId)});
  var action = ${JSON.stringify(options.action)};
  if (action === "get") {
    var kws = win.keywords || [];
    var outKw = [];
    for (var i = 0; i < kws.length; ++i) {
      outKw.push({ name: kws[i].name, value: kws[i].strippedValue || kws[i].value, comment: kws[i].comment || "" });
    }
    var astroSummary = null;
    try { if (win.hasAstrometricSolution) astroSummary = win.astrometricSolutionSummary(); } catch (_e) {}
    var rws = null;
    try {
      if (win.rgbWorkingSpace) {
        var y = win.rgbWorkingSpace.Y;
        rws = { gamma: win.rgbWorkingSpace.gamma, Y: [y[0], y[1], y[2]] };
      }
    } catch (_e) {}
    var propIds = [];
    try { propIds = win.mainView.properties || []; } catch (_e) {}
    return JSON.stringify({
      viewId: win.mainView.id,
      hasAstrometricSolution: !!win.hasAstrometricSolution,
      astrometricSolutionSummary: astroSummary,
      rgbWorkingSpace: rws,
      propertyCount: propIds.length,
      properties: propIds.slice(0, 128),
      keywordCount: outKw.length,
      keywords: outKw
    });
  }
  if (action === "set_keywords") {
    var incoming = ${JSON.stringify(options.keywords ?? [])};
    var existing = win.keywords ? win.keywords.slice() : [];
    for (var i = 0; i < incoming.length; ++i) {
      var item = incoming[i];
      var found = false;
      for (var j = 0; j < existing.length; ++j) {
        if (existing[j].name === item.name) {
          existing[j] = new FITSKeyword(item.name, item.value, item.comment || "");
          found = true;
          break;
        }
      }
      if (!found) existing.push(new FITSKeyword(item.name, item.value, item.comment || ""));
    }
    win.keywords = existing;
    return JSON.stringify({ viewId: win.mainView.id, updated: incoming.length, totalKeywords: win.keywords.length });
  }
  if (action === "copy") {
    var srcId = ${JSON.stringify(options.sourceViewId ?? "")};
    if (!srcId) throw new Error("sourceViewId is required for copy");
    var srcWin = getWin(srcId);
    var copiedKeywords = false, copiedWcs = false, copiedRgbWorkingSpace = false;
    if (${JSON.stringify(options.copyKeywords ?? true)}) {
      win.keywords = srcWin.keywords;
      copiedKeywords = true;
    }
    if (${JSON.stringify(options.copyWcs ?? true)} && srcWin.hasAstrometricSolution) {
      copiedWcs = !!win.copyAstrometricSolution(srcWin);
    }
    if (${JSON.stringify(options.copyRgbWorkingSpace ?? true)}) {
      try {
        if (srcWin.rgbWorkingSpace) {
          win.rgbWorkingSpace = srcWin.rgbWorkingSpace;
          copiedRgbWorkingSpace = true;
        }
      } catch (_e) {}
    }
    return JSON.stringify({
      viewId: win.mainView.id,
      sourceViewId: srcWin.mainView.id,
      copiedKeywords: copiedKeywords,
      copiedWcs: copiedWcs,
      copiedRgbWorkingSpace: copiedRgbWorkingSpace,
      hasAstrometricSolution: !!win.hasAstrometricSolution
    });
  }
  throw new Error("Unsupported metadata action: " + action);
})()`;
}

export function exportDeliverableScript(options: {
  viewId: string;
  outputPath: string;
  bitDepth?: "8" | "16" | "32f";
  iccProfile?: string;
  quality?: number;
  overwrite?: boolean;
  compression?: string;
  maxEdge?: number;
}): string {
  return `(function(){
  var srcView = View.viewById(${JSON.stringify(options.viewId)});
  if (!srcView || srcView.isNull) throw new Error("View not found: " + ${JSON.stringify(options.viewId)});
  var outPath = ${JSON.stringify(options.outputPath)};
  var overwrite = ${JSON.stringify(options.overwrite ?? true)};
  if (!overwrite && File.exists(outPath)) throw new Error("Output already exists (pass overwrite:true): " + outPath);

  var srcWin = srcView.window;
  var src = srcView.image;
  var tmpId = "_bifrost_export_tmp", idx = 0;
  for (;;) {
    var ex = ImageWindow.windowById(tmpId);
    if (!ex || ex.isNull) break;
    tmpId = "_bifrost_export_tmp_" + (++idx);
  }
  var tw = new ImageWindow(src.width, src.height, src.numberOfChannels, src.bitsPerSample, src.isReal, src.isColor, tmpId);
  if (tw.isNull) throw new Error("Failed to allocate temporary export window");
  try {
    src.pushSelections();
    try {
      src.resetSelections();
      tw.mainView.beginProcess();
      try { tw.mainView.image.assign(src); } finally { tw.mainView.endProcess(); }
    } finally {
      src.popSelections();
    }
    try { tw.keywords = srcWin.keywords; } catch (_e) {}
    try { if (srcWin.hasAstrometricSolution) tw.copyAstrometricSolution(srcWin); } catch (_e) {}

    var maxEdge = ${JSON.stringify(options.maxEdge ?? 0)};
    if (maxEdge > 0) {
      var longE = Math.max(tw.mainView.image.width, tw.mainView.image.height);
      if (longE > maxEdge) {
        var RS = new Resample;
        RS.xSize = maxEdge / longE;
        RS.ySize = RS.xSize;
        RS.mode = Resample.RelativeDimensions;
        RS.interpolation = Resample.Auto;
        if (RS.executeOn(tw.mainView, false) !== true) throw new Error("Resample failed");
      }
    }

    var iccTarget = ${JSON.stringify(options.iccProfile ?? null)};
    var iccApplied = null;
    if (iccTarget) {
      var ICC = new ICCProfileTransformation;
      ICC.targetProfile = iccTarget;
      ICC.toDefaultProfile = false;
      ICC.renderingIntent = ICCProfileTransformation.Perceptual;
      ICC.useBlackPointCompensation = true;
      ICC.useFloatingPointTransformation = true;
      if (ICC.executeOn(tw.mainView, false) === true) iccApplied = iccTarget;
    }

    var ext = outPath.toLowerCase();
    function hasExt(s, suf) { return s.length >= suf.length && s.slice(s.length - suf.length) === suf; }
    var depth = ${JSON.stringify(options.bitDepth ?? null)};
    if (!depth) {
      if (hasExt(ext, ".jpg") || hasExt(ext, ".jpeg")) depth = "8";
      else if (hasExt(ext, ".tif") || hasExt(ext, ".tiff") || hasExt(ext, ".png")) depth = "16";
      else depth = "32f";
    }
    if (depth === "8") tw.setSampleFormat(8, false);
    else if (depth === "16") tw.setSampleFormat(16, false);
    else tw.setSampleFormat(32, true);

    var hints = "";
    if (hasExt(ext, ".xisf")) hints = "compression-codec " + ${JSON.stringify(options.compression ?? "zlib+sh")};
    else if (hasExt(ext, ".jpg") || hasExt(ext, ".jpeg")) hints = "quality " + ${JSON.stringify(options.quality ?? 100)};
    else if (hasExt(ext, ".tif") || hasExt(ext, ".tiff")) hints = "compression-codec none";

    var ok = tw.saveAs(outPath, false, false, true, false, hints);
    if (!ok) throw new Error("Failed to export image to: " + outPath);
    var outW = tw.mainView.image.width, outH = tw.mainView.image.height;
    return JSON.stringify({
      viewId: ${JSON.stringify(options.viewId)},
      outputPath: outPath,
      width: outW,
      height: outH,
      bitDepth: depth,
      iccProfile: iccApplied,
      hints: hints
    });
  } finally {
    if (tw && !tw.isNull) tw.forceClose();
  }
})()`;
}

/**
 * Pure native PixInsight multi-view side-by-side comparison plate (uses built-in Bitmap + Graphics with zero external dependencies).
 */
export function renderCompareScript(options: {
  viewIds: string[];
  outputPath: string;
  labels?: string[];
  stf?: "auto" | "auto_unlinked" | "asis" | "view";
  rect?: [number, number, number, number];
  maxTileEdge?: number;
  columns?: number;
  quality?: number;
  displayFunction?: number[][];
}): string {
  const maxTile = options.maxTileEdge ?? 900;
  const cols = options.columns ?? Math.min(options.viewIds.length, 2);
  const q = Math.min(100, Math.max(10, Math.trunc(options.quality ?? 93)));
  return `(function(){
  var ids = ${JSON.stringify(options.viewIds)};
  var labels = ${JSON.stringify(options.labels ?? null)};
  var mode = ${JSON.stringify(options.stf ?? "asis")};
  var rect = ${JSON.stringify(options.rect ?? null)};
  var maxTile = ${JSON.stringify(maxTile)};
  var cols = ${JSON.stringify(cols)};
  var sharedDisplay = ${JSON.stringify(options.displayFunction ?? null)};
  var mtf = function(m, x){ if (x <= 0) return 0; if (x >= 1) return 1; return ((m - 1)*x)/(((2*m - 1)*x) - m); };

  var tiles = [];
  for (var i = 0; i < ids.length; ++i) {
    var v = View.viewById(ids[i]);
    if (!v || v.isNull) throw new Error("View not found: " + ids[i]);
    var src = v.image;
    var tw = null;
    try {
      src.pushSelections();
      var htRows = null;
      var disp = sharedDisplay;
      try {
        src.resetSelections();
        if (!disp && (mode === "auto" || mode === "auto_unlinked")) {
          var nch = src.isColor ? Math.min(src.numberOfChannels, 3) : 1;
          var meds = [], mads = [];
          for (var c = 0; c < nch; ++c) {
            src.selectedChannel = c;
            meds.push(src.median());
            mads.push(src.MAD());
          }
          src.resetSelections();
          if (mode === "auto_unlinked" && nch === 3) {
            htRows = {};
            for (var c = 0; c < 3; ++c) {
              if (meds[c] <= 2*1.4826*mads[c]) htRows[c] = [0, 0.01, 1];
              else {
                var cc0 = Math.max(0, Math.min(1, meds[c] - 2.8*1.4826*mads[c]));
                var cDen = 1 - cc0;
                htRows[c] = [cc0, cDen > 1e-9 ? mtf(0.25, (meds[c] - cc0) / cDen) : 0.5, 1];
              }
            }
          } else {
            var med = 0, mad = 0;
            for (var c = 0; c < nch; ++c) { med += meds[c]/nch; mad += mads[c]/nch; }
            if (med <= 2*1.4826*mad) htRows = { 3: [0, 0.01, 1] };
            else {
              var c0 = Math.max(0, Math.min(1, med - 2.8*1.4826*mad));
              var den = 1 - c0;
              htRows = { 3: [c0, den > 1e-9 ? mtf(0.25, (med - c0) / den) : 0.5, 1] };
            }
          }
        } else if (!disp && mode === "view") {
          disp = v.stf;
        }
        var x0 = 0, y0 = 0, x1 = src.width, y1 = src.height;
        if (rect) {
          x0 = Math.max(0, Math.min(src.width - 1, Math.round(rect[0])));
          y0 = Math.max(0, Math.min(src.height - 1, Math.round(rect[1])));
          x1 = Math.max(x0 + 1, Math.min(src.width, Math.round(rect[2])));
          y1 = Math.max(y0 + 1, Math.min(src.height, Math.round(rect[3])));
        }
        var tmpId = "_bifrost_cmp_" + i, idx = 0;
        for (;;) {
          var ex = ImageWindow.windowById(tmpId);
          if (!ex || ex.isNull) break;
          tmpId = "_bifrost_cmp_" + i + "_" + (++idx);
        }
        tw = new ImageWindow(x1 - x0, y1 - y0, src.numberOfChannels, 32, true, src.isColor, tmpId);
        if (tw.isNull) throw new Error("Failed to create temp tile window");
        tw.mainView.beginProcess();
        try {
          if (rect) src.selectedRect = new Rect(x0, y0, x1, y1);
          tw.mainView.image.assign(src);
        } finally {
          tw.mainView.endProcess();
        }
      } finally {
        src.popSelections();
      }
      if (disp) {
        tw.mainView.beginProcess();
        try { tw.mainView.image.applyDisplayFunction(disp); } finally { tw.mainView.endProcess(); }
      } else if (htRows) {
        var P = new HistogramTransformation;
        var H = [[0,0.5,1,0,1],[0,0.5,1,0,1],[0,0.5,1,0,1],[0,0.5,1,0,1],[0,0.5,1,0,1]];
        for (var rk in htRows) { var t = htRows[rk]; H[rk|0] = [t[0], t[1], t[2], 0, 1]; }
        P.H = H;
        if (P.executeOn(tw.mainView, false) === false) throw new Error("HistogramTransformation failed");
      }
      var longE = Math.max(tw.mainView.image.width, tw.mainView.image.height);
      if (longE > maxTile) {
        var RS = new Resample;
        RS.xSize = maxTile / longE;
        RS.ySize = RS.xSize;
        RS.mode = Resample.RelativeDimensions;
        RS.interpolation = Resample.Auto;
        if (RS.executeOn(tw.mainView, false) === false) throw new Error("Resample failed");
      }
      var bmp = tw.mainView.image.render();
      var title = (labels && labels[i]) ? labels[i] : ids[i];
      tiles.push({ id: ids[i], title: title, bmp: bmp, w: bmp.width, h: bmp.height });
    } finally {
      if (tw && !tw.isNull) tw.forceClose();
    }
  }

  var tileW = 0, tileH = 0;
  for (var i = 0; i < tiles.length; ++i) {
    if (tiles[i].w > tileW) tileW = tiles[i].w;
    if (tiles[i].h > tileH) tileH = tiles[i].h;
  }
  var rows = Math.ceil(tiles.length / cols);
  var pad = 14, hdr = 34;
  var totalW = cols * tileW + (cols + 1) * pad;
  var totalH = rows * (tileH + hdr) + (rows + 1) * pad;

  var canvas = new Bitmap(totalW, totalH);
  canvas.fill(0xFF121418);
  var G = new Graphics(canvas);
  try {
    G.antialiasing = true;
    G.textAntialiasing = true;
    G.font = new Font(1, 13);
    G.pen = new Pen(0xFFE8ECF2);
    for (var i = 0; i < tiles.length; ++i) {
      var r = Math.floor(i / cols);
      var c = i % cols;
      var ox = pad + c * (tileW + pad);
      var oy = pad + r * (tileH + hdr + pad);
      G.drawText(ox + 4, oy + 22, (i + 1) + ". " + tiles[i].title);
      G.drawBitmap(ox, oy + hdr, tiles[i].bmp);
    }
  } finally {
    G.end();
  }
  if (canvas.save(${JSON.stringify(options.outputPath)}, ${q}) === false) {
    throw new Error("Failed to save comparison JPEG: " + ${JSON.stringify(options.outputPath)});
  }
  return JSON.stringify({
    viewIds: ids,
    path: ${JSON.stringify(options.outputPath)},
    width: totalW,
    height: totalH,
    tileWidth: tileW,
    tileHeight: tileH,
    columns: cols,
    rows: rows,
    stfMode: mode,
    rect: rect
  });
})()`;
}
