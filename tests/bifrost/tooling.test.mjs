import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveConfig } from "../../tooling/bifrost/config.mjs";
import { splitUtf8, compileScripts } from "../../tooling/bifrost/bundle.mjs";
import { parseEnvironment, prepareBuildDirectory } from "../../tooling/bifrost/toolchain.mjs";
import { sourceDigest, validateManifest, versionString } from "../../tooling/bifrost/version.mjs";

function temporary(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "bifrost-tooling-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

for (const platform of ["win32", "darwin", "linux"]) {
  test(`config derives ${platform} SDK paths without consulting current platform`, () => {
    const win = platform === "win32";
    const pi = win ? "D:\\Host\\PixInsight" : "/custom/pi";
    const home = win ? "D:\\Users\\user" : "/users/user";
    const p = win ? path.win32 : path.posix;
    const config = resolveConfig({ platform, home, env: { PI_ROOT: pi }, exists: () => false });
    assert.equal(config.includeRoot, p.join(pi, "include"));
    assert.equal(config.moduleFile, `Bifrost-pxm${win ? ".dll" : platform === "darwin" ? ".dylib" : ".so"}`);
    assert.equal(config.libraryRoot, p.join(home, "pcl-build", "lib"));
    assert.equal(config.slices.length, platform === "darwin" ? 2 : 1);
    if (platform === "darwin") {
      assert.deepEqual(config.slices.map((slice) => slice.architecture), ["x86_64", "arm64"]);
      assert.notEqual(config.slices[0].libraryRoot, config.slices[1].libraryRoot);
    }
  });
}

test("config honors SDK overrides and probes platform candidates", () => {
  const config = resolveConfig({ platform: "linux", home: "/user", env: { PCLINCDIR: "/headers", PCLLIBDIR: "/libraries" }, exists: (candidate) => candidate === "/usr/local/PixInsight" });
  assert.equal(config.piRoot, "/usr/local/PixInsight");
  assert.equal(config.includeRoot, "/headers");
  assert.equal(config.slices[0].libraryRoot, "/libraries");
  assert.throws(() => resolveConfig({ platform: "unsupported" }), /Unsupported/);

  const macX64 = resolveConfig({ platform: "darwin", home: "/user", env: { BIFROST_DARWIN_ARCHES: "x86_64" }, exists: () => false });
  assert.deepEqual(macX64.slices.map((s) => s.architecture), ["x86_64"]);
  assert.throws(() => resolveConfig({ platform: "darwin", home: "/user", env: { BIFROST_DARWIN_ARCHES: "ppc64" }, exists: () => false }), /Unsupported macOS architecture/);
});

test("UTF-8 chunks preserve code points and byte limit", () => {
  const input = "é€★🌈\\\"\n".repeat(1000);
  const chunks = splitUtf8(input, 37);
  assert.equal(chunks.join(""), input);
  assert.ok(chunks.every((chunk) => Buffer.byteLength(chunk) <= 37));
  assert.ok(chunks.every((chunk) => !chunk.includes("\uFFFD")));
  assert.throws(() => splitUtf8(input, 3), /limit/);
});

test("MSVC environment preserves equals and uses one case-insensitive PATH key", () => {
  const env = parseEnvironment("Path=C:\\Tools\r\nVALUE=a=b\r\n", { PATH: "before", KEEP: "yes" });
  assert.deepEqual(env, { KEEP: "yes", Path: "C:\\Tools", VALUE: "a=b" });
});

test("relocation resets CMake metadata without deleting staged output", (t) => {
  const root = temporary(t);
  const output = path.join(root, "build");
  fs.mkdirSync(path.join(output, "CMakeFiles"), { recursive: true });
  fs.writeFileSync(path.join(output, "CMakeCache.txt"), "CMAKE_HOME_DIRECTORY:INTERNAL=/other/source\n");
  fs.writeFileSync(path.join(output, "Bifrost-pxm.so"), "staged");
  prepareBuildDirectory(root, output);
  assert.equal(fs.existsSync(path.join(output, "CMakeCache.txt")), false);
  assert.equal(fs.readFileSync(path.join(output, "Bifrost-pxm.so"), "utf8"), "staged");
});

test("source digest is deterministic and ignores generated output and lock", (t) => {
  const root = temporary(t);
  fs.mkdirSync(path.join(root, "runtime", "bifrost", "build"), { recursive: true });
  fs.mkdirSync(path.join(root, "tooling", "bifrost"), { recursive: true });
  const source = path.join(root, "runtime", "bifrost", "source.cpp");
  fs.writeFileSync(source, "source");
  const first = sourceDigest(root);
  fs.writeFileSync(path.join(root, "runtime", "bifrost", "build", "result.bin"), "generated");
  fs.writeFileSync(path.join(root, "runtime", "bifrost", "version.lock.json"), "lock");
  assert.equal(sourceDigest(root), first);
  fs.writeFileSync(source, "changed");
  assert.notEqual(sourceDigest(root), first);
});

test("module version and date follow PCL field bounds", () => {
  const manifest = { id: "Bifrost", name: "Bifrost", author: "Seumi", license: "LicenseRef-MITNC-1.1", minimumHostVersion: "1.9.2", language: "eng", releaseDate: "2026-09-30", version: { major: 0, minor: 1, release: 0, build: 1 } };
  assert.equal(versionString(validateManifest(manifest)), "0.1.0.1");
  assert.equal(versionString(validateManifest({ ...manifest, license: "MIT" })), "0.1.0.1");
  assert.throws(() => validateManifest({ ...manifest, version: { ...manifest.version, build: 0 } }), /Module version/);
  assert.throws(() => validateManifest({ ...manifest, releaseDate: "2026-02-30" }), /release date/);
});

test("bundle publishes protocol and capabilities from actual script exports", async () => {
  const result = await compileScripts();
  assert.equal(result.protocolId, "bifrost/2");
  assert.deepEqual(result.operationNames, [
    "history.checkpoint", "history.describe", "history.list", "history.restore", "history.seek",
    "image.close", "image.describe", "image.list", "image.open", "image.save",
    "native.image.artifact_scan", "native.image.channel_regression", "native.image.color_spectrum",
    "native.image.diff_audit", "native.image.gradient", "native.image.histogram", "native.image.neutrality",
    "native.image.noise_spectrum", "native.image.psf", "native.image.render", "native.image.wcs",
    "native.process.catalog", "native.process.metadata",
    "process.describe", "process.execute", "process.validate", "runtime.describe", "script.evaluate"
  ]);
  assert.match(result.scriptHash, /^[a-f0-9]{64}$/);
});
