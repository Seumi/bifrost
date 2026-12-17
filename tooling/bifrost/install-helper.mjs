#!/usr/bin/env node
import fs from "node:fs";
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
const BACKUP_PREFIX = ".bifrost-install-backup-";

const sha256 = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const samePath = (a, b) => {
  const ra = path.resolve(a);
  const rb = path.resolve(b);
  return process.platform === "win32" || process.platform === "darwin"
    ? ra.toLowerCase() === rb.toLowerCase()
    : ra === rb;
};
const isObject = (value) => value && typeof value === "object" && !Array.isArray(value);

function moduleFileFor(platform) {
  const suffix = PLATFORM_SUFFIX[platform];
  if (!suffix) throw new Error(`Unsupported install platform: ${platform}`);
  return `${MODULE_STEM}${suffix}`;
}

function assertAbsolute(label, value) {
  if (typeof value !== "string" || !path.isAbsolute(value)) throw new Error(`Invalid install manifest ${label}`);
}

function assertExpectedPath(label, actual, expected) {
  assertAbsolute(label, actual);
  if (!samePath(actual, expected)) throw new Error(`Invalid install manifest ${label}: does not match resolved Bifrost config`);
}

// Use lstatSync directly (never gated by existsSync) so dangling symlinks are also rejected.
function assertNotSymlinkLeaf(target, label) {
  const resolved = path.resolve(target);
  try {
    if (fs.lstatSync(resolved).isSymbolicLink()) {
      throw new Error(`Refusing symlink ${label}: ${resolved}`);
    }
  } catch (error) {
    if (error && typeof error === "object" && error.code === "ENOENT") return;
    throw error;
  }
}

function assertRegularFile(file, label) {
  assertNotSymlinkLeaf(file, label);
  let stat;
  try {
    stat = fs.lstatSync(file);
  } catch (error) {
    if (error && typeof error === "object" && error.code === "ENOENT") {
      throw new Error(`Required file does not exist: ${file}`);
    }
    throw error;
  }
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`Refusing non-regular or symlink ${label}: ${file}`);
}

function assertExistingDirectory(directory, label) {
  assertNotSymlinkLeaf(directory, label);
  let stat;
  try {
    stat = fs.lstatSync(directory);
  } catch (error) {
    if (error && typeof error === "object" && error.code === "ENOENT") {
      throw new Error(`Required directory does not exist: ${directory}`);
    }
    throw error;
  }
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`Refusing non-directory or symlink ${label}: ${directory}`);
  return stat;
}

function flushFile(file) {
  let handle;
  try {
    handle = fs.openSync(file, process.platform === "win32" ? "r+" : "r");
    fs.fsyncSync(handle);
  } catch {
    // Best effort only; atomic rename is the semantic boundary used here.
  } finally {
    if (handle !== undefined) fs.closeSync(handle);
  }
}

function flushDirectory(directory) {
  if (process.platform === "win32") return;
  let handle;
  try {
    handle = fs.openSync(directory, "r");
    fs.fsyncSync(handle);
  } catch {
    // Some filesystems do not allow directory fsync from Node; do not mask install result.
  } finally {
    if (handle !== undefined) fs.closeSync(handle);
  }
}

function defaultIsPixInsightClosed({ platform = process.platform, spawn = spawnSync } = {}) {
  if (platform === "win32") {
    const result = spawn("tasklist", ["/FI", "IMAGENAME eq PixInsight.exe", "/NH"], { encoding: "utf8" });
    if (result.error) throw result.error;
    return !/\bPixInsight\.exe\b/i.test(`${result.stdout}\n${result.stderr}`);
  }
  const names = platform === "darwin" ? ["PixInsight"] : ["PixInsight", "PixInsight.sh"];
  for (const name of names) {
    const result = spawn("pgrep", ["-x", name], { encoding: "utf8" });
    if (result.status === 0) return false;
    if (result.error) throw new Error(`Cannot verify whether PixInsight is closed (pgrep failed: ${result.error.message})`);
  }
  return true;
}

