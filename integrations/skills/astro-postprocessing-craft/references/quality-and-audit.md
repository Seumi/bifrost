# Stage-by-Stage Rubric & 7-Dimension Pre-Release Audit

> Distilled from AstroBin IOTD / AAPOD2 review criteria and real post-processing postmortems. Answers two essential questions: **(1) Is this step broken, safe, or standout? (2) How do we systematically catch defects before delivery?**

---

## 1. Stage-by-Stage Three-Tier Rubric (Fail vs. Safe vs. Standout)

| Stage | Fail (Must Roll Back) | Safe Baseline (Clean & Reliable) | Standout Sweet Spot (Showcase-Grade) |
| :--- | :--- | :--- | :--- |
| **1. Gradient & Background** | Background model shows target/dust imprint; darkened corners or color bands; MGC hollows out nebula edges | Corners broadly flat, no obvious light-pollution slope, bright subject intact | Edge-to-edge flatness while preserving ultra-faint IFN/dust/outer haze with zero over-subtraction moats |
| **2. Calibration & Deconv** | Dark dust neutralized as grey sky (color cast); stars `< 2.0 px` boxy or dark-ringed; double BXT sharpening | Accurate natural star colors, clean tightened stars, zero noise amplification | Corner astigmatism/CA corrected, stars right in the `2.2–2.7 px` Nyquist sweet spot, crisp filaments with zero ringing |
| **3. Star Removal & Denoise** | Dark holes or blotchy halos left by bright stars; stacked NXT creating plastic wax; `20–60 px` chroma mottling | Controlled high-frequency noise (`MRS <= 1.2` 8-bit levels), no smearing or severe patches | Subtle organic micro-grain preserved, mid/low-frequency chroma blotches eliminated (Lab MMT locking `L*`), zero missed faint speckles |
| **4. Non-Linear Stretch & Dust** | Crushed black sky (`< 0.04`) burying dust; or `p1` floored at `0.09+` with highlights capped `< 0.65` (flat log-grey); clipped white cores | `0%` black/white clip, `p1–p5 ≈ 0.05–0.07`, dust-free sky median `0.08–0.10`, intact tonal ladder | Deep breathable dark anchors, dust/IFN billowing cleanly at `0.12–0.22`, lit ridges glowing to `0.80–0.86` (`p99.5 - p1 >= 0.72`) |
| **5. Depth & Micro-Contrast** | Heavy RGB LHE/DSE turning dust into smoky mud; non-linear sharpening worms; global HDRMT dark rings | Zero muddiness or fake detail; clean tonal contrast from stretching alone | Zero small-scale fake detail; strong 3D depth via shadow-locked `CIE L*` micro-contrast + warm-cool aerial perspective + macro shading |
| **6. Color & Palette** | LRGB washed out to pale pastel; saturated gamut clipping; hard-masked patchy blocks; muddy midtones | Balanced white point / narrowband hues, no green/magenta cast, neutral dark sky | Expressive warm-cool contrast (sapphire vs. warm cinnamon dust; molten gold vs. deep OIII blue) with gossamer-smooth transitions |
| **7. Stars & Reduction** | Salt-and-pepper background stars burying dust; flat-topped cores or `Arcsinh` fried-egg halos; dull grey reduced blobs; paste seams | Round stars free of green/magenta rims and dark halos; clean `Screen` recombine with zero sky lift | Tiered hierarchy (clutter receded, illuminating hero stars still crisp & luminous) with rich colored shoulders (`sat 0.18–0.32`) |
| **8. Framing & Crop** | Blind rotation amputating dramatic outer dust/reflection veils; leftover stacking borders or wrong orientation | Clean borders, complete subject cleanly framed | Generous breathing space, strong wide-field context, natural inward-curving leading lines |

### Advancing Safely from "Safe" to "Standout"
- **Lock a safe branch before pushing**: Save a lossless checkpoint (`clone_image` / `manage_snapshots`) after stretching, after color grading, and before star reduction; then push 1–2 higher-drama candidates and compare side by side via `render_view(viewIds=[...], inline=true)`—**never gamble irreversibly on the sole master**.
- **Know when to stop**: The instant 1:1 inspection reveals muddiness, grey flatness, worm artifacts, blocky color patches, or plastic smoothing, back off one notch—10% restraint beats sacrificing clarity every time.

---

## 2. Mandatory 7-Dimension Pre-Release Audit

> **Fast Bifrost Quantitative Audit**: Run one combined `measure_image` call (`histogram`, `noise_spectrum` [optionally with `baselineViewId`], `color_spectrum`, `diff_audit`, `artifact_scan`, `neutrality`, `psf` including native 32-bit Star Post-Processing Artifact Audit, plus `regions` for before/after comparison), paired with `render_view(viewIds=[...], inline=true)` (full frame + 1:1 dust/core + 4×/6× bright stars).

