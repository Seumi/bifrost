// Verify local Markdown links after directory moves; no network or writes.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const roots = ["README.md", "README.zh-CN.md", "AGENTS.md", "docs", "knowledge/facts.md",
  "integrations/skills", "runtime/bifrost/AGENTS.md",
  "tooling/AGENTS.md"];

function walk(target) {
  if (!fs.existsSync(target)) return [];
  if (fs.statSync(target).isFile()) return target.endsWith(".md") ? [target] : [];
  return fs.readdirSync(target, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(target, entry.name);
    return entry.isDirectory() ? walk(file) : entry.name.endsWith(".md") ? [file] : [];
  });
}

const errors = [];
let checked = 0;
for (const file of roots.flatMap((item) => walk(path.join(repo, item)))) {
  const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
  for (const [lineNumber, line] of lines.entries()) {
    for (const match of line.matchAll(/\]\(([^)]+)\)/g)) {
      const url = match[1].replace(/\s+"[^"]*"$/, "").trim();
      if (/^(?:[a-z][\w+.-]*:|\/|#)/i.test(url)) continue;
      const local = decodeURIComponent(url.split(/[?#]/)[0]);
      if (!local) continue;
      checked++;
      if (!fs.existsSync(path.resolve(path.dirname(file), local)))
        errors.push(`${path.relative(repo, file)}:${lineNumber + 1} → ${url}`);
    }
  }
}
if (errors.length) {
  console.error(`Broken local Markdown links:\n${errors.join("\n")}`);
  process.exitCode = 1;
} else {
  console.log(`Documentation links OK (${checked} local links)`);
}
