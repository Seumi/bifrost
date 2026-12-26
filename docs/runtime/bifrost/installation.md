# Installation and Activation

Bifrost distributes prebuilt native C++20 PCL modules (`Bifrost-pxm.dll`, `Bifrost-pxm.dylib`, `Bifrost-pxm.so`) via GitHub Releases so users can install them in ~1 minute using PixInsight's official **Local Signing Identity** — without installing a C++ compiler or surrendering core capabilities to official repository restrictions.

> **Why not an official PixInsight update repository (CPD)?**
> PixInsight's Certified PixInsight Developer (CPD) program restricts dynamic `script.evaluate` / arbitrary PJSR execution, limits external installers, and retains unilateral remote revocation — rules designed for traditional standalone modules rather than scriptable AI-agent workflows (`ImageSolver`, `AnnotateImage`, `ColorMask`, `AutoDBE`, etc.). Distributing CI-built binaries on **GitHub Releases** and signing with your own **Local Signing Identity** keeps 100% of Bifrost's capabilities transparently under your own license.

---

## Option A: Prebuilt Binary + Local Signing Identity (Recommended)

PixInsight requires every native module binary to carry a colocated `.xsgn` digital signature. As documented in PixInsight's built-in *The PixInsight Code Signing System* (Section 4, **Local Signing Identity**), every licensed PixInsight installation can create a persistent local signing identity bound to its own license to sign local modules and scripts.

### 1. Download and Verify

Because PixInsight's PCL ABI changed across `1.9.2–1.9.3`, `1.9.4–1.9.5`, and `1.9.6+` (and `1.9.2–1.9.3` on macOS is Intel `x86_64` / Rosetta 2 with SpiderMonkey 24 ES5 PJSR, while `1.9.4+` uses V8 + Apple Silicon `arm64`), download the archive matching **both your PixInsight version track and OS** from [GitHub Releases](https://github.com/Seumi/bifrost/releases) and extract it:

| PixInsight Version | PCL ABI / PJSR Engine | Windows x64 (`Bifrost-pxm.dll`) | macOS (`Bifrost-pxm.dylib`) | Linux x64 (`Bifrost-pxm.so`) |
| --- | --- | --- | --- | --- |
| **1.9.6+** | PCL `0x0188` · V8 | `bifrost-pixinsight-pi-1.9.6-windows-x64.zip` | `bifrost-pixinsight-pi-1.9.6-macos-universal.zip` (`arm64` + `x86_64`) | `bifrost-pixinsight-pi-1.9.6-linux-x64.tar.gz` |
| **1.9.4 – 1.9.5** | PCL `0x0187` · V8 | `bifrost-pixinsight-pi-1.9.4-1.9.5-windows-x64.zip` | `bifrost-pixinsight-pi-1.9.4-1.9.5-macos-universal.zip` (`arm64` + `x86_64`) | `bifrost-pixinsight-pi-1.9.4-1.9.5-linux-x64.tar.gz` |
| **1.9.2 – 1.9.3** | PCL `0x0183` · SpiderMonkey (ES5) | `bifrost-pixinsight-pi-1.9.2-1.9.3-windows-x64.zip` | `bifrost-pixinsight-pi-1.9.2-1.9.3-macos-x64.zip` (`x86_64` / Rosetta 2) | `bifrost-pixinsight-pi-1.9.2-1.9.3-linux-x64.tar.gz` |

Optionally verify integrity against `SHA256SUMS.txt` included in the archive (and on the Release page).

On **macOS** (once after download), clear the browser quarantine attribute before signing:

```bash
xattr -dr com.apple.quarantine ./Bifrost-pxm.dylib
```

> The released `Bifrost-pxm.dylib` already carries an ad-hoc Mach-O code signature required by Apple Silicon `dyld`. Do **not** re-run macOS `codesign` after PixInsight generates `Bifrost-pxm.xsgn`, as altering Mach-O bytes invalidates the `.xsgn` digest.

### 2. Generate and Activate Your Local Signing Identity (One-Time Setup)

1. Open PixInsight.
2. Go to **Script → Development → SigningKeys**.
3. Under **Generate Signing Keys**, **check `Local signing identity`** (bound to your activated PixInsight license; the **Developer** input automatically turns gray — do **not** leave it unchecked with a custom developer ID).
4. Under **Output**, choose a **Keys file** path inside an **already existing directory** (e.g. `~/Desktop/local-identity.xssk`, or run `mkdir -p ~/.bifrost/signing` first if using `~/.bifrost/signing/local-identity.xssk`), set a password (8+ ASCII characters with uppercase, lowercase, and a digit or symbol, no spaces), and click **Run**.
   - Verify the PixInsight Process Console prints `* Signing keys file generated, local signing identity:` (if it says `generated for developer '...'`, **Local signing identity** was not checked).