export function validateInstallManifest(manifest, cfg = defaultResolveConfig()) {
  if (!isObject(manifest)) throw new Error("Invalid install manifest: expected object");
  if (manifest.action !== INSTALL_ACTION) throw new Error("Invalid install manifest action");
  const platform = cfg.platform ?? process.platform;
  // The privileged helper also refuses to write binaries for another platform into the local module directory.
  if (platform !== process.platform) throw new Error(`Resolved module platform ${platform} does not match this host ${process.platform}`);
  const expectedModuleFile = moduleFileFor(platform);
  if (manifest.platform !== platform) throw new Error("Invalid install manifest platform");
  if (manifest.moduleFile !== expectedModuleFile) throw new Error("Invalid install manifest moduleFile suffix");
  if (path.basename(manifest.modulePath ?? "") !== expectedModuleFile) throw new Error("Invalid install manifest module basename");
  if (path.basename(manifest.signaturePath ?? "") !== SIGNATURE_FILE) throw new Error("Invalid install manifest signature basename");
  if (path.basename(manifest.publicKeyFile ?? "") !== `${MODULE_STEM}.public-key.json`) throw new Error("Invalid install manifest public key basename");
  assertExpectedPath("modulePath", manifest.modulePath, cfg.modulePath);
  assertExpectedPath("signaturePath", manifest.signaturePath, cfg.signaturePath);
  assertExpectedPath("publicKeyFile", manifest.publicKeyFile, cfg.publicKeyFile);
  assertExpectedPath("targetDir", manifest.targetDir, cfg.piModuleDir);
  for (const field of ["moduleSha256", "signatureSha256", "publicKeySha256", "developerId"]) {
    if (typeof manifest[field] !== "string" || !manifest[field]) throw new Error(`Invalid install manifest ${field}`);
  }
  if (!/^[0-9a-f]{64}$/.test(manifest.moduleSha256) || !/^[0-9a-f]{64}$/.test(manifest.signatureSha256) || !/^[0-9a-f]{64}$/.test(manifest.publicKeySha256))
    throw new Error("Invalid install manifest SHA256");
  if (manifest.reportPath !== undefined) {
    assertAbsolute("reportPath", manifest.reportPath);
    if (path.basename(manifest.reportPath) !== "install-report.json") throw new Error("Invalid install manifest reportPath basename");
  }
  return { platform, moduleFile: expectedModuleFile };
}

function cleanupStage(stage) {
  for (const file of Object.values(stage ?? {})) {
    try { if (file) fs.rmSync(file, { force: true }); } catch {}
  }
}

