// Exercise the published tarball without the source checkout or PixInsight.
// Usage: npm run test:package [-- --offline]
// Runs in a disposable directory; dependency installation may use npm registry
// unless --offline is requested. Never points the server at a user runtime.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const npmCli = process.env.npm_execpath;
const npmCommand = npmCli ? process.execPath : process.platform === "win32" ? "npm.cmd" : "npm";
const offline = process.argv.includes("--offline");

function runNpm(args, cwd) {
  const commandArgs = npmCli ? [npmCli, ...args] : args;
  const result = spawnSync(npmCommand, commandArgs, {
    cwd,
    encoding: "utf8",
    timeout: 120_000,
    maxBuffer: 4 * 1024 * 1024,
    shell: !npmCli && process.platform === "win32",
  });
  if (result.error || result.status !== 0) {
    const output = (result.stderr || result.stdout || result.error?.message || "").trim();
    throw new Error(`npm ${args[0]} failed: ${output.split("\n").slice(-12).join("\n")}`);
  }
  return result.stdout;
}

const temp = await fs.mkdtemp(path.join(os.tmpdir(), "sothis-install-check-"));
try {
  const parsedPack = JSON.parse(runNpm(["pack", "--json", "--pack-destination", temp], repo));
  const artifact = Array.isArray(parsedPack) ? parsedPack[0] : (parsedPack.filename ? parsedPack : Object.values(parsedPack)[0]);
  const tgz = path.join(temp, artifact.filename);
  const installDir = path.join(temp, "isolated");
  runNpm(["install", ...(offline ? ["--offline"] : []), "--ignore-scripts", "--no-audit", "--no-fund",
    "--prefix", installDir, tgz], repo);

  const installedPackage = path.join(installDir, "node_modules", artifact.name);
  const entry = path.join(installedPackage, "build", "index.js");
  const defaults = [
    "clone_image", "get_history", "get_process_parameters", "get_request_status",
    "inspect_image", "inspect_subframes", "list_open_images", "manage_metadata", "manage_previews",
    "manage_windows", "measure_image", "open_image", "query_field_objects", "render_view", "run_pipeline",
    "run_process", "run_script", "save_image", "seek_history", "set_mask",
    "workspace_checkpoint",
  ];
  const extensions = ["render_critic_pack", "export_container", "list_instances", "discover_assets"];
  for (const optional of ["", "render_critic_pack", "all"]) {
    const client = new Client({ name: "bifrost-package-check", version: "1.0.0" });
    const transport = new StdioClientTransport({
      command: process.execPath, args: [entry],
      env: { ...process.env, BIFROST_HOME: path.join(temp, "bifrost"), BIFROST_MCP_OPTIONAL_TOOLS: optional },
    });
    try {
      await client.connect(transport);
      const { tools } = await client.listTools();
      const names = tools.map((tool) => tool.name).sort();
      const expected = [...defaults, ...(optional === "all" ? extensions : optional ? [optional] : [])].sort();
      if (JSON.stringify(names) !== JSON.stringify(expected))
        throw new Error(`Installed package has the wrong ${optional || "default"} tool surface: ${names.join(", ")}`);
      for (const tool of tools) {
        if (tool.name !== "list_instances" && tool.name !== "inspect_subframes" && !tool.inputSchema.properties?.instanceId)
          throw new Error(`Installed ${tool.name} lacks per-call instance routing`);
      }
      if (optional === "") {
        const listed = await client.listResources().catch(() => ({ resources: [] }));
        if ((listed.resources ?? []).some((r) => r.uri === "ui://bifrost/studio.html")) {
          throw new Error("Installed package unexpectedly advertised hidden Studio UI by default");
        }
      }
      console.log(`Clean package install OK: ${artifact.name}@${artifact.version}, ${names.length} MCP tools (${optional || "default"})`);
    } finally {
      await client.close();
    }
  }

  // Also verify the primary `bifrost-astro` unified 3-engine CLI bin starts cleanly.
  const unifiedEntry = path.join(installedPackage, "build", "unified-index.js");
  const unifiedClient = new Client({ name: "bifrost-unified-package-check", version: "1.0.0" });
  const unifiedTransport = new StdioClientTransport({
    command: process.execPath, args: [unifiedEntry],
    env: { ...process.env, BIFROST_HOME: path.join(temp, "bifrost-unified") },
  });
  try {
    await unifiedClient.connect(unifiedTransport);
    const { tools } = await unifiedClient.listTools();
    const names = new Set(tools.map((tool) => tool.name));
    for (const required of ["run_process", "run_siril_command", "get_saspro_tools", "inspect_subframes", "query_field_objects"]) {
      if (!names.has(required)) throw new Error(`Installed unified bifrost-astro bin missing tool: ${required}`);
    }
    console.log(`Clean unified bin OK: ${artifact.name}@${artifact.version} (${names.size} unified MCP tools)`);
  } finally {
    await unifiedClient.close();
  }

  // Run the installed CLI bin (`node_modules/.bin/bifrost-install-skills`) as well as
  // the shipped npm script to verify symlinked bin resolution + all four bundled skills.
  const skillsRoot = path.join(temp, "skills");
  const skillBin = path.join(installDir, "node_modules", ".bin", process.platform === "win32" ? "bifrost-install-skills.cmd" : "bifrost-install-skills");
  const binRes = spawnSync(skillBin, ["--dir", skillsRoot], {
    cwd: temp,
    encoding: "utf8",
    timeout: 30_000,
    shell: process.platform === "win32",
  });
  if (binRes.error || binRes.status !== 0) {
    throw new Error(`bifrost-install-skills bin failed: ${(binRes.stderr || binRes.stdout || binRes.error?.message || "").trim()}`);
  }
  runNpm(["run", "skill:verify", "--", "--dir", skillsRoot], installedPackage);
  const expectedFiles = [
    path.join("bifrost", "SKILL.md"),
    path.join("bifrost", "references", "facts.md"),
    path.join("bifrost-siril", "SKILL.md"),
    path.join("bifrost-saspro", "SKILL.md"),
    path.join("astro-postprocessing-craft", "SKILL.md"),
    path.join("astro-postprocessing-craft", "references", "workflow-broadband.md"),
    path.join("astro-postprocessing-craft", "references", "workflow-narrowband.md"),
    path.join("astro-postprocessing-craft", "references", "tools-playbook.md"),
    path.join("astro-postprocessing-craft", "references", "color-and-aesthetics.md"),
    path.join("astro-postprocessing-craft", "references", "quality-and-audit.md"),
  ];
  for (const rel of expectedFiles) {
    const [copied, bundled] = await Promise.all([
      fs.readFile(path.join(skillsRoot, rel)),
      fs.readFile(path.join(installedPackage, "integrations", "skills", rel)),
    ]);
    if (!copied.equals(bundled)) throw new Error(`Installed skill file does not match package: ${rel}`);
  }
  console.log("Installed 4 bundled skills (bifrost, bifrost-siril, bifrost-saspro, astro-postprocessing-craft) OK");
} finally {
  await fs.rm(temp, { recursive: true, force: true });
}
