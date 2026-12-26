// Published CLI must run from its tarball, not only from this checkout's
// node_modules/workspace links. Check the complete reachable relative import
// graph in `npm pack --dry-run` without requiring a network install.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const packageJson = JSON.parse(await fs.readFile(path.join(repo, "package.json"), "utf8"));

function packageName(specifier) {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

test("npm artifact contains every reachable module without private workspace links", async () => {
  const npmCli = process.env.npm_execpath;
  const npm = npmCli ? process.execPath : process.platform === "win32" ? "npm.cmd" : "npm";
  const args = npmCli ? [npmCli, "pack", "--dry-run", "--json"] : ["pack", "--dry-run", "--json"];
  const packed = spawnSync(npm, args, {
    cwd: repo,
    encoding: "utf8",
    shell: !npmCli && process.platform === "win32",
  });
  assert.equal(packed.status, 0, packed.stderr || packed.error?.message);
  const parsedPack = JSON.parse(packed.stdout);
  const packEntry = Array.isArray(parsedPack) ? parsedPack[0] : (parsedPack.files ? parsedPack : Object.values(parsedPack)[0]);
  const { files } = packEntry;
  const shipped = new Set(files.map((file) => file.path));
  assert.ok(shipped.has("package.json"));
  assert.ok(shipped.has("build/index.js"));
  assert.ok(shipped.has("build/siril-index.js"));
  assert.ok(shipped.has("build/saspro-index.js"));
  assert.ok(shipped.has("build/unified-index.js"));
  assert.ok(shipped.has("build/ui/studio.html"), "MCP App single-file UI bundle must be shipped in npm package");
  assert.ok(shipped.has("runtime/siril/bifrost_siril_bridge.py"));
  assert.ok(shipped.has("runtime/siril/siril_metrics.py"));
  assert.ok(shipped.has("runtime/saspro/bifrost_saspro_bridge.py"));
  assert.ok(shipped.has("runtime/saspro/Bifrost_Bridge.py"));
  for (const resource of [
    "integrations/skills/install.mjs",
    "integrations/skills/bifrost/SKILL.md",
    "integrations/skills/bifrost/references/facts.md",
    "integrations/skills/bifrost-siril/SKILL.md",
    "integrations/skills/bifrost-saspro/SKILL.md",
    "integrations/skills/astro-postprocessing-craft/SKILL.md",
    "integrations/skills/astro-postprocessing-craft/references/workflow-broadband.md",
    "integrations/skills/astro-postprocessing-craft/references/workflow-narrowband.md",
    "integrations/skills/astro-postprocessing-craft/references/tools-playbook.md",
    "integrations/skills/astro-postprocessing-craft/references/color-and-aesthetics.md",
    "integrations/skills/astro-postprocessing-craft/references/quality-and-audit.md",
  ])
    assert.ok(shipped.has(resource), `${resource} is required by the bundled skills`);

  const seen = new Set();
  const queue = ["build/index.js", "build/siril-index.js", "build/saspro-index.js", "build/unified-index.js"];
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    assert.ok(shipped.has(file), `${file} is imported but missing from the published package`);
    const source = ts.createSourceFile(file, await fs.readFile(path.join(repo, file), "utf8"),
      ts.ScriptTarget.ESNext, true, ts.ScriptKind.JS);
    for (const node of source.statements) {
      if (!ts.isImportDeclaration(node) && !ts.isExportDeclaration(node)) continue;
      if (!node.moduleSpecifier || !ts.isStringLiteral(node.moduleSpecifier)) continue;
      const specifier = node.moduleSpecifier.text;
      if (specifier.startsWith(".")) {
        const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier));
        assert.ok(resolved.startsWith("build/"), `import escapes the package build: ${file} → ${specifier}`);
        queue.push(resolved);
      } else if (!specifier.startsWith("node:")) {
        assert.ok(packageJson.dependencies?.[packageName(specifier)],
          `${file} imports ${specifier}, but ${packageName(specifier)} is not a published dependency`);
      }
    }
  }
  assert.ok(seen.size >= 10, "unexpectedly small published dependency graph");

  // The root package also ships declarations and deep build entries. None may
  // refer to a private workspace, even if the CLI's JS graph is self-contained.
  for (const file of shipped) {
    if (!file.startsWith("build/") || !/\.(js|d\.ts)$/.test(file)) continue;
    const text = await fs.readFile(path.join(repo, file), "utf8");
    assert.doesNotMatch(text, /@(sothis|bifrost)\/(contracts|engine|mcp-server)/,
      `${file} leaks a private workspace reference`);
    if (!file.endsWith(".d.ts")) continue;
    for (const match of text.matchAll(/(?:from\s*|import\s*\()\s*["'](\.[^"']+)["']/g)) {
      const referenced = path.posix.normalize(path.posix.join(path.posix.dirname(file),
        match[1].replace(/\.js$/, ".d.ts")));
      assert.ok(shipped.has(referenced), `${file} references missing declaration ${referenced}`);
    }
  }
});
