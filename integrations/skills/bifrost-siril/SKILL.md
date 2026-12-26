---
name: bifrost-siril
description: Drive Siril 1.4+ via Bifrost Siril MCP tools (Live GUI or auto-spawned headless siril-cli): open/save FITS/XISF/RAW/TIFF, execute Siril commands and pipelines, run NumPy/Python pixel processing via sirilpy, capture 32-bit virtual snapshots for A/B comparison and rollback, inspect/cull subframe sequences before stacking, and run 32-bit scientific diagnostics (histogram, noise, gradient, neutrality, PSF/tilt, star post-processing audit, WCS) with inline JPEG renders. Use when the user mentions Siril, .seq sequences, Siril commands (subsky, bgextract, spcc, ght, rmgreen, starnet, platesolve), or wants free/cross-platform astronomical post-processing without PixInsight.
---

# Bifrost Siril Workflow Guide

Bifrost Siril connects seamlessly to **Siril 1.4+** in two modes using one unified `bifrost/2` bridge:
- **Live GUI mode (preferred automatically when running)**: launch `Scripts -> Python Scripts -> Bifrost_Bridge.py` inside Siril 1.4+ GUI for real-time canvas, ROI, Undo/Redo, and STF display sync without blocking Siril's UI.
- **Headless `siril-cli` mode (automatic zero-click fallback)**: when no Siril GUI bridge is running, `bifrost-siril` automatically spawns a managed background `siril-cli` worker on demand (supports FITS, XISF, TIFF, RAW, SER, PNG, JPEG).

## Recommended Iterative Workflow

1. **Inspect & Establish Baseline**:
   - Call `list_open_images` or `open_image` to load the target FITS/XISF/TIFF.
   - Capture an initial 32-bit snapshot with `manage_snapshots(action="create", name="00_linear")` so you can always compare against or roll back to the starting state.
   - Run `measure_image` (`histogram`, `noise`, `noise_spectrum` [with optional `baselineViewId` >35% texture-drop check], `color_spectrum` [perceptual colorimetry + optional `referencePath` diff], `diff_audit`, `channel_regression`, `artifact_scan`, `gradient`, `neutrality`, `psf`, `wcs`), `query_field_objects`, and `render_view` (including 2–4 view comparison plates with disk reference images) to inspect visually and quantitatively.

2. **Safe Processing with Automatic Snapshots & Undo**:
   - Use `run_siril_command` for individual Siril commands (`subsky`, `bgextract`, `platesolve`, `spcc`, `pcc`, `rmgreen`, `ght`, `asinh`, `mtf`, `autostretch`, `starnet`, `deconv`, `denoise`, `pm`, `crop`).
   - Use `run_siril_pipeline` with `snapshotBefore` / `snapshotAfter` for multi-step operations so both versions can be compared and restored cleanly.
   - Use `run_siril_python` for custom 32-bit NumPy math (`siril` and `np` are in scope; wrap pixel writes in `with siril.image_lock(): siril.set_image_pixeldata(arr)`).
   - Use `seek_history(delta=-1)` / `manage_snapshots(action="restore", name=...)` to roll back cleanly.

3. **Subframe & Sequence Quality Control**:
   - Call `inspect_subframes(directory=...)` on any FITS/XISF folder on disk (even before creating a `.seq` sequence) for per-filter FWHM, eccentricity/trailing, cloud/haze detection, composite weights, and safe quarantine.
   - Call `inspect_sequence` to review per-frame FWHM, weighted FWHM, roundness, sky background, and star counts on a loaded `.seq` sequence.
   - Call `filter_sequence(maxFwhm=..., minRoundness=..., maxBackground=...)` to exclude outlier subframes before stacking.

4. **Visual Verification & Star Audit**:
   - After every major step (background extraction, SPCC, GHT stretch, deconvolution, star recombination), call `measure_image` (`psf` includes 5-zone sensor tilt + full 32-bit Star Post-Processing Artifact Audit for dark rings, clipped/bleached cores, chromatic fringes, chroma blotches, and non-Planckian stars) and inspect before/after snapshots via `render_view` (full frame and 1:1 `rect` crops).
   - Pair with the companion **`astro-postprocessing-craft`** skill (installed alongside `bifrost-siril` via `npm run skill:install`) for deep-sky processing principles, broadband/narrowband strategies, color aesthetics, and the 7-dimension pre-release audit.
