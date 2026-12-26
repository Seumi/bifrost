/**
 * render_view, render an open view (optionally cropped/downsampled/maxEdge/stretched) to JPEG.
 * The MCP tool layer enforces JPEG-only (.jpg/.jpeg); this script itself still saves by extension.
 *
 * stf modes:
 *  - "auto": PI's documented autostretch (linked): c0 = med + (-2.8)·1.4826·MAD,
 *    m = mtf(0.25, med − c0), computed on the FULL image so crops share the full-field stretch.
 *  - "auto_unlinked": per-channel independent STF for dual-narrowband / unbalanced SHO linear masters
 *    (writes rows 0, 1, 2 independently; avoids green/red cast on uncalibrated data).
 *  - "view": apply the view's own STF (what the GUI shows). Identity STF → warns + asis.
 *  - "asis": no transform (correct for post-stretch images).
 */
export function renderScript(
  viewId: string,
  outputPath: string,
  stf: "auto" | "auto_unlinked" | "asis" | "view",
  rect?: [number, number, number, number],
  downsample?: number,
  quality?: number,
  displayFunction?: number[][],
  maxEdge?: number
): string {
  const id = JSON.stringify(viewId);
  const out = JSON.stringify(outputPath);
  const rectJs = rect ? JSON.stringify(rect) : "null";
  const ds = downsample && downsample > 1 ? Math.trunc(downsample) : 0;
  const me = maxEdge && maxEdge >= 64 ? Math.trunc(maxEdge) : 0;
  // Default 100: these are deliverables and review artifacts, not web assets.
  const q = quality && quality > 0 ? Math.min(100, Math.trunc(quality)) : 100;
  return `(function(){
  var sig = function(x){ return (typeof x === "number" && isFinite(x)) ? Number(x.toPrecision(6)) : x; };
  var v = View.viewById(${id});
  if (!v || v.isNull) return JSON.stringify({error: "Image not found: " + ${id}});
  var src = v.image;
  var warnings = [];
  var mode = ${JSON.stringify(stf)};
  var mtf = function(m, x){ if (x <= 0) return 0; if (x >= 1) return 1; return ((m - 1)*x)/(((2*m - 1)*x) - m); };

  var tw = null;
  var display = ${JSON.stringify(displayFunction ?? null)};
  try {
    // Selection stack preserves full rect, channel, and range clip state; stats and uncropped copies start from the full image.
    src.pushSelections();
    try {
      src.resetSelections();
      // Stretch parameters from the FULL image (crops share the full-field stretch).
      var htRows = null; // { rowIdx: [c0, m, c1] }
      if (display) {
        mode = "explicit";
      } else if (mode === "auto" || mode === "auto_unlinked") {
        var meds = [], mads = [];
        var nch = src.isColor ? Math.min(src.numberOfChannels, 3) : 1;
        for (var c = 0; c < nch; ++c) {
          src.selectedChannel = c;
          meds.push(src.median()); mads.push(src.MAD());
        }
        src.resetSelections();
        if (mode === "auto_unlinked" && nch === 3) {
          htRows = {};
          for (var c = 0; c < 3; ++c) {
            if (meds[c] <= 2*1.4826*mads[c]) {
              warnings.push("degenerate-median ch" + c + " (med " + sig(meds[c]) + " <= 2x1.4826xMAD " + sig(1.4826*mads[c]) + "): clamped to gentle fixed MTF");
              htRows[c] = [0, 0.01, 1];
            } else {
              var cc0 = Math.max(0, Math.min(1, meds[c] - 2.8*1.4826*mads[c]));
              var cDen = 1 - cc0;
              var cm = cDen > 1e-9 ? mtf(0.25, (meds[c] - cc0) / cDen) : 0.5;
              htRows[c] = [cc0, cm, 1];
            }
          }
        } else {
          var med = 0, mad = 0;
          for (var c = 0; c < nch; ++c) { med += meds[c]/nch; mad += mads[c]/nch; }
          if (med <= 2*1.4826*mad) {
            warnings.push("degenerate-median (med " + sig(med) + " <= 2x1.4826xMAD " + sig(1.4826*mad) + ", mostly-empty layer): autostretch clamped to gentle fixed MTF - prefer stf:'asis' or render the recombined view; never judge a star layer on 'auto'");
            htRows = { 3: [0, 0.01, 1] };
          } else {
            var c0 = Math.max(0, Math.min(1, med - 2.8*1.4826*mad));
            var den = 1 - c0;
            var m = den > 1e-9 ? mtf(0.25, (med - c0) / den) : 0.5;
            htRows = { 3: [c0, m, 1] };
          }
        }
      } else if (mode === "view") {
        var s = v.stf; // rows [m, c0, c1, r0, r1]
        var identity = true;
        for (var c = 0; c < s.length; ++c)
          if (Math.abs(s[c][0] - 0.5) > 1e-6 || Math.abs(s[c][1]) > 1e-6 || Math.abs(s[c][2] - 1) > 1e-6 || Math.abs(s[c][3]) > 1e-6 || Math.abs(s[c][4] - 1) > 1e-6) identity = false;
        if (identity) {
          warnings.push("view has no STF set - rendering as-is");
        } else {
          display = s;
        }
      }

      // assign crops only the temporary copy; source selections are always restored on completion or error.
      var r = ${rectJs};
      var x0 = 0, y0 = 0, x1 = src.width, y1 = src.height;
      if (r) {
        x0 = Math.max(0, Math.min(src.width - 1, Math.round(r[0])));
        y0 = Math.max(0, Math.min(src.height - 1, Math.round(r[1])));
        x1 = Math.max(x0 + 1, Math.min(src.width, Math.round(r[2])));
        y1 = Math.max(y0 + 1, Math.min(src.height, Math.round(r[3])));
      }
      var tmpId = "mcp_render_tmp", suffix = 0;
      for (;;) {
        var existing = ImageWindow.windowById(tmpId);
        if (!existing || existing.isNull) break;
        tmpId = "mcp_render_tmp_" + (++suffix);
      }
      tw = new ImageWindow(x1 - x0, y1 - y0, src.numberOfChannels, 32, true, src.isColor, tmpId);
      if (tw.isNull) throw new Error("Failed to create render window");
      var tv = tw.mainView;
      tv.beginProcess();
      try {
        if (r) src.selectedRect = new Rect(x0, y0, x1, y1);
        tv.image.assign(src);
      } finally {
        tv.endProcess();
      }
    } finally {
      src.popSelections();
    }

    if (display) {
      tv.beginProcess();
      try { tv.image.applyDisplayFunction(display); } finally { tv.endProcess(); }
    } else if (htRows) {
      var P = new HistogramTransformation;
      var H = [[0,0.5,1,0,1],[0,0.5,1,0,1],[0,0.5,1,0,1],[0,0.5,1,0,1],[0,0.5,1,0,1]];
      for (var row in htRows) {
        var t = htRows[row];
        H[row|0] = [t[0], t[1], t[2], 0, 1];
      }
      P.H = H;
      if (P.executeOn(tv, false) === false) throw new Error("HistogramTransformation failed");
    }
    var dsf = ${ds};
    var maxE = ${me};
    if (dsf > 1) {
      var IR = new IntegerResample;
      IR.zoomFactor = -dsf;
      IR.noGUIMessages = true;
      if (IR.executeOn(tv, false) === false) throw new Error("IntegerResample failed");
    } else if (maxE > 0) {
      var longEdge = Math.max(tv.image.width, tv.image.height);
      if (longEdge > maxE) {
        var scale = maxE / longEdge;
        var RS = new Resample;
        RS.xSize = scale;
        RS.ySize = scale;
        RS.mode = Resample.RelativeDimensions;
        RS.interpolation = Resample.Auto;
        RS.noGUIMessages = true;
        if (RS.executeOn(tv, false) === false) throw new Error("Resample failed");
      }
    }
    var bmp = tv.image.render();
    if (bmp.save(${out}, ${q}) === false) throw new Error("Failed to save rendered image: " + ${out});
    var ow = tv.image.width, oh = tv.image.height;
  } finally {
    // Close only the window created by this call; never look up or close another window by ID.
    if (tw && !tw.isNull) tw.forceClose();
  }
  var outDisplay = display;
  if (!outDisplay && htRows) {
    if (htRows[3]) {
      outDisplay = [[htRows[3][1],htRows[3][0],htRows[3][2],0,1],[htRows[3][1],htRows[3][0],htRows[3][2],0,1],[htRows[3][1],htRows[3][0],htRows[3][2],0,1],[0.5,0,1,0,1]];
    } else {
      outDisplay = [
        htRows[0] ? [htRows[0][1],htRows[0][0],htRows[0][2],0,1] : [0.5,0,1,0,1],
        htRows[1] ? [htRows[1][1],htRows[1][0],htRows[1][2],0,1] : [0.5,0,1,0,1],
        htRows[2] ? [htRows[2][1],htRows[2][0],htRows[2][2],0,1] : [0.5,0,1,0,1],
        [0.5,0,1,0,1]
      ];
    }
  }
  return JSON.stringify({ viewId: ${id}, path: ${out}, width: ow, height: oh,
    stfMode: mode, stfApplied: !!(htRows || display), displayFunction: outDisplay,
    stretch: htRows ? htRows : null,
    sourceRect: [x0, y0, x1, y1], downsample: ${ds} || 1,
    source: { viewId: v.fullId || ${id}, viewUniqueId: v.uniqueId || null, historyPosition: v.historyIndex === undefined ? null : v.historyIndex },
    warnings: warnings });
})()`;
}

/** Tiny helper: image dimensions + color flag (used by render_critic_pack for crop layout). */
export function dimsScript(viewId: string): string {
  const id = JSON.stringify(viewId);
  return `(function(){
  var v = View.viewById(${id});
  if (!v || v.isNull) return JSON.stringify({error: "Image not found: " + ${id}});
  var img = v.image;
  return JSON.stringify({ viewId: ${id}, width: img.width, height: img.height, isColor: img.isColor, channels: img.numberOfChannels,
    source: { viewId: v.fullId, viewUniqueId: v.uniqueId, historyPosition: v.historyIndex } });
})()`;
}

export function guardViewScript(code: string, expected: { viewId: string; viewUniqueId: string; historyPosition: number }): string {
  return `(function(){var v=View.viewById(${JSON.stringify(expected.viewId)});
if(!v||v.isNull||v.uniqueId!==${JSON.stringify(expected.viewUniqueId)}||v.historyIndex!==${expected.historyPosition})
  throw new Error("SOURCE_CHANGED: composite view identity or history position changed");
return (0,eval)(${JSON.stringify(code)});})()`;
}
