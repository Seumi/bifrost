// Root package tests cover MCP, integration, and Bifrost Node behavior; the C++ core is tested via bifrost:test.
// Enumerate test files in Node instead of shell globs for consistent behavior across Windows, macOS, and Linux.
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

async function discover(directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory() && !["node_modules", "build", ".git"].includes(entry.name))
      files.push(...await discover(path));
    else if (entry.isFile() && entry.name.endsWith(".test.mjs"))
      files.push(path);
  }
  return files;
}
const files = (await Promise.all(["../../tests/"].map(directory =>
  discover(fileURLToPath(new URL(directory, import.meta.url)))
))).flat().sort();
if (files.length === 0) throw new Error("No root package tests found");
const result = spawnSync(process.execPath, ["--test", ...files], { stdio: "inherit" });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
