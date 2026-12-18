#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { resolveConfig } from "./config.mjs";
import { checkVersion } from "./version.mjs";
import { run as defaultRun } from "./toolchain.mjs";

const sha256File = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");

export function platformReleaseTag(platform, arch = process.arch) {
  if (platform === "win32") return "windows-x64";
  if (platform === "darwin") return "macos-universal";
  if (platform === "linux") return arch === "arm64" ? "linux-arm64" : "linux-x64";
  throw new Error(`Unsupported release platform: ${platform}`);
}

export function renderInstallGuide({ platform, moduleFile, version, binarySha256 }) {
  const targetDir = platform === "win32"
    ? "C:\\Program Files\\PixInsight\\bin\\"
    : platform === "darwin"
      ? "/Applications/PixInsight/MacOS/"
      : "/opt/PixInsight/bin/";

  const macQuarantineNote = platform === "darwin"
    ? [
        "0. macOS Gatekeeper (required once after downloading from GitHub):",
        `   xattr -dr com.apple.quarantine ./${moduleFile}`,
        "   (The .dylib already carries an ad-hoc Mach-O signature; do NOT re-run",
        "   macOS codesign after PixInsight generates Bifrost-pxm.xsgn.)",
        "",
      ]
    : [];

  return [
    `Bifrost PixInsight ${version} — Prebuilt Module (${platformReleaseTag(platform)})`,
    "======================================================================",
    "",
    `File:    ${moduleFile}`,
    `SHA-256: ${binarySha256}`,
    "",
    "Why sign locally?",
    "PixInsight requires every native C++ module to have a colocated .xsgn",
    "signature. PixInsight officially provides a Local Signing Identity tied",
    "to your own PixInsight license so you can sign and run open-source modules",
    "locally without compiling C++ or relying on third-party repositories.",
    "",
    "Installation Steps (~1 minute, no compiler needed):",
    "",
    ...macQuarantineNote,
    "1. Create your Local Signing Identity in PixInsight (one-time setup):",
    "   - Open PixInsight -> Edit -> Local Signing Identity...",
    "   - Generate and persist your local signing identity (linked to your PI license).",
    "",
    "2. Sign the downloaded module inside PixInsight:",
    "   - Open Script -> Development -> CodeSign.",
    "   - Select 'Use local signing identity'.",
    `   - Add this downloaded ${moduleFile} file and click Execute.`,
    "   - PixInsight creates Bifrost-pxm.xsgn in the exact same folder.",
    "",
    "3. Copy both files into PixInsight's modules directory (close PixInsight first):",
    `   - Copy ${moduleFile} AND Bifrost-pxm.xsgn into:`,
    `     ${targetDir}`,
    "",
    "4. Register and start Bifrost in PixInsight:",
    "   - Launch PixInsight.",
    "   - First install only: Process -> Modules -> Install Modules...",
    `     Select ${moduleFile} in ${targetDir} and click Install.`,
    "   - Open Process -> All Processes -> Bifrost (or Process -> Utilities -> Bifrost)",
    "     and click Start (optionally check 'Auto-start on PixInsight launch').",
    "",
    "5. Connect your MCP client (Antigravity, Claude, Cursor, Codex, AstroClaw):",
    '   "bifrost": { "command": "npx", "args": ["-y", "bifrost-pixinsight"] }',
    "",
    "Full guide & troubleshooting:",
    "https://github.com/Seumi/bifrost/blob/main/docs/runtime/bifrost/installation.md",
    "",
  ].join("\n");
}

export function packageBuiltModule({
  config = resolveConfig(),
  outDir = path.join(config.buildRoot, "release"),
  run = defaultRun,
  verifySource = true,
} = {}) {
  const stat = fs.lstatSync(config.modulePath);
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error(`Built module must be a regular non-symlink file: ${config.modulePath}`);
  }
  const buildInfoPath = path.join(config.buildRoot, "build-info.json");
  if (!fs.existsSync(buildInfoPath)) {
    throw new Error(`Missing build metadata: ${buildInfoPath}; run npm run bifrost:build first`);
  }
  const buildInfo = JSON.parse(fs.readFileSync(buildInfoPath, "utf8"));
  if (verifySource) {
    const version = checkVersion();
    if (buildInfo.sourceDigest !== version.digest || buildInfo.moduleFile !== config.moduleFile) {
      throw new Error("Module build metadata does not match current source; rebuild before packaging");
    }
  }

  // Apply ad-hoc Apple Mach-O signature BEFORE recording SHA-256 and publishing so
  // Apple Silicon dyld loads the .dylib and users' subsequent PixInsight .xsgn stays valid.
  if (config.platform === "darwin") {
    run("codesign", ["--force", "--sign", "-", config.modulePath]);
  }

  const binarySha256 = sha256File(config.modulePath);
  const updatedInfo = {
    ...buildInfo,
    binarySha256,
    platform: platformReleaseTag(config.platform),
    signedBy: "unsigned-sign-with-pixinsight-local-identity",
  };
  fs.writeFileSync(buildInfoPath, `${JSON.stringify(updatedInfo, null, 2)}\n`);

  const tag = platformReleaseTag(config.platform);
  const stageDir = path.join(outDir, `bifrost-pixinsight-${tag}`);
  fs.rmSync(stageDir, { recursive: true, force: true });
  fs.mkdirSync(stageDir, { recursive: true });

  const stagedModule = path.join(stageDir, config.moduleFile);
  fs.copyFileSync(config.modulePath, stagedModule);
  fs.writeFileSync(path.join(stageDir, "build-info.json"), `${JSON.stringify(updatedInfo, null, 2)}\n`);
  fs.writeFileSync(path.join(stageDir, "SHA256SUMS.txt"), `${binarySha256}  ${config.moduleFile}\n`);
  fs.writeFileSync(
    path.join(stageDir, "INSTALL.txt"),
    renderInstallGuide({
      platform: config.platform,
      moduleFile: config.moduleFile,
      version: updatedInfo.version || "0.2.0",
      binarySha256,
    }),
  );

  return {
    tag,
    stageDir,
    moduleFile: config.moduleFile,
    binarySha256,
    buildInfo: updatedInfo,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const outArgIndex = process.argv.indexOf("--out");
    const outDir = outArgIndex !== -1 && process.argv[outArgIndex + 1]
      ? path.resolve(process.argv[outArgIndex + 1])
      : undefined;
    const result = packageBuiltModule({ ...(outDir ? { outDir } : {}) });
    console.log(`Packaged ${result.tag}: ${result.stageDir}`);
    console.log(`SHA256 (${result.moduleFile}): ${result.binarySha256}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
