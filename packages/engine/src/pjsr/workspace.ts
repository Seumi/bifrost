/**
 * High-frequency PixInsight workspace & pipeline PJSR builders:
 *  - clone_image: duplicate a view preserving geometry, bit depth, FITS keywords, WCS & properties
 *  - set_mask: attach/invert/enable/hide/remove a mask on a window
 *  - manage_windows: batch close / iconize / show windows
 *  - listWindowStates / restoreWindowState: checkpoint inspection & restoration
 *  - pipelineScript: multi-step atomic execution with guaranteed cleanupViewIds in finally
 */

export interface PipelineStep {
  action: "clone" | "process" | "set_mask" | "remove_mask" | "close" | "iconize" | "show";
  viewId?: string;
  newId?: string;
  visible?: boolean;
  iconic?: boolean;
  overwrite?: boolean;
  processId?: string;
  settings?: Record<string, unknown>;
  maskViewId?: string;
  enabled?: boolean;
  inverted?: boolean;
  showMask?: boolean;
  discardUnsavedChanges?: boolean;
}

export function cloneImageScript(
  viewId: string,
  newId: string,
  options: { visible?: boolean; iconic?: boolean; overwrite?: boolean } = {},
): string {
  const visible = options.visible ?? true;
  const iconic = options.iconic ?? false;
  const overwrite = options.overwrite ?? false;
  return `(function(){
  var srcView = View.viewById(${JSON.stringify(viewId)});
  if (!srcView || srcView.isNull) throw new Error("View not found: " + ${JSON.stringify(viewId)});
  var dstId = ${JSON.stringify(newId)};
  var existing = ImageWindow.windowById(dstId);
  if (existing && !existing.isNull) {
    if (!${JSON.stringify(overwrite)}) throw new Error("Target image already exists: " + dstId);
    existing.forceClose();
  }
  var srcWin = srcView.window;
  var src = srcView.image;
  var w = src.width, h = src.height, ch = src.numberOfChannels, bits = src.bitsPerSample;
  var isFloat = src.isReal, isColor = src.isColor;
  var dstWin = new ImageWindow(w, h, ch, bits, isFloat, isColor, dstId);
  if (dstWin.isNull) throw new Error("Failed to create cloned image: " + dstId);
  src.pushSelections();
  try {
    src.resetSelections();
    dstWin.mainView.beginProcess();
    try {
      dstWin.mainView.image.assign(src);
    } finally {
      dstWin.mainView.endProcess();
    }
  } finally {
    src.popSelections();
  }
  try { dstWin.keywords = srcWin.keywords; } catch (_e) {}
  try {
    if (srcWin.hasAstrometricSolution && typeof dstWin.copyAstrometricSolution === "function") {
      dstWin.copyAstrometricSolution(srcWin);
    }
  } catch (_e) {}
  if (${JSON.stringify(visible)}) {
    dstWin.show();
    if (${JSON.stringify(iconic)}) dstWin.iconize();
  }
  return JSON.stringify({
    sourceViewId: srcView.fullId || ${JSON.stringify(viewId)},
    newId: dstWin.mainView.id,
    width: w, height: h, channels: ch, bits: bits, floatingPoint: isFloat, color: isColor,
    visible: ${JSON.stringify(visible)}, iconic: ${JSON.stringify(iconic)},
    hasAstrometricSolution: !!dstWin.hasAstrometricSolution
  });
})()`;
}

