#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolveConfig as defaultResolveConfig } from "./config.mjs";
import { readPublicKey as defaultReadPublicKey, verifyModuleFile as defaultVerifyModuleFile } from "../pixinsight-signing/code.mjs";

const MODULE_STEM = "Bifrost-pxm";
const SIGNATURE_FILE = `${MODULE_STEM}.xsgn`;
const PLATFORM_SUFFIX = { win32: ".dll", darwin: ".dylib", linux: ".so" };
const INSTALL_ACTION = "install-bifrost-module";

const sha256 = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const quoteSh = (value) => `'${String(value).replaceAll("'", "'\\''")}'`;
const quotePs = (value) => `'${String(value).replaceAll("'", "''")}'`;

function moduleFileFor(platform) {
  const suffix = PLATFORM_SUFFIX[platform];
  if (!suffix) throw new Error(`Unsupported install platform: ${platform}`);
  return `${MODULE_STEM}${suffix}`;
}

function assertRegularFile(file, label) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`${label} must be a regular non-symlink file: ${file}`);
}

export function isPixInsightClosed({ platform = process.platform, spawn = spawnSync } = {}) {
  if (platform === "win32") {
    const result = spawn("tasklist", ["/FI", "IMAGENAME eq PixInsight.exe", "/NH"], { encoding: "utf8" });
    if (result.error) throw result.error;
    return !/\bPixInsight\.exe\b/i.test(`${result.stdout}\n${result.stderr}`);
  }
  const names = platform === "darwin" ? ["PixInsight"] : ["PixInsight", "PixInsight.sh"];
  for (const name of names) {
    const result = spawn("pgrep", ["-x", name], { encoding: "utf8" });
    if (result.status === 0) return false;
    if (result.error && result.error.code !== "ENOENT") throw result.error;
  }
  return true;
}

function sanitizeEnvironment(env = process.env) {
  const allowed = ["PI_ROOT", "PI_BIN", "PI_EXE", "PIXINSIGHT_EXE", "BIFROST_BUILD_DIR", "BIFROST_SIGN_PUBLIC_FILE"];
  return Object.fromEntries(allowed.filter((key) => env[key]).map((key) => [key, env[key]]));
}

export function buildInstallManifest(cfg, publicKey, { reportPath } = {}) {
  const expectedModuleFile = moduleFileFor(cfg.platform ?? process.platform);
  if (cfg.moduleFile !== expectedModuleFile) throw new Error(`Resolved Bifrost module file does not match platform suffix: ${cfg.moduleFile}`);
  if (path.basename(cfg.modulePath) !== expectedModuleFile) throw new Error("Resolved Bifrost module path has unexpected basename");
  if (path.basename(cfg.signaturePath) !== SIGNATURE_FILE) throw new Error("Resolved Bifrost signature path has unexpected basename");
  if (path.basename(cfg.publicKeyFile) !== `${MODULE_STEM}.public-key.json`) throw new Error("Resolved Bifrost public key path has unexpected basename");
  return {
    action: INSTALL_ACTION,
    platform: cfg.platform ?? process.platform,
    moduleFile: expectedModuleFile,
    modulePath: path.resolve(cfg.modulePath),
    signaturePath: path.resolve(cfg.signaturePath),
    publicKeyFile: path.resolve(cfg.publicKeyFile),
    targetDir: path.resolve(cfg.piModuleDir),
    developerId: publicKey.developerId,
    moduleSha256: sha256(cfg.modulePath),
    signatureSha256: sha256(cfg.signaturePath),
    publicKeySha256: sha256(cfg.publicKeyFile),
    ...(reportPath ? { reportPath: path.resolve(reportPath) } : {}),
  };
}

export function preflightInstall({
  resolveConfig = defaultResolveConfig,
  readPublicKey = defaultReadPublicKey,
  verifyModuleFile = defaultVerifyModuleFile,
  checkProcess = isPixInsightClosed,
} = {}) {
  const cfg = resolveConfig();
  // Binaries can only be installed on the platform that produced them; do not guess cross-platform deployment paths.
  if ((cfg.platform ?? process.platform) !== process.platform)
    throw new Error(`Resolved module platform ${cfg.platform} does not match this host ${process.platform}`);
  assertRegularFile(cfg.modulePath, "Bifrost module");
  assertRegularFile(cfg.signaturePath, "Bifrost signature");
  assertRegularFile(cfg.publicKeyFile, "Bifrost public key");
  const publicKey = readPublicKey(cfg.publicKeyFile);
  if (!verifyModuleFile(cfg.modulePath, cfg.signaturePath, publicKey))
    throw new Error("Bifrost module signature verification failed during preflight");
  if (!checkProcess({ platform: cfg.platform ?? process.platform }))
    throw new Error("PixInsight must be closed before installing Bifrost");
  return { cfg, publicKey, manifest: buildInstallManifest(cfg, publicKey) };
}

