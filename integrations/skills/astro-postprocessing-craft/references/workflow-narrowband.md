# Narrowband & Dual-Narrowband Workflow (SHO / HOO / HO+SO)

Applies to: **Mono SHO / HOO**, **OSC single dual-narrowband (`HO`)**, **OSC two-filter narrowband (`HO + SO -> SHO`)**, and **narrowband nebulae + broadband RGB stars**.

---

## 1. First Law of Narrowband: Assign Luminance & Chroma by Real SNR

Narrowband channels frequently differ by an order of magnitude in photon SNR (e.g., `Ha ≈ 28σ` while `OIII ≈ 1–2σ`).
- **Luminance (`L*`, sharpness & fine filaments)**: Always driven by the highest-SNR channel(s)—typically `Ha`, or a clean `Ha + SII` blend.
- **Chrominance (`a*b*`, color atmosphere)**: Never force a `1–2σ` `OIII` or `SII` channel into luminance. Let weak channels contribute smooth, large-scale cool/warm color only—otherwise `1σ` noise clouds inflate into `20–50 px` camo blotches and smear crisp `Ha` filaments.

---

## 2. Mono SHO / HOO Standard Pipeline

1. **Matched Crop & Registration**: Identical crop across `S`, `H`, `O` to eliminate stacking borders while preserving geometry and WCS.
2. **Cautious Gradient Removal**: Narrowband filters already block most broadband light pollution. Measure corner-to-corner background deltas first—under Bortle 2–3 dark skies, if corners are already flat (`< 0.5σ`), **skip spatial gradient extraction** and run constant Background Neutralization (`BN`) only. When a real gradient exists, use high-smoothing `GC` / `GraXpert` / `DBE` and verify the background model contains zero nebula imprint.
3. **Linear `BXT` -> `SXT` Star Removal -> Single Restrained Denoise**:
   - Keep `Ha` denoising lightest (preserve fine filaments and organic grain); denoise faint `OIII`/`SII` slightly stronger so noise doesn't explode during stretching.
   - **Clean residual pinpoint stars**: Very faint channels (`SII`/`OIII`) often leave subtle unremoved stars after linear `SXT`, which turn into bright white speckles inside `Foraxx` blends. **Run a quick non-linear `SXT` pass on stretched weak channels** to remove them cleanly with zero detail loss.
4. **Independent Multi-Stage `GHS` Stretch (Background-Aligned)**:
   - Stretch each starless channel independently to **`0%` black clip and `0%` white clip**, aligning dark sky around `0.08–0.11` with highlight headroom (`< 0.86`).
   - If a stretched weak channel retains `1–3 px` fine sand noise, apply one light high-frequency polish to that channel alone (leave mid/low frequencies untouched).
5. **Non-Linear Starless Palette Blending (3 Proven Modern Routes)**:
   - **Route 1: `NarrowbandNormalization (NBN)` (Blanshan & Cranfield)**
     - Apply `SHO` or `HOO` directly to aligned, stretched starless composites; enable **`Lightness = Ha`** so high-SNR hydrogen carries sharpness automatically.
     - **Trap**: On ultra-faint `OIII` (`1–2σ`) targets, pushing NBN weak-channel boost too hard and stacking heavy `SCNR` + `LHE` will erupt into `20–50 px` low-frequency color blotches.
   - **Route 2: `Foraxx` + Classic `SHO` Soft-Light Hybrid (Warm Copper-Amber + Ice Blue)**
     - Proven blend order: use **`A = Foraxx` as the base** (clean shadows & warm crimson/copper fringes) and blend **`B = Classic SHO` via W3C Soft Light** (`k ≈ 0.5–0.9`) to sculpt bright ridge hierarchy and cool teal/blue OIII.
   - **Route 3: Classic `HOO` Fire & Ice (Rose-Red + Cobalt/Teal)**
     - `R = Ha`, `G/B` led by `OIII` (optionally mixing a touch of `Ha` to smooth transitions)—ideal for 2-channel data or natural red-blue aesthetics.
6. **Luminance/Chroma Refinement**:
   - If fine filaments softened during color blending, gently reinforce luminance via `LRGBCombination` using clean `Ha` (or `Ha + SII`).
   - If `20–60 px` blue/orange blotches appear in faint regions, split into **`CIE L*a*b*`**, lock `L*` 100% untouched, and run 6–7 layers of `MMT` chrominance smoothing on `a*`/`b*` only.

---

## 3. OSC Dual-Narrowband Pitfalls (`HO` & `HO + SO -> SHO`)

OSC dual-narrowband introduces **4 specific traps** compared to mono:

1. **Order Rule: Remove Stars (`SXT`) -> Single Color Denoise on Starless `HO`/`SO`**:
   - Never split into grayscale `R/G/B`, denoise separately, and recombine—uncorrelated residual low-frequency noise across channels produces severe rainbow blotching.
2. **Measure SNR & Bayer Crosstalk Before Extracting `OIII` (`HO + SO` Critical!)**:
   - Intense `Ha` leaks roughly **`5%–8%`** crosstalk into OSC `G`/`B` Bayer pixels.
   - Compare SNR and crosstalk of `SO_G/B` vs. `HO_G/B` before extracting `OIII`: when `SO` has deeper integration and zero `Ha` contamination, combine `SO_G` and `SO_B` weighted by `signal / variance` and **discard noisy/contaminated `HO_G/B`** (immediately removes half of all low-frequency mottling).
   - For single-filter `HO` data, extract `Ha = R` and `OIII = SNR-weighted G/B`, subtracting a measured `3%–6%` `Ha` leak for noticeably cleaner cyan/blue.
3. **12-Bit Sensors Stored in 16-Bit FITS (e.g., Smart Telescopes / High-Speed CMOS)**:
   - Raw linear peaks can sit as low as `~0.07`; linearly normalize the star layer range before stretching so faint and mid-magnitude stars are not crushed.
4. **Targeted Light Polish on Weak `SO`**:
   - Even with 2× the integration of `HO`, stretched `SO` often remains noisier; a light chrominance/HF polish on non-linear `SO` before `Foraxx`/`NBN` keeps final blends clean.

---

## 4. Narrowband Star Strategies

- **Best option (`SHO/HOO + RGB Stars`)**: Even 15–30 minutes of broadband `RGB`, calibrated via `SPCC` and extracted as `RGB_stars`, recombined via `Screen`, yields natural star colors with zero magenta halos.
- **Pure narrowband / dual-narrowband fallback**: Prefer linear stars from `HO`, balance red/cyan per **`NBtoRGBStars`** principles while gently neutralizing green/magenta rims, stretch smoothly (avoid `Arcsinh` fried-egg cores), apply hue-targeted saturation (warm gold + ice blue only; lock green/magenta to `0`), and recombine via `Screen`.

---

## 5. Siril 1.4+ Narrowband Notes (`bifrost-siril`)

- Use `extract_HaOIII` for OSC dual-narrowband extraction, `subsky`/`bgextract` only when gradients are confirmed, `ght` + `starnet` for starless stretching, and `pm` or `run_siril_python` (`sirilpy` + NumPy) for `Foraxx` / Soft-Light / SNR-weighted `OIII` blends and `CIE L*a*b*` chroma smoothing. Capture `manage_snapshots` before and after palette trials for side-by-side Studio comparison.
