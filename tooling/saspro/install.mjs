#!/usr/bin/env node
// Optional helper: install Bifrost_Bridge.py into Seti Astro Suite Pro's user scripts
// directory so users can also start the bridge manually from SASpro's Scripts menu.
// (Note: Bifrost attaches automatically via `SetiAstroSuitePro --run-script` with zero setup!)
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const bridgePath = path.join(repo, "runtime", "saspro", "bifrost_saspro_bridge.py");
const templatePath = path.join(repo, "runtime", "saspro", "Bifrost_Bridge.py");

function resolveScriptsDir() {
  if (process.env.BIFROST_SASPRO_SCRIPTS_DIR?.trim()) {
    return path.resolve(process.env.BIFROST_SASPRO_SCRIPTS_DIR.trim());
  }
  const home = os.homedir();
  if (process.platform === "darwin") {
    return path.join(home, "Library", "Application Support", "SASpro", "scripts");
  }
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA ?? path.join(home, "AppData", "Local");
    return path.join(localAppData, "SASpro", "scripts");
  }
  const xdg = process.env.XDG_DATA_HOME ?? path.join(home, ".local", "share");
  return path.join(xdg, "SASpro", "scripts");
}

const scriptsDir = resolveScriptsDir();
const destPath = path.join(scriptsDir, "Bifrost_Bridge.py");
const template = await fs.readFile(templatePath, "utf8");
const rendered = template.replace("__BIFROST_SASPRO_BRIDGE_PATH__", bridgePath.replace(/\\/g, "\\\\"));

await fs.mkdir(scriptsDir, { recursive: true });
await fs.writeFile(destPath, rendered, { encoding: "utf8", mode: 0o755 });

console.log(`Installed Bifrost SASpro Scripts-menu launcher -> ${destPath}`);
console.log(`Bridge target -> ${bridgePath}`);
console.log("Note: Bifrost also attaches automatically via `SetiAstroSuitePro --run-script` with zero clicks.");
