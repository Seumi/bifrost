# <img src="runtime/bifrost/assets/bifrost-icon.svg" width="44" align="absmiddle" alt="Bifrost" /> Bifrost — PixInsight & Siril MCP Bridge

English | [简体中文](README.zh-CN.md)

**Bifrost** (`bifrost-pixinsight`) is a dual-engine astrophotography runtime and AI-native **MCP (Model Context Protocol)** server supporting both **PixInsight 1.9.2+** and **Siril 1.4+** over one unified **Unix Domain Socket / Windows Named Pipe** stream IPC protocol (`bifrost/2`).

It connects **PixInsight** (via a standalone C++20 PCL native module `Bifrost-pxm` + embedded ES5-compatible PJSR engine covering SpiderMonkey on 1.9.2–1.9.3 and V8 on 1.9.4+) and **Siril** (via a zero-compile `sirilpy` Live GUI bridge or auto-spawned headless `siril-cli` worker) directly to AI agents such as **Antigravity**, **Claude Code / Desktop**, **Cursor**, and **Codex**.

---

## Install with an AI Agent

Just paste this repository URL into **Claude Code**, **Codex**, **Antigravity**, **Cursor**, or **Gemini CLI**:

```text
Install and configure https://github.com/Seumi/bifrost on my machine. Detect whether PixInsight and/or Siril 1.4+ are installed, set up the matching runtime(s), register the Bifrost MCP server and skills, and verify connectivity.
```

<details>
<summary><strong>Agent Installation Playbook (deterministic instructions for AI coding agents)</strong></summary>

1. **Detect the host environment**:
   - Check OS (`darwin` / `win32` / `linux`) and Node.js (`node -v`, require `>= 20`, tested on Node 22+).
   - Detect PixInsight (`C:\Program Files\PixInsight`, `/Applications/PixInsight`, or `/opt/PixInsight`) and Siril 1.4+ (`siril-cli` on `PATH` or default OS app paths).
2. **Clone and build the MCP server**:
   ```bash
   git clone https://github.com/Seumi/bifrost.git
   cd bifrost
   npm ci && npm run build
   ```
   Built MCP entrypoints: `build/unified-index.js` (PixInsight + Siril), `build/index.js` (PixInsight only), `build/siril-index.js` (Siril only).
