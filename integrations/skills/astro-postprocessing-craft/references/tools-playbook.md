# Core Tools Playbook & High-Frequency Traps

> Focuses on practical sweet spots, ordering, and verified failure modes across PixInsight and Siril 1.4+. For exact MCP parameter names and enums, inspect live via `get_process_parameters` and check `bifrost/references/facts.md`.

---

## 1. Gradient Extraction: `MGC (+MARS)` vs. `GraXpert` vs. `DBE` / `subsky`

| Tool | Best Use Case | Traps & Red Lines |
| :--- | :--- | :--- |
| **`MGC + MARS`** | Broadband wide-field or dusty regions covered by the MARS sky survey | **Setting Scale/Structure too small hollows out nebulae or IFN**, leaving dark moats; uncropped stacking borders trigger edge wavelet ringing; verify MARS coverage and always inspect the extracted model |
| **`GraXpert AI`** | Fast everyday linear light-pollution removal, or targets outside MARS | Occasionally over-smooths ultra-faint large-scale IFN; always A/B compare faint dust before/after |
| **`DBE / ABE` / Siril `subsky` & `bgextract`** | Simple low-order slopes or precision manual placement | Samples landing on dust or galaxy halos over-subtract black cavities; on dark-sky narrowband with `< 0.5σ` corner delta, skip spatial extraction and use `BN` only |

- **Non-negotiable rule**: Run exclusively on **cropped linear data**, and **always inspect the subtracted background model**—zero target silhouette may appear in it.

---

## 2. Optical Deconvolution: `BlurXTerminator (BXT)` / Siril `deconv`

- **Official two-stage order (Croman / Block)**: When corners show coma, astigmatism, or lateral chromatic aberration, run **`BXT (Correct Only)` before `SPCC`** (fixes geometry without altering photometry) -> `SPCC` -> **full `BXT` after `SPCC`**. Never stack two sharpening passes, and **always run BXT before NXT**.
- **Sweet spots**: Lock the latest installed AI model (e.g., `ml_version = 5`), A/B test at 1:1 on core and worst corner, keep star `FWHM` in the **`2.2–2.7 px`** Nyquist sweet spot (`< 2.0 px` causes boxy, brittle stars and dark rings), and scale non-stellar sharpening by SNR (`0.35–0.65`).

---

## 3. Star Removal: `StarXTerminator (SXT)` / `StarNet++`

- In PixInsight, run `SXT` on **linear data** with `unscreen = true` (keeps later `Screen` recombination strictly reversible). In Siril, `StarNet++` performs most reliably on lightly/moderately stretched data (or with built-in pre-stretch).
- **Clean residual pinpoint stars**: Heavily stretched weak channels (`SO`/`OIII`) often harbor faint stars missed during linear `SXT`. Run one non-linear `SXT` pass on the stretched weak channel to eliminate them cleanly.
- Scan brightest star footprints at 1:1 before stretching to verify no dark pits or smudges remain.

---

## 4. Denoising: `NoiseXTerminator (NXT AI3)` & `CIE L*a*b* MMT`

- **Critical Trap (NXT AI3 Silent No-Op)**: If both `enable_frequency_separation = false` and `enable_color_separation = false`, NXT AI3 **completely ignores** `denoise_intensity_*` (reading only legacy `denoise`). Always enable both flags explicitly and **verify actual MRS noise reduction numerically**.
- **Avoid plastic wax**: Apply **one restrained linear denoise** (`~0.60–0.85` depending on SNR) while deliberately preserving subtle organic micro-grain; never stack 2–3 heavy NXT passes that smear delicate filaments.
- **Weak-channel fine sand**: If a single stretched weak channel retains `1–3 px` grit, apply one light high-frequency polish (`freq_scale = 3, iter = 1`).
- **Cure `20–60 px` low-frequency color blotches**: AI denoisers often mistake large color mottling for signal. Split into **`CIE L*a*b*`**, leave **`L*` 100% untouched**, and run **6–7 layers of `MMT` chrominance wavelets** on `a*`/`b*` through a bright-ridge protection mask (drops low-frequency chroma noise by ~60% with zero sharpness loss; in Siril, perform equivalent Lab chroma smoothing via `run_siril_python`).

---

## 5. Stretching: `GHS` / `StarStretch` / `ArcsinhStretch`

- **Multi-stage `GHS` (`ght` in Siril) for starless subjects**: Apply gentle iterative passes placing the Symmetry Point (`SP`) right on the dark sky shoulder or faint dust rise, achieving `0.000%` black clipping while using Highlight Protection (`HP`) to leave headroom (`p99.5 ≈ 0.80–0.88`).
  - **Trap (Flat Log-Grey Floor)**: Keep dust-free sky median around `0.08–0.10`, while allowing the **darkest sky/dust anchors (`p1–p5`) to settle naturally at `0.045–0.070`**. Never flatten `p1` up to `0.09+`—the entire image will look hazy and lifeless.
