# MCP Tool Contract

There are **21** orthogonal core tools by default and **4** optional extensions (**25** tools total when all are enabled). Underlying runtime capabilities are decoupled from the MCP tool surface: the native C++20 PCL module (`Bifrost >= 0.2.0.14`) provides **28** `bifrost/2` operations (15 PJSR + 13 native C++20 PCL), while the MCP surface stays focused on a compact set of 21 default entry points to avoid tool sprawl that can cause misselection or excessive context usage.
MCP inputs use flat, broadly compatible JSON Schemas (no `prefixItems` or tuple-array `items`, compatible with Antigravity, Gemini, Claude, Codex, and other hosts). Successful results are returned in `structuredContent.data`, and errors in `structuredContent.error`.

## Instance Targeting

Every host-backed tool except `list_instances` and the local disk-only `inspect_subframes` accepts an optional `instanceId` (`discover_assets` binds an instance on demand only when `kind:"icons"`). When omitted, the server's default target selected at startup is used; when provided, only that invocation binds to the specified instance and session, without affecting other calls or the default target.

## Scientific Measurement (Unified Entry Point `measure_image`)

`measure_image` accepts `viewIds` and an on-demand list of `metrics`, allowing native C++20 PCL and PJSR metrics to be combined in a single call (hybrid metrics run natively on `Bifrost >= 0.2.0.14` and automatically fall back to PJSR on older modules):

| kind | Execution Layer | Parameters & Scope | Output & Purpose |
| --- | --- | --- | --- |
| `statistics` | PJSR | None | Per-channel mean, median, standard deviation, and min/max |
| `noise` | PJSR | None | MRS noise estimate and support pixel ratio |
| `stars` | PJSR | `maxStars` | Moment-based star statistics (prefer `psf` for high-precision fitting) |
| `structure_color` | PJSR | `rect`, `tileGrid`, `targetSamples` | Structure color and tiled chromaticity |
| `regions` | PJSR | Named `regions` (required); optional `targetSamples`, `maskViewId` | Cross-view comparison on matching coordinate grids |
| `gradient` | **Native C++ PCL** (PJSR fallback) | `gridSize`, `boxFraction` | Grid background medians, corner deltas, and plane fit |
| `neutrality` | **Native C++ PCL** (PJSR fallback) | `mode` (`linear`/`poststretch`); optional `signalChannel`, `targetSamples` | `linear`/`poststretch` color neutrality diagnostics |
| `noise_spectrum` | **Native C++ PCL** (PJSR fallback) | Optional `rect`, `baselineViewId` | 4-scale CIE `L*a*b*` spatial spectrum (`1–3px` fine noise, `4–12px` texture, `16–48px` dark pits/mottling, `>64px` gradient), per-band skewness & dark-pit fraction, and before/after retention (`>35%` texture drop → `overSmoothingAlert`) |
| `color_spectrum` | **Native C++ PCL** (PJSR fallback) | Optional `rect`, `referencePath`, `includeBackground`, `targetSamples` | 12-sector astro hue/sat/lum distribution, Muddy-Chroma Index, `C*(L*)` highlight washout curve, `∇h°` hue discontinuity rate, and optional disk reference spectral Diff |
| `diff_audit` | **Native C++ PCL** (PJSR fallback) | `baselineViewId` (required); optional `truthViewId`, `rect` | Background SNR gain (dB) vs. nebula 8×8 SSIM, `2–5px` dark-ringing moats, Pareto score (`0–100`), and optional `Hα` `truthViewId` texture authenticity check |
| `channel_regression` | **Native C++ PCL** (PJSR fallback) | `referenceViewId` (required); `mode` (`pcs_continuum`/`hdr_scale`), `rect`, `targetSamples` | Theil-Sen + Huber IRLS robust linear fit (`slopeK`, `interceptB`, `r2`), predicted negative-clip over-subtraction risk, 4-point sensitivity table, and ready `pixelMathExpression` |
| `artifact_scan` | **Native C++ PCL** (PJSR fallback) | Optional `maxTrails`, `trailSnrThreshold`, `maxHaloStars`, `maxHaloRadiusPx` | Fast Radon satellite/airplane trail detector returning pixel endpoints `(x0,y0)->(x1,y1)` + extended `15–120px` bright-star optical halo overflow scanner |
| `psf` | **Native C++ PCL** | `psfType`, `maxStars`, `sensitivity`, `radialProfiles` | Multithreaded `pcl::PSFEstimator` Moffat/Gaussian 5-zone FWHM/eccentricity, bright-star radial intensity profiles (`r=0..14 px`), and 32-bit Star Post-Processing Artifact Audit |
| `histogram` | **Native C++ PCL** | `rect`, `includeLuminance` | Direct pixel read for exact 65536-bin quantiles (`p001..p999`), black/white clipping ratios, and CIE `L*` |
| `wcs` | **Native C++ PCL** | `pixelPoints`, `celestialPoints` | Celestial center, pixel scale (`"/px`), FOV, rotation angle, mirroring/parity, and bidirectional pixel ↔ RA/Dec conversion |

If any metric fails (for example, an older module that does not support native-only ops `psf`/`histogram`/`wcs`), the response sets `isError:true` and `complete:false`, while preserving all completed metrics in `measurements`.

