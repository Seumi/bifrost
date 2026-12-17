import fs from "node:fs";
import path from "node:path";
import { repoRoot } from "./config.mjs";
import { run } from "./toolchain.mjs";
import { testCore } from "./build.mjs";

try {
  const directory = path.join(repoRoot, "tests", "bifrost");
  const tests = fs.readdirSync(directory).filter((name) => name.endsWith(".test.mjs")).sort().map((name) => path.join(directory, name));
  if (tests.length === 0) throw new Error("Bifrost Node tests not found");
  run(process.execPath, ["--test", ...tests]);
  testCore();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
