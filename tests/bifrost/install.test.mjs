import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { preflightInstall, buildInstallManifest } from "../../tooling/bifrost/install.mjs";
import { installFromManifest } from "../../tooling/bifrost/install-helper.mjs";
import { modulePreimage, xsgnDocument, readPublicKey, verifyModuleFile } from "../../tooling/pixinsight-signing/code.mjs";

const suffixFor = (platform = process.platform) => platform === "win32" ? ".dll" : platform === "darwin" ? ".dylib" : ".so";

function temporary(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "bifrost-install-test-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function signModule(modulePath, signaturePath, publicKeyFile, developerId = "TestDeveloper") {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  const rawPublicKey = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  const timestamp = "2026-09-30T00:00:00.000Z";
  const signature = crypto.sign(null, modulePreimage({ data: fs.readFileSync(modulePath), developerId, timestamp }), privateKey);
  fs.writeFileSync(signaturePath, xsgnDocument({ developerId, timestamp, creationTime: timestamp, signature }));
  fs.writeFileSync(publicKeyFile, JSON.stringify({ developerId, publicKeyHex: rawPublicKey.toString("hex") }, null, 2));
}

function fixture(t) {
  const root = temporary(t);
  const buildRoot = path.join(root, "build");
  const piRoot = path.join(root, "pi");
  const piModuleDir = path.join(piRoot, process.platform === "darwin" ? "MacOS" : "bin");
  fs.mkdirSync(buildRoot, { recursive: true });
  fs.mkdirSync(piModuleDir, { recursive: true });
  const moduleFile = `Bifrost-pxm${suffixFor()}`;
  const modulePath = path.join(buildRoot, moduleFile);
  const signaturePath = path.join(buildRoot, "Bifrost-pxm.xsgn");
  const publicKeyFile = path.join(buildRoot, "Bifrost-pxm.public-key.json");
  fs.writeFileSync(modulePath, Buffer.from("synthetic bifrost module\n"));
  signModule(modulePath, signaturePath, publicKeyFile);
  const cfg = {
    platform: process.platform,
    buildRoot,
    moduleFile,
    modulePath,
    signaturePath,
    publicKeyFile,
    piRoot,
    piModuleDir,
    piExecutable: path.join(piModuleDir, process.platform === "win32" ? "PixInsight.exe" : "PixInsight"),
  };
  return { root, cfg, resolveConfig: () => cfg };
}

function successfulManifest(fx) {
  const preflight = preflightInstall({ resolveConfig: fx.resolveConfig, checkProcess: () => true });
  return preflight.manifest;
}

test("preflight and helper install signed Bifrost bytes with target ownership and modes", (t) => {
  const fx = fixture(t);
  const manifest = successfulManifest(fx);
  const result = installFromManifest(manifest, { resolveConfig: fx.resolveConfig, isPixInsightClosed: () => true });
  const targetModule = path.join(fx.cfg.piModuleDir, fx.cfg.moduleFile);
  const targetSignature = path.join(fx.cfg.piModuleDir, "Bifrost-pxm.xsgn");
  assert.equal(fs.readFileSync(targetModule, "utf8"), fs.readFileSync(fx.cfg.modulePath, "utf8"));
  // First-time installs have no prior files to roll back and must not leave an empty backup directory in the PixInsight directory.
  assert.deepEqual(fs.readdirSync(fx.cfg.piModuleDir).filter((name) => name.startsWith(".bifrost-install-backup-")), []);
  assert.equal(result.moduleSha256, crypto.createHash("sha256").update(fs.readFileSync(targetModule)).digest("hex"));
  assert.equal(result.signatureSha256, crypto.createHash("sha256").update(fs.readFileSync(targetSignature)).digest("hex"));
  assert.equal(verifyModuleFile(targetModule, targetSignature, readPublicKey(fx.cfg.publicKeyFile)), true);
  if (process.platform !== "win32") {
    const dirStat = fs.statSync(fx.cfg.piModuleDir);
    const moduleStat = fs.statSync(targetModule);
    const signatureStat = fs.statSync(targetSignature);
    assert.equal(moduleStat.uid, dirStat.uid);
    assert.equal(moduleStat.gid, dirStat.gid);
    assert.equal(signatureStat.uid, dirStat.uid);
    assert.equal(signatureStat.gid, dirStat.gid);
    assert.equal(moduleStat.mode & 0o777, 0o755);
    assert.equal(signatureStat.mode & 0o777, 0o644);
  }
});

