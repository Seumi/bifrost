---
name: astro-postprocessing-craft
description: "Deep-sky astrophotography post-processing craft guide (lightweight core principles + on-demand references for PixInsight, Siril 1.4+, and Seti Astro Suite Pro 2.x). Covers RGB/LRGB, HaLRGB, multi-exposure HDR, mono SHO/HOO, OSC dual-narrowband HO/HO+SO, tool best practices & traps, color/aesthetic theory, stage-by-stage evaluation, and a 7-dimension release audit. Pair with `bifrost` (PixInsight), `bifrost-siril` (Siril 1.4+), or `bifrost-saspro` (Seti Astro Suite Pro)."
---

# Deep-Sky Astrophotography Post-Processing Craft

> **Scope**: Focuses on **processing craft, visual aesthetics, pitfall avoidance, and release quality gates** across **PixInsight**, **Siril 1.4+**, and **Seti Astro Suite Pro 2.x**. For MCP tool syntax and host-specific quirks, pair with `bifrost` (including `references/facts.md`), `bifrost-siril`, or `bifrost-saspro`. **Load only the relevant `references/*.md` on demand—do not read every reference upfront.**

---

## 1. Five Core Principles (Before Touching Any Slider)

1. **Physics first; optical order is non-negotiable**: Quantify linear per-channel SNR, corner flatness, star FWHM, and saturation first. Respect optical causality (`Crop -> Gradient Removal -> [optional BXT Correct Only] -> SPCC -> Deconvolution -> Star Removal -> Denoise`). **Deconvolution (`BXT`) always runs before denoising (`NXT`)** so noise reduction never erases the micro-contrast deconvolution relies on.
2. **Metrics are the floor; visual hierarchy is the ceiling**: Low noise, `0%` clipping, and `median ≈ 0.09` only guarantee you have not ruined the image. Truly compelling images depend on clear hierarchy: **Hero (nebula / dust / galaxy) — Supporting Cast (restrained stars) — Stage (breathable deep sky)**.
3. **Separate luminance (structure) from chrominance (color)**: Let high-SNR channels carry sharpness and structure; let faint channels supply smooth, large-scale color only. To cure low-frequency color blotches, prevent LRGB pastel washout, or avoid muddy LHE/HDR, split into **`CIE L*a*b*`** and operate on `L*` and `a*b*` independently.
4. **Restraint and organic texture**: Preserve ultra-fine, natural grain rather than polishing the background into plastic wax. Build 3D depth through macro lighting, tonal separation, and color-temperature perspective—never by aggressive small-radius sharpening (worm artifacts) or crushing dark dust into pure black. Stay in **32-bit float** until final export, and keep lossless branches plus separate `starless` and `stars` masters at major milestones.
5. **Multi-scale visual verification**: After every significant step, inspect **both the full-frame thumbnail** (hierarchy, color balance, mood) and **1:1 / 4×–6× crops** (noise spectrum, ringing, fake detail, star profiles, corners) before moving on.

---

## 2. On-Demand References (Progressive Disclosure)

Load only the file(s) matching the active task:

| Scenario / Need | Reference File | Contents |
| :--- | :--- | :--- |
| **LRGB / OSC broadband / HaLRGB / multi-exposure HDR** | [workflow-broadband.md](references/workflow-broadband.md) | Broadband backbone, preventing LRGB pastel washout, reflection/dust/galaxy/cluster strategies, photometric continuum subtraction (PCS), HDRComposition, Siril 1.4+ workflow |
| **Mono narrowband (SHO/HOO) & OSC dual-narrowband (HO / HO+SO)** | [workflow-narrowband.md](references/workflow-narrowband.md) | SNR-based L vs. Chroma assignment, NBN & Foraxx+SHO blending, OSC Bayer crosstalk & OIII extraction, narrowband + RGB stars, Siril 1.4+ workflow |
| **Core tool best practices & high-frequency traps** | [tools-playbook.md](references/tools-playbook.md) | MGC/GraXpert/DBE, 2-stage BXT, NXT AI3 silent no-op + Lab MMT, GHS/Arcsinh "fried-egg" stars, dual-scale LHE/HDRMT, tiered Blanshan star reduction |
| **Color theory, texture & composition aesthetics** | [color-and-aesthetics.md](references/color-and-aesthetics.md) | Warm-cool opponent color & 60-30-10 balance, cosmic aerial perspective, eliminating highlight bleaching & muddy browns, gossamer haze vs. blotches, styles & framing |
| **Stage-by-stage rubric & pre-release audit** | [quality-and-audit.md](references/quality-and-audit.md) | 3-tier rubric (Fail / Safe / Standout) + mandatory 7-dimension AstroBin-IOTD-grade release checklist |

