# <img src="runtime/bifrost/assets/bifrost-icon.svg" width="44" align="absmiddle" alt="Bifrost" /> Bifrost — PixInsight, Siril & Seti Astro Suite Pro MCP Bridge

English | [简体中文](README.zh-CN.md) · [![npm version](https://img.shields.io/npm/v/bifrost-astro.svg)](https://www.npmjs.com/package/bifrost-astro)

**Bifrost** (`bifrost-astro`) is a multi-engine astrophotography runtime and AI-native **MCP (Model Context Protocol)** server supporting **PixInsight 1.9.2+**, **Siril 1.4+**, and **Seti Astro Suite Pro 2.0+ (SASpro)** over one unified **Unix Domain Socket / Windows Named Pipe** stream IPC protocol (`bifrost/2`).

It connects **PixInsight** (standalone C++20 PCL native module `Bifrost-pxm` + embedded ES5-compatible PJSR engine covering SpiderMonkey on 1.9.2–1.9.3 and V8 on 1.9.4+), **Siril** (zero-compile `sirilpy` Live GUI bridge or auto-spawned headless `siril-cli` worker), and **Seti Astro Suite Pro** (zero-click `--run-script` PyQt6 Live GUI bridge + direct headless CLI for `process`, `cc`, `solve`, `quickstack`, `stack`) directly to AI agents such as **Antigravity**, **Claude Code / Desktop**, **Cursor**, and **Codex**.

---

## Install with an AI Agent

Just paste this repository URL into **Claude Code**, **Codex**, **Antigravity**, **Cursor**, or **Gemini CLI**:

```text
Install and configure https://github.com/Seumi/bifrost on my machine. Detect which of PixInsight, Siril 1.4+, and/or Seti Astro Suite Pro 2.0+ are installed, set up the matching runtime(s), register the Bifrost MCP server and skills, and verify connectivity.
```

<details>
<summary><strong>Agent Installation Playbook (deterministic instructions for AI coding agents)</strong></summary>

1. **Detect the host environment**:
   - Check OS (`darwin` / `win32` / `linux`) and Node.js (`node -v`, require `>= 20`, tested on Node 22+).
   - Detect PixInsight (`C:\Program Files\PixInsight`, `/Applications/PixInsight`, or `/opt/PixInsight`), Siril 1.4+ (`siril-cli` on `PATH` or default OS app paths), and Seti Astro Suite Pro 2.0+ (`/Applications/SetiAstroSuitePro.app`, `SetiAstroSuitePro.exe`, or `setiastrosuitepro`).
2. **Install via npm (recommended, zero-compile) or clone & build from source**:
   - **npm / `npx` (fastest — ideal for Siril & SASpro users and PixInsight prebuilt installs)**: configure MCP directly with `npx -y bifrost-astro` (or install globally with `npm i -g bifrost-astro`).
   - **From source (for developers or local C++ builds)**:
     ```bash
     git clone https://github.com/Seumi/bifrost.git
     cd bifrost
     npm ci && npm run build
     ```
     Built MCP entrypoints: `build/unified-index.js` (all 3 engines), `build/index.js` (PixInsight only), `build/siril-index.js` (Siril only), `build/saspro-index.js` (Seti Astro Suite Pro only).
3. **If PixInsight is installed**:
   - Detect the installed PixInsight version (`1.9.6+` → track `pi-1.9.6`, `1.9.4–1.9.5` → `pi-1.9.4-1.9.5`, `1.9.2–1.9.3` → `pi-1.9.2-1.9.3`), download the matching track + OS archive from `https://github.com/Seumi/bifrost/releases/latest` (e.g., `bifrost-pixinsight-<track>-windows-x64.zip`, `bifrost-pixinsight-<track>-macos-universal.zip` or `macos-x64.zip` for `1.9.2–1.9.3`, or `bifrost-pixinsight-<track>-linux-x64.tar.gz`), and verify against `SHA256SUMS.txt`. *(If no matching release asset is published yet, fall back to [docs/runtime/bifrost/installation.md](docs/runtime/bifrost/installation.md) Option B to build from source.)*
   - On **macOS only**, strip quarantine **before** signing: `xattr -dr com.apple.quarantine ./Bifrost-pxm.dylib`.
   - **Pause and ask the user** to complete the license-bound PixInsight GUI signing steps (do not fabricate `.xsgn` keys):
     1. Once (if no local `.xssk` keys file exists yet): ensure the output folder already exists (e.g. `mkdir -p ~/.bifrost/signing`), open **Script → Development → SigningKeys** → **check `Local signing identity`** (do **not** leave it unchecked with a custom `Developer` ID) → set output `.xssk` path & password → click **Run** (confirm the Console prints `Signing keys file generated, local signing identity:`).
     2. Once (activate persistence): open **Edit → Local Signing Identity…** → select that **exact newly generated `.xssk`** & enter its password → check **`Make the local signing identity persistent`** → click **OK**. *(If PI reports `CreateLocalDeveloper(): file is not valid for the local signing identity`, the selected `.xssk` was created without `Local signing identity` checked, points to an older file, or belongs to a different license.)*
     3. Sign: **Script → Development → CodeSign** → click **+ Add Files** to select `Bifrost-pxm.<dll|dylib|so>` → select your `.xssk` **Keys file** & enter password → click **Run** (writes `Bifrost-pxm.xsgn` next to the binary).
   - Confirm PixInsight is closed (never force-kill PixInsight without user approval), then copy **both** `Bifrost-pxm.<ext>` and `Bifrost-pxm.xsgn` into `C:\Program Files\PixInsight\bin\` (Windows), `/Applications/PixInsight/MacOS/` (macOS), or `/opt/PixInsight/bin/` (Linux).
   - Ask the user to launch PixInsight, register once via **Process → Modules → Install Modules…**, and click **Start** in **Process → All Processes → Bifrost**.
   - Verify with `npm run bifrost:probe` (must confirm a live `bifrost/2` handshake).
4. **If Siril 1.4+ is installed**:
   - Headless `siril-cli` auto-spawns on the first tool call with zero extra setup.
   - For Live GUI mode, run `npm run siril:install`, then ask the user to click **Scripts → Refresh Scripts** and run **Scripts → Python Scripts → Bifrost_Bridge.py** in Siril 1.4+.
5. **If Seti Astro Suite Pro 2.0+ is installed**:
   - **Zero extra setup required!** When SASpro GUI is open, Bifrost attaches automatically via `SetiAstroSuitePro --run-script` on the first tool call; headless CLI commands (`run_saspro_cli`) also work even when the GUI is closed. *(Optional: `npm run saspro:install` adds a Scripts-menu entry.)*
6. **Register MCP server & Agent Skills**:
   - Add `"bifrost"` to the user's MCP host config (`command: "npx"`, `args: ["-y", "bifrost-astro"]`, `env: { "BIFROST_MCP_OPTIONAL_TOOLS": "all" }`; or for a local checkout: `command: "node"`, `args: ["<abs-path-to-bifrost>/build/unified-index.js"]`).
   - Install all 4 bundled skills (`bifrost`, `bifrost-siril`, `bifrost-saspro`, `astro-postprocessing-craft`) with one zero-clone command:
     ```bash
     npx -y -p bifrost-astro bifrost-install-skills --dir ~/.agents/skills
     npx -y -p bifrost-astro bifrost-install-skills --dir ~/.agents/skills --check
     ```
     *(From a local checkout, `npm run skill:install -- --dir ~/.agents/skills` works identically; pass `--skill <name>` to install a subset.)*
7. **Hard Agent Guardrails**:
   - **Never** run macOS `codesign` or modify `Bifrost-pxm.<ext>` bytes after `Bifrost-pxm.xsgn` is generated.
   - **Never** force-kill a running PixInsight process without explicit user consent.
   - **Never** generate fake signing keys, print private keys, or commit credentials.

</details>

---

## Highlights

- **PixInsight Native C++20 PCL Engine (`Bifrost-pxm`, 28 ops / 13 native C++20)**:
  - Multi-threaded `pcl::PSFEstimator` 2D Moffat/Gaussian star fitting with 5-zone (center + four corners) field curvature/tilt analysis, bright-star concentric radial intensity profiles (`r = 0..14 px`), and 32-bit Star Post-Processing Artifact Audit.
  - Direct pixel-loop 65,536-bin exact histograms (`p001..p999`, shadow/highlight clipping fractions, and CIE `L*` luminance) — processes a 36 MP RGB frame + PSF + WCS + noise in ~1.2 seconds.
  - **5 Native C++20 Scientific Diagnostic Engines** (with automatic PJSR fallback on older modules and exact 32-bit NumPy parity in Siril & SASpro): `noise_spectrum` (4-scale CIE `L*a*b*` dark-pit/mottling/skewness + `baselineViewId` `>35%` over-smoothing alert), `color_spectrum` (12-sector astro hue/sat/lum + Muddy-Chroma Index + `C*(L*)` highlight washout curve + `∇h°` hue discontinuity + disk `referencePath` diff), `diff_audit` (background SNR gain dB vs. nebula 8×8 SSIM, `2–5 px` dark-ringing moats, Pareto score, and `Hα` `truthViewId` texture authenticity), `channel_regression` (Theil-Sen + Huber IRLS for exact `Ha - k*R` PCS continuum subtraction & HDR exposure scaling), and `artifact_scan` (fast Radon satellite/airplane trail pixel endpoints + `15–120 px` bright-star optical halo overflow).
  - Offline catalog projection (`query_field_objects`) across PixInsight's 40 built-in `.xesd` databases (`Sh2`, `LDN`, `LBN`, `Barnard`, `vdB`, `Open-Clusters`, etc.) + `Messier`/`NGC-IC` CSVs with optional clean annotated overlays; WCS-preserving crop/matte-pad/rotated `DynamicCrop` (`manage_metadata(action="crop_pad_wcs")`); one-call multi-variant sRGB ICC `deliverables` export with centralized `~/.bifrost/ledgers/`.
  - Real `pcl::Process` catalog & parameter reflection (factory defaults immune to persisted GUI values, exact `[min..max]` ranges, enumeration elements, and descriptions), plus exact astrometric WCS inspection and bidirectional pixel ↔ celestial (ICRS RA/Dec) transforms.
  - Built-in PJSR preprocessor expands `#include <pjsr/...>` and `#include "..."` (including inside `prelude`), evaluates `#define/#undef/#ifdef/#ifndef/#if/#else/#endif`, and strips `#feature-*`/`#pragma` directives while preserving ES2022 `#privateField` syntax so official and third-party scripts (`ImageSolver`, `AnnotateImage`, `ColorMask`, `NBtoRGBStars`, `AutoDBE`, etc.) run headless without manual bundling.
- **Engine-Agnostic Batch Subframe Culler (`inspect_subframes`)**:
  - Pure Node.js FITS (`.fit/.fits/.fts`, 8/16/32/-32/-64-bit, auto CFA Bayer green sub-grid) & XISF (`.xisf`, uncompressed + `zlib/zlib+sh/zstd/zstd+sh`) directory inspector that runs **without needing PixInsight, Siril, or SASpro open** — groups frames by `FILTER`, flags `cloud_or_haze`, `high_fwhm`, `trailing`, and `low_stars`, computes SubframeSelector-style integration weights (`0.05–1.0`), and supports dry-run or non-destructive quarantine moves (`moveRejectedTo` + `applyQuarantine:true`).
- **Siril 1.4+ Engine — Free, Cross-Platform, Zero-Compile (`runtime/siril/`)**:
  - **Dual Execution Modes**: automatically prefers a **Live Siril GUI** bridge (`Scripts → Python Scripts → Bifrost_Bridge.py`) for real-time canvas, ROI, Undo/Redo, and STF display sync, and transparently falls back to an **auto-spawned headless `siril-cli`** worker when no GUI bridge is running (supports FITS, XISF, TIFF, DSLR RAW, SER, PNG, JPEG).
  - **Full Command, Pipeline & NumPy Control**: run any native Siril 1.4 command (`subsky`, `bgextract`, `platesolve`, `spcc`, `pcc`, `rmgreen`, `ght`, `asinh`, `mtf`, `starnet`, `deconv`, `denoise`, `pm`, `crop`, `calibrate`, `register`, `stack`), atomic multi-step pipelines (`run_siril_pipeline`), and custom 32-bit NumPy pixel processing (`run_siril_python`) with `siril` and `np` in scope.
  - **32-Bit Virtual Snapshots & Subframe Sequence Culling**: capture lossless 32-bit FITS snapshots (`manage_snapshots`) for instant A/B comparisons and safe rollbacks; inspect and cull `.seq` subframe sequences by FWHM, weighted FWHM, roundness, and sky background before stacking (`inspect_sequence` / `filter_sequence`).
  - **32-Bit Scientific Diagnostics**: shared `measure_image` diagnostics (histogram, noise, gradient, neutrality, 5-zone PSF/tilt + Star Post-Processing Artifact Audit for dark rings, clipped cores, chromatic fringes, chroma blotches, and non-Planckian stars, plus WCS).
- **Seti Astro Suite Pro 2.0+ Engine — Zero-Click Live GUI + Headless CLI (`runtime/saspro/`)**:
  - **Zero-Click Live GUI Attach**: when SASpro is open, Bifrost automatically invokes `SetiAstroSuitePro --run-script bifrost_saspro_bridge.py` (~0.3s, exit 0) to attach a persistent `bifrost/2` IPC server inside SASpro's PyQt6 event loop (~2ms RTT, modal-dialog safe, zero UI blocking).
  - **Dynamic Tool Introspection & Execution**: reflects all live tools across `COMMAND_REGISTRY` (39 core commands including `abe`, `graxpert`, `background_neutral`, `sfcc`, `cosmic_clarity`, `remove_stars`, `syqon_starless`, `stat_stretch`, `ghs`, `star_stretch`, `wavescale_hdr`, `nbextract`, `plate_solve`, `aberration_ai`) and `tool_registry.TOOLS` (`clahe`, `levels`, `pedestal`, `rgb_align`, `satchroma`, `texture_clarity`) with exact parameter schemas, plus atomic pipelines (`run_saspro_pipeline`), live Python 3.12 + NumPy/SciPy/Astropy/OpenCV scripting (`run_saspro_python`), and direct headless CLI execution (`run_saspro_cli` for `process`, `cc`, `solve`, `quickstack`, `stack`) even when the GUI is closed.
  - **Multi-Document Windows, Masks, Snapshots & Comparison Plates**: clone documents, attach/invert luminance masks, non-blocking window cleanup & live autostretch sync, lossless 32-bit virtual snapshots, astropy WCS astrometry, and 2–4 view labeled side-by-side comparison plates (`render_view(viewIds=[...])`).
- **Native Inline Rendering & Multi-View Comparison Plates**:
  - Zero-window native JPEG rendering and labeled 2–4 view comparison sheets (`render_view(viewIds=[...], inline=true)` on PixInsight and SASpro), with shared crop `rect`, consistent STF, and automatic temp-file cleanup.
- **Four Flexible MCP Server Entrypoints** (`npm i -g bifrost-astro` or `npx -y bifrost-astro`):
  - **`bifrost-astro` / `bifrost`** (`build/unified-index.js`): unified 3-engine server that auto-detects and switches seamlessly between PixInsight, Siril, and Seti Astro Suite Pro.
  - **`bifrost-pixinsight`** (`build/index.js`): PixInsight-only MCP server.
  - **`bifrost-siril`** (`build/siril-index.js`): Siril-only MCP server (no PixInsight installation required).
  - **`bifrost-saspro`** (`build/saspro-index.js`): Seti Astro Suite Pro-only MCP server (no PixInsight installation required).

---

## Architecture

| Path | Responsibility |
| --- | --- |
| [`runtime/bifrost/`](runtime/bifrost/) | Self-contained C++20 PCL native module (`Bifrost-pxm`), PCL-free `core` UDS/Named Pipe IPC server (`IpcServer`), and embedded ES5-compatible PJSR protocol primitives (28 `bifrost/2` operations, 13 native C++20). |
| [`runtime/siril/`](runtime/siril/) | Zero-compile Siril 1.4+ Python bridge (`Bifrost_Bridge.py`, `bifrost_siril_bridge.py`) and shared 32-bit scientific metrics & comparison-plate rendering module (`siril_metrics.py`) implementing `bifrost/2` UDS/Named Pipe IPC for Live GUI & headless `siril-cli`. |
| [`runtime/saspro/`](runtime/saspro/) | Original MITNC-1.1-licensed Seti Astro Suite Pro 2.0+ PyQt6 bridge (`bifrost_saspro_bridge.py`, `Bifrost_Bridge.py`) implementing zero-click `--run-script` attach, `bifrost/2` IPC, dynamic tool introspection, modal guards, and shared 32-bit metrics. |
| [`packages/contracts/`](packages/contracts/) | Versioned `bifrost/2` protocol types and runtime validation schemas (`@bifrost/contracts`). |
| [`packages/engine/`](packages/engine/) | Persistent NDJSON stream IPC client, PixInsight / Siril / SASpro session managers, PJSR `#include` preprocessor, measurement/render/workflow builders, and verified PixInsight behavior facts (`@bifrost/engine`). |
| [`apps/mcp-server/`](apps/mcp-server/) | MCP server adapters (`@bifrost/mcp-server`) bundled to `build/unified-index.js`, `build/index.js` (PixInsight), `build/siril-index.js` (Siril), and `build/saspro-index.js` (SASpro). |
| [`integrations/skills/`](integrations/skills/) | Four bundled Agent Skills — [`bifrost`](integrations/skills/bifrost/SKILL.md) (PixInsight + verified `facts.md`), [`bifrost-siril`](integrations/skills/bifrost-siril/SKILL.md) (Siril 1.4+), [`bifrost-saspro`](integrations/skills/bifrost-saspro/SKILL.md) (Seti Astro Suite Pro 2.0+), and [`astro-postprocessing-craft`](integrations/skills/astro-postprocessing-craft/SKILL.md) (cross-engine deep-sky workflow craft, color aesthetics & 7-dimension release audit). |
| [`tooling/`](tooling/) | Cross-platform build, signing, release packaging, Siril & SASpro bridge installers, verification, probe, boundary-check, and test tooling. |
| [`docs/`](docs/) | Protocol specification, image/history contracts, installation, verification, and MCP tool reference. |

Dependency direction is strictly enforced by `npm run check:boundaries`:

```text
packages/contracts  --->  packages/engine  --->  apps/mcp-server
runtime/bifrost     (fully independent C++20 PCL module)
runtime/siril       (fully independent Python sirilpy bridge)
runtime/saspro      (fully independent MITNC-1.1 Python PyQt6 bridge)
```

---

## Quick Start

### 1A. PixInsight Setup (PixInsight 1.9.2+, live-tested on 1.9.6)

#### Option A: Prebuilt Binary from GitHub Releases (Recommended — ~1 min, no compiler)

Bifrost ships **three ABI-matched release tracks** of prebuilt unsigned native modules (`Bifrost-pxm.dll`, `Bifrost-pxm.dylib`, `Bifrost-pxm.so`) on [GitHub Releases](https://github.com/Seumi/bifrost/releases) so users across PixInsight `1.9.2 – 1.9.6+` keep **100% full capabilities** (including arbitrary PJSR `run_script` & `#include` preprocessing) and sign locally with PixInsight's official **Local Signing Identity** (bound to your own PixInsight license — zero third-party repository approval or revocation risk):

| PixInsight Version | PCL ABI / PJSR Engine | Windows x64 | macOS | Linux x64 |
| --- | --- | --- | --- | --- |
| **1.9.6+** | PCL `0x0188` · V8 | `bifrost-pixinsight-pi-1.9.6-windows-x64.zip` | `bifrost-pixinsight-pi-1.9.6-macos-universal.zip` (`arm64` + `x86_64`) | `bifrost-pixinsight-pi-1.9.6-linux-x64.tar.gz` |
| **1.9.4 – 1.9.5** | PCL `0x0187` · V8 | `bifrost-pixinsight-pi-1.9.4-1.9.5-windows-x64.zip` | `bifrost-pixinsight-pi-1.9.4-1.9.5-macos-universal.zip` (`arm64` + `x86_64`) | `bifrost-pixinsight-pi-1.9.4-1.9.5-linux-x64.tar.gz` |
| **1.9.2 – 1.9.3** | PCL `0x0183` · SpiderMonkey (ES5) | `bifrost-pixinsight-pi-1.9.2-1.9.3-windows-x64.zip` | `bifrost-pixinsight-pi-1.9.2-1.9.3-macos-x64.zip` (`x86_64` / Rosetta 2) | `bifrost-pixinsight-pi-1.9.2-1.9.3-linux-x64.tar.gz` |

1. Download and extract the archive matching **your PixInsight version and OS** from [GitHub Releases](https://github.com/Seumi/bifrost/releases).
2. *(macOS only, once)* Remove Gatekeeper quarantine before signing:
   ```bash
   xattr -dr com.apple.quarantine ./Bifrost-pxm.dylib
   ```
3. In PixInsight (one-time setup), create & persist your **Local Signing Identity**:
   - Open **Script → Development → SigningKeys**, **check `Local signing identity`** (must be checked — do not use a custom `Developer` ID), choose an output `.xssk` path inside an existing directory & set a password, and click **Run** (confirm the Console prints `Signing keys file generated, local signing identity:`).
   - Open **Edit → Local Signing Identity…**, select that **exact `.xssk` file**, enter its password, check **`Make the local signing identity persistent`**, and click **OK**.
4. Open **Script → Development → CodeSign**, click **+ Add Files** to add the downloaded `Bifrost-pxm.<dll|dylib|so>`, select your `.xssk` **Keys file**, enter its password, and click **Run** to generate `Bifrost-pxm.xsgn` beside it.
5. Close PixInsight and copy **both** `Bifrost-pxm.<dll|dylib|so>` and `Bifrost-pxm.xsgn` into PixInsight's modules directory:
   - **Windows**: `C:\Program Files\PixInsight\bin\`
   - **macOS**: `/Applications/PixInsight/MacOS/`
   - **Linux**: `/opt/PixInsight/bin/`
6. Launch PixInsight. On first install, register the module via **Process → Modules → Install Modules…** → select `Bifrost-pxm.<ext>` → **Install**.
7. Open **Process → All Processes → Bifrost** (or **Process → Utilities → Bifrost**) and click **Start** (optionally check **Auto-start on PixInsight launch**).
8. Verify connectivity from your terminal:
   ```bash
   npm run bifrost:probe
   ```

> See [Installation Guide](docs/runtime/bifrost/installation.md) for full details, SHA-256 verification, upgrades, rollback, and **Option B (Build from Source)**.

> **Why GitHub Releases + Local Signing instead of PixInsight's official repository (CPD)?**
>
> PixInsight's **Certified PixInsight Developer (CPD)** program restricts dynamic `script.evaluate` / arbitrary PJSR script execution, limits external installers, and retains unilateral remote revocation — rules that fit traditional standalone plugins well, but leave little room for an AI-agent workflow that needs to dynamically inspect and compose PixInsight's rich PJSR ecosystem (`ImageSolver`, `AnnotateImage`, `ColorMask`, `AutoDBE`, etc.).
>
> Distributing transparent, CI-built binaries on GitHub Releases and signing locally with PixInsight's built-in **Local Signing Identity** keeps **100% of Bifrost's capabilities** under your own license and control — no gatekeepers and no remote revocation. *(If you'd prefer an open, AI-friendly workflow with zero signing ceremony, **Siril 1.4+** works right out of the box below.)*

### 1B. Siril 1.4+ Setup (No Compiler or Signing Required)

Requires **Siril 1.4.0+** (`siril` / `siril-cli` installed on macOS, Windows, or Linux).

- **Headless Mode (Zero Setup)**: Simply configure the MCP server below (`bifrost` or `bifrost-siril`). When no Siril GUI bridge is running, Bifrost automatically locates `siril-cli` and spawns a managed background worker on the first tool call.
- **Live GUI Mode (Optional — Real-Time Canvas & STF Sync)**:
  1. Install the bridge script into Siril's user scripts directory:
     ```bash
     npm run siril:install
     ```
  2. In Siril 1.4+, click **Scripts → Refresh Scripts**, then run **Scripts → Python Scripts → Bifrost_Bridge.py**.
  3. Bifrost automatically detects and prefers the running Live GUI bridge over headless `siril-cli`.

### 1C. Seti Astro Suite Pro 2.0+ Setup (Zero Setup, No Compiler or Signing)

Requires **Seti Astro Suite Pro 2.0+** installed on macOS, Windows, or Linux.

- **Zero-Click Live GUI Mode**: Simply open Seti Astro Suite Pro and configure the MCP server below (`bifrost` or `bifrost-saspro`). On the first tool call, Bifrost automatically locates `SetiAstroSuitePro` and runs `--run-script bifrost_saspro_bridge.py` (~0.3s) to attach its persistent `bifrost/2` bridge inside SASpro's PyQt6 event loop.
- **Headless CLI Mode**: `run_saspro_cli` runs `process`, `cc`, `solve`, `quickstack`, `stack`, and `report` directly even when the SASpro GUI is closed.
- **Optional Scripts Menu Entry**: Run `npm run saspro:install` if you also want a manual **Scripts → Bifrost → Bifrost Bridge** menu item.

### 2. Configure Your MCP Client

Run zero-install directly from npm via **`npx -y bifrost-astro`** (recommended), install globally with `npm i -g bifrost-astro`, or build locally (`npm install && npm run build`):

| Entrypoint | `npx` Command | Local Build Path | Use Case |
| --- | --- | --- | --- |
| **Unified (PixInsight + Siril + SASpro)** | `npx -y bifrost-astro` | `build/unified-index.js` | One 3-engine server; auto-detects & switches seamlessly between PixInsight, Siril, and SASpro |
| **PixInsight only** | `npx -y -p bifrost-astro bifrost-pixinsight` | `build/index.js` | Dedicated PixInsight MCP surface |
| **Siril only** | `npx -y -p bifrost-astro bifrost-siril` | `build/siril-index.js` | Dedicated Siril 1.4+ MCP surface (no PixInsight needed) |
| **Seti Astro Suite Pro only** | `npx -y -p bifrost-astro bifrost-saspro` | `build/saspro-index.js` | Dedicated SASpro 2.0+ MCP surface (no PixInsight needed) |

Example MCP configuration using **`npx`** (Antigravity, Claude Desktop / Code, Cursor, Codex, etc.):

```json
{
  "mcpServers": {
    "bifrost": {
      "command": "npx",
      "args": ["-y", "bifrost-astro"],
      "env": {
        "BIFROST_MCP_OPTIONAL_TOOLS": "all"
      }
    }
  }
}
```

Or point directly at a local checkout (`build/unified-index.js`, `build/index.js`, `build/siril-index.js`, or `build/saspro-index.js`):

```json
{
  "mcpServers": {
    "bifrost": {
      "command": "node",
      "args": ["/absolute/path/to/bifrost/build/unified-index.js"],
      "env": {
        "BIFROST_MCP_OPTIONAL_TOOLS": "all"
      }
    }
  }
}
```

### 3. Install the Agent Skills (Optional)

Install all four bundled Agent Skills — **PixInsight** (`bifrost` + verified `facts.md`), **Siril 1.4+** (`bifrost-siril`), **Seti Astro Suite Pro 2.0+** (`bifrost-saspro`), and the shared **Deep-Sky Post-Processing Craft Guide** (`astro-postprocessing-craft`) — into your agent's skills directory with one zero-clone npm command (or via `npm run skill:install` in a local checkout):

```bash
npx -y -p bifrost-astro bifrost-install-skills --dir ~/.agents/skills
npx -y -p bifrost-astro bifrost-install-skills --dir ~/.agents/skills --check
```

*(Pass `--skill bifrost-saspro,astro-postprocessing-craft` or any comma-separated subset to install selectively; from a local repo clone you can also run `npm run skill:install -- --dir ~/.agents/skills`.)*

---

## Upgrading

Already installed Bifrost? Paste this prompt into your AI Agent — or follow the 4-layer checklist below:

```text
Upgrade my local Bifrost installation (https://github.com/Seumi/bifrost): pull and rebuild the MCP server, sync the bundled Agent Skills, check whether my PixInsight Bifrost-pxm module needs a binary upgrade (and guide me through local CodeSign if so), reload Siril/SASpro bridges if installed, and verify with a live probe.
```

<details>
<summary><strong>Agent Upgrade Playbook (deterministic instructions for AI coding agents)</strong></summary>

1. **Update the MCP server**:
   - **npm / `npx` installs**: use `npx -y bifrost-astro@latest` (or `npm update -g bifrost-astro`) and restart your MCP client.
   - **Local Git checkout**:
     ```bash
     cd <path-to-bifrost>
     git pull --ff-only
     npm ci && npm run build
     ```
2. **Sync bundled Agent Skills**:
   - Locate where the user installed Bifrost skills (commonly `~/.agents/skills` or `~/.gemini/config/plugins/bifrost-pixinsight/skills`) and run:
     ```bash
     npx -y -p bifrost-astro@latest bifrost-install-skills --dir <skills-dir>
     npx -y -p bifrost-astro@latest bifrost-install-skills --dir <skills-dir> --check
     ```
     *(Or `npm run skill:install -- --dir <skills-dir>` inside a local Git checkout.)*
3. **Check whether PixInsight's native `Bifrost-pxm` module needs updating**:
   - Run `npm run bifrost:probe` (if PI is running) and compare the live runtime `version` and `operations.length` against `runtime/bifrost/version.lock.json` and `runtime/bifrost/manifest.json` (currently `28` operations / `13` native C++20 PCL ops).
   - **Note**: Newer MCP metrics automatically fall back to PJSR on older modules; upgrading `Bifrost-pxm` unlocks full native C++20 speed (`float32_native`). Also switch release tracks if the user upgraded PixInsight across PCL ABI boundaries (`1.9.2–1.9.3` → `1.9.4–1.9.5` → `1.9.6+`).
   - If upgrading via **GitHub Releases** (user local signing):
     1. Download the matching track + OS archive from `https://github.com/Seumi/bifrost/releases/latest` and verify `SHA256SUMS.txt`.
     2. *(macOS only)* Run `xattr -dr com.apple.quarantine ./Bifrost-pxm.dylib` **before** signing.
     3. **While PixInsight is open**, ask the user to sign the new `Bifrost-pxm.<ext>` via **Script → Development → CodeSign** using their existing `.xssk` keys file (~10 seconds; never fabricate `.xsgn` keys and never re-run macOS `codesign` afterwards).
     4. Ask the user to click **Stop** in the Bifrost panel and close PixInsight (never force-kill without consent), then replace **both** `Bifrost-pxm.<ext>` and `Bifrost-pxm.xsgn` in the PixInsight modules directory.
     5. Ask the user to relaunch PixInsight (**no need to re-register** in `Install Modules…`) and verify with `npm run bifrost:probe`.
   - If upgrading from **source** with a developer signing key: run `npm run bifrost:build`, `PI_SIGN_KEY_FILE=... npm run bifrost:sign && npm run bifrost:verify`, close PixInsight with user consent, run `npm run bifrost:install`, relaunch PixInsight, and verify with `npm run bifrost:probe`.
4. **Refresh Siril / SASpro bridges (if installed)**:
   - **Siril**: stop any lingering headless worker (`list_instances(sirilAction="stop_cli")`) so the next call spawns with updated `runtime/siril/`; for Live GUI mode, re-run `npm run siril:install` if the menu wrapper changed and re-run **Scripts → Python Scripts → Bifrost_Bridge.py** in Siril.
   - **Seti Astro Suite Pro**: detach the old live bridge (`list_instances(sasproAction="detach_gui")`) or restart SASpro so the next call auto-attaches the updated `runtime/saspro/bifrost_saspro_bridge.py` via `--run-script`; optionally re-run `npm run saspro:install`.
5. **Remind the user to restart/reload their MCP host** so newly added MCP tools and updated parameter schemas become visible.

</details>

**Manual 4-step upgrade summary**:
1. **MCP Server**: `npm update -g bifrost-astro` / `npx -y bifrost-astro@latest` (or `git pull && npm ci && npm run build` for local checkouts), then reload/restart your MCP host.
2. **Skills**: `npx -y -p bifrost-astro@latest bifrost-install-skills --dir ~/.agents/skills` (or `npm run skill:install -- --dir ~/.agents/skills` in a local checkout).
3. **PixInsight module** *(when `npm run bifrost:probe` shows an older native op count, or after upgrading PixInsight across `1.9.3 / 1.9.5 / 1.9.6`)*: download new archive → *(macOS)* `xattr -dr com.apple.quarantine` → sign in running PI via **CodeSign** with your existing `.xssk` → **Stop** & close PI → overwrite both `Bifrost-pxm.<ext>` & `Bifrost-pxm.xsgn` → relaunch PI (no re-registration needed). See [docs/runtime/bifrost/installation.md#upgrading](docs/runtime/bifrost/installation.md#upgrading).
4. **Siril / SASpro bridges**: restart `Bifrost_Bridge.py` in Siril GUI (or `stop_cli`), or detach/re-attach SASpro (`detach_gui` / restart SASpro).

---

## MCP Tool Surface

Flat, strict JSON Schemas (zero `prefixItems` or tuple arrays) for broad compatibility across MCP hosts. See [docs/reference/mcp-tools.md](docs/reference/mcp-tools.md) for the full PixInsight contract.

### PixInsight Engine (`bifrost-pixinsight` / unified — 21 default + 4 optional)

| Group | Tools | Capabilities |
| --- | --- | --- |
| **Images & Windows (6)** | `list_open_images`, `inspect_image`, `open_image`, `clone_image`, `save_image`, `manage_windows` | Compact default window list (`verbose:false`), WCS-preserving cloning, lossless XISF saving + one-call multi-variant sRGB ICC `deliverables` export (`~/.bifrost/ledgers/`), glob `closeMatching` + `keepIds`, desktop `arrangeIcons`, GUI STF sync, and guarded `quitHost`. |
| **ROI, Masks & Metadata (3)** | `set_mask`, `manage_previews`, `manage_metadata` | Mask attach/invert/toggle, ROI Previews (`Window->Preview01`), FITS keyword read/write, cross-window FITS/WCS/`RGBWorkingSpace` copy, and WCS-preserving `crop_pad_wcs` (crop, matte border pad, rotated `DynamicCrop`). |
| **Measurement, Catalogs, Subframes & Rendering (4)** | `measure_image`, `query_field_objects`, `inspect_subframes`, `render_view` | Native C++20 PCL (with automatic PJSR fallback) `psf`, `histogram`, `wcs`, `gradient`, `neutrality`, `noise_spectrum`, `color_spectrum`, `diff_audit`, `channel_regression`, `artifact_scan` + PJSR `statistics`/`noise`/`stars`/`structure_color`/`regions`; offline `.xesd`/CSV catalog projection & annotated overlays; engine-agnostic disk FITS/XISF subframe batch culling; inline JPEG & 2–4 view comparison plates (including local disk reference images). |
| **Processes & Scripts (5)** | `get_process_parameters`, `run_process`, `run_pipeline`, `run_script`, `get_request_status` | Installed process catalog (omit `processId`), native PCL parameter metadata & preflight validation, process or desktop Process Icon execution (`iconId`), atomic multi-step pipelines with guaranteed cleanup, inline or file PJSR execution with `#include` preprocessing (including `prelude`), and async status polling. |
| **History & Checkpoints (3)** | `get_history`, `seek_history`, `workspace_checkpoint` | Paginated history inspection with bookmarks, deterministic history navigation, and lossless 32-bit XISF workspace save/restore with a standalone 1-click `restore_workspace.js`. |
| **Optional Extensions (4)** | `discover_assets`, `render_critic_pack`, `export_container`, `list_instances` | Enabled via `BIFROST_MCP_OPTIONAL_TOOLS`: disk PJSR script & desktop Process Icon discovery, blind QA critic packs, native XPSM ProcessContainer export, and multi-instance health/heartbeat discovery. |

### Siril 1.4+ Engine (`bifrost-siril` / unified — 19 default)

| Group | Tools | Capabilities |
| --- | --- | --- |
| **Images, Display & Snapshots (6)** | `list_open_images`, `inspect_image`, `open_image`, `save_image`, `manage_snapshots`, `manage_display` | Load/save FITS/XISF/TIFF/RAW/PNG/JPEG, capture/restore lossless 32-bit virtual snapshots for A/B comparison, and get/set/clear live GUI ROI & STF display sync. |
| **Commands, Pipelines & Python (4)** | `run_siril_command`, `run_siril_pipeline`, `run_siril_python`, `set_working_directory` | Execute any Siril 1.4 command (`subsky`, `bgextract`, `spcc`, `ght`, `rmgreen`, `starnet`, `deconv`, `denoise`, `platesolve`, `pm`, etc.), atomic pipelines with auto before/after snapshots, custom 32-bit NumPy/Python via `sirilpy`, and working directory management (`cd`). |
| **Subframe & Sequence QC (3)** | `inspect_subframes`, `inspect_sequence`, `filter_sequence` | Engine-agnostic disk FITS/XISF batch subframe culling & quarantine (`inspect_subframes`), plus Siril `.seq` per-frame FWHM/roundness/background inspection and exclusion before stacking. |
| **Measurement, Catalogs & Rendering (3)** | `measure_image`, `query_field_objects`, `render_view` | Full 32-bit scientific diagnostics (`histogram`, `noise`, `noise_spectrum`, `color_spectrum`, `diff_audit`, `channel_regression`, `artifact_scan`, `gradient`, `neutrality`, `psf`, `wcs`), offline CSV catalog projection & annotated overlays, and 1–4 view comparison plates (including disk reference images). |
| **History & Instances (3)** | `get_history`, `seek_history`, `list_instances` | FITS processing history inspection, relative Undo/Redo (`delta`), named undo states, and Live GUI / headless `siril-cli` worker management. |

### Seti Astro Suite Pro 2.0+ Engine (`bifrost-saspro` / unified — 20 default)

| Group | Tools | Capabilities |
| --- | --- | --- |
| **Documents, Masks & Snapshots (8)** | `list_open_images`, `inspect_image`, `open_image`, `save_image`, `clone_image`, `manage_windows`, `set_mask`, `manage_snapshots` | Multi-document open/save/clone (XISF, FITS, TIFF, RAW, PNG, JPEG with batch `deliverables` + `maxEdge`), non-blocking window close (`closeIds`/`closeMatching`/`closeAllExcept`)/activate/rename/autostretch sync, luminance mask attach/invert/remove, and lossless 32-bit virtual snapshots. |
| **Dynamic Tools, Pipelines, Python & CLI (5)** | `get_saspro_tools`, `run_saspro_tool`, `run_saspro_pipeline`, `run_saspro_python`, `run_saspro_cli` | Live catalog & typed schema reflection across `COMMAND_REGISTRY` + `tool_registry.TOOLS` (`abe`, `cosmic_clarity` incl. **Cosmic Clarity AI5** & **DarkStar AI5**, `graxpert`, `sfcc`, `stat_stretch`, `ghs`, `remove_stars`, `wavescale_hdr`, `clahe`, `satchroma`, etc.), modal-safe execution & atomic pipelines, live Python 3.12 + NumPy/SciPy/Astropy/OpenCV scripting, and headless CLI (`process`, `cc`, `solve`, `quickstack`, `stack`). |
| **Measurement, Catalogs, Subframes & Rendering (4)** | `measure_image`, `query_field_objects`, `inspect_subframes`, `render_view` | Shared 32-bit diagnostics (`histogram`, `noise`, `noise_spectrum`, `color_spectrum`, `diff_audit`, `channel_regression`, `artifact_scan`, `gradient`, `neutrality`, `psf`, real `astropy.wcs` WCS), offline CSV catalog projection & annotated overlays, engine-agnostic FITS/XISF batch subframe culling, and inline 1–4 view comparison plates (including disk reference images). |
| **History & Instances (3)** | `get_history`, `seek_history`, `list_instances` | Live per-document undo/redo stack inspection, relative/position history seek, and zero-click `--run-script` GUI attach/detach. |

---

## Development & Testing

```bash
npm install
npm run build             # Compile workspaces and bundle unified, PixInsight & Siril servers
npm test                  # Build, check docs links, and run all Node + live Siril tests
npm run test:package      # Pack tarball, install cleanly, verify stdio MCP & skills
npm run check:boundaries  # Enforce strict workspace dependency boundaries
npm run bifrost:check     # Validate PixInsight runtime TypeScript, boundaries, and version lock
npm run bifrost:test      # Run PixInsight runtime protocol tests + native C++ CoreTests
```

### Building, Signing, and Installing Native / Bridge Runtimes

**PixInsight C++20 Module** — requires CMake, a C++20 compiler (Xcode CLT on macOS, MSVC on Windows, GCC/Clang on Linux), and the open-source PCL SDK (`PCLINCDIR` / `PCLLIBDIR` or default `~/pcl-build`). See [docs/runtime/bifrost/installation.md](docs/runtime/bifrost/installation.md).

```bash
npm run bifrost:version   # Sync version lock after editing runtime/bifrost/
npm run bifrost:build     # Build native module (universal arm64 + x86_64 on macOS)
npm run bifrost:package   # Stage unsigned release archive (+ macOS ad-hoc codesign, SHA256SUMS, INSTALL.txt)
PI_SIGN_KEY_FILE=/path/to/signing-key.json npm run bifrost:sign
npm run bifrost:verify    # Public-key signature & SHA-256 verification
npm run bifrost:install   # Local developer install helper (close PixInsight first)
npm run bifrost:probe     # Probe the running Bifrost PixInsight instance
```

**Siril 1.4+ & Seti Astro Suite Pro 2.0+ Optional Scripts-Menu Installers**:

```bash
npm run siril:install     # Install Bifrost_Bridge.py into Siril 1.4+'s Python scripts directory
npm run saspro:install    # Optional: install Bifrost_Bridge.py into SASpro's Scripts menu
```

---

## Configuration

| Environment Variable | Legacy Fallback | Default | Purpose |
| --- | --- | --- | --- |
| `BIFROST_ENGINE` | — | Auto-detected | Default active engine for unified `bifrost` (`pixinsight`, `siril`, or `saspro`) |
| `BIFROST_HOME` | `SOTHIS_BIFROST_HOME` | `~/.bifrost` | PixInsight runtime spool directory root |
| `BIFROST_INSTANCE` | `SOTHIS_BIFROST_INSTANCE` | `1` | Default PixInsight instance ID |
| `BIFROST_MCP_OPTIONAL_TOOLS` | `SOTHIS_MCP_OPTIONAL_TOOLS` | *(empty)* | Comma-separated optional PixInsight tools or `all` |
| `BIFROST_TIMEOUT_MS` | — | `150000` | Default client request timeout (ms) |
| `PI_SIGN_KEY_FILE` | — | `~/.bifrost/signing/key.json` | Developer signing key path (for `bifrost:sign`) |
| `PI_ROOT` / `PI_BIN` | — | Auto-detected | Override PixInsight installation or module directory |
| `BIFROST_SIRIL_CLI` | — | Auto-detected | Explicit path to `siril-cli` executable |
| `BIFROST_SIRIL_AUTO_SPAWN` | — | `1` (enabled) | Auto-spawn managed headless `siril-cli` when no Siril GUI bridge is running |
| `BIFROST_SIRIL_HOME` | — | `~/.bifrost/siril` | Siril bridge spool & snapshot directory root |
| `BIFROST_SIRIL_WD` | — | *(current dir)* | Initial Siril working directory (`cd`) for headless worker |
| `BIFROST_SIRIL_SCRIPTS_DIR` | — | Auto-detected | Override Siril Python scripts directory for `npm run siril:install` |
| `BIFROST_SASPRO_BIN` | — | Auto-detected | Explicit path to `SetiAstroSuitePro` executable |
| `BIFROST_SASPRO_AUTO_ATTACH` | — | `1` (enabled) | Automatically attach via `--run-script` when SASpro GUI is running |
| `BIFROST_SASPRO_HOME` | — | `~/.bifrost/saspro` | SASpro bridge spool & snapshot directory root |
| `BIFROST_SASPRO_SCRIPTS_DIR` | — | Auto-detected | Override SASpro user scripts directory for `npm run saspro:install` |

---

## Safety & Security

`run_process`, `run_script`, `run_siril_command`, `run_siril_python`, `run_saspro_tool`, `run_saspro_python`, and `run_saspro_cli` execute with full PixInsight / Siril / Seti Astro Suite Pro host capabilities and are not sandboxed. On PixInsight, Bifrost requires explicit opt-in via the **Start** button and binds every request to a fresh per-session token. Always save important work (e.g., via `workspace_checkpoint` in PixInsight or `manage_snapshots` in Siril / SASpro) before running destructive operations. See [SECURITY.md](SECURITY.md) for details.

---

## Upstream & Acknowledgments

Bifrost builds upon and extends the upstream MIT-licensed PixInsight MCP lineage, preserving all original upstream copyright and MIT license notices in [NOTICE](NOTICE):

- **[pardovot/pixinsight-mcp](https://github.com/pardovot/pixinsight-mcp)** — direct upstream repository (architecture and runtime evolution by **pardovot**)
- **[aescaffre/pixinsight-mcp](https://github.com/aescaffre/pixinsight-mcp)** — original `pixinsight-mcp` project by **Alain Escaffre**
- **Andre Couto** (V8 runtime contributor) and all upstream community contributors

---

## Contributing & License

Contributions are welcome! Please read [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md) before opening a pull request.

Licensed under the **[MIT + No Capture License (MITNC-1.1)](LICENSE)** (`LicenseRef-MITNC-1.1`, source-available license). Upstream MIT attributions are preserved in [NOTICE](NOTICE).
