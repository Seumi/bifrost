// Explicit live smoke for workflows/recipes/osc-rgb-linear.js. It is not
// discovered by node --test and requires both FIXTURE and a running Bifrost.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveConfig } from "../bifrost/config.mjs";
import { createProbeClient } from "../bifrost/client.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const recipePath = path.join(repo, "workflows", "recipes", "osc-rgb-linear.js").replace(/\\/g, "/");
const fixture = process.env.FIXTURE;

if (!fixture || !fs.existsSync(fixture)) {
  console.log(`SKIP: fixture master not found: ${fixture}`);
  console.log("      This smoke test needs a linear OSC master and a running Bifrost.");
  console.log("      Point it at one with FIXTURE=<path> to actually run it.");
  process.exit(0);
}

const config = resolveConfig();
const instance = process.env.SOTHIS_BIFROST_INSTANCE ?? "1";
if (!/^[1-9]\d*$/.test(instance)) throw new Error("SOTHIS_BIFROST_INSTANCE must be a positive integer");
const spool = path.join(config.spoolHome, "instances", instance);
const client = await createProbeClient(spool, { timeoutMs: 30 * 60 * 1000, pollMs: 2000 });
const cfg = { src: fixture, baseName: "smoke" };
const code = `(0,eval)(File.readTextFile(${JSON.stringify(recipePath)})); OSC_RGB_LINEAR(${JSON.stringify(cfg)})`;

console.log(`Running recipe on ${path.basename(fixture)} (minutes: BXT x2, NXT, SXT)...`);
const started = Date.now();
let report;
try {
  const result = await client.request("script.evaluate", { code });
  if (typeof result.value !== "string")
    throw new Error("Recipe did not return a JSON string");
  report = JSON.parse(result.value);
} finally {
  for (const imageId of ["smoke_starless", "smoke_stars"]) {
    try {
      await client.request("image.close", { imageId, discardUnsavedChanges: true });
    } catch {
      // A missing smoke-owned window needs no cleanup.
    }
  }
}

console.log(`Recipe finished in ${Math.round((Date.now() - started) / 1000)}s`);
console.log(JSON.stringify(report, null, 1));

const stepNames = report.steps.map((step) => step.step);
const failures = [];
for (const required of ["open", "bxt_correct_only", "spcc", "bxt_sharpen", "nxt", "sxt_split"]) {
  if (!stepNames.includes(required)) failures.push(`step missing: ${required}`);
}
const gradientSteps = stepNames.filter((step) => step === "mgc" || step.startsWith("gradient_correction"));
if (gradientSteps.length !== 1)
  failures.push(`expected exactly one gradient step, got: ${gradientSteps.join(", ") || "none"}`);
if (report.mgc.attempted && report.mgc.declined && !stepNames.includes("gradient_correction_fallback"))
  failures.push("MGC declined but no GC fallback step ran");
if (!report.checks.ok) failures.push(`end-state checks failed: ${JSON.stringify(report.checks)}`);

if (failures.length > 0) {
  console.error("SMOKE TEST FAILED:\n - " + failures.join("\n - "));
  process.exit(1);
}
console.log("SMOKE TEST PASSED");
