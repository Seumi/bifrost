import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { resolveConfig } from "./config.mjs";
import { buildEnvironment, prepareBuildDirectory, run } from "./toolchain.mjs";
import { generateBundle } from "./bundle.mjs";
import { checkVersion, versionString } from "./version.mjs";

export function testCore(config = resolveConfig()) {
  const env = buildEnvironment(config);
  const output = path.join(config.buildRoot, "core-tests");
  prepareBuildDirectory(config.runtimeRoot, output);
  run(config.cmake, ["-S", config.runtimeRoot, "-B", output, "-DCMAKE_BUILD_TYPE=Release",
    "-DBIFROST_BUILD_MODULE=OFF", "-DBIFROST_BUILD_TESTS=ON",
    ...(config.platform === "win32" ? ["-G", "Ninja"] : [])], { env });
  run(config.cmake, ["--build", output, "--config", "Release"], { env });
  // Execute via the target path directly so ctest does not need to be on PATH.
  const test = path.join(output, config.platform === "win32" ? "bifrost_core_tests.exe" : "bifrost_core_tests");
  run(test, [], { env });
}

export async function buildModule(config = resolveConfig()) {
  const scripts = await generateBundle(config);
  const env = buildEnvironment(config);
  if (!fs.existsSync(path.join(config.includeRoot, "pcl", "MetaModule.h")))
    throw new Error("Official PCL SDK not found; configure PI_ROOT or PCLINCDIR");
  for (const slice of config.slices) {
    const library = path.join(slice.libraryRoot, config.libraryFile);
    if (!fs.existsSync(library)) throw new Error(`PCL library missing: ${library}; configure PCLLIBDIR or PCL_BUILD_OUT`);
    prepareBuildDirectory(config.runtimeRoot, slice.buildRoot);
    const args = ["-S", config.runtimeRoot, "-B", slice.buildRoot,
      "-DCMAKE_BUILD_TYPE=Release", "-DBIFROST_BUILD_MODULE=ON", "-DBIFROST_BUILD_TESTS=OFF",
      `-DPCLINCDIR=${config.includeRoot}`, `-DPCLLIBDIR=${slice.libraryRoot}`,
      `-DBIFROST_GENERATED_DIR=${config.generatedRoot}`];
    if (config.platform === "darwin") args.push(`-DCMAKE_OSX_ARCHITECTURES=${slice.architecture}`, `-DCMAKE_OSX_DEPLOYMENT_TARGET=${config.deploymentTarget}`);
    if (config.platform === "win32") args.push("-G", "Ninja");
    run(config.cmake, args, { env });
    run(config.cmake, ["--build", slice.buildRoot, "--config", "Release"], { env });
  }
  if (config.platform === "darwin" && config.slices.length > 1) {
    run("lipo", ["-create", ...config.slices.map((slice) => path.join(slice.buildRoot, config.moduleFile)), "-output", config.modulePath], { env });
  } else {
    fs.copyFileSync(path.join(config.slices[0].buildRoot, config.moduleFile), config.modulePath);
  }
  if (!fs.existsSync(config.modulePath)) throw new Error("Build did not produce the module");
  const version = checkVersion();
  fs.writeFileSync(path.join(config.buildRoot, "build-info.json"), JSON.stringify({
    moduleFile: config.moduleFile, version: versionString(version.manifest), sourceDigest: version.digest,
    binarySha256: crypto.createHash("sha256").update(fs.readFileSync(config.modulePath)).digest("hex"),
    protocol: scripts.protocolId, operations: scripts.operationNames,
    architectures: config.slices.map((slice) => slice.architecture)
  }, null, 2) + "\n");
  console.log(`Bifrost module: ${config.modulePath}`);
  console.log(`Protocol ${scripts.protocolId}; ${scripts.operationNames.length} operations. No signing, installation or PixInsight launch performed.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.includes("--core-test")) testCore();
    else await buildModule();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
