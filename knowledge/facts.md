# Verified tool facts

Gate: objective, reproducible tool/API behavior only. No aesthetics, no anecdotes, no recipes.
Harvested from the pre-v2 KB (git 4786a13) 2026-07-28.

> **The machine-readable subset lives in `packages/engine/src/facts/facts.ts` and the server surfaces it**:
> `run_process` appends visible warnings for known bad combinations, and `get_process_parameters` marks dead aliases
> and appends the traps. Facts do not form a product whitelist or block the generic execution surface. That is what reaches any MCP
> client, none of which can read this file. When you add a fact here, ask whether it is mechanically
> checkable; if it is, add it there too, with the same id, or it protects nobody but this repo.
> Agent-Skills-capable clients (pi, Claude Code, ...) reach this file through
> `integrations/skills/sothis/SKILL.md`, which tells the model to read it first.

## BXT
- Live params: `sharpen_stars`, `sharpen_nonstellar`, `correct_only`, `adjust_star_halos`,
  `auto_nonstellar_radius`, `nonstellar_diameter` (FWHM px, cap 8). `auto_nonstellar_psf` /
  `nonstellar_psf_diameter` are DEAD aliases (verified no-op). Set both pairs for safety.
- ⛔ A bare `new BlurXTerminator` inherits persisted LAST-USED settings, NOT factory defaults
  (verified 2026-07-28: introspection returned this machine's old run values 0.2/0.8; factory =
  stars 0.50 / halos 0.00 / nonstellar 1.00 / auto PSF). Pin every load-bearing param
  explicitly; suspect the same for the other XT tools. `sharpen_nonstellar 1.0` is defined by
  the manual as maximum sharpening.
- Auto PSF on STARLESS input badly overestimates (~6-8 px guessed on true 2.2 px); tiles at
  512x512, star-poor tiles guess from nonstellar features. Set manual PSF = pre-SXT star FWHM.
- Flux-conserving: peaks near 1.0 clip on sharpen. Add headroom first, needed factor
  ~ (FWHM_before/FWHM_after)^2, 3x held on R11.
- Worse on denoised data (author), so BXT before NXT. Preserves the WCS.

## NXT
- Current NXT: `iterations`, frequency + color separation, per-band dials. The LIVE denoise
  dials are `denoise_intensity_low_freq`/`_high_freq` (+ `denoise_color_*`); ⛔ top-level
  `denoise` is a DEAD alias (behavior-tested: 0.1 vs 0.9 byte-identical). Old
  `denoise`/`detail`-only param model is stale. Introspected "defaults" may be persisted
  last-used values (see the BXT trap), pin what matters.
- Gauge with MRS noise estimate, never stdDev (signal-dominated, can RISE after good denoise).

## SXT
- `stars` (def false), `unscreen` (def false), `overlap` (0.20). `P.starmask`/`P.linear` do
  NOT exist. Star image = `<viewId>_stars`; undo on the starless leaves it open.
- Copies the parent STF onto both split products.
- Star layer: median degenerate (~99.9% black), measure star-PIXEL median (samples > ~0.005);
  carries small unequal per-channel constant floors (R 14.1e-6 / G 9.1e-6 / B 6.1e-6).
- Cannot cleanly separate stars from large galaxies; HII knots land in the star frame.

## SPCC / SPFC
- ⛔ SPCC `narrowbandMode=true` HARD-DEADLOCKS PI on OSC data. Broadband + duoband curves.
- Curves extractable from `<PI>/library/filters.xspd` (slice the `data="..."` attr). "Sony
  Color Sensor R/G/B" entries embed CFA+QE, pair ONLY with "Ideal QE curve" (real QE curve
  double-counts). Mono filter curves do not embed QE.
- SPFC ships EMPTY curves on OSC and errors ("At least 5 items are required"), supply them.
  Only MGC consumes SPFC. Verify SPFC by written `PCL:SPFC:*` metadata, not the return.
- SPCC needs WCS. PixelMath composites AND `window.purge()` lose it (purge drops ALL image
  properties); restore via `dstWindow.copyAstrometricSolution(srcWindow)` or re-solve.
- SPCC `neutralizeBackground` amplifies all local contrasts ~1/(1-pedestal fraction).
- SPCC/SPFC/MGC nested Gaia JS clobbers the EvaluateScript completion value; process still
  succeeds.

