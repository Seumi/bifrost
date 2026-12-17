import { randomUUID, createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { appendFile, stat } from "node:fs/promises";
import { resolve } from "node:path";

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

/** Record an artifact receipt without claiming that a disk byte hash proves pixel-for-pixel equality with PixInsight memory. */
export async function recordArtifact(file: string, source: unknown, options: { persist?: boolean; kind: string }) {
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
      const ledgerPath = path + ".sothis.jsonl";
      await appendFile(ledgerPath, JSON.stringify(record) + "\n", { encoding: "utf8", mode: 0o600 });
      return { ...record, recorded: true, ledgerPath };
    }
    return { ...record, recorded: false };
  } catch (error) {
    // The primary artifact may already have been saved; do not let receipt failure mislead callers into re-executing.
    return { path, recorded: false, warning: "Artifact receipt unavailable: " + String(error), source };
  }
}