5. **Activate & persist the identity in PixInsight**: go to **Edit → Local Signing Identity…**, select the **exact `.xssk` file just generated**, enter its password, check **`Make the local signing identity persistent`**, and click **OK**.
   - Keep this `.xssk` file and password for future Bifrost upgrades.

> **Troubleshooting `CreateLocalDeveloper(): file is not valid for the local signing identity`**
>
> This error in **Edit → Local Signing Identity…** means the `.xssk` file decrypted with the right password, but is **not** a valid local signing identity for this PixInsight license. Common causes:
> - The `.xssk` was originally created with **`Local signing identity` unchecked** (using a custom `Developer:` name, which creates a regular CPD key rather than a local signing identity). Delete/overwrite it and regenerate with **`Local signing identity` checked**, confirming the console prints `* Signing keys file generated, local signing identity:`.
> - A new `.xssk` was generated at a different path (or failed to write because its parent directory did not exist yet), and **Edit → Local Signing Identity…** was still pointing at an older `.xssk` file.
> - The `.xssk` file was copied from another machine/license or PixInsight is not activated with a matching license (local signing identities are cryptographically bound to the local license file).

### 3. Sign the Downloaded Module in PixInsight

1. In PixInsight, open **Script → Development → CodeSign**.
2. Click **+ Add Files** and select the extracted `Bifrost-pxm.<dll|dylib|so>` file.
3. Choose your `.xssk` **Keys file**, enter its password, and click **Run**.
4. Confirm PixInsight writes `Bifrost-pxm.xsgn` in the same folder next to the module binary.

### 4. Copy into PixInsight Modules Directory

Close PixInsight completely, then copy **both** `Bifrost-pxm.<ext>` and `Bifrost-pxm.xsgn` into your PixInsight modules directory:

