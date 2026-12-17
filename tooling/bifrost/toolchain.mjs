import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { repoRoot } from "./config.mjs";

export function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: repoRoot, stdio: "inherit", shell: false, ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${path.basename(command)} exited with ${result.status}`);
}

export function parseEnvironment(source, initial = {}) {
  const env = { ...initial };
  for (const line of source.split(/\r?\n/)) {
    const separator = line.indexOf("=");
    if (separator > 0) {
      const key = line.slice(0, separator);
      const existing = Object.keys(env).find((name) => name.toLowerCase() === key.toLowerCase());
      if (existing && existing !== key) delete env[existing];
      env[key] = line.slice(separator + 1);
    }
  }
  return env;
}

/** Run official Visual Studio initialization on Windows only; do not generate platform shell scripts or print environment credentials. */
export function buildEnvironment(config, input = process.env) {
  if (config.platform !== "win32") return { ...input };
  let installation = input.VS;
  if (!installation && !input.VCVARS) {
    const base = input["ProgramFiles(x86)"] || input.ProgramFiles || "C:\\Program Files (x86)";
    const locator = path.win32.join(base, "Microsoft Visual Studio", "Installer", "vswhere.exe");
    if (fs.existsSync(locator)) {
      const found = spawnSync(locator, ["-latest", "-products", "*", "-requires", "Microsoft.VisualStudio.Component.VC.Tools.x86.x64", "-property", "installationPath"], { encoding: "utf8" });
      if (found.status === 0) installation = found.stdout.trim();
    }
  }
  let env = { ...input };
  if (!input.VCINSTALLDIR) {
    const script = input.VCVARS || (installation && path.win32.join(installation, "VC", "Auxiliary", "Build", "vcvars64.bat"));
    if (!script || !fs.existsSync(script)) throw new Error("MSVC x64 toolchain not found; configure VCVARS or enter a Developer Command Prompt");
    const marker = "BIFROST_ENV_READY";
    const result = spawnSync(input.ComSpec || "cmd.exe", ["/d", "/s", "/c", `"call \"${script}\" >nul && echo ${marker} && set"`], {
      encoding: "utf8", windowsVerbatimArguments: true,
    });
    if (result.status !== 0 || !result.stdout?.includes(marker)) throw new Error("MSVC environment initialization failed");
    env = parseEnvironment(result.stdout.slice(result.stdout.indexOf(marker) + marker.length), env);
  }
  if (installation) {
    const cmakeRoot = path.win32.join(installation, "Common7", "IDE", "CommonExtensions", "Microsoft", "CMake");
    const additions = [path.win32.join(cmakeRoot, "CMake", "bin"), path.win32.join(cmakeRoot, "Ninja")].filter(fs.existsSync);
    const key = Object.keys(env).find((name) => name.toLowerCase() === "path") || "PATH";
    env[key] = [...additions, env[key] || ""].join(path.delimiter);
  }
  return env;
}

export function prepareBuildDirectory(source, output) {
  const cache = path.join(output, "CMakeCache.txt");
  if (!fs.existsSync(cache)) return;
  const cached = fs.readFileSync(cache, "utf8").match(/^CMAKE_HOME_DIRECTORY:INTERNAL=(.*)$/m)?.[1]?.trim();
  if (cached && path.resolve(cached) !== path.resolve(source)) {
    fs.rmSync(cache);
    fs.rmSync(path.join(output, "CMakeFiles"), { recursive: true, force: true });
  }
}
