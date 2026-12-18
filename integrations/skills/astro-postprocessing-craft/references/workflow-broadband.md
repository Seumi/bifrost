# Broadband Post-Processing Workflow (LRGB / OSC / HaLRGB / HDR)

Applies to: **Mono LRGB**, **OSC broadband RGB**, **HaLRGB (broadband + narrowband emission)**, and **multi-exposure HDR targets** (e.g., M42). Core goals: **accurate stellar color + full dynamic hierarchy + preserved faint dust and outer halos**.

---

## 1. Modern LRGB Backbone (Croman / Block Consensus)

1. **Matched Crop & Channel Registration**: Apply the exact same `DynamicCrop` across all channels (remove stacking borders, dark corners, and Drizzle edge artifacts so background wavelets never ring) -> combine linear `RGB` (keep `L` separate, preserve WCS).
2. **Linear Gradient Removal**:
   - Wide-field or dusty regions with MARS sky survey coverage -> prefer **`SPFC + MGC`**.
   - Fast general linear light-pollution cleanup -> **`GraXpert AI`**.
   - Precision manual control -> **`DBE`** (place samples strictly off dark dust and faint galaxy halos).
   - **Mandatory check**: Always inspect the subtracted background model—if nebula, dust, or galaxy silhouettes appear inside the model, increase Scale/Smoothing or lower polynomial degree and redo.
3. **Two-Stage `BXT` + `SPCC` (Golden Order for Corner Aberrations / Chromatic Dispersion)**:
   - If the raw stack shows lateral chromatic aberration, field curvature, or corner coma, run **`BXT (Correct Only)`** on linear `RGB` first—fixes star shapes and color registration without altering photometric flux, improving `SPCC` accuracy and preventing colored star fringes.
   - Run **`SPCC`** (matching actual filter/sensor curves and a dust-free background preview), followed by constant Background Neutralization (`BN`).
   - Run full **`BXT`** deconvolution on `L` and `RGB` (**always before `NXT`**; A/B test 1:1 on core and worst corner first).
4. **Linear Star Removal (`SXT`) & Restrained Denoise (`NXT`)**:
   - Run linear `SXT (unscreen=true)` on both `L` and `RGB`, keeping standalone `RGB_stars`.
   - Perform **one restrained linear denoise** on starless masters (go light on `L` to preserve fine organic micro-texture; focus `RGB` on suppressing chrominance noise).
5. **Luminance-Matched Stretch & Anti-Pastel `LRGBCombination` (Critical!)**:
   - **Common trap**: If `L` is stretched much brighter than `RGB`'s native luminance, `LRGBCombination` boosts luminance without boosting chroma, instantly washing the image into pale **pastel**.
   - **Fix**: Match `L` brightness to `RGB`'s extracted luminance before combining (`LinearFit` or matched median/quantiles); gently pre-build `RGB` chroma (`CIE C*` or `ColorSaturation`); enable **`Chrominance Noise Reduction`** during `LRGBCombination`, starting `mL` around `0.5` and tuning saturation cautiously.
6. **Color, Depth & Star Recombination**: Refine per target archetype below -> stretch and selectively reduce `RGB_stars` -> recombine losslessly via `Screen`.

> **OSC Cameras**: Skip channel combination and separate `L`. When separating structure from color in the non-linear starless phase, extract `CIE L*a*b*` or a synthetic luminance directly.

---

## 2. Target-Specific Strategies

### 1. Reflection Nebulae & Molecular Dark Dust (M45, Iris NGC 7023, Witch Head, LDN/LBN)
- **Protect faint dust**: Never crush the background with global curves to manufacture contrast. Use multi-stage `GHS` + dark/dust masks to hold **clean dust-free sky at `0.08–0.09` while floating faint dust/IFN at `0.12–0.22`**.
- **Tiered star reduction**: Use Bill Blanshan reduction to quiet dense faint/medium field stars (eliminating "salt-and-pepper" clutter across dust clouds) while protecting the brightest illuminating stars and their natural halos.
- **Warm-cool tension + masked core HDRMT**: Deepen reflection clouds to luminous sapphire blue (avoid washed-out cyan) against warm cinnamon/amber surrounding dust. For bright reflection cores (e.g., Merope), apply **`HDRMT` strictly on the starless layer through a tight core mask at `20%–30%` blend**—never globally (global HDRMT flattens reflection glow and carves dark rings around IFN).

### 2. Galaxies (M31, M81/M82, M101, Edge-On Spirals)
- **Core & dust lanes**: Use `GHS` highlight protection (`HP`) throughout; reveal inner spiral dust lanes via **`20%–35%` masked `HDRMT (6–7 layers, To lightness)`** on the starless layer, then verify highlight headroom is restored afterward.
- **Classic color progression**: Preserve **warm golden bulge -> blue-white young outer arms -> rose-magenta HII star-forming knots**. Apply only very light star reduction to avoid punching dark holes across the galaxy disk.

### 3. Open & Globular Clusters (M13, Double Cluster)
- Stars are the hero—**do not reduce stars**. Focus on `BXT` holding `2.2–2.6 px` crispness and restrained `GHS`/`StarStretch` so bright cores never flat-top into bleached discs, preserving the full blue-giant to orange-giant color gamut.

---

## 3. HaLRGB & Multi-Exposure HDR

### 1. HaLRGB Photometric Continuum Subtraction (PCS Approach)
- **Never naively add raw `Ha` into `R`** (turns neutral dust and background into muddy brick red).
- On **linear, registered** `Ha` and broadband `R`, solve the exact stellar continuum scale factor `k` via photometric star ratios to isolate pure emission: `Ha_pure = max(0, Ha - k * R)` (e.g., NightPhotons `PCS` script can output a clean starless emission layer directly).
- Blend denoised `Ha_pure` into `R` and inject **`10%–20%`** into `B` to reproduce authentic Hα + Hβ rose-magenta (avoiding salmon/neon pink). Keep stars pure broadband `RGB_stars`.

### 2. Multi-Exposure HDR (e.g., M42 `15s + 120s`)
- After linear registration and gradient removal, merge short and long stacks with **`HDRComposition`** before stretching. If also running Ha continuum subtraction, match HDR status across `Ha` and `R` so `k` does not drift across brightness regimes. Inspect the transition zone at 1:1 for steps or ghosting.

---

## 4. Siril 1.4+ Broadband Workflow Notes (`bifrost-siril`)

- **Recommended order**: `crop` -> `platesolve` -> `spcc` -> `subsky` / `bgextract` (or GraXpert) -> optional `deconv` -> light/moderate `ght` stretch -> `starnet` star separation -> deeper `ght` & color refinement on starless (`manage_snapshots` at each stage) -> gentle star stretch/reduction via `pm` or `run_siril_python` (`sirilpy` + NumPy) -> `Screen` recombination (`1 - (1 - starless) * (1 - stars)`).
- **Key difference**: Siril's `StarNet++` works most reliably on lightly/moderately stretched data (or with its built-in pre-stretch option enabled). Use `manage_snapshots` freely so every major branch can be compared via `render_view` and rolled back losslessly.