| Platform | Default Modules Directory |
| --- | --- |
| Windows | `C:\Program Files\PixInsight\bin\` |
| macOS | `/Applications/PixInsight/MacOS/` |
| Linux | `/opt/PixInsight/bin/` |

### 5. Register the Module (First Install Only)

⛔ **Simply placing the files in the modules directory will not cause PixInsight to load them.** On startup, Core loads its registered "installed modules" set; only `--default-modules` scans the directory.

1. Launch PixInsight.
2. Open **Process → Modules → Install Modules…**.
3. Browse/Search in the PixInsight modules directory, check `Bifrost-pxm.<ext>`, and click **Install**.
4. Restart PixInsight (or reopen the Process menu) to see **Process → Utilities → Bifrost** (also under **Process → All Processes → Bifrost**).

### 6. Connect Your MCP Client & Agent Skills (via npm — Zero Clone)

Once Bifrost is running in PixInsight, connect your MCP host (Antigravity, Claude Desktop / Code, Cursor, Codex, etc.) using the published **`bifrost-astro`** npm package — no repository clone required:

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

Optionally install all 4 bundled Agent Skills (`bifrost`, `bifrost-siril`, `bifrost-saspro`, `astro-postprocessing-craft`) in one command:

```bash
npx -y -p bifrost-astro bifrost-install-skills --dir ~/.agents/skills
```

### Upgrading

A full Bifrost upgrade has up to **4 layers** depending on what changed in the release:

1. **MCP Server & CLI** (always):
   - **npm / `npx` (recommended)**: use `npx -y bifrost-astro@latest` or run `npm update -g bifrost-astro`.
   - **Git clone**:
     ```bash
     cd /path/to/bifrost
     git pull
     npm ci && npm run build
     ```
   - **Restart / reload your MCP client** (Antigravity, Claude Desktop/Code, Cursor, Codex) so any newly added tools or schemas appear.
2. **Agent Skills** (recommended on every release):
   ```bash
   npx -y -p bifrost-astro@latest bifrost-install-skills --dir ~/.agents/skills
   npx -y -p bifrost-astro@latest bifrost-install-skills --dir ~/.agents/skills --check
   # Or from a local checkout: npm run skill:install -- --dir ~/.agents/skills
   ```
3. **PixInsight Native Module (`Bifrost-pxm`)** — required when a release adds or updates native C++20 PCL operations (check your running module version and operation count via `npm run bifrost:probe`; note that newer MCP metrics automatically fall back to PJSR on older modules, so upgrading the native binary unlocks native speed without breaking older installs):
   1. **Download** the new `Bifrost-pxm.<dll|dylib|so>` matching your PixInsight version track (`pi-1.9.6`, `pi-1.9.4-1.9.5`, or `pi-1.9.2-1.9.3`) and OS from [GitHub Releases](https://github.com/Seumi/bifrost/releases) (verify with `SHA256SUMS.txt`).
      - **Upgrading PixInsight itself?** When moving across ABI tracks (e.g. `1.9.5 → 1.9.6`), switch to the matching release archive.
   2. *(macOS only)* Remove quarantine **before** signing:
      ```bash
      xattr -dr com.apple.quarantine ./Bifrost-pxm.dylib
      ```
   3. **While PixInsight is still open**, re-run **Script → Development → CodeSign** with your existing `.xssk` keys file (click **+ Add Files** → select the new `Bifrost-pxm.<ext>` → enter password → **Run**, ~10 seconds) to generate the new `Bifrost-pxm.xsgn` beside it. *(Developer CLI alternative: `PI_SIGN_KEY_FILE=/path/to/key.json npm run bifrost:sign && npm run bifrost:verify`.)*
   4. Click **Stop** in the Bifrost panel and **close PixInsight completely**.
   5. Replace **both** `Bifrost-pxm.<ext>` and `Bifrost-pxm.xsgn` in PixInsight's modules directory (or run `npm run bifrost:install` if building from source).
   6. Relaunch PixInsight (**no need to re-register** in `Install Modules…`), click **Start** (if auto-start is off), and verify the new version & operation count with `npm run bifrost:probe`.
4. **Siril 1.4+ & Seti Astro Suite Pro 2.0+ Bridges** (zero signing):
   - **Siril**: Headless `siril-cli` automatically loads the updated `runtime/siril/` code on next spawn (if a worker is running, call `list_instances(sirilAction="stop_cli")` or restart the MCP server). In **Live GUI mode**, re-run `npm run siril:install` if the menu wrapper changed, then re-launch **Scripts → Python Scripts → Bifrost_Bridge.py** in Siril.
   - **Seti Astro Suite Pro**: Call `list_instances(sasproAction="detach_gui")` (or restart SASpro) so the next tool call hot-attaches the updated `runtime/saspro/bifrost_saspro_bridge.py` via `--run-script`. If you use the optional Scripts menu entry, re-run `npm run saspro:install`.

---

## Option B: Build from Source (Developers / Contributors)

### Prerequisites

- CMake (`>= 3.20`), a C++20 compiler (Xcode CLT on macOS, MSVC 14.44 + Ninja on Windows, GCC/Clang on Linux), and the official PixInsight Class Library (PCL) SDK (`PCLINCDIR` / `PCLLIBDIR` or default `~/pcl-build`).
- To build a release staging folder (binary + `build-info.json` + `SHA256SUMS.txt` + `INSTALL.txt`, with automatic macOS ad-hoc `codesign`):

```bash
npm run bifrost:version   # Sync version lock after editing runtime/bifrost/
npm run bifrost:build     # Build native module (macOS defaults to universal arm64 + x86_64; set BIFROST_DARWIN_ARCHES=x86_64 for PI 1.9.2–1.9.3)
npm run bifrost:package   # Stage release package under runtime/bifrost/build/release/ (pass --pi-track <track> for version-tagged archives)
```

- For local developer CLI signing & installation (when you already have an exported local signing key file):
  - Private keys are read only inside the signing process: `PI_SIGN_KEY_FILE` (default `~/.bifrost/signing/key.json`), or via `PI_SIGN_KEY` + `PI_SIGN_DEVELOPER_ID`. Keys must never be committed, printed, or sent through chat.
  - PixInsight must be closed before running `npm run bifrost:install`.

```bash
PI_SIGN_KEY_FILE=/path/to/signing-key.json npm run bifrost:sign
npm run bifrost:verify
npm run bifrost:install
```

---

## Starting

Open **Process → Utilities → Bifrost** (or **Process → All Processes → Bifrost**) and click **Start**. The interface shows the version, status, spool path, and processed count.

- Opening the panel does not start the service automatically. Check **Auto-start on PixInsight launch** (off by default, stored in PixInsight settings) if you want Bifrost to start automatically after module load. Neither registration nor query mode creates a `Timer`.
- **Stop** stops accepting new requests first and releases the instance lock only after the active execution returns.
- Each start generates a new 128-bit `sessionId`; clients must rediscover identity and must not reuse bindings from a prior cycle.

## Verification

```bash
npm run bifrost:probe     # Read-only: identity, protocol, operations table, open images
npm run bifrost:smoke     # End-to-end on a temporary synthetic image: process, history, save/reopen, close
```

`smoke` creates only its own temporary window and cleans it up by lifetime ID upon completion; it never touches user images and does not delete result records. The default spool resides at `~/.bifrost/instances/<slot>` and can be overridden with `BIFROST_HOME` (or legacy `SOTHIS_BIFROST_HOME`).

## Uninstallation and Rollback

1. Click **Stop** in the panel and close PixInsight.
2. Delete `Bifrost-pxm.<ext>` and `Bifrost-pxm.xsgn` from the modules directory, and remove the registration entry in **Process → Modules → Manage Modules**.
3. If you used the developer `bifrost:install` helper, previous pairs are preserved in the `backupDir` printed by the installer (`root`, mode `0700`).

The spool directory retains diagnostics and deduplication evidence and can be deleted manually; removing it does not affect module loading.