- **Critical Trap (`ArcsinhStretch` "Fried-Egg" Stars)**: When bright giant star cores (`r = 0–3 px`) physically saturated in raw subframes, `ArcsinhStretch` violently amplifies channel ratios just outside the clipped core, carving a hard white disc ringed by an artificial colored halo.
  - **Fix**: Use smooth $C^\infty$ **`StarStretch`** or gentle **`GHS`**, followed by hue-targeted `ColorSaturation` (boost warm gold & ice blue; lock green/magenta to `0`).

---

## 6. 3D Depth & Dynamic Compression: `LHE` / `HDRMT` / `DSE`

- **Never run heavy `LHE` or `DarkStructureEnhance (DSE)` directly on RGB**: Darkening warm orange/brown troughs in RGB turns dust instantly into smoky mud; running `LHE` on smooth nebulosity manufactures mottled fake grain.
- **Clean dual-scale micro-contrast**: Extract **`CIE L*`**, apply through a soft nebula mask with a **shadow-floor lock (`max(newL, 0.96 * origL)` — lift lit faces only, never crush dust shadows)**:
  - Macro volume: large-radius `LHE` (`128–300 px`, low `contrastLimit 1.3–1.5`, `amount 0.15–0.25`);
  - Core skeleton (optional): medium-radius `LHE` (`48–80 px`, strictly masked to high-SNR bright ridges), blended back into `L*` at `20%–40%` while leaving `a*b*` untouched.
- **Zero-fake-detail 3D depth**: (1) Release lit ridges to `0.80–0.86`; (2) cool/recede background haze vs. warm/crisp foreground dust (aerial perspective); (3) macro-radius shading.
- **`HDRMT` Trap (Always Restore the White Point!)**: **Never run global `HDRMT`** on reflection/IFN targets (flattens glow and creates dark halos around dust). Apply strictly on the **starless layer through a tight bright-core mask** with `To lightness` enabled, blended **`20%–35%`**. Because `HDRMT` sharply drops highlight ceilings (often down to `~0.55`), **always check starless `p99.5` afterward and smoothly lift lit clouds back to `0.80–0.88`** so the image does not go flat and grey.
- **Skip aggressive non-linear sharpening**: After linear `BXT`, avoid `USM` or `1–4 px` `MMT` sharpening unless strictly justified—it quickly spawns bright-ridge worm artifacts.

---

## 7. Tiered Star Reduction & Lossless Recombination

- **Philosophy (Adam Block)**: Star reduction is not about shrinking every star into dead pinpricks—it restores visual hierarchy so dust and nebulae breathe. In dense wide-field dust regions, use `GAME` or range masks for localized reduction.
- **Critical Rule (Protect Illuminating Hero Stars!)**: For reflection nebulae and clusters (e.g., Pleiades Seven Sisters, Iris central star), **the brightest stars are the physical light sources illuminating the nebula**. Reduce small and medium background clutter only; mask or blend back the top ~20–40 hero stars so their jewel cores (`0.96–1.00`) and natural glows remain luminous.
- **Bill Blanshan's 3 Methods (far cleaner than ring-prone MorphologicalTransformation)**:
  - **Method 1 (Invert/Divide)**: Tames bloated bright star profiles without erasing faint stars;
  - **Method 2 (Smooth MTF)**: Silkiest transition and best star color retention; avoids hollow dark centers;
  - **Method 3 (Multi-pass convergence)**: Strong suppression of dense Milky Way / wide-field background stars.
- **Lossless Recombination Rule**: Confirm the star-only background sits strictly at `0.000`, then recombine via **`Screen`: `1 - (1 - Neb) * (1 - Stars)`** (or Blanshan luminance-preserving blend). Never use raw addition that clips highlights or punches hard white holes into dark dust.

---

## 8. Color & Masking: `ColorSaturation` / `CIE C*` / `SCNR`

- **Saturation**: Never push global saturation blindly. Pair a luminance mask (protecting dark sky `L <= 0.16` and star cores `L >= 0.94`) with hue-selective curves or `CIE L*a*b*` `C*` lifts. Check per-region `p90` saturation first—stop pushing any zone already near `0.85–0.90` to prevent gamut clipping.
- **Preserve "gossamer haze"**: Drive regional color grading with **continuous physical channel ratios + wide feathering**—never hard-threshold masks with heavy solid-color replacements (turns airy nebulosity into blocky rock patches).
- **`SCNR` (`rmgreen` in Siril)**: Apply with restraint; stacking heavy `SCNR` + heavy inverted `SCNR` turns golden-teal transitions into flat muddy brown.