---

## 3. Standard Processing Loop & Bifrost MCP Mapping

Before executing PixInsight, Siril, or Seti Astro Suite Pro operations, read **`bifrost`** (with its `references/facts.md`), **`bifrost-siril`**, or **`bifrost-saspro`** for tool contracts. Map each processing stage to native MCP tools (prefer native 32-bit measurement/rendering over ad-hoc scripts):

| Stage | Core Actions | Paired `bifrost` / `bifrost-siril` / `bifrost-saspro` Tools |
| :--- | :--- | :--- |
| **0. Subframe Culling (Optional)** | Batch-inspect raw FITS/XISF directories before stacking (no host needed!) | `inspect_subframes(directory=..., recursive=...)` (per-filter FWHM, eccentricity/trailing, cloud/haze sky jumps, SubframeSelector weights, dry-run or non-destructive `moveRejectedTo` quarantine) |
| **1. Baseline Audit & Plan** | Confirm capture mode & target -> read matching `workflow-*.md` -> quantify linear masters & scan for residual trails/halos | `list_open_images` -> `measure_image` (`histogram`, `noise`, `gradient`, `neutrality`, `psf`, `wcs`, `artifact_scan` for missed satellite trails & 15–120 px optical halos); in Siril/SASpro capture `manage_snapshots(action="create", name="00_linear")` |
| **2. Linear Cleanup & Trials** | Crop borders -> gradient removal (inspect model!) -> SPCC -> deconvolution -> star separation -> single restrained denoise; PCS/HDR scaling | Query `get_process_parameters` + check `bifrost/references/facts.md`; solve exact PCS `Ha - k*R` or HDR scale factor via `measure_image(metrics=[{ kind: "channel_regression", referenceViewId: ... }])`; verify denoise/sharpen Pareto trade-off & >35% over-smoothing with `noise_spectrum(baselineViewId=...)` and `diff_audit(baselineViewId=..., truthViewId=...)` |
| **3. Non-Linear Stretch & Color** | Multi-stage GHS (preserve dust & highlight headroom) -> L/Chroma-separated color & 3D shading -> perceptual colorimetry & reference matching | PI: `run_pipeline` (`clone_image -> set_mask -> run_process`), `ChannelExtraction`/`ChannelCombination` (`colorSpace: 2` CIELab), `LRGBCombination`, `discover_assets` + `run_script`; all 3 engines: `measure_image` (`color_spectrum` — 12-sector distribution, `muddyChromaIndexPct`, `chromaByLuminance` washout curve, `hueDiscontinuityPct` banding, + optional `referencePath` diff) & `render_view(viewIds=[myView, "/path/to/ref.jpg"])` |
| **4. Stars, Framing & Annotations** | Independent star stretch & tiered reduction -> `Screen` recombination -> WCS-preserving crop/pad/rotate -> offline catalog lookup | `render_view(viewIds=[...], inline=true)` for labeled 2–4 view comparison plates (supports mixing disk references + synced `rect` 1:1 crops); `manage_metadata(action="crop_pad_wcs")` for WCS-safe framing/rotation; `query_field_objects` for offline catalog lookup & clean annotated overlays |
| **5. Final Audit & Delivery** | Read [quality-and-audit.md](references/quality-and-audit.md) -> run **7-dimension audit** -> clean workspace & batch export | `measure_image` (`histogram` + `noise_spectrum` + `color_spectrum` + `diff_audit` + `artifact_scan` + `psf` 32-bit star artifact audit + `regions`) + `render_view`; rollback via `seek_history` / `manage_snapshots(restore)`; tidy workspace with `manage_windows(closeMatching, arrangeIcons)`; multi-day save via `workspace_checkpoint`; one-call multi-variant export (`32-bit XISF + 16-bit TIFF + sRGB ICC JPG + social maxEdge JPG`) via `save_image(deliverables=[...])` |

---

## 4. Use Web Search Proactively (Stay Lightweight)

Do not guess or memorize catalogs when live lookup gives a better answer. Use web search whenever:
- **Unknown target structures**: Unsure whether faint corner emission is real IFN / molecular dust / faint OIII or light-pollution gradient, or checking classic framing/orientation -> search `<target> AstroBin APOD IFN OIII dust`.
- **Aesthetic benchmarks**: Calibrating palette, contrast, and tonal range against top-tier references -> search `<target> AstroBin IOTD SHO` or `LRGB`.
- **Current tool & filter docs**: Checking recent updates to `MGC/MARS`, `BXT/NXT/SXT`, `Seti Astro`, `NightPhotons PCS`, `Siril 1.4` commands/scripts, or filter SPCC transmission curves -> search official docs and recent community tests.