function writeManifest(manifest) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "bifrost-install-"));
  const manifestPath = path.join(directory, "install-manifest.json");
  const reportPath = path.join(directory, "install-report.json");
  const withReport = { ...manifest, reportPath };
  fs.writeFileSync(manifestPath, `${JSON.stringify(withReport, null, 2)}\n`, { mode: 0o600 });
  return { directory, manifestPath, reportPath, manifest: withReport };
}

function readReport(reportPath, fallbackStdout) {
  if (fs.existsSync(reportPath)) return JSON.parse(fs.readFileSync(reportPath, "utf8"));
  const trimmed = String(fallbackStdout ?? "").trim();
  if (!trimmed) return undefined;
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start !== -1 && end !== -1 && end > start) return JSON.parse(trimmed.slice(start, end + 1));
  return undefined;
}

function helperPath() {
  return fileURLToPath(new URL("./install-helper.mjs", import.meta.url));
}

function elevatedCommand({ platform, manifestPath, env }) {
  const helper = helperPath();
  const node = process.execPath;
  const envPairs = Object.entries(sanitizeEnvironment(env));
  if (platform === "darwin") {
    const prefix = envPairs.length ? `/usr/bin/env ${envPairs.map(([key, value]) => `${key}=${quoteSh(value)}`).join(" ")} ` : "";
    const command = `${prefix}${quoteSh(node)} ${quoteSh(helper)} --manifest ${quoteSh(manifestPath)}`;
    return { command: "osascript", args: ["-e", `do shell script ${JSON.stringify(command)} with administrator privileges`] };
  }
  if (platform === "linux") {
    const args = ["-p", "Bifrost install requires administrator privileges: ", "env", ...envPairs.map(([key, value]) => `${key}=${value}`), node, helper, "--manifest", manifestPath];
    return { command: "sudo", args };
  }
  if (platform === "win32") {
    const psArgs = [helper, "--manifest", manifestPath].map(quotePs).join(", ");
    const script = `$p = Start-Process -FilePath ${quotePs(node)} -ArgumentList @(${psArgs}) -Verb RunAs -Wait -PassThru; exit $p.ExitCode`;
    return { command: "powershell.exe", args: ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script] };
  }
  throw new Error(`Unsupported install platform: ${platform}`);
}

function shouldRunDirect(platform = process.platform) {
  return platform !== "win32" && typeof process.getuid === "function" && process.getuid() === 0;
}

export function runPrivilegedHelper(manifest, { platform = process.platform, spawn = spawnSync, env = process.env } = {}) {
  const staged = writeManifest(manifest);
  const helper = helperPath();
  const direct = shouldRunDirect(platform);
  const command = direct
    ? { command: process.execPath, args: [helper, "--manifest", staged.manifestPath] }
    : elevatedCommand({ platform, manifestPath: staged.manifestPath, env });
  const result = spawn(command.command, command.args, { encoding: "utf8", stdio: ["inherit", "pipe", "pipe"] });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const message = `${result.stderr || result.stdout || "Bifrost privileged helper failed"}`.trim();
    throw new Error(message || `Bifrost privileged helper exited with ${result.status}`);
  }
  const report = readReport(staged.reportPath, result.stdout);
  if (!report) throw new Error("Bifrost privileged helper did not produce an install report");
  return report;
}

export function install({
  resolveConfig = defaultResolveConfig,
  readPublicKey = defaultReadPublicKey,
  verifyModuleFile = defaultVerifyModuleFile,
  checkProcess = isPixInsightClosed,
  runHelper = runPrivilegedHelper,
} = {}) {
  const { cfg, publicKey } = preflightInstall({ resolveConfig, readPublicKey, verifyModuleFile, checkProcess });
  const manifest = buildInstallManifest(cfg, publicKey);
  return runHelper(manifest, { platform: cfg.platform ?? process.platform });
}

export function main() {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    console.log("Usage: node tooling/bifrost/install.mjs\nInstalls the signed Bifrost-pxm module and .xsgn into the resolved PixInsight module directory.");
    return undefined;
  }
  const report = install();
  console.log(JSON.stringify(report, null, 2));
  return report;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error?.message ?? String(error));
    process.exit(1);
  }
}
