// Build one self-contained npm artifact from private source workspaces.
// Node orchestration is identical on Windows, macOS and Linux; only the
// public SDK and zod stay external. npm pack must never need workspace links.
import fs from "node:fs/promises";
import { watch } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { build as bundle } from "esbuild";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const output = path.join(repo, "build");
const contracts = path.join(repo, "packages", "contracts");
const engine = path.join(repo, "packages", "engine");
const mcp = path.join(repo, "apps", "mcp-server");
const studio = path.join(repo, "apps", "web", "src", "studio");
const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");
const pkg = JSON.parse(await fs.readFile(path.join(repo, "package.json"), "utf8"));
const iconSvg = await fs.readFile(path.join(repo, "runtime", "bifrost", "assets", "bifrost-icon.svg"), "utf8");
const iconDataUri = `data:image/svg+xml;base64,${Buffer.from(iconSvg, "utf8").toString("base64")}`;

function run(script, args = []) {
  const result = spawnSync(process.execPath, [script, ...args], { cwd: repo, stdio: "inherit" });
  if (result.error || result.status !== 0)
    throw result.error ?? new Error(`${path.relative(repo, script)} exited with code ${result.status}`);
}

async function sources(dir) {
  const files = [];
  for (const item of await fs.readdir(dir, { withFileTypes: true })) {
    const file = path.join(dir, item.name);
    if (item.isDirectory()) files.push(...await sources(file));
    else if (item.isFile() && item.name.endsWith(".ts") && !item.name.endsWith(".d.ts")) files.push(file);
  }
  return files;
}

async function buildOnce() {
  // Compile private workspaces in dependency order so Node16 can resolve
  // their explicit exports and declarations.
  run(tsc, ["-p", path.join(contracts, "tsconfig.json")]);
  run(tsc, ["-p", path.join(engine, "tsconfig.json")]);
  run(tsc, ["-p", path.join(mcp, "tsconfig.json")]);
  // Preserve published build/* entry points directly from their owners, not
  // from a parallel root src/ tree of 27 forwarding shims.
  const entryPoints = {};
  for (const [workspace, prefix] of [[contracts, "contracts/"], [engine, ""], [mcp, ""]]) {
    const workspaceSrc = path.join(workspace, "src");
    for (const source of await sources(workspaceSrc)) {
      const relative = path.relative(workspaceSrc, source).split(path.sep).join("/");
      const name = prefix + relative.replace(/\.ts$/, "");
      if (entryPoints[name]) throw new Error(`Duplicate public build entry: ${name}`);
      entryPoints[name] = source;
    }
  }
  await fs.rm(output, { recursive: true, force: true });
  await bundle({
    entryPoints,
    outdir: output,
    platform: "node",
    format: "esm",
    target: "node22",
    bundle: true,
    splitting: true,
    sourcemap: true,
    entryNames: "[dir]/[name]",
    chunkNames: "chunks/[name]-[hash]",
    // Resolve all internal imports to the SAME source files as public entries.
    // Mixing workspace dist/ with source entries duplicates module instances
    // (including exported function identities) in esbuild's split bundle.
    plugins: [{ name: "workspace-source", setup(build) {
      const owners = { contracts, engine, "mcp-server": mcp };
      build.onResolve({ filter: /^@bifrost\/(contracts|engine|mcp-server)\// }, ({ path: spec }) => {
        const [, owner, subpath] = spec.match(/^@bifrost\/(contracts|engine|mcp-server)\/(.+)$/);
        return { path: path.join(owners[owner], "src", `${subpath}.ts`) };
      });
    } }],
    external: ["@modelcontextprotocol/sdk", "@modelcontextprotocol/sdk/*", "zod"],
    define: {
      __BIFROST_VERSION__: JSON.stringify(pkg.version),
      __BIFROST_ICON_URI__: JSON.stringify(iconDataUri),
    },
    logLevel: "warning",
  });

  // Preserve build/*.d.ts and rewrite private workspace imports to public
  // paths. These are the only compatibility entries the npm package exposes.
  for (const [workspace, prefix] of [[contracts, "contracts/"], [engine, ""], [mcp, ""]]) {
    const workspaceSrc = path.join(workspace, "src");
    for (const source of await sources(workspaceSrc)) {
      const relative = path.relative(workspaceSrc, source);
      const name = prefix + relative.replace(/\.ts$/, "").split(path.sep).join("/");
      const destination = path.join(output, `${name}.d.ts`);
      let declaration = await fs.readFile(path.join(workspace, "dist", relative.replace(/\.ts$/, ".d.ts")), "utf8");
      declaration = declaration.replace(/@bifrost\/(contracts|engine)\/([\w/-]+)/g, (_match, pkgName, name) => {
        const subpath = pkgName === "contracts" ? path.join("contracts", name) : name;
        let ref = path.relative(path.dirname(destination), path.join(output, `${subpath}.js`))
          .split(path.sep).join("/");
        if (!ref.startsWith(".")) ref = `./${ref}`;
        return ref;
      });
      await fs.mkdir(path.dirname(destination), { recursive: true });
      await fs.writeFile(destination, declaration);
    }
  }

  // Typecheck and bundle the single-file SEP-1865 MCP App UI (build/ui/studio.html).
  run(tsc, ["-p", path.join(studio, "tsconfig.json"), "--noEmit"]);
  const studioBundle = await bundle({
    entryPoints: [path.join(studio, "main.ts")],
    platform: "browser",
    format: "esm",
    target: "es2022",
    charset: "utf8",
    bundle: true,
    minify: true,
    write: false,
    logLevel: "warning",
  });
  const studioJs = studioBundle.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
  const studioCss = await fs.readFile(path.join(studio, "styles.css"), "utf8");
  const studioHtml = [
    "<!DOCTYPE html>",
    '<html lang="en" data-theme="dark">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    "<title>Bifrost Studio</title>",
    `<style>${studioCss}</style>`,
    "</head>",
    "<body>",
    '<div id="app"></div>',
    `<script type="module">${studioJs}</script>`,
    "</body>",
    "</html>",
  ].join("\n");
  await fs.mkdir(path.join(output, "ui"), { recursive: true });
  await fs.writeFile(path.join(output, "ui", "studio.html"), studioHtml, "utf8");

  run(path.join(repo, "tooling", "checks", "check-boundaries.mjs"));
  run(path.join(repo, "tooling", "knowledge", "sync-skill-facts.mjs"), ["--check"]);
  console.log(`MCP bundle ready: ${path.relative(repo, path.join(output, "index.js"))} + ui/studio.html (${(Buffer.byteLength(studioHtml) / 1024).toFixed(1)} KB, v${pkg.version})`);
}

if (!process.argv.includes("--watch")) {
  await buildOnce();
} else {
  let building = false, again = false, debounce;
  async function rebuild() {
    if (building) { again = true; return; }
    building = true;
    do {
      again = false;
      try { await buildOnce(); } catch (err) { console.error("Build failed:", err); }
    } while (again);
    building = false;
  }
  await rebuild();
  for (const dir of [path.join(contracts, "src"), path.join(engine, "src"), path.join(mcp, "src"), studio])
    watch(dir, { recursive: true }, () => {
      clearTimeout(debounce);
      debounce = setTimeout(() => void rebuild(), 120);
    });
  console.log("Watching MCP sources ...");
}