test("preflight rejects an invalid module signature and running PixInsight", (t) => {
  const fx = fixture(t);
  assert.throws(() => preflightInstall({ resolveConfig: fx.resolveConfig, checkProcess: () => false }), /PixInsight must be closed/);
  fs.appendFileSync(fx.cfg.modulePath, "tampered");
  assert.throws(() => preflightInstall({ resolveConfig: fx.resolveConfig, checkProcess: () => true }), /signature verification failed/);
});

test("helper rejects parent SHA256 mismatch after preflight", (t) => {
  const fx = fixture(t);
  const manifest = successfulManifest(fx);
  fs.appendFileSync(fx.cfg.signaturePath, "\n<!-- tampered -->\n");
  assert.throws(() => installFromManifest(manifest, { resolveConfig: fx.resolveConfig, isPixInsightClosed: () => true }), /Signature SHA256/);
});

test("helper refuses manifest path and basename deception", (t) => {
  const fx = fixture(t);
  const manifest = successfulManifest(fx);
  const otherDir = path.join(fx.root, "other-bin");
  fs.mkdirSync(otherDir);
  assert.throws(() => installFromManifest({ ...manifest, targetDir: otherDir }, { resolveConfig: fx.resolveConfig, isPixInsightClosed: () => true }), /targetDir/);
  const evilModule = path.join(fx.cfg.buildRoot, `NotBifrost${suffixFor()}`);
  fs.writeFileSync(evilModule, fs.readFileSync(fx.cfg.modulePath));
  assert.throws(() => installFromManifest({ ...manifest, modulePath: evilModule }, { resolveConfig: fx.resolveConfig, isPixInsightClosed: () => true }), /modulePath|module basename/);
  assert.throws(() => installFromManifest({ ...manifest, moduleFile: "Bifrost-pxm.bad" }, { resolveConfig: fx.resolveConfig, isPixInsightClosed: () => true }), /moduleFile/);
});

test("helper refuses a symlinked installed module left in the target directory", (t) => {
  const fx = fixture(t);
  const target = path.join(fx.cfg.piModuleDir, fx.cfg.moduleFile);
  const elsewhere = path.join(fx.root, "attacker-controlled");
  fs.writeFileSync(elsewhere, "replacement");
  try {
    fs.symlinkSync(elsewhere, target, "file");
  } catch (error) {
    t.skip(`symlink unavailable: ${error.message}`);
    return;
  }
  const manifest = successfulManifest(fx);
  assert.throws(() => installFromManifest(manifest, { resolveConfig: fx.resolveConfig, isPixInsightClosed: () => true }), /symlink/);
  assert.equal(fs.readFileSync(elsewhere, "utf8"), "replacement");
});

test("helper refuses symlink target directory components", (t) => {
  const fx = fixture(t);
  const link = path.join(fx.root, "pi-bin-link");
  try {
    fs.symlinkSync(fx.cfg.piModuleDir, link, "dir");
  } catch (error) {
    t.skip(`symlink unavailable: ${error.message}`);
    return;
  }
  const cfg = { ...fx.cfg, piModuleDir: link };
  const publicKey = readPublicKey(cfg.publicKeyFile);
  const manifest = buildInstallManifest(cfg, publicKey);
  assert.throws(() => installFromManifest(manifest, { resolveConfig: () => cfg, isPixInsightClosed: () => true }), /symlink/);
});

test("helper rechecks PixInsight is closed before privileged writes", (t) => {
  const fx = fixture(t);
  const manifest = successfulManifest(fx);
  assert.throws(() => installFromManifest(manifest, { resolveConfig: fx.resolveConfig, isPixInsightClosed: () => false }), /PixInsight must be closed/);
  assert.equal(fs.existsSync(path.join(fx.cfg.piModuleDir, fx.cfg.moduleFile)), false);
});

