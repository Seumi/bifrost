import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import {
  packageBuiltModule,
  platformReleaseTag,
  renderInstallGuide,
} from "../../tooling/bifrost/package-release.mjs";

test("platformReleaseTag maps supported platforms deterministically", () => {
  assert.equal(platformReleaseTag("win32", "x64"), "windows-x64");
  assert.equal(platformReleaseTag("darwin", "arm64"), "macos-universal");
  assert.equal(platformReleaseTag("linux", "x64"), "linux-x64");
  assert.equal(platformReleaseTag("linux", "arm64"), "linux-arm64");
  assert.throws(() => platformReleaseTag("freebsd"), /Unsupported release platform/);
});

test("renderInstallGuide includes OS-specific install paths and Local Signing Identity steps", () => {
  const win = renderInstallGuide({
    platform: "win32",
    moduleFile: "Bifrost-pxm.dll",
    version: "0.2.0.5",
    binarySha256: "abc123",
  });
  assert.match(win, /Local Signing Identity/);
  assert.match(win, /CodeSign/);
  assert.match(win, /C:\\Program Files\\PixInsight\\bin\\/);
  assert.doesNotMatch(win, /xattr -dr/);

  const mac = renderInstallGuide({
    platform: "darwin",
    moduleFile: "Bifrost-pxm.dylib",
    version: "0.2.0.5",
    binarySha256: "def456",
  });
  assert.match(mac, /xattr -dr com\.apple\.quarantine/);
  assert.match(mac, /\/Applications\/PixInsight\/MacOS\//);

  const linux = renderInstallGuide({
    platform: "linux",
    moduleFile: "Bifrost-pxm.so",
    version: "0.2.0.5",
    binarySha256: "789abc",
  });
  assert.match(linux, /\/opt\/PixInsight\/bin\//);
});

test("packageBuiltModule stages binary, SHA256SUMS, INSTALL.txt and ad-hoc signs macOS before hashing", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bifrost-pkg-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const buildRoot = path.join(tmp, "build");
  fs.mkdirSync(buildRoot, { recursive: true });
  const modulePath = path.join(buildRoot, "Bifrost-pxm.dylib");
  fs.writeFileSync(modulePath, "original-dylib-bytes");
  fs.writeFileSync(
    path.join(buildRoot, "build-info.json"),
    JSON.stringify({
      moduleFile: "Bifrost-pxm.dylib",
      version: "0.2.0.5",
      sourceDigest: "ignored-when-verifySource-false",
      binarySha256: "stale",
    }),
  );

  const commands = [];
  const res = packageBuiltModule({
    config: {
      platform: "darwin",
      buildRoot,
      moduleFile: "Bifrost-pxm.dylib",
      modulePath,
    },
    outDir: path.join(tmp, "release"),
    verifySource: false,
    run: (cmd, args) => {
      commands.push([cmd, ...args]);
      // Simulate Apple codesign mutating binary bytes prior to SHA-256 capture
      fs.appendFileSync(modulePath, "-adhoc-signed");
    },
  });

  assert.equal(commands.length, 1);
  assert.deepEqual(commands[0], ["codesign", "--force", "--sign", "-", modulePath]);

  const expectedHash = crypto
    .createHash("sha256")
    .update("original-dylib-bytes-adhoc-signed")
    .digest("hex");
  assert.equal(res.binarySha256, expectedHash);
  assert.equal(res.tag, "macos-universal");

  const sums = fs.readFileSync(path.join(res.stageDir, "SHA256SUMS.txt"), "utf8");
  assert.equal(sums, `${expectedHash}  Bifrost-pxm.dylib\n`);

  const stagedInfo = JSON.parse(fs.readFileSync(path.join(res.stageDir, "build-info.json"), "utf8"));
  assert.equal(stagedInfo.binarySha256, expectedHash);

  const installTxt = fs.readFileSync(path.join(res.stageDir, "INSTALL.txt"), "utf8");
  assert.match(installTxt, new RegExp(expectedHash));
  assert.match(installTxt, /Local Signing Identity/);
});
