---
name: bifrost-siril
description: Drive Siril 1.4+ via Bifrost Siril MCP tools (Live GUI or auto-spawned headless siril-cli): open/save FITS/XISF/RAW/TIFF, execute Siril commands and pipelines, run NumPy/Python pixel processing via sirilpy, capture 32-bit virtual snapshots for A/B & multi-grid comparison, inspect/cull subframe sequences before stacking, run 32-bit scientific diagnostics (histogram, noise, gradient, neutrality, PSF/tilt, star post-processing audit, WCS), and collaborate visually in Bifrost Studio. Use when the user mentions Siril, .seq sequences, Siril commands (subsky, bgextract, spcc, ght, rmgreen, starnet, platesolve), or wants free/cross-platform astronomical post-processing without PixInsight.
---

# Bifrost Siril Workflow Guide

Bifrost Siril connects seamlessly to **Siril 1.4+** in two modes using one unified `bifrost/2` bridge:
- **Live GUI mode (preferred automatically when running)**: launch `Scripts -> Python Scripts -> Bifrost_Bridge.py` inside Siril 1.4+ GUI for real-time canvas, ROI, Undo/Redo, and STF display sync without blocking Siril's UI.
- **Headless `siril-cli` mode (automatic zero-click fallback)**: when no Siril GUI bridge is running, `bifrost-siril` automatically spawns a managed background `siril-cli` worker on demand (supports FITS, XISF, TIFF, RAW, SER, PNG, JPEG).

## Recommended Iterative Workflow

1. **Inspect & Establish Baseline**:
   - Call `list_open_images` or `open_image` to load the target FITS/XISF/TIFF.
   - Capture an initial 32-bit snapshot with `manage_snapshots(action="create", name="00_linear")` so the user can always A/B Split or Space-Blink against the starting state in Bifrost Studio.
   - Run `measure_image` (`histogram`, `noise`, `gradient`, `neutrality`, `psf`, `wcs`) and `open_studio` to inspect visually and quantitatively.

2. **Safe Processing with Automatic Snapshots & Undo**:
   - Use `run_siril_command` for individual Siril commands (`subsky`, `bgextract`, `platesolve`, `spcc`, `pcc`, `rmgreen`, `ght`, `asinh`, `mtf`, `autostretch`, `starnet`, `deconv`, `denoise`, `pm`, `crop`).
   - Use `run_siril_pipeline` with `snapshotBefore` / `snapshotAfter` for multi-step operations so both versions appear side-by-side in Bifrost Studio.
   - Use `run_siril_python` for custom 32-bit NumPy math (`siril` and `np` are in scope; wrap pixel writes in `with siril.image_lock(): siril.set_image_pixeldata(arr)`).
   - Use `seek_history(delta=-1)` / `manage_snapshots(action="restore", name=...)` to roll back cleanly.

3. **Subframe Sequence Quality Control (Siril Superpower)**:
   - Call `inspect_sequence` to review per-frame FWHM, weighted FWHM, roundness, sky background, and star counts on a loaded `.seq` sequence.
   - Call `filter_sequence(maxFwhm=..., minRoundness=..., maxBackground=...)` to exclude outlier subframes before stacking.

4. **Visual Verification & Star Audit**:
   - After every major step (background extraction, SPCC, GHT stretch, deconvolution, star recombination), call `measure_image` (`psf` includes 5-zone sensor tilt + full 32-bit Star Post-Processing Artifact Audit for dark rings, clipped/bleached cores, chromatic fringes, chroma blotches, and non-Planckian stars) and update `open_studio` with `viewId` and `compareViewId` pointing at the before snapshot.
   - Pair with the companion **`astro-postprocessing-craft`** skill (installed alongside `bifrost-siril` via `npm run skill:install`) for deep-sky processing principles, broadband/narrowband strategies, color aesthetics, and the 7-dimension pre-release audit.
