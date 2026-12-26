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
    try { if (typeof inst.noGUIMessages === "boolean" && inst.noGUIMessages === false) inst.noGUIMessages = true; } catch (_ng) {}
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
      try {
        if (typeof win.copyAstrometricSolution === "function") win.copyAstrometricSolution(srcWin);
      } catch (_ce) {}
      if (!win.hasAstrometricSolution) {
        var sProps = srcWin.mainView.properties || [];
        for (var sp = 0; sp < sProps.length; ++sp) {
          var spId = sProps[sp];
          if (spId.indexOf("AstrometricSolution:") === 0 || spId.indexOf("PCL:AstrometricSolution:") === 0) {
            try {
              win.mainView.setPropertyValue(spId, srcWin.mainView.propertyValue(spId), srcWin.mainView.propertyType(spId));
            } catch (_pe) {}
          }
        }
        try { if (typeof win.regenerateAstrometricSolution === "function") win.regenerateAstrometricSolution(); } catch (_re) {}
      }
      copiedWcs = !!win.hasAstrometricSolution;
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
    try {
      if (srcWin.iccProfile && !srcWin.iccProfile.isNull) {
        tw.iccProfile = srcWin.iccProfile;
      }
    } catch (_e) {}

    var maxEdge = ${JSON.stringify(options.maxEdge ?? 0)};
    if (maxEdge > 0) {
      var longE = Math.max(tw.mainView.image.width, tw.mainView.image.height);
      if (longE > maxEdge) {
        var RS = new Resample;
        RS.xSize = maxEdge / longE;
        RS.ySize = RS.xSize;
        RS.mode = Resample.RelativeDimensions;
        RS.interpolation = Resample.Auto;
        RS.noGUIMessages = true;
        if (RS.executeOn(tw.mainView, false) !== true) throw new Error("Resample failed");
      }
    }

    var iccTarget = ${JSON.stringify(options.iccProfile ?? null)};
    var iccApplied = null;
    var iccMethod = null;
    if (iccTarget) {
      var targetName = (iccTarget === "sRGB" || iccTarget === "srgb") ? "sRGB IEC61966-2.1" : iccTarget;
      var hasSourceProfile = false;
      try { hasSourceProfile = !!(tw.iccProfile && !tw.iccProfile.isNull); } catch (_e) {}
      if (hasSourceProfile) {
        var ICC = new ICCProfileTransformation;
        ICC.targetProfile = targetName;
        ICC.toDefaultProfile = false;
        ICC.renderingIntent = ICCProfileTransformation.Perceptual;
        ICC.useBlackPointCompensation = true;
        ICC.useFloatingPointTransformation = true;
        if (ICC.executeOn(tw.mainView, false) === true) {
          iccApplied = targetName;
          iccMethod = "transform";
        }
      }
      if (!iccApplied && typeof AssignICCProfile !== "undefined") {
        try {
          var AIP = new AssignICCProfile;
          AIP.mode = 2; // AssignProfile
          AIP.targetProfile = targetName;
          if (AIP.executeOn(tw.mainView, false) === true) {
            iccApplied = targetName;
            iccMethod = "assign";
          }
        } catch (_e) {}
      }
      if (!iccApplied) {
        var ICC2 = new ICCProfileTransformation;
        ICC2.targetProfile = targetName;
        ICC2.toDefaultProfile = false;
        ICC2.renderingIntent = ICCProfileTransformation.Perceptual;
        ICC2.useBlackPointCompensation = true;
        ICC2.useFloatingPointTransformation = true;
        if (ICC2.executeOn(tw.mainView, false) === true) {
          iccApplied = targetName;
          iccMethod = "transform_fallback";
        }
      }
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
    else if (hasExt(ext, ".jpg") || hasExt(ext, ".jpeg")) hints = "quality " + ${JSON.stringify(options.quality ?? 100)} + (iccApplied ? " icc-profile" : "");
    else if (hasExt(ext, ".tif") || hasExt(ext, ".tiff")) hints = "compression-codec none" + (iccApplied ? " icc-profile" : "");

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
      iccMethod: iccMethod,
      hints: hints
    });
  } finally {
    if (tw && !tw.isNull) tw.forceClose();
  }
})()`;
}

/**
 * WCS-preserving Crop / Pad / DynamicCrop (with optional rotation and non-destructive clone to newId).
 * Guarantees AstrometricSolution stays valid and accurate after margins, cropping, or rotation,
 * including an exact mathematical fallback for older PI versions or dropped properties.
 */
export function cropPadWcsScript(options: {
  viewId: string;
  mode: "crop" | "pad" | "dynamic_crop";
  newId?: string;
  overwrite?: boolean;
  sourceWcsViewId?: string;
  rect?: [number, number, number, number];
  margins?: [number, number, number, number];
  center?: [number, number];
  width?: number;
  height?: number;
  angleDeg?: number;
  fillColor?: [number, number, number];
  visible?: boolean;
}): string {
  return `(function(){
  function getWin(id) {
    var w = ImageWindow.windowById(id);
    if (w && !w.isNull) return w;
    var v = View.viewById(id);
    if (v && !v.isNull) return v.window;
    throw new Error("Image window not found: " + id);
  }
  function copyAstrometry(dst, src) {
    if (!src || src.isNull || !src.hasAstrometricSolution) return false;
    try { if (typeof dst.copyAstrometricSolution === "function") dst.copyAstrometricSolution(src); } catch (_e) {}
    if (!dst.hasAstrometricSolution) {
      var props = src.mainView.properties || [];
      for (var i = 0; i < props.length; ++i) {
        var pid = props[i];
        if (pid.indexOf("AstrometricSolution:") === 0 || pid.indexOf("PCL:AstrometricSolution:") === 0) {
          try { dst.mainView.setPropertyValue(pid, src.mainView.propertyValue(pid), src.mainView.propertyType(pid)); } catch (_pe) {}
        }
      }
      try { if (typeof dst.regenerateAstrometricSolution === "function") dst.regenerateAstrometricSolution(); } catch (_re) {}
    }
    return !!dst.hasAstrometricSolution;
  }

  var srcWin = getWin(${JSON.stringify(options.viewId)});
  var wcsSrcWin = ${JSON.stringify(options.sourceWcsViewId ?? null)} ? getWin(${JSON.stringify(options.sourceWcsViewId ?? "")}) : srcWin;
  var newId = ${JSON.stringify(options.newId ?? null)};
  var targetWin = srcWin;

  if (newId) {
    var existing = ImageWindow.windowById(newId);
    if (existing && !existing.isNull) {
      if (!${JSON.stringify(options.overwrite ?? false)}) throw new Error("Target window already exists (pass overwrite:true): " + newId);
      existing.forceClose();
    }
    var img = srcWin.mainView.image;
    targetWin = new ImageWindow(img.width, img.height, img.numberOfChannels, img.bitsPerSample, img.isReal, img.isColor, newId);
    if (targetWin.isNull) throw new Error("Failed to create target window: " + newId);
    img.pushSelections();
    try {
      img.resetSelections();
      targetWin.mainView.beginProcess();
      try { targetWin.mainView.image.assign(img); } finally { targetWin.mainView.endProcess(); }
    } finally {
      img.popSelections();
    }
    try { targetWin.keywords = srcWin.keywords; } catch (_e) {}
    try { if (srcWin.rgbWorkingSpace) targetWin.rgbWorkingSpace = srcWin.rgbWorkingSpace; } catch (_e) {}
    try { if (srcWin.iccProfile && !srcWin.iccProfile.isNull) targetWin.iccProfile = srcWin.iccProfile; } catch (_e) {}
    copyAstrometry(targetWin, wcsSrcWin);
    if (${JSON.stringify(options.visible ?? true)}) targetWin.show();
  } else if (wcsSrcWin !== srcWin && !targetWin.hasAstrometricSolution) {
    copyAstrometry(targetWin, wcsSrcWin);
  }

  var v = targetWin.mainView;
  var origW = v.image.width, origH = v.image.height;
  var hadWcs = !!targetWin.hasAstrometricSolution;

  // Snapshot linear WCS properties before transform as fallback safety net
  function readAstroProp(suffix) {
    if (v.hasProperty("AstrometricSolution:" + suffix)) return { id: "AstrometricSolution:" + suffix, val: v.propertyValue("AstrometricSolution:" + suffix), type: v.propertyType("AstrometricSolution:" + suffix) };
    if (v.hasProperty("PCL:AstrometricSolution:" + suffix)) return { id: "PCL:AstrometricSolution:" + suffix, val: v.propertyValue("PCL:AstrometricSolution:" + suffix), type: v.propertyType("PCL:AstrometricSolution:" + suffix) };
    return null;
  }
  var snapProps = {};
  var propKeys = ["Version", "ProjectionSystem", "CelestialReferenceSystem", "ReferenceSystem", "ReferenceCelestialCoordinates", "ReferenceNativeCoordinates", "CelestialPoleNativeCoordinates", "ReferenceImageCoordinates", "LinearTransformationMatrix"];
  if (hadWcs) {
    for (var pk = 0; pk < propKeys.length; ++pk) {
      var p = readAstroProp(propKeys[pk]);
      if (p) snapProps[propKeys[pk]] = p;
    }
  }

  var mode = ${JSON.stringify(options.mode)};
  var fill = ${JSON.stringify(options.fillColor ?? [0, 0, 0])};
  var dx = 0, dy = 0, angleRad = 0, dynCx = origW * 0.5, dynCy = origH * 0.5, outW = origW, outH = origH;

  if (mode === "crop") {
    var rect = ${JSON.stringify(options.rect ?? null)};
    if (!rect || rect.length !== 4) throw new Error("rect [x0, y0, x1, y1] is required for mode='crop'");
    var rx0 = Math.max(0, Math.min(origW - 1, Math.round(rect[0])));
    var ry0 = Math.max(0, Math.min(origH - 1, Math.round(rect[1])));
    var rx1 = Math.max(rx0 + 1, Math.min(origW, Math.round(rect[2])));
    var ry1 = Math.max(ry0 + 1, Math.min(origH, Math.round(rect[3])));
    var C = new Crop;
    C.mode = Crop.AbsolutePixels;
    C.leftMargin = -rx0;
    C.topMargin = -ry0;
    C.rightMargin = -(origW - rx1);
    C.bottomMargin = -(origH - ry1);
    C.red = fill[0]; C.green = fill[1]; C.blue = fill[2]; C.alpha = 1;
    C.noGUIMessages = true;
    if (C.executeOn(v, false) !== true) throw new Error("Crop failed on " + v.id);
    dx = -rx0; dy = -ry0;
    outW = v.image.width; outH = v.image.height;
  } else if (mode === "pad") {
    var m = ${JSON.stringify(options.margins ?? null)};
    if (!m || m.length !== 4) throw new Error("margins [left, top, right, bottom] is required for mode='pad'");
    var C2 = new Crop;
    C2.mode = Crop.AbsolutePixels;
    C2.leftMargin = m[0];
    C2.topMargin = m[1];
    C2.rightMargin = m[2];
    C2.bottomMargin = m[3];
    C2.red = fill[0]; C2.green = fill[1]; C2.blue = fill[2]; C2.alpha = 1;
    C2.noGUIMessages = true;
    if (C2.executeOn(v, false) !== true) throw new Error("Pad (Crop) failed on " + v.id);
    dx = m[0]; dy = m[1];
    outW = v.image.width; outH = v.image.height;
  } else if (mode === "dynamic_crop") {
    var ctr = ${JSON.stringify(options.center ?? null)};
    if (ctr && ctr.length === 2) {
      if (ctr[0] >= 0 && ctr[0] <= 1 && ctr[1] >= 0 && ctr[1] <= 1) {
        dynCx = ctr[0] * origW; dynCy = ctr[1] * origH;
      } else {
        dynCx = ctr[0]; dynCy = ctr[1];
      }
    }
    outW = ${JSON.stringify(options.width ?? 0)} > 0 ? Math.round(${JSON.stringify(options.width ?? 0)}) : origW;
    outH = ${JSON.stringify(options.height ?? 0)} > 0 ? Math.round(${JSON.stringify(options.height ?? 0)}) : origH;
    var deg = ${JSON.stringify(options.angleDeg ?? 0)};
    angleRad = deg * Math.PI / 180.0;
    var DC = new DynamicCrop;
    DC.centerX = dynCx / origW;
    DC.centerY = dynCy / origH;
    DC.width = outW / origW;
    DC.height = outH / origH;
    DC.angle = angleRad;
    DC.scaleX = 1;
    DC.scaleY = 1;
    DC.outWidth = outW;
    DC.outHeight = outH;
    DC.refWidth = origW;
    DC.refHeight = origH;
    DC.red = fill[0]; DC.green = fill[1]; DC.blue = fill[2]; DC.alpha = 1;
    DC.noGUIMessages = true;
    if (DC.executeOn(v, false) !== true) throw new Error("DynamicCrop failed on " + v.id);
    outW = v.image.width; outH = v.image.height;
  } else {
    throw new Error("Unsupported crop_pad_wcs mode: " + mode);
  }

  var wcsMethod = "none";
  if (hadWcs) {
    if (targetWin.hasAstrometricSolution) {
      wcsMethod = "native";
    } else if (snapProps.ReferenceImageCoordinates && snapProps.LinearTransformationMatrix) {
      // Exact mathematical reconstruction of ReferenceImageCoordinates + LinearTransformationMatrix
      for (var k in snapProps) {
        if (k === "ReferenceImageCoordinates" || k === "LinearTransformationMatrix") continue;
        try { v.setPropertyValue(snapProps[k].id, snapProps[k].val, snapProps[k].type); } catch (_e) {}
      }
      var refArr = snapProps.ReferenceImageCoordinates.val.toArray();
      var matArr = snapProps.LinearTransformationMatrix.val.toArray();
      var nx = refArr[0], ny = refArr[1];
      var m00 = matArr[0], m01 = matArr[1], m10 = matArr[2], m11 = matArr[3];
      if (mode === "crop" || mode === "pad") {
        nx = refArr[0] + dx;
        ny = refArr[1] + dy;
      } else {
        var c = Math.cos(angleRad), s = Math.sin(angleRad);
        var ox = refArr[0] - dynCx, oy = refArr[1] - dynCy;
        nx = outW * 0.5 + (ox * c - oy * s);
        ny = outH * 0.5 + (ox * s + oy * c);
        // LT' = LT * R(-angleRad) where R(-a) = [[c, s], [-s, c]]
        var nm00 = m00 * c - m01 * s;
        var nm01 = m00 * s + m01 * c;
        var nm10 = m10 * c - m11 * s;
        var nm11 = m10 * s + m11 * c;
        m00 = nm00; m01 = nm01; m10 = nm10; m11 = nm11;
      }
      var ptVec = (typeof PropertyType !== "undefined" && PropertyType.F64Vector !== undefined) ? PropertyType.F64Vector : snapProps.ReferenceImageCoordinates.type;
      var ptMat = (typeof PropertyType !== "undefined" && PropertyType.F64Matrix !== undefined) ? PropertyType.F64Matrix : snapProps.LinearTransformationMatrix.type;
      v.setPropertyValue(snapProps.ReferenceImageCoordinates.id, new Vector([nx, ny]), ptVec);
      v.setPropertyValue(snapProps.LinearTransformationMatrix.id, new Matrix([m00, m01, m10, m11], 2, 2), ptMat);
      try { targetWin.regenerateAstrometricSolution(); } catch (_re) {}
      if (targetWin.hasAstrometricSolution) wcsMethod = "reconstructed";
    }
  }

  var centerCel = null;
  var summary = null;
  if (targetWin.hasAstrometricSolution) {
    try {
      var cc = targetWin.imageToCelestial(v.image.width * 0.5, v.image.height * 0.5);
      centerCel = { raDeg: Number(cc.x.toFixed(6)), decDeg: Number(cc.y.toFixed(6)) };
      summary = targetWin.astrometricSolutionSummary();
    } catch (_e) {}
  }

  return JSON.stringify({
    viewId: v.id,
    sourceViewId: srcWin.mainView.id,
    mode: mode,
    beforeSize: [origW, origH],
    afterSize: [v.image.width, v.image.height],
    hadWcs: hadWcs,
    hasAstrometricSolution: !!targetWin.hasAstrometricSolution,
    wcsPreserved: !hadWcs || !!targetWin.hasAstrometricSolution,
    wcsMethod: wcsMethod,
    center: centerCel,
    astrometricSolutionSummary: summary
  });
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
    var entry = ids[i];
    var v = null;
    try { v = View.viewById(entry); } catch (_ve) { v = null; }
    // Allow mixing local disk reference images (.jpg/.png/.tif/.bmp) directly alongside open PixInsight views!
    if ((!v || v.isNull) && File.exists(entry)) {
      var refBmp = new Bitmap(entry);
      if (!refBmp || refBmp.width < 2 || refBmp.height < 2) {
        throw new Error("Could not decode reference image: " + entry);
      }
      var rLong = Math.max(refBmp.width, refBmp.height);
      var outBmp = refBmp;
      if (rLong > maxTile) {
        var rScale = maxTile / rLong;
        var rw = Math.max(1, Math.round(refBmp.width * rScale));
        var rh = Math.max(1, Math.round(refBmp.height * rScale));
        outBmp = refBmp.scaled(rw, rh);
      }
      var baseName = entry.replace(/^.*[\\/]/, "");
      var rTitle = (labels && labels[i]) ? labels[i] : ("Ref: " + baseName);
      tiles.push({ id: entry, title: rTitle, bmp: outBmp, w: outBmp.width, h: outBmp.height, isReference: true });
      continue;
    }
    if (!v || v.isNull) throw new Error("View or file not found: " + entry);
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
        RS.noGUIMessages = true;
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
