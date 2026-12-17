import { homedir } from "node:os";
import { join, resolve } from "node:path";

export interface BifrostClientConfig {
  homeDir: string;
  instanceId: number;
  connectTimeoutMs: number;
  defaultTimeoutMs: number;
}

function positiveInteger(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const trimmed = value.trim();
  if (!/^[1-9]\d*$/.test(trimmed)) return fallback;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function expandHome(raw: string, userHome: string): string {
  if (raw === "~") return userHome;
  if (raw.startsWith("~/") || raw.startsWith("~\\")) return join(userHome, raw.slice(2));
  return raw;
}

function hexFnv1a64(input: string): string {
  let hash = 14695981039346656037n;
  const prime = 1099511628211n;
  const mask = 0xffffffffffffffffn;
  for (const byte of Buffer.from(input, "utf8")) {
    hash ^= BigInt(byte);
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, "0");
}

export function resolveBifrostHome(
  env: NodeJS.ProcessEnv = process.env,
  userHome = homedir(),
): string {
  // Prefer BIFROST_HOME, falling back to legacy SOTHIS_BIFROST_HOME, then ~/.bifrost.
  const configured = env.BIFROST_HOME || env.SOTHIS_BIFROST_HOME;
  if (!configured) return join(userHome, ".bifrost");
  return resolve(expandHome(configured.trim(), userHome));
}

export function resolveBifrostInstance(env: NodeJS.ProcessEnv = process.env): number {
  return positiveInteger(env.BIFROST_INSTANCE || env.SOTHIS_BIFROST_INSTANCE, 1);
}

export function resolveBifrostConfig(
  env: NodeJS.ProcessEnv = process.env,
): BifrostClientConfig {
  return {
    homeDir: resolveBifrostHome(env),
    instanceId: resolveBifrostInstance(env),
    connectTimeoutMs: positiveInteger(env.BIFROST_CONNECT_TIMEOUT_MS, 2_000),
    // Default 150s, below the typical 180s MCP host hard disconnect cutoff so callers still receive the requestId.
    defaultTimeoutMs: positiveInteger(env.BIFROST_TIMEOUT_MS || env.SOTHIS_BIFROST_TIMEOUT_MS, 150_000),
  };
}

export function instanceDescriptorPath(homeDir: string, instanceId: number): string {
  if (!Number.isSafeInteger(instanceId) || instanceId < 1)
    throw new Error(`Invalid Bifrost instance: ${instanceId}`);
  return resolve(homeDir, "instances", `${instanceId}.json`);
}

export function instanceEndpoint(
  homeDir: string,
  instanceId: number,
  platform: NodeJS.Platform = process.platform,
): string {
  if (!Number.isSafeInteger(instanceId) || instanceId < 1)
    throw new Error(`Invalid Bifrost instance: ${instanceId}`);
  const instancesDir = resolve(homeDir, "instances");
  if (platform === "win32") {
    return `\\\\.\\pipe\\bifrost-${hexFnv1a64(instancesDir)}-${instanceId}`;
  }
  const candidate = resolve(instancesDir, `${instanceId}.sock`);
  // Match C++ IpcServer's sun_path fallback for long temp directories on macOS/Linux.
  if (Buffer.byteLength(candidate, "utf8") > 103) {
    return `/tmp/bf-${hexFnv1a64(instancesDir)}-${instanceId}.sock`;
  }
  return candidate;
}