Verify every dimension before final export:

### 1. Background & Pedestal
- [ ] **Dark anchor vs. sky separation**: Clean dust-free sky median sits at **`0.08–0.10`** (`21–25/255`), while the darkest deep-sky/dust anchors **`p1–p5` settle naturally at `0.045–0.070`** (`clip_lo ≈ 0%`)—never pin `p1` at `0.09+` (causes a hazy grey cast).
- [ ] **Neutrality**: Dust-free sky satisfies `max(R,G,B) - min(R,G,B) <= 0.004`, with no green, red, or purple tint.
- [ ] **Corner symmetry**: No leftover light-pollution slopes, flat over-correction, or structureless corner red/amber glow (confirm against real nebulosity before neutralizing).

### 2. Multi-Scale Noise Spectrum
- [ ] **High frequency (`1–3 px`)**: `MRS ≈ 0.0020–0.0045` (`~0.5–1.1` 8-bit levels)—natural organic grain without roughness or plastic wax.
- [ ] **Mid frequency (`12–36 px`)**: No denoise clumping or sharpening pitting.
- [ ] **Low-frequency chroma (`20–60 px`)**: Scan dark corners and faint dust transitions at 1:1 for cyan/red or blue/orange blotches (if found, smooth `a*`/`b*` in `CIE L*a*b*` with `L*` locked).
- [ ] **Signal authenticity**: Verify suspicious large faint clouds via cross-channel correlation so amplified weak-channel noise is not mistaken for real IFN/OIII.

### 3. Sharpness, Ringing & Digital Artifacts
- [ ] **Lit ridges at 1:1**: Filaments look natural and fluid—no brittle crunch or worm artifacts.
- [ ] **Zero ringing / dark halos**: Check medium-bright star edges, galaxy dust lanes, and dark-nebula boundaries for deconvolution/sharpening rings.
- [ ] **Grid & banding check**: Smooth outer halos show no **Drizzle resampling grid** and no **8-bit posterization banding** (kept 32-bit float end to end).
- [ ] **Cleanliness**: No leftover satellite trails, hot pixels, edge reflections, or SXT white speckles/patch smudges.

### 4. Faint Dust, Dark Nebulae & IFN
- [ ] **Dust survival**: Compare against the freshly stretched starless master to confirm faint dust/IFN/outer reflection veils were not crushed away during finishing.
- [ ] **Translucency**: Dust reads as deep and dimensional—never smoky brown mud—with gossamer color transitions and zero hard-masked patches.

### 5. Pixel-Level Star Audit (4× / 6×)
- [ ] **Roundness & corners**: Corner stars remain clean without obvious trailing or severe coma.
- [ ] **Core profile**: Only the very center (`1–3 px`) of the brightest stars reaches `0.95–0.99` (crisp diamond glint, not grey/soft); mid/faint peaks span `0.40–0.88` without large `>= 4 px` flat-topped white discs.
- [ ] **Zero radial discontinuity**: Inspect the brightest saturated giant star at 6× to confirm no `Arcsinh` fried-egg boundary.
- [ ] **Color & seamless blend**: Natural warm-gold and ice-blue shoulders (`sat 0.18–0.32`), zero green/magenta fringes, zero cutout seams; wide-field star reduction preserves tiered hierarchy (background clutter subdued while illuminating hero stars stay bright), with star-only background strictly `0.000` before `Screen` blend.

### 6. Dynamic Range & First-Glance Impact
- [ ] **Effective dynamic span (anti-log-grey hard gate)**: Confirm final **`p99.5 - p1 >= 0.72`** (starless lit structures released to `0.78–0.86`; never forget to restore the white point after `HDRMT`!).
- [ ] **Thumbnail test**: Shrink to phone-screen size—does the hero pop immediately? Does warm-cool contrast hold (dust showing rich warmth rather than `sat ≈ 0.10` grey fog)? No pastel washout or haze?
- [ ] **Highlight & gamut boundaries**: Bright cores retain texture (`clip_hi < 0.3%`) and peak-saturation zones show no color banding.

### 7. Composition & Delivery Completeness
- [ ] **Framing & orientation**: Zero stacking borders, intact wide-field dust context, agreed orientation.
- [ ] **Complete archive**: Save lossless 32-bit **starless + stars + final master** (XISF / FITS) plus high-quality deliverable JPEG (and 16-bit TIFF when needed). Present before/after full-frame + 1:1 core/dust + 4× star comparison views.
