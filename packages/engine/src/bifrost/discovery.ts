import { createConnection } from "node:net";
import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  MINIMUM_RUNTIME_VERSION,
  parseBifrostRuntime,
  type BifrostRuntime,
} from "@bifrost/contracts/bifrost";
import { instanceDescriptorPath, instanceEndpoint, resolveBifrostHome } from "./config.js";

export interface BifrostInstanceInfo {
  instanceId: number;
  endpoint: string;
  descriptorPath: string;
  live: boolean;
  pidAlive: boolean | null;
  compatible: boolean;
  runtime: BifrostRuntime | null;
  diagnostic?: string;
}

export function isVersionAtLeast(actual: string, minimum: string): boolean {
  if (!/^\d+(?:\.\d+)*$/.test(actual) || !/^\d+(?:\.\d+)*$/.test(minimum)) return false;
  const a = actual.split(".").map(Number);
  const b = minimum.split(".").map(Number);
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; ++i) {
    const left = a[i] ?? 0;
    const right = b[i] ?? 0;
    if (left !== right) return left > right;
  }
  return true;
}

export function isPidAlive(pid: number): boolean | null {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ESRCH") return false;
    if (code === "EPERM") return true;
    return null;
  }
}

export async function readDescriptorEndpoint(descriptorPath: string): Promise<string | null> {
  try {
    const stat = await lstat(descriptorPath);
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    const parsed = JSON.parse(await readFile(descriptorPath, "utf8")) as Record<string, unknown>;
    return typeof parsed.endpoint === "string" && parsed.endpoint.length > 0 ? parsed.endpoint : null;
  } catch {
    return null;
  }
}

/** Connect to a Bifrost IPC endpoint, read its immediate `hello` handshake, and disconnect cleanly. */
export function probeBifrostEndpoint(
  endpoint: string,
  timeoutMs = 500,
): Promise<{ live: boolean; runtime: BifrostRuntime | null; diagnostic?: string }> {
  return new Promise((resolve) => {
    let settled = false;
    let buffer = "";
    const socket = createConnection(endpoint);
    const finish = (result: { live: boolean; runtime: BifrostRuntime | null; diagnostic?: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(result);
    };
    const timer = setTimeout(() => {
      finish({ live: false, runtime: null, diagnostic: `Timed out awaiting Bifrost hello handshake on ${endpoint}` });
    }, timeoutMs);
    timer.unref?.();

    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      const nl = buffer.indexOf("\n");
      if (nl === -1) {
        if (buffer.length > 1024 * 1024) {
          finish({ live: false, runtime: null, diagnostic: "Oversized hello frame from endpoint" });
        }
        return;
      }
      const line = buffer.slice(0, nl).trim();
      try {
        const parsed = JSON.parse(line) as Record<string, unknown>;
        if (parsed.type !== "hello") {
          finish({ live: false, runtime: null, diagnostic: `Expected hello handshake frame, got ${String(parsed.type ?? "unknown")}` });
          return;
        }
        const runtime = parseBifrostRuntime(parsed);
        finish({ live: runtime.state !== "stopping", runtime });
      } catch (error) {
        finish({ live: false, runtime: null, diagnostic: error instanceof Error ? error.message : String(error) });
      }
    });

    socket.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "ECONNREFUSED") {
        finish({ live: false, runtime: null });
      } else {
        finish({ live: false, runtime: null, diagnostic: error.message });
      }
    });

    socket.on("close", () => {
      if (!settled) {
        finish({ live: false, runtime: null, diagnostic: "Connection closed before hello handshake" });
      }
    });
  });
}

export async function discoverBifrostInstances(
  homeDir = resolveBifrostHome(),
  connectTimeoutMs = 500,
): Promise<BifrostInstanceInfo[]> {
  const instancesDir = join(homeDir, "instances");
  let entries;
  try {
    entries = await readdir(instancesDir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }

  const slotSet = new Set<number>();
  for (const entry of entries) {
    const match = /^([1-9]\d*)(?:\.json|\.sock)$/.exec(entry.name);
    if (match) slotSet.add(Number(match[1]));
  }
  const slots = Array.from(slotSet).sort((a, b) => a - b);

  return Promise.all(slots.map(async (instanceId): Promise<BifrostInstanceInfo> => {
    const descriptorPath = instanceDescriptorPath(homeDir, instanceId);
    const endpoint = (await readDescriptorEndpoint(descriptorPath)) ?? instanceEndpoint(homeDir, instanceId);
    const probed = await probeBifrostEndpoint(endpoint, connectTimeoutMs);
    const runtime = probed.runtime;
    const pidAlive = runtime ? isPidAlive(runtime.pid) : null;
    const compatible = runtime ? isVersionAtLeast(runtime.version, MINIMUM_RUNTIME_VERSION) : false;
    return {
      instanceId,
      endpoint,
      descriptorPath,
      live: probed.live,
      pidAlive,
      compatible,
      runtime,
      ...(probed.diagnostic ? { diagnostic: probed.diagnostic } : {}),
    };
  }));
}