3. **If PixInsight is installed**:
   - Detect the installed PixInsight version (`1.9.6+` → track `pi-1.9.6`, `1.9.4–1.9.5` → `pi-1.9.4-1.9.5`, `1.9.2–1.9.3` → `pi-1.9.2-1.9.3`), download the matching track + OS archive from `https://github.com/Seumi/bifrost/releases/latest` (e.g., `bifrost-pixinsight-<track>-windows-x64.zip`, `bifrost-pixinsight-<track>-macos-universal.zip` or `macos-x64.zip` for `1.9.2–1.9.3`, or `bifrost-pixinsight-<track>-linux-x64.tar.gz`), and verify against `SHA256SUMS.txt`. *(If no matching release asset is published yet, fall back to [docs/runtime/bifrost/installation.md](docs/runtime/bifrost/installation.md) Option B to build from source.)*
   - On **macOS only**, strip quarantine **before** signing: `xattr -dr com.apple.quarantine ./Bifrost-pxm.dylib`.
   - **Pause and ask the user** to complete the two license-bound PixInsight GUI steps (do not fabricate `.xsgn` keys):
     1. Once (if no `.xssk` keys file exists yet): **Script → Development → SigningKeys** → check **Local signing identity** → set output `.xssk` path & password → click **Run**.
     2. Sign: **Script → Development → CodeSign** → click **+ Add Files** to select `Bifrost-pxm.<dll|dylib|so>` → select your `.xssk` **Keys file** & enter password → click **Run** (writes `Bifrost-pxm.xsgn` next to the binary).
   - Confirm PixInsight is closed (never force-kill PixInsight without user approval), then copy **both** `Bifrost-pxm.<ext>` and `Bifrost-pxm.xsgn` into `C:\Program Files\PixInsight\bin\` (Windows), `/Applications/PixInsight/MacOS/` (macOS), or `/opt/PixInsight/bin/` (Linux).
   - Ask the user to launch PixInsight, register once via **Process → Modules → Install Modules…**, and click **Start** in **Process → All Processes → Bifrost**.
   - Verify with `npm run bifrost:probe` (must confirm a live `bifrost/2` handshake).
4. **If Siril 1.4+ is installed**:
   - Headless `siril-cli` auto-spawns on the first tool call with zero extra setup.
   - For Live GUI mode, run `npm run siril:install`, then ask the user to click **Scripts → Refresh Scripts** and run **Scripts → Python Scripts → Bifrost_Bridge.py** in Siril 1.4+.
5. **Register MCP server & Agent Skills**:
   - Add `"bifrost"` to the user's MCP host config (`command: "node"`, `args: ["<abs-path-to-bifrost>/build/unified-index.js"]`, `env: { "BIFROST_MCP_OPTIONAL_TOOLS": "all" }`; use `build/index.js` or `build/siril-index.js` if the user wants a single engine).
   - Install all 3 bundled skills (`bifrost`, `bifrost-siril`, `astro-postprocessing-craft`): `npm run skill:install -- --dir ~/.agents/skills` (verify with `npm run skill:verify -- --dir ~/.agents/skills`; pass `--skill <name>` to install a subset).
6. **Hard Agent Guardrails**:
   - **Never** run macOS `codesign` or modify `Bifrost-pxm.<ext>` bytes after `Bifrost-pxm.xsgn` is generated.
   - **Never** force-kill a running PixInsight process without explicit user consent.
   - **Never** generate fake signing keys, print private keys, or commit credentials.

</details>

---

## Highlights

- **PixInsight Native C++20 PCL Engine (`Bifrost-pxm`)**:
  - Multi-threaded `pcl::PSFEstimator` 2D Moffat/Gaussian star fitting with 5-zone (center + four corners) field curvature/tilt analysis and bright-star concentric radial intensity profiles (`r = 0..14 px`).
  - Direct pixel-loop 65,536-bin exact histograms (`p001..p999`, shadow/highlight clipping fractions, and CIE `L*` luminance) — processes a 36 MP RGB frame + PSF + WCS + noise in ~1.2 seconds.
  - Real `pcl::Process` catalog & parameter reflection (factory defaults immune to persisted GUI values, exact `[min..max]` ranges, enumeration elements, and descriptions), plus exact astrometric WCS inspection and bidirectional pixel ↔ celestial (ICRS RA/Dec) transforms.
  - Built-in PJSR preprocessor expands `#include <pjsr/...>` and `#include "..."`, evaluates `#define/#undef/#ifdef/#ifndef/#if/#else/#endif`, and strips `#feature-*`/`#pragma` directives so official and third-party scripts (`ImageSolver`, `AnnotateImage`, `ColorMask`, `NBtoRGBStars`, `AutoDBE`, etc.) run headless without manual bundling.
- **Siril 1.4+ Engine — Free, Cross-Platform, Zero-Compile (`runtime/siril/`)**:
  - **Dual Execution Modes**: automatically prefers a **Live Siril GUI** bridge (`Scripts → Python Scripts → Bifrost_Bridge.py`) for real-time canvas, ROI, Undo/Redo, and STF display sync, and transparently falls back to an **auto-spawned headless `siril-cli`** worker when no GUI bridge is running (supports FITS, XISF, TIFF, DSLR RAW, SER, PNG, JPEG).
  - **Full Command, Pipeline & NumPy Control**: run any native Siril 1.4 command (`subsky`, `bgextract`, `platesolve`, `spcc`, `pcc`, `rmgreen`, `ght`, `asinh`, `mtf`, `starnet`, `deconv`, `denoise`, `pm`, `crop`, `calibrate`, `register`, `stack`), atomic multi-step pipelines (`run_siril_pipeline`), and custom 32-bit NumPy pixel processing (`run_siril_python`) with `siril` and `np` in scope.
  - **32-Bit Virtual Snapshots & Subframe Sequence Culling**: capture lossless 32-bit FITS snapshots (`manage_snapshots`) for instant A/B comparisons and safe rollbacks; inspect and cull `.seq` subframe sequences by FWHM, weighted FWHM, roundness, and sky background before stacking (`inspect_sequence` / `filter_sequence`).
  - **32-Bit Scientific Diagnostics**: shared `measure_image` diagnostics (histogram, noise, gradient, neutrality, 5-zone PSF/tilt + Star Post-Processing Artifact Audit for dark rings, clipped cores, chromatic fringes, chroma blotches, and non-Planckian stars, plus WCS).
