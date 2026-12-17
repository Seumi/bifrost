import path from "node:path";
import { repoRoot, runtimeRoot } from "./config.mjs";
import { checkVersion, versionString } from "./version.mjs";
import { compileScripts } from "./bundle.mjs";
import { run } from "./toolchain.mjs";

try {
  const version = checkVersion();
  run(process.execPath, [path.join(repoRoot, "node_modules", "typescript", "bin", "tsc"),
    "--project", path.join(runtimeRoot, "scripts", "tsconfig.json")]);
  const scripts = await compileScripts();
  console.log(`Bifrost ${versionString(version.manifest)} / ${scripts.protocolId}: types, source boundary and version lock OK`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
