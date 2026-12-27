#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { repoRoot, resolveConfig } from "./config.mjs";
import { checkVersion } from "./version.mjs";
import { run as defaultRun } from "./toolchain.mjs";

const sha256File = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");

export const PI_TRACKS = {
  "pi-1.9.6": { label: "PixInsight 1.9.6+", pclApi: "0x0188", jsEngine: "V8 (ES6+)" },
  "pi-1.9.4-1.9.5": { label: "PixInsight 1.9.4 – 1.9.5", pclApi: "0x0187", jsEngine: "V8 (ES6+)" },
  "pi-1.9.2-1.9.3": { label: "PixInsight 1.9.2 – 1.9.3", pclApi: "0x0183", jsEngine: "SpiderMonkey 24 (ES5)" },
};

export function platformReleaseTag(platform, arch = process.arch, architectures) {
  if (platform === "win32") return "windows-x64";
  if (platform === "darwin") {
    if (Array.isArray(architectures) && architectures.length === 1) {
      if (architectures[0] === "x86_64" || architectures[0] === "x64") return "macos-x64";
      if (architectures[0] === "arm64") return "macos-arm64";
    }
    return "macos-universal";
  }
  if (platform === "linux") return arch === "arm64" ? "linux-arm64" : "linux-x64";
  throw new Error(`Unsupported release platform: ${platform}`);
}

export function renderInstallGuide({ platform, moduleFile, version, binarySha256, platformTag, piTrack, piVersions, pclRef }) {
  const resolvedTag = platformTag || platformReleaseTag(platform);
  const trackMeta = piTrack ? PI_TRACKS[piTrack] : undefined;
  const targetLabel = piVersions || trackMeta?.label;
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
        ...(resolvedTag === "macos-x64"
          ? [
              "   Note: PixInsight 1.9.2–1.9.3 on macOS is Intel x86_64 only (runs under",
              "   Rosetta 2 on Apple Silicon Macs); this build provides the matching x86_64 slice.",
            ]
          : []),
        "",
      ]
    : [];

  const targetMetadataLines = [
    ...(targetLabel ? [`Target:  ${targetLabel}${trackMeta ? ` (PCL API ${trackMeta.pclApi}, PJSR ${trackMeta.jsEngine})` : ""}`] : []),
    ...(pclRef ? [`PCL Ref: ${pclRef}`] : []),
  ];

  return [
    `Bifrost PixInsight ${version} — Prebuilt Module (${piTrack ? `${piTrack} / ` : ""}${resolvedTag})`,
    "======================================================================",
    "",
    `File:    ${moduleFile}`,
    `SHA-256: ${binarySha256}`,
    ...targetMetadataLines,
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
    "1. Generate & activate your Local Signing Identity in PixInsight (one-time setup):",
    "   - Open PixInsight -> Script -> Development -> SigningKeys.",
    "   - Under 'Generate Signing Keys', CHECK 'Local signing identity'",
    "     (do not leave it unchecked with a custom Developer ID).",
    "   - Under 'Output', choose a 'Keys file' path inside an EXISTING directory",
    "     (e.g. local-identity.xssk), set a password, and click Run.",
    "     Confirm the Console prints: '* Signing keys file generated, local signing identity:'",
    "   - Open Edit -> Local Signing Identity..., select that exact .xssk file,",
    "     enter its password, check 'Make the local signing identity persistent', and click OK.",
    "     (If you see 'CreateLocalDeveloper(): file is not valid for the local signing identity',",
    "     regenerate the .xssk with 'Local signing identity' checked and select the new file.)",
    "",
    "2. Sign the downloaded module inside PixInsight:",
    "   - Open Script -> Development -> CodeSign.",
    `   - Click '+ Add Files' and select this downloaded ${moduleFile} file.`,
    "   - Select your .xssk 'Keys file', enter its password, and click Run.",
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
    '   "bifrost": { "command": "npx", "args": ["-y", "bifrost-astro"] }',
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
  piTrack,
  piVersions,
  pclRef,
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
  const tag = platformReleaseTag(config.platform, process.arch, buildInfo.architectures);
  const resolvedTrack = piTrack || undefined;
  const resolvedVersions = piVersions || (resolvedTrack && PI_TRACKS[resolvedTrack]?.label) || undefined;
  const resolvedPclRef = pclRef || undefined;
  const updatedInfo = {
    ...buildInfo,
    binarySha256,
    platform: tag,
    ...(resolvedTrack ? { piTrack: resolvedTrack } : {}),
    ...(resolvedVersions ? { piVersions: resolvedVersions } : {}),
    ...(resolvedPclRef ? { pclRef: resolvedPclRef } : {}),
    signedBy: "unsigned-sign-with-pixinsight-local-identity",
  };
  fs.writeFileSync(buildInfoPath, `${JSON.stringify(updatedInfo, null, 2)}\n`);

  const archiveBase = resolvedTrack ? `bifrost-pixinsight-${resolvedTrack}-${tag}` : `bifrost-pixinsight-${tag}`;
  const stageDir = path.join(outDir, archiveBase);
  fs.rmSync(stageDir, { recursive: true, force: true });
  fs.mkdirSync(stageDir, { recursive: true });

  const stagedModule = path.join(stageDir, config.moduleFile);
  fs.copyFileSync(config.modulePath, stagedModule);
  for (const docFile of ["LICENSE", "NOTICE"]) {
    const srcDoc = path.join(repoRoot, docFile);
    if (fs.existsSync(srcDoc)) fs.copyFileSync(srcDoc, path.join(stageDir, docFile));
  }
  fs.writeFileSync(path.join(stageDir, "build-info.json"), `${JSON.stringify(updatedInfo, null, 2)}\n`);
  fs.writeFileSync(path.join(stageDir, "SHA256SUMS.txt"), `${binarySha256}  ${config.moduleFile}\n`);
  fs.writeFileSync(
    path.join(stageDir, "INSTALL.txt"),
    renderInstallGuide({
      platform: config.platform,
      platformTag: tag,
      moduleFile: config.moduleFile,
      version: updatedInfo.version || "0.2.0",
      binarySha256,
      piTrack: resolvedTrack,
      piVersions: resolvedVersions,
      pclRef: resolvedPclRef,
    }),
  );

  return {
    tag,
    archiveBase,
    piTrack: resolvedTrack,
    stageDir,
    moduleFile: config.moduleFile,
    binarySha256,
    buildInfo: updatedInfo,
  };
}

function readCliOption(argv, flag) {
  const index = argv.indexOf(flag);
  return index !== -1 && argv[index + 1] ? argv[index + 1] : undefined;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const outArg = readCliOption(process.argv, "--out");
    const outDir = outArg ? path.resolve(outArg) : undefined;
    const piTrack = readCliOption(process.argv, "--pi-track") || process.env.BIFROST_PI_TRACK;
    const piVersions = readCliOption(process.argv, "--pi-versions") || process.env.BIFROST_PI_VERSIONS;
    const pclRef = readCliOption(process.argv, "--pcl-ref") || process.env.PCL_SHA;
    const result = packageBuiltModule({
      ...(outDir ? { outDir } : {}),
      ...(piTrack ? { piTrack } : {}),
      ...(piVersions ? { piVersions } : {}),
      ...(pclRef ? { pclRef } : {}),
    });
    console.log(`Packaged ${result.archiveBase}: ${result.stageDir}`);
    console.log(`SHA256 (${result.moduleFile}): ${result.binarySha256}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
