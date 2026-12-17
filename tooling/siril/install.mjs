#!/usr/bin/env node
// Install Bifrost_Bridge.py into Siril 1.4+'s user scripts directory so users can start
// Live Siril GUI mode from Siril's Scripts -> Python Scripts menu with one click.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const bridgePath = path.join(repo, "runtime", "siril", "bifrost_siril_bridge.py");
const templatePath = path.join(repo, "runtime", "siril", "Bifrost_Bridge.py");

function resolveScriptsDir() {
  if (process.env.BIFROST_SIRIL_SCRIPTS_DIR?.trim()) {
    return path.resolve(process.env.BIFROST_SIRIL_SCRIPTS_DIR.trim());
  }
  const home = os.homedir();
  if (process.platform === "darwin") {
    return path.join(home, "Library", "Application Support", "org.siril.Siril", "scripts");
  }
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA ?? path.join(home, "AppData", "Local");
    return path.join(localAppData, "siril", "scripts");
  }
  const xdg = process.env.XDG_DATA_HOME ?? path.join(home, ".local", "share");
  return path.join(xdg, "siril", "scripts");
}

const scriptsDir = resolveScriptsDir();
const destPath = path.join(scriptsDir, "Bifrost_Bridge.py");
const template = await fs.readFile(templatePath, "utf8");
const rendered = template.replace("__BIFROST_BRIDGE_PATH__", bridgePath.replace(/\\/g, "\\\\"));

await fs.mkdir(scriptsDir, { recursive: true });
await fs.writeFile(destPath, rendered, { encoding: "utf8", mode: 0o755 });

console.log(`Installed Bifrost Siril GUI script -> ${destPath}`);
console.log(`Bridge target -> ${bridgePath}`);
console.log("In Siril 1.4+, click Scripts -> Refresh Scripts, then run Python Scripts -> Bifrost_Bridge.py.");