- **Native Inline Rendering & Multi-View Comparison Plates**:
  - Zero-window native JPEG rendering and PixInsight `Bitmap + Graphics` labeled 2–4 view comparison sheets (`render_view(viewIds=[...], inline=true)`), with shared crop `rect`, shared `displayFunction`, and automatic temp-file cleanup.
- **Three Flexible MCP Server Entrypoints**:
  - **`bifrost`** (`build/unified-index.js`): unified dual-engine server that auto-detects and switches seamlessly between PixInsight and Siril.
  - **`bifrost-pixinsight`** (`build/index.js`): PixInsight-only MCP server.
  - **`bifrost-siril`** (`build/siril-index.js`): Siril-only MCP server (no PixInsight installation required).

---

## Architecture

| Path | Responsibility |
| --- | --- |
| [`runtime/bifrost/`](runtime/bifrost/) | Self-contained C++20 PCL native module (`Bifrost-pxm`), PCL-free `core` UDS/Named Pipe IPC server (`IpcServer`), and embedded ES5-compatible PJSR protocol primitives (23 `bifrost/2` operations, 8 native C++20). |
| [`runtime/siril/`](runtime/siril/) | Zero-compile Siril 1.4+ Python bridge (`Bifrost_Bridge.py`, `bifrost_siril_bridge.py`) and 32-bit scientific metrics module (`siril_metrics.py`) implementing the same `bifrost/2` UDS/Named Pipe protocol for Live GUI & headless `siril-cli`. |
| [`packages/contracts/`](packages/contracts/) | Versioned `bifrost/2` protocol types and runtime validation schemas (`@bifrost/contracts`). |
| [`packages/engine/`](packages/engine/) | Persistent NDJSON stream IPC client, PixInsight & Siril live discovery / auto-spawn session manager, PJSR `#include` preprocessor, measurement/render/workflow builders, and verified PixInsight behavior facts (`@bifrost/engine`). |
| [`apps/mcp-server/`](apps/mcp-server/) | MCP server adapters (`@bifrost/mcp-server`) bundled to `build/unified-index.js`, `build/index.js` (PixInsight), and `build/siril-index.js` (Siril). |
| [`integrations/skills/`](integrations/skills/) | Three bundled Agent Skills — [`bifrost`](integrations/skills/bifrost/SKILL.md) (PixInsight + verified `facts.md`), [`bifrost-siril`](integrations/skills/bifrost-siril/SKILL.md) (Siril 1.4+), and [`astro-postprocessing-craft`](integrations/skills/astro-postprocessing-craft/SKILL.md) (dual-engine deep-sky workflow craft, color aesthetics & 7-dimension release audit). |
| [`tooling/`](tooling/) | Cross-platform build, signing, release packaging, Siril GUI bridge installer, verification, probe, boundary-check, and test tooling. |
| [`docs/`](docs/) | Protocol specification, image/history contracts, installation, verification, and MCP tool reference. |

Dependency direction is strictly enforced by `npm run check:boundaries`:

```text
packages/contracts  --->  packages/engine  --->  apps/mcp-server
runtime/bifrost     (fully independent C++20 PCL module)
runtime/siril       (fully independent Python sirilpy bridge)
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
3. In PixInsight, create your **Local Signing Identity** `.xssk` keys file once via **Script → Development → SigningKeys** (check **Local signing identity**, choose an output `.xssk` path & password, click **Run**).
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

### 2. Configure Your MCP Client

Build locally (`npm install && npm run build`) or use `npx` once published to npm, then choose the entrypoint that fits your workflow:

| Entrypoint | Local Path | `npx` Binary | Use Case |
| --- | --- | --- | --- |
| **Unified (PixInsight + Siril)** | `build/unified-index.js` | `bifrost` | One dual-engine server; auto-detects & switches seamlessly between PixInsight and Siril |
| **PixInsight only** | `build/index.js` | `bifrost-pixinsight` | Dedicated PixInsight MCP surface |
| **Siril only** | `build/siril-index.js` | `bifrost-siril` | Dedicated Siril 1.4+ MCP surface (no PixInsight needed) |

Example MCP configuration (Antigravity, Claude Desktop / Code, Cursor, Codex, etc.):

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

Or use `build/index.js` (PixInsight only) / `build/siril-index.js` (Siril only), or with `npx`:

```json
{
  "mcpServers": {
    "bifrost": {
      "command": "npx",
      "args": ["-y", "-p", "bifrost-pixinsight", "bifrost"],
      "env": {
        "BIFROST_MCP_OPTIONAL_TOOLS": "all"
      }
    }
  }
}
```

### 3. Install the Agent Skills (Optional)

Install all three bundled Agent Skills — **PixInsight** (`bifrost` + verified `facts.md`), **Siril 1.4+** (`bifrost-siril`), and the shared **Deep-Sky Post-Processing Craft Guide** (`astro-postprocessing-craft`) — into your agent's skills directory in one command:

```bash
npm run skill:install -- --dir ~/.agents/skills
npm run skill:verify -- --dir ~/.agents/skills
```

*(Pass `--skill bifrost,astro-postprocessing-craft` or `--skill bifrost-siril,astro-postprocessing-craft` to install only a subset.)*

---

## MCP Tool Surface

Flat, strict JSON Schemas (zero `prefixItems` or tuple arrays) for broad compatibility across MCP hosts. See [docs/reference/mcp-tools.md](docs/reference/mcp-tools.md) for the full PixInsight contract.

### PixInsight Engine (`bifrost-pixinsight` / unified)

| Group | Tools | Capabilities |
| --- | --- | --- |
| **Images & Windows (6)** | `list_open_images`, `inspect_image`, `open_image`, `clone_image`, `save_image`, `manage_windows` | Window inspection, lossless XISF saving, non-destructive deliverable export (`bitDepth`/`iccProfile`/`maxEdge`/`quality`), batch close/iconize/show, and live GUI STF sync (`auto`/`auto_unlinked`/`reset`/`explicit`). |
| **ROI, Masks & Metadata (3)** | `set_mask`, `manage_previews`, `manage_metadata` | Mask attach/invert/toggle, ROI Previews (`Window->Preview01`), FITS keyword read/write, and cross-window FITS/WCS/`RGBWorkingSpace` copy. |
| **Measurement & Rendering (2)** | `measure_image`, `render_view` | Single-call mixed PJSR (`statistics`, `noise`, `gradient`, `neutrality`, `stars`, `structure_color`, `regions`) + native C++20 PCL (`psf`, `histogram`, `wcs`) metrics; inline JPEG previews & 2–4 view native labeled comparison plates. |
| **Processes & Scripts (5)** | `get_process_parameters`, `run_process`, `run_pipeline`, `run_script`, `get_request_status` | Installed process catalog (omit `processId`), native PCL parameter metadata & preflight validation, process or desktop Process Icon execution (`iconId`), atomic multi-step pipelines with guaranteed cleanup, inline or file PJSR execution with `#include` preprocessing, and async status polling. |
| **History & Checkpoints (3)** | `get_history`, `seek_history`, `workspace_checkpoint` | Paginated history inspection with bookmarks, deterministic history navigation, and lossless 32-bit XISF workspace save/restore with a standalone 1-click `restore_workspace.js`. |
| **Optional Extensions (4)** | `discover_assets`, `render_critic_pack`, `export_container`, `list_instances` | Enabled via `BIFROST_MCP_OPTIONAL_TOOLS`: disk PJSR script & desktop Process Icon discovery, blind QA critic packs, native XPSM ProcessContainer export, and multi-instance discovery. |