## Offline Catalogs & Batch Subframe Inspection

- **`query_field_objects`**: queries PixInsight's 40 built-in `.xesd` databases (`ExtendedSources`: `Sh2`, `LDN`, `LBN`, `Barnard`, `vdB`, `Open-Clusters`, etc.) plus `Messier`/`NGC-IC` CSVs against a WCS-solved view, returning pixel `(x, y)` coordinates, angular diameters, and optional clean annotated JPEG overlays (`annotateInline` / `renderAnnotatedPath`).
- **`inspect_subframes`**: engine-agnostic pure Node.js batch inspector for local FITS (`.fit/.fits/.fts`) and XISF (`.xisf`, including `zlib/zlib+sh/zstd/zstd+sh`) directories (no PixInsight session required); auto-handles CFA Bayer green sub-grids, groups metrics by `FILTER`, flags `cloud_or_haze` / `high_fwhm` / `trailing` / `low_stars`, computes composite weights (`0.05..1.0`), and supports dry-run or non-destructive quarantine (`moveRejectedTo` + `applyQuarantine:true`).

## Processes, Scripts, and Pipelines

- **`get_process_parameters`**:
  - With `processId`: returns current parameters and constructor enum constants; when `Bifrost >= 0.1.0.17` is loaded, automatically merges native `native.process.metadata` (factory defaults, exact `[min..max]` ranges, full enums and aliases, descriptions), silently degrading on older modules; passing `settings` performs a side-effect-free host validation preflight.
  - **Without `processId`**: enumerates all installed built-in and third-party processes via native `native.process.catalog`, with optional `category`/`query` filters.
- **`run_process`**: executes any process by `processId`, or executes a PixInsight desktop Process Icon / ProcessContainer directly by **`iconId`**; supports `timeoutMs` and `async:true` (paired with read-only `get_request_status`).
- **`run_pipeline`**: atomically executes `clone / process / set_mask / remove_mask / close / iconize / show` in a single call, retaining fact guardrails and guaranteeing cleanup of `cleanupViewIds` in `finally`.
- **`run_script`**: accepts either inline `code` or an on-disk **`scriptPath`** (mutually exclusive); passing `scriptPath` automatically enables the PJSR preprocessor to expand `#include <pjsr/...>` / `#include "..."`, evaluate `#define/#ifdef/#endif`, and strip `#feature-*`, supporting `defines`, `prelude`, `epilogue`, and `async:true`.

## Images, Windows, Rendering, and Workspace Checkpoints

- **`list_open_images` / `inspect_image` / `open_image` / `clone_image`**: compact default window list (`verbose:false`), full metadata inspection, open, and WCS/ICC-preserving clone.
- **`save_image`**: defaults to lossless XISF `zlib+sh` saving; supports sRGB ICC conversion/embedding, `maxEdge`, `quality`, and one-call multi-variant `deliverables` batch export without modifying the source window, recording provenance ledgers cleanly under `~/.bifrost/ledgers/`.
- **`manage_windows`**: non-blocking batch-close (`closeIds`, glob `closeMatching` with `keepIds` whitelist, or `closeAllExcept`; never opens modal close dialogs even with `discardUnsavedChanges:false`), `iconizeIds`, `showIds`, desktop grid `arrangeIcons`, GUI STF sync (`stfIds` + `stfMode`), and guarded `quitHost`.
- **`set_mask` / `manage_previews` / `manage_metadata`**: mask control, ROI Preview management for local parameter trials, FITS keyword read/write, cross-window copying of FITS/WCS/`RGBWorkingSpace`, and WCS-preserving `crop_pad_wcs` (crop, matte border pad, rotated `DynamicCrop`).
- **`render_view`**: pass `viewId` for a single-image preview, or **`viewIds`** (2–4 views, including local disk reference image paths `.jpg`/`.png`/`.tif` rendered as-is) to output a pure PixInsight-native `Bitmap + Graphics` titled side-by-side/grid comparison sheet, supporting shared `rect` / `displayFunction` and `inline:true` with automatic temporary JPEG cleanup.
- **`workspace_checkpoint`**: `action: "save" | "restore"` for one-shot lossless save or restore of all 32-bit `zlib+sh` `.xisf` windows, iconized states, and a standalone `restore_workspace.js`.

## History Inspection and Navigation

- **`get_history`** (paginated history details and bookmarks) and **`seek_history`** (jump by `position` or `checkpoint`).

## Optional Tools

`BIFROST_MCP_OPTIONAL_TOOLS` (compatible with `SOTHIS_MCP_OPTIONAL_TOOLS`) is empty by default; specify a comma-separated list or `all`:
- `discover_assets`: `kind:"scripts"` locally scans `<PI_ROOT>/src/scripts` to discover official and third-party scripts (`ImageSolver`, `AnnotateImage`, `ColorMask`, `NBtoRGBStars`, etc., without requiring PixInsight to be running); `kind:"icons"` lists desktop Process Icons or inspects their JS source.
- `render_critic_pack`: blind review image pack.
- `export_container`: export a native XPSM ProcessContainer.
- `list_instances`: local multi-instance discovery.
