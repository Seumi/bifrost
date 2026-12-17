# <img src="runtime/bifrost/assets/bifrost-icon.svg" width="44" align="absmiddle" alt="Bifrost PixInsight" /> Bifrost PixInsight

**Bifrost PixInsight** (`bifrost-pixinsight`) is the **PixInsight** runtime and MCP server in the Bifrost astrophotography bridge family — combining a standalone C++20 PCL native module (`Bifrost-pxm`), an embedded V8 PJSR engine, a native **Unix Domain Socket / Windows Named Pipe** stream IPC protocol (`bifrost/2`), and an AI-native **MCP (Model Context Protocol)** server.

It connects PixInsight directly to AI coding and astrophotography agents such as **Antigravity**, **Claude Code / Desktop**, **Cursor**, and **Codex**, exposing PixInsight's native C++ scientific analysis, process reflection, PJSR script ecosystem, rendering, and workflow orchestration through a compact, orthogonal tool surface.

---

## Highlights

- **Native C++20 PCL Performance (`Bifrost-pxm`)**:
  - Multi-threaded `pcl::PSFEstimator` 2D Moffat/Gaussian star fitting with 5-zone (center + four corners) field curvature/tilt analysis and bright-star concentric radial intensity profiles (`r = 0..14 px`).
  - Direct pixel-loop 65,536-bin exact histograms (`p001..p999`, shadow/highlight clipping fractions, and CIE `L*` luminance) — processes a 36 MP RGB frame + PSF + WCS + noise in ~1.2 seconds.
  - Real `pcl::Process` catalog & parameter reflection (factory defaults immune to persisted GUI values, exact `[min..max]` ranges, enumeration elements, and descriptions).
  - Exact astrometric WCS inspection and bidirectional pixel ↔ celestial (ICRS RA/Dec) transforms.
- **Full PJSR Script Ecosystem Support**:
  - Built-in PJSR preprocessor expands `#include <pjsr/...>` and `#include "..."`, evaluates `#define/#undef/#ifdef/#ifndef/#if/#else/#endif`, and strips `#feature-*`/`#pragma` directives so official and third-party scripts (`ImageSolver`, `AnnotateImage`, `ColorMask`, `NBtoRGBStars`, `AutoDBE`, etc.) can run headless without manual bundling.
- **Interactive MCP App UI — Bifrost Studio (SEP-1865)**:
  - Ships a self-contained single-file HTML/Canvas/SVG workbench (`ui://bifrost/studio.html`, `text/html;profile=mcp-app`, zero external CDN dependencies) compatible with **Antigravity** (inline inspector, `+` side pane `aux_pane`, and sidebar `global` page) and standard SEP-1865 hosts (e.g., Claude, DeepSeek Harness with `dsh-mcp-apps`), while degrading cleanly on text-only MCP hosts.
  - Inline **`render_view`** inspector & full **`open_studio`** workbench (bilingual English / Simplified Chinese) with Before/After **Split Slider**, **Blink (Spacebar)**, cursor-centered 1:1 pixel zoom/pan, live 37 ms native C++ STF switcher (`auto` / `auto_unlinked` / `asis` / `view`), interactive ROI box selection (`1:1 Crop`, `PI Preview`, `Attach ROI`, `Ask AI`), **Candidate Comparison & Picker Gallery** (agent pushes 2–6 branches straight into the open side pane so users can inspect 1:1, Split/Blink, and send back their selected winner + notes), collaborative **Processing Plan & Review** board (`manage_plan` — strategy, editable phased Todo list, progress bar, per-step & plan-level review comments), history timeline scrubber, and native SVG scientific diagnostics (65,536-bin quantile CDF, 5-zone PSF field map, bright-star radial profiles, 5×5 background gradient heatmap, neutrality & WCS).
- **Compact, Orthogonal MCP Surface (21 Model-Visible + 1 App-Only + 4 Optional Tools)**:
  - Flat, strict JSON Schemas (zero `prefixItems` or tuple arrays) for broad compatibility across MCP hosts.
  - Native C++20 zero-window JPEG renderer (`native.image.render`) and native PixInsight `Bitmap + Graphics` side-by-side comparison plates (2–4 views, zero Python/PIL dependencies) with inline JPEG delivery and automatic temp cleanup.
  - Atomic multi-step `run_pipeline`, async submission (`async: true` + `get_request_status`) for long-running AI processes, lossless 32-bit XISF `workspace_checkpoint`, and a verified PixInsight behavior facts guard (`knowledge/facts.md`).

