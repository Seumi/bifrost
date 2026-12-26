import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
export const runtimeRoot = path.join(repoRoot, "runtime", "bifrost");

function parseDarwinSlices(spec) {
  if (!spec || !spec.trim()) {
    return [{ name: "x64", architecture: "x86_64" }, { name: "arm64", architecture: "arm64" }];
  }
  const seen = new Set();
  const slices = [];
  for (const raw of spec.split(",")) {
    const token = raw.trim().toLowerCase();
    if (!token) continue;
    const normalized = token === "x64" || token === "x86_64"
      ? { name: "x64", architecture: "x86_64" }
      : token === "arm64"
        ? { name: "arm64", architecture: "arm64" }
        : null;
    if (!normalized) throw new Error(`Unsupported macOS architecture in BIFROST_DARWIN_ARCHES: ${raw}`);
    if (!seen.has(normalized.architecture)) {
      seen.add(normalized.architecture);
      slices.push(normalized);
    }
  }
  if (slices.length === 0) throw new Error("BIFROST_DARWIN_ARCHES must specify at least one architecture");
  return slices;
}

/** Path resolution accepts injectable platform and file-existence probes so all three platform branches can be tested independently of the host machine. */
export function resolveConfig({ env = process.env, platform = process.platform, arch = process.arch, home = os.homedir(), exists = fs.existsSync } = {}) {
  if (!["win32", "linux", "darwin"].includes(platform))
    throw new Error(`Unsupported build platform: ${platform}`);
  const p = platform === "win32" ? path.win32 : path.posix;
  const first = (values) => values.find((value) => value && exists(value)) ?? values.find(Boolean);
  const rootCandidates = platform === "win32"
    ? [env.ProgramW6432, env.ProgramFiles, "C:\\Program Files"].filter(Boolean).map((base) => p.join(base, "PixInsight"))
    : platform === "darwin" ? ["/Applications/PixInsight"] : ["/opt/PixInsight", "/usr/local/PixInsight"];
  const piRoot = env.PI_ROOT || first(rootCandidates);
  const pclOutput = env.PCL_BUILD_OUT || p.join(home, "pcl-build");
  const libraryRoot = env.PCLLIBDIR || p.join(pclOutput, "lib");
  const buildRoot = env.BIFROST_BUILD_DIR || p.join(runtimeRoot, "build");
  const extension = platform === "win32" ? ".dll" : platform === "darwin" ? ".dylib" : ".so";
  const moduleFile = `Bifrost-pxm${extension}`;
  const libraryFile = platform === "win32" ? "PCL-pxi.lib" : "libPCL-pxi.a";
  const nativeArch = arch === "arm64" ? "arm64" : "x64";
  const slices = platform === "darwin"
    ? parseDarwinSlices(env.BIFROST_DARWIN_ARCHES)
    : [{ name: "native", architecture: nativeArch }];
  return {
    platform, piRoot, runtimeRoot, buildRoot, moduleFile,
    modulePath: p.join(buildRoot, moduleFile),
    signaturePath: p.join(buildRoot, "Bifrost-pxm.xsgn"),
    publicKeyFile: env.BIFROST_SIGN_PUBLIC_FILE || p.join(buildRoot, "Bifrost-pxm.public-key.json"),
    signKeyFile: env.PI_SIGN_KEY_FILE || p.join(home, ".bifrost", "signing", "key.json"),
    piModuleDir: env.PI_BIN || (platform === "darwin" ? first([p.join(piRoot, "MacOS"), p.join(piRoot, "bin")]) : p.join(piRoot, "bin")),
    piExecutable: env.PI_EXE || env.PIXINSIGHT_EXE || (platform === "darwin" ? p.join(piRoot, "PixInsight.app", "Contents", "MacOS", "PixInsight")
      : platform === "win32" ? p.join(piRoot, "bin", "PixInsight.exe") : first([p.join(piRoot, "bin", "PixInsight.sh"), p.join(piRoot, "bin", "PixInsight")])),
    spoolHome: env.BIFROST_HOME || env.SOTHIS_BIFROST_HOME || p.join(home, ".bifrost"),
    generatedRoot: p.join(buildRoot, "generated"),
    includeRoot: env.PCLINCDIR || p.join(piRoot, "include"),
    libraryFile, libraryRoot,
    slices: slices.map((slice) => ({ ...slice,
      libraryRoot: platform === "darwin" ? p.join(libraryRoot, slice.name) : libraryRoot,
      buildRoot: p.join(buildRoot, slice.name),
    })),
    cmake: env.CMAKE || "cmake",
    deploymentTarget: env.MACOSX_DEPLOYMENT_TARGET || "14",
  };
}