export function setMaskScript(
  viewId: string,
  options: { maskViewId?: string | null; remove?: boolean; enabled?: boolean; inverted?: boolean; showMask?: boolean },
): string {
  return `(function(){
  var win = ImageWindow.windowById(${JSON.stringify(viewId)});
  if (!win || win.isNull) {
    var v = View.viewById(${JSON.stringify(viewId)});
    if (!v || v.isNull) throw new Error("Image window not found: " + ${JSON.stringify(viewId)});
    win = v.window;
  }
  var doRemove = ${JSON.stringify(Boolean(options.remove) || options.maskViewId === null)};
  if (doRemove) {
    win.removeMask();
    return JSON.stringify({ viewId: win.mainView.id, hasMask: false, maskId: null, enabled: false, inverted: false, showMask: false });
  }
  var maskId = ${JSON.stringify(options.maskViewId ?? null)};
  if (maskId !== null) {
    var maskWin = ImageWindow.windowById(maskId);
    if (!maskWin || maskWin.isNull) {
      var mv = View.viewById(maskId);
      if (!mv || mv.isNull) throw new Error("Mask image not found: " + maskId);
      maskWin = mv.window;
    }
    var inverted = ${JSON.stringify(options.inverted ?? false)};
    win.setMask(maskWin, inverted);
  } else if (${JSON.stringify(options.inverted !== undefined)}) {
    win.maskInverted = ${JSON.stringify(Boolean(options.inverted))};
  }
  if (${JSON.stringify(options.enabled !== undefined)}) {
    win.maskEnabled = ${JSON.stringify(Boolean(options.enabled))};
  }
  if (${JSON.stringify(options.showMask !== undefined)}) {
    win.maskVisible = ${JSON.stringify(Boolean(options.showMask))};
  }
  var currentMask = win.mask;
  return JSON.stringify({
    viewId: win.mainView.id,
    hasMask: !!(currentMask && !currentMask.isNull),
    maskId: (currentMask && !currentMask.isNull) ? currentMask.mainView.id : null,
    enabled: !!win.maskEnabled,
    inverted: !!win.maskInverted,
    showMask: !!win.maskVisible
  });
})()`;
}

export function manageWindowsScript(options: {
  closeIds?: string[];
  closeAllExcept?: string[];
  discardUnsavedChanges?: boolean;
  iconizeIds?: string[];
  showIds?: string[];
  stfIds?: string[];
  stfMode?: "auto" | "auto_unlinked" | "reset" | "explicit";
  shadowsClipping?: number;
  targetBackground?: number;
  displayFunction?: number[][];
}): string {
  const closeAllExceptBlock = options.closeAllExcept !== undefined
    ? `
  var keepList = ${JSON.stringify(options.closeAllExcept)};
  var keepSet = {};
  for (var ki = 0; ki < keepList.length; ++ki) keepSet[keepList[ki]] = true;
  var openSnap = ImageWindow.windows.slice();
  for (var wi = 0; wi < openSnap.length; ++wi) {
    var ow = openSnap[wi];
    if (!ow || ow.isNull) continue;
    var oid = ow.mainView.id;
    if (keepSet[oid] || handledClose[oid]) continue;
    tryCloseWindow(ow, oid);
  }`
    : "";
  return `(function(){
  var closed = [], skippedUnsaved = [], iconized = [], shown = [], stfUpdated = [], missing = [];
  var closeIds = ${JSON.stringify(options.closeIds ?? [])};
  var discard = ${JSON.stringify(options.discardUnsavedChanges ?? true)};
  var iconizeIds = ${JSON.stringify(options.iconizeIds ?? [])};
  var showIds = ${JSON.stringify(options.showIds ?? [])};
  var stfIds = ${JSON.stringify(options.stfIds ?? [])};
  var stfMode = ${JSON.stringify(options.stfMode ?? "auto")};
  var shadowsK = ${JSON.stringify(options.shadowsClipping ?? -2.8)};
  var targetB = ${JSON.stringify(options.targetBackground ?? 0.25)};
  var explicitStf = ${JSON.stringify(options.displayFunction ?? null)};
  var mtf = function(m, x){ if (x <= 0) return 0; if (x >= 1) return 1; return ((m - 1)*x)/(((2*m - 1)*x) - m); };
  var handledClose = {};
  function tryCloseWindow(w, id) {
    handledClose[id] = true;
    // Never call interactive ImageWindow close: PixInsight spawns a synchronous modal Qt dialog
    // (even on saved, unmodified images with nonempty processing history) that deadlocks
    // the GUI root thread and Bifrost IPC. Check dirty/unsaved state in PJSR and forceClose().
    if (!discard && (w.isModified || !w.filePath)) {
      skippedUnsaved.push(id);
      return;
    }
    w.forceClose();
    closed.push(id);
  }
  for (var i = 0; i < closeIds.length; ++i) {
    var w = ImageWindow.windowById(closeIds[i]);
    if (!w || w.isNull) { missing.push(closeIds[i]); continue; }
    tryCloseWindow(w, closeIds[i]);
  }${closeAllExceptBlock}
  for (var i = 0; i < iconizeIds.length; ++i) {
    var w = ImageWindow.windowById(iconizeIds[i]);
    if (!w || w.isNull) { missing.push(iconizeIds[i]); continue; }
    w.show();
    w.iconize();
    iconized.push(iconizeIds[i]);
  }
  for (var i = 0; i < showIds.length; ++i) {
    var w = ImageWindow.windowById(showIds[i]);
    if (!w || w.isNull) { missing.push(showIds[i]); continue; }
    w.show();
    if (w.iconic) w.show();
    shown.push(showIds[i]);
  }
  for (var i = 0; i < stfIds.length; ++i) {
    var v = View.viewById(stfIds[i]);
    if (!v || v.isNull) { missing.push(stfIds[i]); continue; }
    var stf;
    if (stfMode === "reset") {
      stf = [[0.5,0,1,0,1],[0.5,0,1,0,1],[0.5,0,1,0,1],[0.5,0,1,0,1]];
    } else if (stfMode === "explicit") {
      if (!explicitStf) throw new Error("displayFunction is required when stfMode is 'explicit'");
      stf = explicitStf;
    } else {
      var img = v.image;
      var nch = img.isColor ? Math.min(img.numberOfChannels, 3) : 1;
      var meds = [], mads = [];
      img.pushSelections();
      try {
        img.resetSelections();
        for (var c = 0; c < nch; ++c) {
          img.selectedChannel = c;
          meds.push(img.median());
          mads.push(img.MAD());
        }
      } finally {
        img.popSelections();
      }
      if (stfMode === "auto_unlinked" && nch === 3) {
        stf = [[0.5,0,1,0,1],[0.5,0,1,0,1],[0.5,0,1,0,1],[0.5,0,1,0,1]];
        for (var c = 0; c < 3; ++c) {
          if (meds[c] <= 2 * 1.4826 * mads[c]) {
            stf[c] = [0.01, 0, 1, 0, 1];
          } else {
            var c0 = Math.max(0, Math.min(1, meds[c] + shadowsK * 1.4826 * mads[c]));
            var den = 1 - c0;
            stf[c] = [den > 1e-9 ? mtf(targetB, (meds[c] - c0) / den) : 0.5, c0, 1, 0, 1];
          }
        }
      } else {
        var med = 0, mad = 0;
        for (var c = 0; c < nch; ++c) { med += meds[c] / nch; mad += mads[c] / nch; }
        var c0, m;
        if (med <= 2 * 1.4826 * mad) { c0 = 0; m = 0.01; }
        else {
          c0 = Math.max(0, Math.min(1, med + shadowsK * 1.4826 * mad));
          var den = 1 - c0;
          m = den > 1e-9 ? mtf(targetB, (med - c0) / den) : 0.5;
        }
        stf = [[m,c0,1,0,1],[m,c0,1,0,1],[m,c0,1,0,1],[0.5,0,1,0,1]];
      }
    }
    v.stf = stf;
    stfUpdated.push(v.fullId || stfIds[i]);
  }
  return JSON.stringify({ closed: closed, skippedUnsaved: skippedUnsaved, iconized: iconized, shown: shown, stfUpdated: stfUpdated, missing: missing });
})()`;
}