---

## Architecture

| Path | Responsibility |
| --- | --- |
| [`runtime/bifrost/`](runtime/bifrost/) | Self-contained C++20 PCL module (`Bifrost-pxm`), PCL-free `core` UDS/Named Pipe IPC server (`IpcServer`), and embedded V8 PJSR protocol primitives (23 `bifrost/2` operations, 8 native C++20). |
| [`packages/contracts/`](packages/contracts/) | Versioned `bifrost/2` protocol types and runtime validation schemas (`@bifrost/contracts`). |
| [`packages/engine/`](packages/engine/) | Bifrost persistent NDJSON stream IPC client, live handshake discovery, PJSR `#include` preprocessor, measurement/render/workflow builders, and verified PixInsight behavior facts (`@bifrost/engine`). |
| [`apps/mcp-server/`](apps/mcp-server/) | MCP server adapter (`@bifrost/mcp-server`, bundled to `build/index.js`). |
| [`apps/web/src/studio/`](apps/web/src/studio/) | Browser-only TypeScript MCP App UI (Bifrost Studio + Interactive Inspector, bundled to `build/ui/studio.html`). |
| [`integrations/skills/`](integrations/skills/) | Agent Skill (`SKILL.md`) and bundled verified PixInsight behavior facts for AI assistants. |
| [`tooling/`](tooling/) | Cross-platform build, signing, verification, installation, probe, boundary-check, and test tooling. |
| [`docs/`](docs/) | Protocol specification, image/history contracts, installation, verification, and MCP tool reference. |

Dependency direction is strictly enforced by `npm run check:boundaries`:

```text
packages/contracts  --->  packages/engine  --->  apps/mcp-server
apps/web/src/studio (pure browser UI; zero Node.js or engine imports)
runtime/bifrost     (fully independent; zero Node.js or engine imports)
```

---

## Quick Start

### 1. Install and Start the PixInsight Native Module

Requires **PixInsight 1.9.4+** (tested on **PixInsight 1.9.6**, Apple Silicon & Intel).

