import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveBifrostHome } from "./config.js";

export interface SirilRuntimeConfig {
  homeDir: string;
  instanceId?: number;
  autoSpawnCli: boolean;
  cliSlot: number;
  connectTimeoutMs: number;
  defaultTimeoutMs: number;
  sirilCliPath: string | null;
  sirilGuiPath: string | null;
  bridgeScriptPath: string;
  workingDirectory?: string;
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

export function resolveSirilHome(
  env: NodeJS.ProcessEnv = process.env,
  userHome = homedir(),
): string {
  const configured = env.BIFROST_SIRIL_HOME?.trim();
  if (configured) return resolve(expandHome(configured, userHome));
  return join(resolveBifrostHome(env, userHome), "siril");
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

export function findSirilCliPath(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const configured = env.BIFROST_SIRIL_CLI?.trim();
  if (configured && existsSync(configured)) return resolve(configured);

  const candidates: string[] = [];
  if (platform === "darwin") {
    candidates.push(
      "/Applications/Siril.app/Contents/MacOS/siril-cli",
      join(homedir(), "Applications/Siril.app/Contents/MacOS/siril-cli"),
      "/opt/homebrew/bin/siril-cli",
      "/usr/local/bin/siril-cli",
    );
  } else if (platform === "win32") {
    const programFiles = env.ProgramFiles ?? "C:\\Program Files";
    const programFilesX86 = env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)";
    candidates.push(
      join(programFiles, "Siril", "bin", "siril-cli.exe"),
      join(programFilesX86, "Siril", "bin", "siril-cli.exe"),
    );
  } else {
    candidates.push(
      "/usr/bin/siril-cli",
      "/usr/local/bin/siril-cli",
      "/app/bin/siril-cli",
    );
  }

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return findInPath(platform === "win32" ? ["siril-cli.exe", "siril-cli"] : ["siril-cli"], env);
}

export function findSirilGuiPath(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const configured = env.BIFROST_SIRIL_GUI?.trim();
  if (configured && existsSync(configured)) return resolve(configured);

  const candidates: string[] = [];
  if (platform === "darwin") {
    candidates.push(
      "/Applications/Siril.app/Contents/MacOS/Siril",
      join(homedir(), "Applications/Siril.app/Contents/MacOS/Siril"),
    );
  } else if (platform === "win32") {
    const programFiles = env.ProgramFiles ?? "C:\\Program Files";
    candidates.push(join(programFiles, "Siril", "bin", "siril.exe"));
  } else {
    candidates.push("/usr/bin/siril", "/usr/local/bin/siril");
  }
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return findInPath(platform === "win32" ? ["siril.exe", "siril"] : ["siril"], env);
}

export function resolveSirilUserScriptsDir(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  userHome = homedir(),
): string {
  const override = env.BIFROST_SIRIL_SCRIPTS_DIR?.trim();
  if (override) return resolve(expandHome(override, userHome));
  if (platform === "darwin") {
    return join(userHome, "Library", "Application Support", "org.siril.Siril", "scripts");
  }
  if (platform === "win32") {
    const localAppData = env.LOCALAPPDATA ?? join(userHome, "AppData", "Local");
    return join(localAppData, "siril", "scripts");
  }
  const xdgData = env.XDG_DATA_HOME ?? join(userHome, ".local", "share");
  return join(xdgData, "siril", "scripts");
}

export function resolveSirilBridgeScriptPath(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.BIFROST_SIRIL_BRIDGE?.trim();
  if (override) return resolve(override);

  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    // Packaged npm / built bundle (build/chunks/* or build/bifrost/* -> ../runtime/siril/...)
    resolve(here, "../runtime/siril/bifrost_siril_bridge.py"),
    resolve(here, "../../runtime/siril/bifrost_siril_bridge.py"),
    // Source workspace (packages/engine/src/bifrost -> ../../../../runtime/siril/...)
    resolve(here, "../../../../runtime/siril/bifrost_siril_bridge.py"),
    resolve(process.cwd(), "runtime/siril/bifrost_siril_bridge.py"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return candidates[0]!;
}

export function resolveSirilConfig(env: NodeJS.ProcessEnv = process.env): SirilRuntimeConfig {
  const autoSpawnEnv = env.BIFROST_SIRIL_AUTO_SPAWN?.trim().toLowerCase();
  const autoSpawnCli = autoSpawnEnv !== "0" && autoSpawnEnv !== "false" && autoSpawnEnv !== "no";
  const wd = env.BIFROST_SIRIL_WD?.trim();
  return {
    homeDir: resolveSirilHome(env),
    instanceId: positiveInteger(env.BIFROST_SIRIL_INSTANCE),
    autoSpawnCli,
    cliSlot: positiveInteger(env.BIFROST_SIRIL_CLI_SLOT) ?? 101,
    connectTimeoutMs: positiveInteger(env.BIFROST_CONNECT_TIMEOUT_MS) ?? 2_000,
    defaultTimeoutMs: positiveInteger(env.BIFROST_SIRIL_TIMEOUT_MS ?? env.BIFROST_TIMEOUT_MS) ?? 150_000,
    sirilCliPath: findSirilCliPath(env),
    sirilGuiPath: findSirilGuiPath(env),
    bridgeScriptPath: resolveSirilBridgeScriptPath(env),
    ...(wd ? { workingDirectory: resolve(expandHome(wd, homedir())) } : {}),
  };
}
