import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveBifrostHome } from "./config.js";

export interface SasproRuntimeConfig {
  homeDir: string;
  instanceId?: number;
  autoAttachGui: boolean;
  defaultSlot: number;
  connectTimeoutMs: number;
  defaultTimeoutMs: number;
  sasproBinaryPath: string | null;
  bridgeScriptPath: string;
  userScriptsDir: string;
}

function positiveInteger(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!/^[1-9]\d*$/.test(trimmed)) return undefined;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function expandHome(raw: string, userHome: string): string {
  if (raw === "~") return userHome;
  if (raw.startsWith("~/") || raw.startsWith("~\\")) return join(userHome, raw.slice(2));
  return raw;
}

function findInPath(names: string[], env: NodeJS.ProcessEnv): string | null {
  const rawPath = env.PATH ?? "";
  const sep = process.platform === "win32" ? ";" : ":";
  for (const dir of rawPath.split(sep)) {
    if (!dir) continue;
    for (const name of names) {
      const candidate = join(dir, name);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

export function resolveSasproHome(
  env: NodeJS.ProcessEnv = process.env,
  userHome = homedir(),
): string {
  const configured = env.BIFROST_SASPRO_HOME?.trim();
  if (configured) return resolve(expandHome(configured, userHome));
  return join(resolveBifrostHome(env, userHome), "saspro");
}

export function findSasproBinaryPath(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const configured = env.BIFROST_SASPRO_BIN?.trim();
  if (configured && existsSync(configured)) return resolve(configured);

  const userHome = homedir();
  const candidates: string[] = [];
  if (platform === "darwin") {
    candidates.push(
      "/Applications/SetiAstroSuitePro.app/Contents/MacOS/SetiAstroSuitePro",
      join(userHome, "Applications/SetiAstroSuitePro.app/Contents/MacOS/SetiAstroSuitePro"),
      "/Applications/Seti Astro Suite Pro.app/Contents/MacOS/SetiAstroSuitePro",
      join(userHome, "Applications/Seti Astro Suite Pro.app/Contents/MacOS/SetiAstroSuitePro"),
    );
  } else if (platform === "win32") {
    const localAppData = env.LOCALAPPDATA ?? join(userHome, "AppData", "Local");
    const programFiles = env.ProgramFiles ?? "C:\\Program Files";
    const programFilesX86 = env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)";
    candidates.push(
      join(localAppData, "Programs", "SetiAstroSuitePro", "SetiAstroSuitePro.exe"),
      join(localAppData, "Programs", "Seti Astro Suite Pro", "SetiAstroSuitePro.exe"),
      join(programFiles, "SetiAstroSuitePro", "SetiAstroSuitePro.exe"),
      join(programFiles, "Seti Astro Suite Pro", "SetiAstroSuitePro.exe"),
      join(programFilesX86, "SetiAstroSuitePro", "SetiAstroSuitePro.exe"),
    );
  } else {
    candidates.push(
      "/usr/bin/setiastrosuitepro",
      "/usr/local/bin/setiastrosuitepro",
      "/opt/setiastrosuitepro/SetiAstroSuitePro",
      join(userHome, ".local/bin/setiastrosuitepro"),
      join(userHome, "Applications/SetiAstroSuitePro"),
    );
  }

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return findInPath(
    platform === "win32"
      ? ["SetiAstroSuitePro.exe", "setiastrosuitepro.exe"]
      : ["SetiAstroSuitePro", "setiastrosuitepro"],
    env,
  );
}

export function resolveSasproUserScriptsDir(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  userHome = homedir(),
): string {
  const override = env.BIFROST_SASPRO_SCRIPTS_DIR?.trim();
  if (override) return resolve(expandHome(override, userHome));
  if (platform === "darwin") {
    return join(userHome, "Library", "Application Support", "SASpro", "scripts");
  }
  if (platform === "win32") {
    const localAppData = env.LOCALAPPDATA ?? join(userHome, "AppData", "Local");
    return join(localAppData, "SASpro", "scripts");
  }
  const xdgData = env.XDG_DATA_HOME ?? join(userHome, ".local", "share");
  return join(xdgData, "SASpro", "scripts");
}

export function resolveSasproBridgeScriptPath(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.BIFROST_SASPRO_BRIDGE?.trim();
  if (override) return resolve(override);

  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(here, "../runtime/saspro/bifrost_saspro_bridge.py"),
    resolve(here, "../../runtime/saspro/bifrost_saspro_bridge.py"),
    resolve(here, "../../../../runtime/saspro/bifrost_saspro_bridge.py"),
    resolve(process.cwd(), "runtime/saspro/bifrost_saspro_bridge.py"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return candidates[0]!;
}

export function resolveSasproConfig(env: NodeJS.ProcessEnv = process.env): SasproRuntimeConfig {
  const autoAttachEnv = env.BIFROST_SASPRO_AUTO_ATTACH?.trim().toLowerCase();
  const autoAttachGui = autoAttachEnv !== "0" && autoAttachEnv !== "false" && autoAttachEnv !== "no";
  return {
    homeDir: resolveSasproHome(env),
    instanceId: positiveInteger(env.BIFROST_SASPRO_INSTANCE),
    autoAttachGui,
    defaultSlot: positiveInteger(env.BIFROST_SASPRO_SLOT) ?? 1,
    connectTimeoutMs: positiveInteger(env.BIFROST_CONNECT_TIMEOUT_MS) ?? 2_000,
    defaultTimeoutMs: positiveInteger(env.BIFROST_SASPRO_TIMEOUT_MS ?? env.BIFROST_TIMEOUT_MS) ?? 180_000,
    sasproBinaryPath: findSasproBinaryPath(env),
    bridgeScriptPath: resolveSasproBridgeScriptPath(env),
    userScriptsDir: resolveSasproUserScriptsDir(env),
  };
}
