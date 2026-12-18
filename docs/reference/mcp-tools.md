# MCP Tool Contract

There are **19** orthogonal core tools by default and **4** optional extensions (**23** tools total when all are enabled). Underlying runtime capabilities are decoupled from the MCP tool surface: the native C++20 PCL module (`Bifrost >= 0.1.0.17`) provides **20** `bifrost/1` operations (15 PJSR + 5 native PCL), while the MCP surface stays focused on a compact set of 19 default entry points to avoid tool sprawl that can cause misselection or excessive context usage.
MCP inputs use flat, broadly compatible JSON Schemas (no `prefixItems` or tuple-array `items`, compatible with Antigravity, Gemini, Claude, Codex, and other hosts). Successful results are returned in `structuredContent.data`, and errors in `structuredContent.error`.

## Instance Targeting

Every tool except the optional `list_instances` accepts an optional `instanceId` (`discover_assets` binds an instance on demand only when `kind:"icons"`). When omitted, the server's default target selected at startup is used; when provided, only that invocation binds to the specified instance and session, without affecting other calls or the default target.

## Scientific Measurement (Unified Entry Point `measure_image`)

`measure_image` accepts `viewIds` and an on-demand list of `metrics`, allowing PJSR and native C++20 PCL metrics to be combined in a single call:

| kind | Execution Layer | Parameters & Scope | Output & Purpose |
| --- | --- | --- | --- |
| `statistics` | PJSR | None | Per-channel mean, median, standard deviation, and min/max |
| `noise` | PJSR | None | MRS noise estimate and support pixel ratio |
| `gradient` | PJSR | `gridSize`, `boxFraction` | Grid background medians, corner deltas, and plane fit |
| `neutrality` | PJSR | `mode` (required); optional `signalChannel`, `targetSamples` | `linear`/`poststretch` color neutrality diagnostics |
| `stars` | PJSR | `maxStars` | Moment-based star statistics (prefer `psf` for high-precision fitting) |
| `structure_color` | PJSR | `rect`, `tileGrid`, `targetSamples` | Structure color and tiled chromaticity |
| `regions` | PJSR | Named `regions` (required); optional `targetSamples`, `maskViewId` | Cross-view comparison on matching coordinate grids |
| `psf` | **Native C++ PCL** | `psfType`, `maxStars`, `sensitivity`, `radialProfiles` | Multithreaded `pcl::PSFEstimator` Moffat/Gaussian 5-zone FWHM/eccentricity + bright-star radial intensity profiles (`r=0..14 px`) |
| `histogram` | **Native C++ PCL** | `rect`, `includeLuminance` | Direct pixel read for exact 65536-bin quantiles (`p001..p999`), black/white clipping ratios, and CIE `L*` |
| `wcs` | **Native C++ PCL** | `pixelPoints`, `celestialPoints` | Celestial center, pixel scale (`"/px`), FOV, rotation angle, mirroring/parity, and bidirectional pixel ↔ RA/Dec conversion |

If any metric fails (for example, an older module that does not support `native.*`), the response sets `isError:true` and `complete:false`, while preserving all completed metrics in `measurements`.

## Processes, Scripts, and Pipelines

- **`get_process_parameters`**:
  - With `processId`: returns current parameters and constructor enum constants; when `Bifrost >= 0.1.0.17` is loaded, automatically merges native `native.process.metadata` (factory defaults, exact `[min..max]` ranges, full enums and aliases, descriptions), silently degrading on older modules; passing `settings` performs a side-effect-free host validation preflight.
  - **Without `processId`**: enumerates all installed built-in and third-party processes via native `native.process.catalog`, with optional `category`/`query` filters.
- **`run_process`**: executes any process by `processId`, or executes a PixInsight desktop Process Icon / ProcessContainer directly by **`iconId`**; supports `timeoutMs` and `async:true` (paired with read-only `get_request_status`).
- **`run_pipeline`**: atomically executes `clone / process / set_mask / remove_mask / close / iconize / show` in a single call, retaining fact guardrails and guaranteeing cleanup of `cleanupViewIds` in `finally`.
- **`run_script`**: accepts either inline `code` or an on-disk **`scriptPath`** (mutually exclusive); passing `scriptPath` automatically enables the PJSR preprocessor to expand `#include <pjsr/...>` / `#include "..."`, evaluate `#define/#ifdef/#endif`, and strip `#feature-*`, supporting `defines`, `prelude`, `epilogue`, and `async:true`.

## Images, Windows, Rendering, and Workspace Checkpoints

- **`list_open_images` / `inspect_image` / `open_image` / `clone_image`**: list, inspect, open, and clone images (preserving WCS and FITS headers).
- **`save_image`**: defaults to lossless XISF `zlib+sh` saving; when any of `bitDepth` (`8`/`16`/`32f`), `iccProfile`, `maxEdge`, or `quality` is provided, automatically routes through a non-destructive isolated clone to export finished deliverables (`.tif/.png/.jpg/.xisf`) without modifying the original window.
- **`manage_windows`**: non-blocking batch-close (`closeIds` or `closeAllExcept`, replacing the former `close_image`; never opens modal close dialogs even with `discardUnsavedChanges:false`), iconize (`iconizeIds`), show (`showIds`), or update GUI ScreenTransferFunction (`stfIds` + `stfMode: "auto" | "auto_unlinked" | "reset" | "explicit"`) in a single call.
- **`set_mask` / `manage_previews` / `manage_metadata`**: mask control, ROI Preview management for local parameter trials, FITS keyword read/write, and cross-window copying of FITS/WCS/`RGBWorkingSpace`.
- **`render_view`**: pass `viewId` for a single-image preview, or **`viewIds`** (2–4 images) to output a pure PixInsight-native `Bitmap + Graphics` titled side-by-side/grid comparison sheet (zero Python/PIL dependencies), supporting shared `rect` / `displayFunction` and `inline:true` with automatic temporary JPEG cleanup.
- **`workspace_checkpoint`**: `action: "save" | "restore"` for one-shot lossless save or restore of all 32-bit `zlib+sh` `.xisf` windows, iconized states, and a standalone `restore_workspace.js`.

## History Inspection and Navigation

- **`get_history`** (paginated history details and bookmarks) and **`seek_history`** (jump by `position` or `checkpoint`).

## Optional Tools

`BIFROST_MCP_OPTIONAL_TOOLS` (compatible with `SOTHIS_MCP_OPTIONAL_TOOLS`) is empty by default; specify a comma-separated list or `all`:
- `discover_assets`: `kind:"scripts"` locally scans `<PI_ROOT>/src/scripts` to discover official and third-party scripts (`ImageSolver`, `AnnotateImage`, `ColorMask`, `NBtoRGBStars`, etc., without requiring PixInsight to be running); `kind:"icons"` lists desktop Process Icons or inspects their JS source.
- `render_critic_pack`: blind review image pack.
- `export_container`: export a native XPSM ProcessContainer.
- `list_instances`: local multi-instance discovery.