### Siril 1.4+ Engine (`bifrost-siril` / unified)

| Group | Tools | Capabilities |
| --- | --- | --- |
| **Images, Display & Snapshots (6)** | `list_open_images`, `inspect_image`, `open_image`, `save_image`, `manage_snapshots`, `manage_display` | Load/save FITS/XISF/TIFF/RAW/PNG/JPEG, capture/restore lossless 32-bit virtual snapshots for A/B comparison, and get/set/clear live GUI ROI & STF display sync. |
| **Commands, Pipelines & Python (4)** | `run_siril_command`, `run_siril_pipeline`, `run_siril_python`, `set_working_directory` | Execute any Siril 1.4 command (`subsky`, `bgextract`, `spcc`, `ght`, `rmgreen`, `starnet`, `deconv`, `denoise`, `platesolve`, `pm`, etc.), atomic pipelines with auto before/after snapshots, custom 32-bit NumPy/Python via `sirilpy`, and working directory management (`cd`). |
| **Subframe Sequence QC (2)** | `inspect_sequence`, `filter_sequence` | Inspect `.seq` per-frame FWHM, weighted FWHM, roundness, sky background, and star counts, and cull outlier subframes before stacking. |
| **Measurement & Rendering (2)** | `measure_image`, `render_view` | 32-bit scientific diagnostics (histogram, noise, gradient, neutrality, 5-zone PSF/tilt + Star Post-Processing Artifact Audit, WCS) and MTF-stretched inline JPEG previews with 1:1 ROI crops. |
| **History & Instances (3)** | `get_history`, `seek_history`, `list_instances` | FITS processing history inspection, relative Undo/Redo (`delta`), named undo states, and Live GUI / headless `siril-cli` worker management. |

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

**Siril 1.4+ Live GUI Bridge**:

```bash
npm run siril:install     # Install Bifrost_Bridge.py into Siril 1.4+'s Python scripts directory
```

---

## Configuration

| Environment Variable | Legacy Fallback | Default | Purpose |
| --- | --- | --- | --- |
| `BIFROST_ENGINE` | — | Auto-detected | Default active engine for unified `bifrost` (`pixinsight` or `siril`) |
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

---

## Safety & Security

`run_process`, `run_script`, `run_siril_command`, and `run_siril_python` execute with full PixInsight / Siril host capabilities and are not sandboxed. On PixInsight, Bifrost requires explicit opt-in via the **Start** button and binds every request to a fresh per-session token. Always save important work (e.g., via `workspace_checkpoint` in PixInsight or `manage_snapshots` in Siril) before running destructive operations. See [SECURITY.md](SECURITY.md) for details.

---

## Upstream & Acknowledgments

Bifrost builds upon and extends the open-source PixInsight MCP lineage, retaining the original [MIT License](LICENSE) and upstream copyright notices:

- **[pardovot/pixinsight-mcp](https://github.com/pardovot/pixinsight-mcp)** — direct upstream repository (architecture and runtime evolution by **pardovot**)
- **[aescaffre/pixinsight-mcp](https://github.com/aescaffre/pixinsight-mcp)** — original `pixinsight-mcp` project by **Alain Escaffre**
- **Andre Couto** (V8 runtime contributor) and all upstream community contributors

---

## Contributing & License

Contributions are welcome! Please read [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md) before opening a pull request.

Licensed under the [MIT License](LICENSE).
