import { randomUUID, createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { appendFile, mkdir, stat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { resolveBifrostHome } from "../bifrost/config.js";

const writes = new Map<string, Promise<void>>();

/** Within a single MCP process, serialize writes and receipt generation for the same path as an atomic sequence. */
export async function withArtifactWrite<T>(file: string, operation: () => Promise<T>): Promise<T> {
  const key = resolve(file), previous = writes.get(key);
  const running = (previous ?? Promise.resolve()).then(operation);
  const settled = running.then(() => {}, () => {});
  writes.set(key, settled);
  try { return await running; }
  finally { if (writes.get(key) === settled) writes.delete(key); }
}

/** Resolve the centralized ledger path under ~/.bifrost/ledgers/ so export folders stay 100% clean. */
export function resolveLedgerPath(
  file: string,
  env: NodeJS.ProcessEnv = process.env,
  sidecar = false,
): string {
  const absPath = resolve(file);
  if (sidecar || env.BIFROST_LEGACY_SIDECAR_LEDGER === "1") {
    return `${absPath}.sothis.jsonl`;
  }
  const ledgerRoot = env.BIFROST_LEDGER_DIR?.trim()
    ? resolve(env.BIFROST_LEDGER_DIR.trim())
    : join(resolveBifrostHome(env), "ledgers");
  const hash = createHash("sha256").update(absPath).digest("hex").slice(0, 16);
  const safeBase = basename(absPath).replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 64) || "artifact";
  return join(ledgerRoot, `${safeBase}.${hash}.jsonl`);
}

/** Record an artifact receipt without claiming that a disk byte hash proves pixel-for-pixel equality with PixInsight memory. */
export async function recordArtifact(
  file: string,
  source: unknown,
  options: { persist?: boolean; kind: string; sidecar?: boolean },
) {
  const path = resolve(file);
  try {
    const info = await stat(path);
    if (!info.isFile()) throw new Error("Artifact is not a regular file");
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(path)) hash.update(chunk);
    const after = await stat(path);
    if (after.size !== info.size || after.mtimeMs !== info.mtimeMs || after.ctimeMs !== info.ctimeMs)
      throw new Error("Artifact changed while computing its receipt");
    const record = { artifactId: randomUUID(), kind: options.kind, path, createdAt: new Date().toISOString(),
      bytes: info.size, sha256: hash.digest("hex"), source, pixelEqualityChecked: false };
    if (options.persist !== false) {
      const ledgerPath = resolveLedgerPath(path, process.env, Boolean(options.sidecar));
      const dir = ledgerPath.slice(0, Math.max(0, ledgerPath.lastIndexOf(process.platform === "win32" ? "\\" : "/")));
      if (dir) await mkdir(dir, { recursive: true });
      await appendFile(ledgerPath, JSON.stringify(record) + "\n", { encoding: "utf8", mode: 0o600 });
      return { ...record, recorded: true, ledgerPath };
    }
    return { ...record, recorded: false };
  } catch (error) {
    // The primary artifact may already have been saved; do not let receipt failure mislead callers into re-executing.
    return { path, recorded: false, warning: "Artifact receipt unavailable: " + String(error), source };
  }
}
