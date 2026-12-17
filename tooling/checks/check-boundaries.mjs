// Dependency-direction guard for the authoritative source workspaces.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { builtinModules } from "node:module";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const posix = path.posix;
function zone(file) {
  if (file.startsWith("packages/contracts/src/")) return "contracts";
  if (file.startsWith("packages/engine/src/")) return "engine";
  if (file.startsWith("apps/mcp-server/src/")) return "presentation";
  if (file.startsWith("apps/web/src/")) return "browser";
  if (file.startsWith("apps/agent-host/src/")) return "agent";
  return null;
}

export function importViolations(file, source) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.ESNext, true);
  const violations = [];
  for (const node of tree.statements) {
    if (!ts.isImportDeclaration(node) && !ts.isExportDeclaration(node)) continue;
    if (!node.moduleSpecifier || !ts.isStringLiteral(node.moduleSpecifier)) continue;
    const spec = node.moduleSpecifier.text;
    const target = spec.startsWith(".")
      ? posix.normalize(posix.join(posix.dirname(file), spec.replace(/\.js$/, ".ts")))
      : spec;
    const from = zone(file);
    let reason = null;
    if (from === "contracts" &&
        (spec.startsWith(".") ? zone(target) !== "contracts" :
          spec !== "zod" && !spec.startsWith("@bifrost/contracts/")))
      reason = "contracts must depend only on contracts and zod";
    else if (from === "engine" && (zone(target) === "presentation" ||
        spec.startsWith("@modelcontextprotocol/sdk") || spec === "@bifrost/mcp-server"))
      reason = "engine must not depend on MCP presentation";
    else if (from === "engine" && file.includes("/application/") &&
        target.endsWith("/bifrost/client.ts"))
      reason = "application use cases depend on BifrostPort, not BifrostClient";
    if (reason) {
      const line = tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1;
      violations.push(`${file}:${line} → ${spec}: ${reason}`);
    }
  }
  if (zone(file) === "browser") {
    function visit(node) {
      let spec;
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier))
        spec = node.moduleSpecifier.text;
      if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || node.expression.getText(tree) === "require"))
        spec = node.arguments[0] && ts.isStringLiteral(node.arguments[0]) ? node.arguments[0].text : "<dynamic>";
      if (spec) {
        const target = spec.startsWith(".") ? posix.normalize(posix.join(posix.dirname(file), spec)) : spec;
        if (spec.startsWith("node:") || builtinModules.includes(spec) || spec === "electron" ||
          spec.startsWith("@earendil-works/") || spec.startsWith("@mariozechner/pi-") || spec.startsWith("@bifrost/agent-host") ||
          ["agent", "engine", "presentation"].includes(zone(target)) || spec === "<dynamic>") {
          const line = tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1;
          violations.push(`${file}:${line} → ${spec}: browser must not import Node, Electron, pi SDK or host code`);
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(tree);
  }
  return violations;
}

function tsFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const p = path.join(dir, entry.name);
    if (["node_modules", "build", "dist", ".git"].includes(entry.name)) return [];
    return entry.isDirectory() ? tsFiles(p) : /\.tsx?$/.test(entry.name) && !entry.name.endsWith(".d.ts") ? [p] : [];
  });
}

export function checkRepository(root = repo) {
  const sourceDirs = ["packages", "apps"]
    .map((name) => path.join(root, name)).filter((dir) => fs.existsSync(dir));
  return sourceDirs.flatMap(tsFiles).flatMap((full) => {
    const file = posix.normalize(path.relative(root, full).split(path.sep).join("/"));
    return importViolations(file, fs.readFileSync(full, "utf8"));
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const problems = checkRepository();
  if (problems.length) {
    console.error(`Dependency boundary violations:\n${problems.join("\n")}`);
    process.exitCode = 1;
  } else {
    console.log("Dependency boundaries OK");
  }
}
