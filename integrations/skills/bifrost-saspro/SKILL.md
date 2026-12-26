---
name: bifrost-saspro
description: Drive Seti Astro Suite Pro 2.0+ (SASpro) via Bifrost SASpro MCP tools (zero-click live GUI auto-attach via --run-script + headless CLI for process/cc/solve/quickstack/stack): inspect all live tools and typed presets dynamically (abe, cosmic_clarity, graxpert, sfcc, ghs, stat_stretch, star_stretch, remove_stars, plate_solve, wavescale_hdr, clahe, satchroma, etc.), run atomic pipelines and Python/NumPy/Astropy/OpenCV scripts, manage multi-document windows, masks, undo/redo history, 32-bit virtual snapshots, and 32-bit scientific diagnostics with labeled 2–4 view comparison plates. Use when the user mentions Seti Astro Suite Pro, SASpro, Cosmic Clarity, ABE, SFCC, WaveScale HDR, Statistical Stretch, or wants a modern free/open cross-platform GUI + AI astrophotography suite.
---

# Bifrost Seti Astro Suite Pro (SASpro) Workflow Guide

Bifrost SASpro connects directly to **Seti Astro Suite Pro 2.0+** with **zero manual setup**:
- **Zero-Click Live GUI Mode**: Whenever Seti Astro Suite Pro is open, Bifrost automatically runs `SetiAstroSuitePro --run-script bifrost_saspro_bridge.py` (~0.3s, exit 0) on the first tool call to attach a persistent `bifrost/2` IPC bridge inside SASpro's PyQt6 main event loop (~2ms round-trip, modal-dialog safe, zero UI blocking).
- **Headless CLI Mode (`run_saspro_cli`)**: Even when the SASpro GUI is closed, `run_saspro_cli` runs Seti Astro Suite Pro's native CLI subcommands (`process`, `cc`, `solve`, `quickstack`, `stack`, `report`) directly on disk files.

## Recommended Iterative Workflow

1. **Inspect Workspace & Establish Baseline**:
   - Call `list_open_images` or `open_image(filePath=...)` to load FITS, XISF, TIFF, DSLR RAW, PNG, or JPEG masters. *(Note: WBPP `.xisf` masters may open both the primary RGB document and a companion `*_crop_mask` document — `open_image` returns every newly created view.)*
   - Capture an initial lossless 32-bit snapshot via `manage_snapshots(action="create", name="00_linear")` or duplicate with `clone_image` before trying aggressive edits.
   - Measure quantitatively with `measure_image` (`histogram`, `noise`, `noise_spectrum` [with optional `baselineViewId` retention], `color_spectrum` [perceptual colorimetry + `referencePath` diff], `diff_audit` [SNR gain vs SSIM, dark ringing, `truthViewId` check], `channel_regression` [PCS/HDR exact `k`], `artifact_scan` [Radon satellite trails + 15–120 px optical halos], `gradient`, `neutrality`, `psf`, `wcs`), query offline catalogs with `query_field_objects`, cull raw FITS/XISF folders with `inspect_subframes`, and inspect visually with `render_view`.

2. **Discover Tools & Exact Presets Dynamically**:
   - Never guess preset keys: call `get_saspro_tools(query="...")` to browse all installed SASpro commands (`COMMAND_REGISTRY`) and pixel cores (`tool_registry.TOOLS`), then `get_saspro_tools(toolId="cosmic_clarity")` to inspect exact parameter keys, types, defaults, choices, and min/max ranges.
   - **Cosmic Clarity AI5** (when AI5 license & models are installed on the host):
     - **Live GUI (`run_saspro_tool`)**:
       - `toolId="cosmic_clarity"` with `preset.ai_version="AI5"` and `mode` in `["sharpen", "denoise", "both", "superres", "dust", "planetary"]` (plus AI5-specific controls: `ai5_spike_rule`, `ai5_denoise_mode` [`normal`/`banding`/`freq`/`walking`], `ai5_dn_fine_luma`/`ai5_dn_coarse_luma`/`ai5_dn_fine_color`/`ai5_dn_coarse_color`/`ai5_dn_scale`/`ai5_dn_snr`, `dust_strength`/`dust_correction`/`dust_map`, `ai5_pl_blur`/`ai5_pl_amount`, `ai5_sr_grain`).
       - `toolId="remove_stars"` with `preset={"tool": "darkstar", "ai5": true, "mode": "unscreen", "show_extracted_stars": true}` for **DarkStar AI5** star removal.
       - For **Satellite AI5** or **Aberration-only `correct` AI5** on live docs, invoke via `run_saspro_cli(["cc", "correct" | "satellite", ..., "--ai-version", "AI5"])` or `run_saspro_python` using `setiastro.saspro.cosmicclarity_engines.ai5_engine`.
     - **Headless CLI (`run_saspro_cli`)**: `["cc", "<sharpen|correct|denoise|both|superres|darkstar|dust|planetary|satellite>", "-i", IN, "-o", OUT, "--ai-version", "AI5"]`.
   - Other key built-in SASpro tools: `abe` (Automatic Background Extraction), `graxpert`, `background_neutral`, `plate_solve`, `sfcc` (Spectrophotometric Color Calibration), `syqon_starless`, `stat_stretch`, `ghs`, `star_stretch`, `wavescale_hdr`, `wavescale_dark_enhance`, `nbextract`, `remove_green`, `halo_b_gon`, `banding_blaster`, `clahe`, `levels`, `satchroma`, `texture_clarity`, `aberration_ai`.

3. **Safe Execution, Branching & Multi-View Comparison**:
   - Run single tools via `run_saspro_tool(toolId=..., preset={...}, viewId=...)` — check `createdViews` whenever running star removal, luminance extraction, or narrowband extraction.
   - Run multi-step sequences with `run_saspro_pipeline(steps=[...], snapshotBefore=..., snapshotAfter=...)`.
   - Attach luminance/star masks with `set_mask(viewId=..., maskViewId=..., inverted=...)` before applying mask-honoring tools.
   - Use `run_saspro_python` for custom 32-bit NumPy/SciPy/Astropy/OpenCV pixel math (`ctx`, `dm`, `doc`, `img`, `np`, `set_image`, `open_new_document`, `result` are in scope).
   - Compare before/after documents or snapshots side-by-side in a single labeled plate via `render_view(viewIds=["before", "after"], labels=["Linear", "After ABE"], stf="auto")`, including 1:1 `rect` crops!
   - Roll back cleanly with `seek_history(viewId=..., delta=-1)` or `manage_snapshots(action="restore", name=...)`, and clean up temporary windows non-blockingly via `manage_windows(closeIds=[...])` or `manage_windows(closeAllExcept=[...])`.

4. **Pair with Craft Principles**:
   - Load **`astro-postprocessing-craft`** (installed alongside `bifrost-saspro` via `npm run skill:install`) for optical order, broadband/narrowband strategies, color aesthetics, and the mandatory 7-dimension pre-release audit.