test("replacing an installed pair keeps a rollback copy of the previous files", (t) => {
  const fx = fixture(t);
  fs.writeFileSync(path.join(fx.cfg.piModuleDir, fx.cfg.moduleFile), "previous module");
  fs.writeFileSync(path.join(fx.cfg.piModuleDir, "Bifrost-pxm.xsgn"), "previous signature");
  const manifest = successfulManifest(fx);
  const result = installFromManifest(manifest, { resolveConfig: fx.resolveConfig, isPixInsightClosed: () => true });
  assert.equal(fs.readFileSync(result.backupDir + "/" + fx.cfg.moduleFile, "utf8"), "previous module");
  assert.equal(fs.readFileSync(result.backupDir + "/Bifrost-pxm.xsgn", "utf8"), "previous signature");
});

test("partial two-file commit failure restores the previous installed pair", (t) => {
  const fx = fixture(t);
  const targetModule = path.join(fx.cfg.piModuleDir, fx.cfg.moduleFile);
  const targetSignature = path.join(fx.cfg.piModuleDir, "Bifrost-pxm.xsgn");
  const oldModule = "old module bytes";
  const oldSignature = "old signature bytes";
  fs.writeFileSync(targetModule, oldModule);
  fs.writeFileSync(targetSignature, oldSignature);
  const manifest = successfulManifest(fx);
  assert.throws(() => installFromManifest(manifest, {
    resolveConfig: fx.resolveConfig,
    isPixInsightClosed: () => true,
    fault: (point) => { if (point === "afterRenameModule") throw new Error("injected partial commit failure"); },
  }), /injected partial commit failure/);
  assert.equal(fs.readFileSync(targetModule, "utf8"), oldModule);
  assert.equal(fs.readFileSync(targetSignature, "utf8"), oldSignature);
});

test("helper rejects dangling symlinks at target path and prunes older backup directories on upgrade", (t) => {
  const fx = fixture(t);
  const targetModule = path.join(fx.cfg.piModuleDir, fx.cfg.moduleFile);
  const missingTarget = path.join(fx.root, "non-existent-dangling-target");
  try {
    fs.symlinkSync(missingTarget, targetModule, "file");
  } catch (error) {
    t.skip(`symlink unavailable: ${error.message}`);
    return;
  }
  const manifest = successfulManifest(fx);
  assert.throws(() => installFromManifest(manifest, { resolveConfig: fx.resolveConfig, isPixInsightClosed: () => true }), /symlink/);
  fs.unlinkSync(targetModule);

  // Create two pre-existing stale backup dirs plus an existing installed pair; upgrade must keep only the newest backup.
  fs.mkdirSync(path.join(fx.cfg.piModuleDir, ".bifrost-install-backup-1-1"));
  fs.mkdirSync(path.join(fx.cfg.piModuleDir, ".bifrost-install-backup-2-2"));
  fs.writeFileSync(targetModule, "prev module");
  fs.writeFileSync(path.join(fx.cfg.piModuleDir, "Bifrost-pxm.xsgn"), "prev sig");
  const result = installFromManifest(manifest, { resolveConfig: fx.resolveConfig, isPixInsightClosed: () => true });
  const backups = fs.readdirSync(fx.cfg.piModuleDir).filter((n) => n.startsWith(".bifrost-install-backup-"));
  assert.deepEqual(backups, [path.basename(result.backupDir)]);
});

test("post-install verification failure rolls back to previous installed files", (t) => {
  const fx = fixture(t);
  const targetModule = path.join(fx.cfg.piModuleDir, fx.cfg.moduleFile);
  const targetSignature = path.join(fx.cfg.piModuleDir, "Bifrost-pxm.xsgn");
  fs.writeFileSync(targetModule, "good previous module");
  fs.writeFileSync(targetSignature, "good previous sig");
  const manifest = successfulManifest(fx);
  assert.throws(() => installFromManifest(manifest, {
    resolveConfig: fx.resolveConfig,
    isPixInsightClosed: () => true,
    fault: (point) => {
      if (point === "afterRenameSignature") fs.appendFileSync(targetModule, "corrupted-in-place");
    },
  }), /SHA256/);
  assert.equal(fs.readFileSync(targetModule, "utf8"), "good previous module");
  assert.equal(fs.readFileSync(targetSignature, "utf8"), "good previous sig");
});