## MGC / GradientCorrection / ABE
- Headless MGC silently no-ops with empty `marsDatabaseFiles` (GUI config does NOT transfer).
  Pass `useMARSDatabase=true` AND `marsDatabaseFiles: [[true, "<abs .xmars>"]]`.
- **Database files have NO default location.** MARS (`.xmars`) and Gaia (`.xpsd`) files are
  downloaded by the user and their paths are configuration: MGC's own Preferences, and the Gaia
  process for Gaia. There is no path to assume, on any platform, and the set of releases varies
  per machine (DR1/DR2/DR3, updated independently). Take the path as an input and fail loudly when
  it is missing. Never hardcode one, and never treat "not found where I looked" as "not
  installed".
- MGC DECLINES outside MARS coverage: `executeOn` false, no exception, stats byte-identical.
  DR2 far-southern (< -15 dec) coverage thin. `Settings` probes can be false-negative in a bare PJSR evaluation.
- GC: `protection` defaults TRUE (0.1/0.5), `scale` 5, `smoothness` 0.4. Subtractive only.
  Linear data only; nonzero/bright edges artifact, crop first. May spawn model windows.
- GC/MGC can leave channel-differential residue over large dark structure even when no-op at
  target scale.
- ABE no-op default: `targetCorrection` None builds a model, image untouched. To correct:
  `targetCorrection: 1 Subtract / 2 Divide, replaceTarget: true`.

## PixelMath
- No `pow()`; `^` handles fractional/negative exponents. `iif()` exists. `ln(0)` NaN, guard
  `max($T, 0.00001)`. Parenthesize negative literals `(-1.859)`.
- `createNewImage` + `executeGlobal()` needs ALL `newImageWidth/Height/ColorSpace/
  SampleFormat`; `newImageColorSpace`: 1 = RGB, 2 = GRAY, 0 = SameAsTarget.
- ⛔ `newImageColorSpace: 0` (SameAsTarget) THROWS under `executeGlobal()`: "Cannot execute
  instance in the global context ... some of its parameters depend on a particular target image".
  There is no target in a global invocation, so name the space explicitly (1 or 2). Fine under
  `executeOn(view)`. Through a host evaluation this may surface only as `Script error: undefined`, no line.
- Per-channel: `expression`/`expression1`/`expression2`, `useSingleExpression=false`.

## GHS
- Native module; if `new GeneralizedHyperbolicStretch` undefined it loaded after PI launch,
  restart PI.
- `stretchType:0` GH, `stretchFactor` = D LOG slider (D = exp(v)-1), `localIntensity` = b,
  `symmetryPoint` = SP, `stretchChannel:3` = linked RGB.
- HP > SP else NaN; LP < SP else domain error; D=0 identity; b=1 is exactly HT's MTF.

## SCNR
- ⛔ `colorToRemove`: **0 = RED, 1 = GREEN, 2 = BLUE** [verified 2026-08-01, star-pixel channel
  medians: `0` dropped R 24%, `2` dropped B 9%, `1` left G ~flat]. Green is **1**, not 0. Setting
  0 "for green" removes RED, which flattens saturation on warm targets and makes G relatively
  dominant, i.e. it looks like SCNR made the green WORSE.
- `protectionMethod`: 0 MaximumMask, 1 AdditiveMask, 2 AverageNeutral (default), 3
  MaximumNeutral. Neutral `G' = min(G, 0.5(R+B))` edits ONLY G, self-gating no-op where G at/
  below midpoint. Mask methods scale green down unconditionally everywhere.
- Because AverageNeutral is self-gating, a correct SCNR green is often a near no-op (it only
  touches genuinely green-dominant pixels). A large measured change in G is evidence of a WRONG
  channel, not of a strong correction.
- Modern PI honours Amount for neutral protection (2010 LE doc saying otherwise is stale).
- `invert -> SCNR green -> invert` = `G_new = max(G, (R+B)/2)`. Both directions clamp G toward
  (R+B)/2 which lies between R and B, so saturation is invariant, hue-only op.

## STF / stretch tools
- STF row order `[c0, c1, m, r0, r1]`, NOT the HT order `[c0, m, c1, r0, r1]`.
- STF is screen-only (autostretch: shadows -2.80 sigma, target bg 0.25); bake via HT on a
  clone. On a ~99.9%-black star layer autostretch blows out.
- SetiAstro Statistical Stretch headless: keep the pre-dialog half, strip `#` lines, eval,
  call `processColorImage(view, targetMedian, 1)`. One-shot, converges median to target.
  Dialog-only scripts generally: eval worker functions, never main() (a modal dialog blocks the host root thread).