export function listWindowStatesScript(): string {
  return `(function(){
  var wins = ImageWindow.windows;
  var out = [];
  for (var i = 0; i < wins.length; ++i) {
    var w = wins[i];
    if (!w || w.isNull) continue;
    var im = w.mainView.image;
    out.push({
      id: w.mainView.id,
      iconic: !!w.iconic,
      filePath: w.filePath || null,
      width: im.width,
      height: im.height,
      channels: im.numberOfChannels,
      bits: im.bitsPerSample,
      floatingPoint: !!im.isReal,
      color: !!im.isColor
    });
  }
  return JSON.stringify({ windows: out });
})()`;
}

export function pipelineScript(steps: PipelineStep[], cleanupViewIds: string[]): string {
  return `(function(){
  var steps = ${JSON.stringify(steps)};
  var cleanupIds = ${JSON.stringify(cleanupViewIds)};
  var completed = [];
  var started = Date.now();
  function findWin(id) {
    var w = ImageWindow.windowById(id);
    if (w && !w.isNull) return w;
    var v = View.viewById(id);
    if (v && !v.isNull) return v.window;
    throw new Error("View/window not found: " + id);
  }
  try {
    for (var i = 0; i < steps.length; ++i) {
      var s = steps[i];
      var t0 = Date.now();
      if (s.action === "clone") {
        var srcWin = findWin(s.viewId);
        var existing = ImageWindow.windowById(s.newId);
        if (existing && !existing.isNull) {
          if (!s.overwrite) throw new Error("Step " + i + ": target already exists: " + s.newId);
          existing.forceClose();
        }
        var src = srcWin.mainView.image;
        var dstWin = new ImageWindow(src.width, src.height, src.numberOfChannels, src.bitsPerSample, src.isReal, src.isColor, s.newId);
        if (dstWin.isNull) throw new Error("Step " + i + ": failed to create " + s.newId);
        src.pushSelections();
        try {
          src.resetSelections();
          dstWin.mainView.beginProcess();
          try { dstWin.mainView.image.assign(src); } finally { dstWin.mainView.endProcess(); }
        } finally {
          src.popSelections();
        }
        try { dstWin.keywords = srcWin.keywords; } catch (_e) {}
        try { if (srcWin.hasAstrometricSolution && typeof dstWin.copyAstrometricSolution === "function") dstWin.copyAstrometricSolution(srcWin); } catch (_e) {}
        if (s.visible !== false) {
          dstWin.show();
          if (s.iconic) dstWin.iconize();
        }
        completed.push({ step: i, action: "clone", viewId: s.viewId, newId: dstWin.mainView.id, durationMs: Date.now() - t0 });
      } else if (s.action === "process") {
        var ctor = (0, eval)(s.processId);
        if (typeof ctor !== "function") throw new Error("Step " + i + ": process not available: " + s.processId);
        var proc = new ctor();
        var params = s.settings || {};
        var pkeys = Object.keys(params);
        for (var k = 0; k < pkeys.length; ++k) {
          var key = pkeys[k];
          if (!(key in proc) || typeof proc[key] === "function") throw new Error("Step " + i + ": unknown parameter " + s.processId + "." + key);
          proc[key] = params[key];
        }
        var ok;
        if (s.viewId) {
          var tv = View.viewById(s.viewId);
          if (!tv || tv.isNull) throw new Error("Step " + i + ": target view not found: " + s.viewId);
          ok = proc.executeOn(tv);
        } else {
          ok = proc.executeGlobal();
        }
        if (ok !== true) throw new Error("Step " + i + ": " + s.processId + " returned false (check PixInsight Console)");
        completed.push({ step: i, action: "process", processId: s.processId, viewId: s.viewId || null, durationMs: Date.now() - t0 });
      } else if (s.action === "set_mask") {
        var tw = findWin(s.viewId);
        if (s.maskViewId) {
          tw.setMask(findWin(s.maskViewId), !!s.inverted);
        } else if (s.inverted !== undefined) {
          tw.maskInverted = !!s.inverted;
        }
        if (s.enabled !== undefined) tw.maskEnabled = !!s.enabled;
        if (s.showMask !== undefined) tw.maskVisible = !!s.showMask;
        completed.push({ step: i, action: "set_mask", viewId: tw.mainView.id, maskViewId: s.maskViewId || null, durationMs: Date.now() - t0 });
      } else if (s.action === "remove_mask") {
        var tw = findWin(s.viewId);
        tw.removeMask();
        completed.push({ step: i, action: "remove_mask", viewId: tw.mainView.id, durationMs: Date.now() - t0 });
      } else if (s.action === "close") {
        var cw = ImageWindow.windowById(s.viewId);
        var closedStep = false, skippedUnsavedStep = false;
        if (cw && !cw.isNull) {
          if (s.discardUnsavedChanges === false && (cw.isModified || !cw.filePath)) {
            skippedUnsavedStep = true;
          } else {
            cw.forceClose();
            closedStep = true;
          }
        }
        completed.push({ step: i, action: "close", viewId: s.viewId, closed: closedStep, skippedUnsaved: skippedUnsavedStep, durationMs: Date.now() - t0 });
      } else if (s.action === "iconize") {
        var iw = findWin(s.viewId);
        iw.show();
        iw.iconize();
        completed.push({ step: i, action: "iconize", viewId: iw.mainView.id, durationMs: Date.now() - t0 });
      } else if (s.action === "show") {
        var sw = findWin(s.viewId);
        sw.show();
        completed.push({ step: i, action: "show", viewId: sw.mainView.id, durationMs: Date.now() - t0 });
      } else {
        throw new Error("Step " + i + ": unknown pipeline action: " + s.action);
      }
    }
  } finally {
    for (var c = 0; c < cleanupIds.length; ++c) {
      var tmp = ImageWindow.windowById(cleanupIds[c]);
      if (tmp && !tmp.isNull) {
        try { tmp.forceClose(); } catch (_e) {}
      }
    }
  }
  return JSON.stringify({ completed: completed, cleanedUp: cleanupIds, totalDurationMs: Date.now() - started });
})()`;
}