function prepareStage({ manifest, moduleFile, targetStat }) {
  const token = `${Date.now()}-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
  const stage = {
    module: path.join(manifest.targetDir, `.${moduleFile}.stage-${token}`),
    signature: path.join(manifest.targetDir, `.${SIGNATURE_FILE}.stage-${token}`),
  };
  try {
    fs.copyFileSync(manifest.modulePath, stage.module, fs.constants.COPYFILE_EXCL);
    fs.copyFileSync(manifest.signaturePath, stage.signature, fs.constants.COPYFILE_EXCL);
    if (process.platform !== "win32") {
      fs.chownSync(stage.module, targetStat.uid, targetStat.gid);
      fs.chownSync(stage.signature, targetStat.uid, targetStat.gid);
    }
    fs.chmodSync(stage.module, 0o755);
    fs.chmodSync(stage.signature, 0o644);
    flushFile(stage.module);
    flushFile(stage.signature);
    return stage;
  } catch (error) {
    cleanupStage(stage);
    throw error;
  }
}

function pathPresent(target) {
  try {
    fs.lstatSync(target);
    return true;
  } catch (error) {
    if (error && typeof error === "object" && error.code === "ENOENT") return false;
    throw error;
  }
}

function moveIfExists(source, target) {
  if (!pathPresent(source)) return false;
  assertRegularFile(source, "existing installed file");
  fs.renameSync(source, target);
  return true;
}

function restoreBackup({ targetModule, targetSignature, backupDir, backupModule, backupSignature }) {
  for (const file of [targetModule, targetSignature]) {
    try { if (pathPresent(file)) fs.rmSync(file, { force: true }); } catch {}
  }
  if (pathPresent(backupModule)) fs.renameSync(backupModule, targetModule);
  if (pathPresent(backupSignature)) fs.renameSync(backupSignature, targetSignature);
  if (backupDir) {
    try {
      if (pathPresent(backupDir) && fs.readdirSync(backupDir).length === 0) fs.rmdirSync(backupDir);
    } catch {}
  }
}

function pruneOlderBackups(targetDir, keepBackupName) {
  try {
    for (const entry of fs.readdirSync(targetDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith(BACKUP_PREFIX)) continue;
      if (keepBackupName && entry.name === keepBackupName) continue;
      const full = path.join(targetDir, entry.name);
      try {
        if (!fs.lstatSync(full).isSymbolicLink()) fs.rmSync(full, { recursive: true, force: true });
      } catch {}
    }
  } catch {}
}

function writeReportAtomically(reportPath, output) {
  const report = path.resolve(reportPath);
  const parent = path.dirname(report);
  const dirStat = assertExistingDirectory(parent, "report directory");
  assertNotSymlinkLeaf(report, "install report");
  const temp = path.join(parent, `.install-report.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`);
  const noFollow = typeof fs.constants.O_NOFOLLOW === "number" ? fs.constants.O_NOFOLLOW : 0;
  const fd = fs.openSync(temp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | noFollow, 0o644);
  try {
    fs.writeFileSync(fd, `${output}\n`, "utf8");
    try { fs.fsyncSync(fd); } catch {}
    if (process.platform !== "win32") {
      try { fs.fchmodSync(fd, 0o644); } catch {}
      if (typeof process.getuid === "function" && process.getuid() === 0) {
        fs.fchownSync(fd, dirStat.uid, dirStat.gid);
      }
    }
  } catch (error) {
    try { fs.closeSync(fd); } catch {}
    try { fs.rmSync(temp, { force: true }); } catch {}
    throw error;
  }
  fs.closeSync(fd);
  try {
    assertNotSymlinkLeaf(report, "install report");
    fs.renameSync(temp, report);
  } catch (error) {
    try { fs.rmSync(temp, { force: true }); } catch {}
    throw error;
  }
}

export function installFromManifest(manifest, {
  resolveConfig = defaultResolveConfig,
  readPublicKey = defaultReadPublicKey,
  verifyModuleFile = defaultVerifyModuleFile,
  isPixInsightClosed = defaultIsPixInsightClosed,
  fault,
} = {}) {
  const cfg = resolveConfig();
  const { moduleFile } = validateInstallManifest(manifest, cfg);
  assertRegularFile(manifest.modulePath, "module source");
  assertRegularFile(manifest.signaturePath, "signature source");
  assertRegularFile(manifest.publicKeyFile, "public key source");
  const targetStat = assertExistingDirectory(manifest.targetDir, "PixInsight module directory");
  if (!isPixInsightClosed({ platform: cfg.platform ?? process.platform }))
    throw new Error("PixInsight must be closed before installing Bifrost");

  const publicKey = readPublicKey(manifest.publicKeyFile);
  if (publicKey.developerId !== manifest.developerId) throw new Error("Public signing identity does not match install manifest");
  if (sha256(manifest.publicKeyFile) !== manifest.publicKeySha256) throw new Error("Public key SHA256 does not match parent preflight");
  if (sha256(manifest.modulePath) !== manifest.moduleSha256) throw new Error("Module SHA256 does not match parent preflight");
  if (sha256(manifest.signaturePath) !== manifest.signatureSha256) throw new Error("Signature SHA256 does not match parent preflight");
  if (!verifyModuleFile(manifest.modulePath, manifest.signaturePath, publicKey))
    throw new Error("Bifrost module signature verification failed");

  const targetModule = path.join(manifest.targetDir, moduleFile);
  const targetSignature = path.join(manifest.targetDir, SIGNATURE_FILE);
  if (path.basename(targetModule) !== moduleFile || path.basename(targetSignature) !== SIGNATURE_FILE)
    throw new Error("Invalid Bifrost target basename");

  // Reject even dangling symlinks before creating staging files or touching the target directory.
  assertNotSymlinkLeaf(targetModule, "installed module target");
  assertNotSymlinkLeaf(targetSignature, "installed signature target");

  // Create the backup directory only when rollback is actually needed, avoiding empty directories in the PixInsight directory.
  const hadInstalled = pathPresent(targetModule) || pathPresent(targetSignature);
  let backupDir = null;
  const backupToken = `${BACKUP_PREFIX}${Date.now()}-${process.pid}`;
  const backupModule = path.join(manifest.targetDir, backupToken, moduleFile);
  const backupSignature = path.join(manifest.targetDir, backupToken, SIGNATURE_FILE);
  const stage = prepareStage({ manifest, moduleFile, targetStat });
  let committedModule = false;
  let installedModuleSha256 = "";
  let installedSignatureSha256 = "";
  try {
    if (hadInstalled) {
      backupDir = path.join(manifest.targetDir, backupToken);
      fs.mkdirSync(backupDir, { mode: 0o700 });
      if (process.platform !== "win32") fs.chownSync(backupDir, targetStat.uid, targetStat.gid);
    }
    moveIfExists(targetModule, backupModule);
    moveIfExists(targetSignature, backupSignature);
    flushDirectory(manifest.targetDir);
    fault?.("afterBackup");
    fs.renameSync(stage.module, targetModule);
    committedModule = true;
    flushDirectory(manifest.targetDir);
    fault?.("afterRenameModule");
    fs.renameSync(stage.signature, targetSignature);
    flushDirectory(manifest.targetDir);
    fault?.("afterRenameSignature");

    // Verify installed bytes and Ed25519 signature inside the rollback guard so corruption automatically restores the backup.
    installedModuleSha256 = sha256(targetModule);
    installedSignatureSha256 = sha256(targetSignature);
    if (installedModuleSha256 !== manifest.moduleSha256 || installedSignatureSha256 !== manifest.signatureSha256)
      throw new Error("Installed Bifrost bytes do not match preflight SHA256");
    if (!verifyModuleFile(targetModule, targetSignature, publicKey))
      throw new Error("Installed Bifrost module signature verification failed");
  } catch (error) {
    cleanupStage(stage);
    try { restoreBackup({ targetModule, targetSignature, backupDir, backupModule, backupSignature }); } catch (restoreError) {
      error.message += `; rollback failed: ${restoreError.message}`;
    }
    flushDirectory(manifest.targetDir);
    throw error;
  }
  cleanupStage(stage);
  if (backupDir && fs.readdirSync(backupDir).length === 0) {
    fs.rmdirSync(backupDir);
    backupDir = null;
  }
  // Retain at most the single most recent rollback backup so repeated upgrades never accumulate old binaries.
  pruneOlderBackups(manifest.targetDir, backupDir ? path.basename(backupDir) : null);

  return {
    installed: true,
    modulePath: targetModule,
    signaturePath: targetSignature,
    moduleSha256: installedModuleSha256,
    signatureSha256: installedSignatureSha256,
    backupDir,
    rollback: "Existing files, if any, were moved to backupDir. Two-file replacement is not claimed power-loss atomic.",
    committedModule,
  };
}

function parseArgs(argv) {
  const index = argv.indexOf("--manifest");
  if (index === -1 || !argv[index + 1]) throw new Error("Usage: install-helper.mjs --manifest <manifest.json>");
  return { manifestPath: argv[index + 1] };
}

function readManifestFile(manifestPath) {
  assertRegularFile(manifestPath, "install manifest");
  return JSON.parse(fs.readFileSync(manifestPath, "utf8"));
}

export function main(argv = process.argv.slice(2)) {
  const { manifestPath } = parseArgs(argv);
  const manifest = readManifestFile(manifestPath);
  const result = installFromManifest(manifest);
  const output = JSON.stringify(result, null, 2);
  if (manifest.reportPath) {
    const report = path.resolve(manifest.reportPath);
    if (!samePath(path.dirname(report), path.dirname(path.resolve(manifestPath))) || path.basename(report) !== "install-report.json")
      throw new Error("Refusing reportPath outside manifest directory");
    writeReportAtomically(report, output);
  }
  console.log(output);
  return result;
}

if (process.argv[1] && samePath(process.argv[1], fileURLToPath(import.meta.url))) {
  try {
    main();
  } catch (error) {
    console.error(error?.message ?? String(error));
    process.exit(1);
  }
}