- SetiAstro Star Stretch MTF = PixelMath `((3^a)*$T)/((3^a-1)*$T+1)` = HT, tool cosmetic.
- Curves `K` applies one curve to R,G,B individually (crushes the lower channel); `Lt` (CIE L)
  preserves chrominance by construction.
- A curve lifting `m -> m'` through (1,1) has average slope above the pivot of `(1-m')/(1-m)`,
  below 1 by construction: range compression forcibly compresses the detail inside it, landing
  on star peaks and faint knots. HDRMT separates by SCALE instead, so it buys the same headroom
  detail-positively (measured, same range change: HDR detail +4.4% vs equivalent curve -7.5%).
  Not recoverable afterwards, extra HDR passes do not restore curve-flattened detail.
- A luminance curve with slope > 1 changes SATURATION in both directions at once (amplifies
  channel differences in the sky, compresses the object's relative chroma). One curve cannot
  fix both.
- Relative grain multiplier of a tone op = local slope / (output level / input level)
  (predicted 2.16x, measured 2.2x). Slope ~ level ratio leaves grain unchanged.

## Other processes
- HDRMT: `invertedIterations` must be boolean. Defaults `numberOfLayers` 6, `toLightness`
  true, `luminanceMask` true. Cannot recover clipped data, rings on pure-white cores.
- MorphologicalTransformation `structureWayTable` broken (arrays error); use `structureSize`.
- LRGBCombination `channelL = [enabled, 'viewId']`; lightness taken 1:1 from L.
- `ChannelExtraction.prototype.CIELab` undefined in bare context; static
  `ChannelExtraction.CIELab` (=2) works.

## Astrometry
- Check `View.window.hasAstrometricSolution` (bool); `astrometricSolution()` THROWS. Solution
  is an XISF property, CTYPE* keywords often absent.
- ImageSolver cannot run via eval (`#include` is compile-time). Proven workaround: flatten the
  AdP `#include` tree into one JS bundle (node-side preprocessor: `<pjsr/...>` from
  `<PI>/include`, `"..."` relative to the includer; strip `#` directives; predefine
  VERSION/TITLE/SOLVER_SETTINGS_MODULE/SETTINGS_MODULE), then in PI
  `(0,eval)(File.readTextFile(bundle))` — indirect eval, so top-level defs are visible to the
  rest of that evaluation — and drive `new ImageSolver; e.initialize(w,false); e.solveImage(w)`
  in the same `run_script` call. Bifrost does not promise globals persist across evaluations. 26 MP RGB solves in
  ~12–35 s off Gaia DR3 (local XPSD).
- ⛔ WCS persistence: plain `saveAs` round-trips properties (verified 24/24), but a file saved
  after `purge()` reopens with `hasAstrometricSolution=false` — purge is the property killer.
  In-memory `hasAstrometricSolution=true` proves nothing about the file; verify by REOPENING
  the saved file (or grep the XISF header for `PCL:AstrometricSolution`).
  `copyAstrometricSolution` is an `ImageWindow` method: `dstWindow.copyAstrometricSolution(
  srcWindow)` (usage in `<PI>/src/scripts/AutoDBE.js`, `NBExtractPI.js`).

## PJSR / Bifrost API
- ⛔ Never call interactive `window.close()` in headless PJSR: even on saved, unmodified images with
  nonempty processing history, PixInsight spawns a synchronous modal Qt dialog ("Unsaved process
  instances will be permanently lost — Close this window anyway?") that deadlocks the GUI root
  thread and Bifrost IPC. Always close windows via `manage_windows` (`closeIds` or `closeAllExcept`,
  which checks `isModified || !filePath` non-blockingly when `discardUnsavedChanges:false`) or
  `window.forceClose()`.
- ⛔ Geometric transformation modal deadlock (`noGUIMessages = false` default): all 6 PixInsight
  geometry processes (`Resample`, `IntegerResample`, `Crop`, `DynamicCrop`, `Rotation`, `FastRotation`)
  default `noGUIMessages = false`. On any view carrying a spline-based astrometric solution
  (`PCL:AstrometricSolution:SplineWorldTransformation`) or Previews, executing them spawns a blocking
  modal dialog ("The following items will be deleted as a result of the geometric transformation ...
  Proceed?") that stalls the root thread. Bifrost automatically sets `noGUIMessages = true` in
  `save_image`, `render_view`, `query_field_objects`, `manage_metadata(crop_pad_wcs)`, `run_process`,
  and `run_pipeline`; in custom `run_script` PJSR, always set `P.noGUIMessages = true` explicitly.
- `ImageWindow.windowById(id)` can be `null` or a null wrapper depending on host path/version;
  check both `window === null` and `window.isNull`.
- ⛔ XISF format hints are SESSION-STICKY: one hinted `saveAs` mutates later unhinted saves.
  Always pass `"compression-codec zlib+sh"` as `saveAs`'s 6th arg (measured best; `+sh`
  shuffling load-bearing).
- `image.median(channel)` THROWS; omit arg or set `image.selectedChannel = c` first.
- A lingering selection can change later statistics or image operations. Measurement helpers
  must push selections, reset to their explicit scope, and pop selections in `finally`.
- Named enum constants live on the **Process constructor** (`PixelMath.RGB`, `PixelMath.f32`,
  `Convolution.Parametric`, `Resample.RelativeDimensions`), NOT on `.prototype` (`PixelMath.prototype.RGB`
  is `undefined`); standalone global enum macros (`UndoFlag_*`, `ColorSpace_*`, `ImageOp_*`) can be
  undefined in bare `eval` — use `get_process_parameters` (which reflects `constants`) or numerics;
  `view.beginProcess()` no arg.
- `PixelMath` has NO `clamp()` built-in (use `min(1, max(0, x))`). Symbols are single-assignment per
  expression and shared across R/G/B in `useSingleExpression=false` mode — duplicate symbol names across
  channels or syntax errors silently return `false` with details printed only to the PI Console.
- `image.maximum(c)` / `image.minimum(c)` / `image.median(c)` THROW on an integer channel arg; always set
  `image.selectedChannel = c` first and call with no arguments, then `resetChannelSelection()`.
- Re-fetch `win.mainView.image` after executing any process on a view — a previously cached `Image` handle
  can throw `Image.sample(): Invalid image instance.` on subsequent reads.
- `#` directive lines BREAK eval'd code, strip them. PI 1.9.2–1.9.3 = SpiderMonkey 24 (ES5 only for `run_script`); PI 1.9.4+ = V8 (ES6+).
- `File.size()` missing, use `new FileInfo(path).size`. Have: `File.readLines/writeTextFile/
  exists/createDirectory(path,true)`, `searchDirectory(dir+'/*.ext')`. No `DataType_ByteArray`.
- `new ImageWindow(w, h, ...)` throws on Image.width/height passed directly, inject literal
  numbers; 5th ctor arg floatSample=true for float masks.
- WBPP masters spawn extra `*crop_mask*` windows on open, close them.
- Undo history ~300 MB/step on 26 MP f32 RGB; `window.purge()` between runs. ⛔ purge also
  drops every image property (astrometric solution included), so purge BEFORE plate-solving,
  never after, or re-copy the solution back and re-save.
- `view.processing` resets on save+reopen; `createNewImage` outputs start with empty history:
  capture history incrementally and export containers from live views. `export_container` uses a
  zero-based, half-open slice of the live `view.processing` container; these indices are not undo positions.
- Native `ProcessInstance.toSource("XPSM 1.0", ...)` serializes parameter tables, enums and
  strings. Official WBPP wraps its output in an `xpsm` document and adds an `icon` referencing
  the emitted instance id. Do not reconstruct arbitrary parameter tables by parsing JavaScript.
- Process availability: `try { new Name }`; a module installed after launch stays undefined
  until PI restarts.
- Tool args: `open_image` takes `filePath`; `run_script` takes `code`; `save_image` needs
  `overwrite:true`. A malformed result or post-publication timeout has unknown outcome: verify
  PixInsight and Bifrost records, never retry blind.
- `render_view` / `render_critic_pack` are JPEG-only: a `.png` outputPath is REFUSED. Prefer
  `render_view(inline:true)`; a full-size PNG read back into context overflows the request (413).
- Long scripts: write a file and `File.readTextFile` + eval, don't fight JSON escaping.
- FITS `FILTER` header unreliable for routing (duoband commonly logged NoFilter).
- EZ background mask (`EZProcessingSuite/EZ_Common.js` createBackgroundMask): CIE L ->
  RangeSelection(fuzziness 0.1, smoothness 5, highRange = lightness median).