- Build, sign, verify, and install `Bifrost-pxm` from source (see [Installation Guide](docs/runtime/bifrost/installation.md) and [Build & Signing](#building-signing-and-installing-the-native-module) below).
- Launch PixInsight. If installing for the first time, register the module via **Process → Modules → Install Modules…**.
- Open **Process → All Processes → Bifrost** and click **Start** (optionally check **Auto-start on PixInsight launch** so future PixInsight startups connect automatically).
- Verify connectivity from your terminal:

```bash
npm run bifrost:probe
```

### 2. Configure Your MCP Client

Build the MCP server locally (`npm install && npm run build`) or install from npm once published (`npx -y bifrost-pixinsight`), then add it to your MCP client configuration (Antigravity, Claude Desktop / Code, Cursor, Codex, etc.):

```json
{
  "mcpServers": {
    "bifrost": {
      "command": "node",
      "args": ["/absolute/path/to/bifrost/build/index.js"],
      "env": {
        "BIFROST_MCP_OPTIONAL_TOOLS": "all"
      }
    }
  }
}
```

Or with npm (`npx`):

```json
{
  "mcpServers": {
    "bifrost": {
      "command": "npx",
      "args": ["-y", "bifrost-pixinsight"],
      "env": {
        "BIFROST_MCP_OPTIONAL_TOOLS": "all"
      }
    }
  }
}
```

### 3. Install the Agent Skill (Optional)

Bundle the PixInsight workflow guidance and verified behavior facts into your agent's skills directory:

```bash
npm run skill:install -- --dir ~/.agents/skills
npm run skill:verify -- --dir ~/.agents/skills
```

---

## MCP Tool Surface

Bifrost exposes **19 core tools** by default and **4 optional extensions** enabled via `BIFROST_MCP_OPTIONAL_TOOLS` (comma-separated or `all`, 23 tools total). See [docs/reference/mcp-tools.md](docs/reference/mcp-tools.md) for the complete contract.

| Group | Tools | Capabilities |
| --- | --- | --- |
| **Images & Windows (6)** | `list_open_images`, `inspect_image`, `open_image`, `clone_image`, `save_image`, `manage_windows` | Window inspection, lossless XISF saving, non-destructive deliverable export (`bitDepth`/`iccProfile`/`maxEdge`/`quality`), batch close/iconize/show, and live GUI STF sync (`auto`/`auto_unlinked`/`reset`/`explicit`). |
| **ROI, Masks & Metadata (3)** | `set_mask`, `manage_previews`, `manage_metadata` | Mask attach/invert/toggle, ROI Previews (`Window->Preview01`), FITS keyword read/write, and cross-window FITS/WCS/`RGBWorkingSpace` copy. |
| **Measurement & Rendering (2)** | `measure_image`, `render_view` | Single-call mixed PJSR (`statistics`, `noise`, `gradient`, `neutrality`, `stars`, `structure_color`, `regions`) + native C++20 PCL (`psf`, `histogram`, `wcs`) metrics; single-view JPEG preview or 2–4 view native labeled side-by-side comparison plates (`inline: true`). |
| **Processes & Scripts (5)** | `get_process_parameters`, `run_process`, `run_pipeline`, `run_script`, `get_request_status` | Installed process catalog (omit `processId`), native PCL parameter metadata & preflight validation, process or desktop Process Icon execution (`iconId`), atomic multi-step pipelines with guaranteed cleanup, inline or file PJSR execution with `#include` preprocessing, and async status polling. |
| **History & Checkpoints (3)** | `get_history`, `seek_history`, `workspace_checkpoint` | Paginated history inspection with bookmarks, deterministic history navigation, and lossless 32-bit XISF workspace save/restore with a standalone 1-click `restore_workspace.js`. |
| **Optional Extensions (4)** | `discover_assets`, `render_critic_pack`, `export_container`, `list_instances` | Disk PJSR script & desktop Process Icon discovery, blind QA critic packs, native XPSM ProcessContainer export, and multi-instance discovery. |

---

## Development & Testing

```bash
npm install
npm run build             # Compile workspaces and bundle build/index.js
npm test                  # Build, check docs links, and run all Node tests
npm run test:package      # Pack tarball, install cleanly, verify stdio MCP & skill
npm run check:boundaries  # Enforce strict workspace dependency boundaries
npm run bifrost:check     # Validate runtime TypeScript, boundaries, and version lock
npm run bifrost:test      # Run runtime protocol tests + native C++ CoreTests
```

### Building, Signing, and Installing the Native Module

Prerequisites: CMake, a C++20 compiler (Xcode CLT on macOS, MSVC on Windows, GCC/Clang on Linux), and the PixInsight Class Library (PCL) SDK (`PCL_ROOT` / `PCL_LIB_DIR` or default `~/pcl-build`). See [docs/runtime/bifrost/installation.md](docs/runtime/bifrost/installation.md) for platform details.

```bash
npm run bifrost:version   # Sync version lock after editing runtime/bifrost/
npm run bifrost:build     # Build native module (universal arm64 + x86_64 on macOS)
PI_SIGN_KEY_FILE=/path/to/signing-key.json npm run bifrost:sign
npm run bifrost:verify    # Public-key signature & SHA-256 verification
npm run bifrost:install   # Install into PixInsight (close PixInsight first)
npm run bifrost:probe     # Probe the running Bifrost instance
```

---

## Configuration

| Environment Variable | Legacy Fallback | Default | Purpose |
| --- | --- | --- | --- |
| `BIFROST_HOME` | `SOTHIS_BIFROST_HOME` | `~/.bifrost` | Spool directory root |
| `BIFROST_INSTANCE` | `SOTHIS_BIFROST_INSTANCE` | `1` | Default PixInsight instance ID |
| `BIFROST_MCP_OPTIONAL_TOOLS` | `SOTHIS_MCP_OPTIONAL_TOOLS` | *(empty)* | Comma-separated optional tools or `all` |
| `BIFROST_TIMEOUT_MS` | — | `150000` | Default client request timeout (ms) |
| `PI_SIGN_KEY_FILE` | — | `~/.bifrost/signing/key.json` | Developer signing key path (for `bifrost:sign`) |
| `PI_ROOT` / `PI_BIN` | — | Auto-detected | Override PixInsight installation or module directory |

---

## Safety & Security

`run_process` and `run_script` execute with full PixInsight host capabilities and are not sandboxed. Bifrost requires explicit opt-in via the **Start** button inside PixInsight and binds every request to a fresh per-session token. Always save important work (e.g., via `workspace_checkpoint`) before running destructive operations. See [SECURITY.md](SECURITY.md) for details.

---

## Contributing & License

Contributions are welcome! Please read [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md) before opening a pull request.

Licensed under the [MIT License](LICENSE). Built upon the foundational work of Alain Escaffre, pardovot, Andre Couto, and contributors.
