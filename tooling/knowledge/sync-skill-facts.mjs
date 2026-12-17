// knowledge/facts.md is canonical; the installed skill needs a self-contained copy.
// --check is read-only and runs in build/test. --write is an explicit update.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const source = path.join(root, "knowledge", "facts.md");
const target = path.join(root, "integrations", "skills", "bifrost", "references", "facts.md");
const mode = process.argv[2];
if (!["--check", "--write"].includes(mode) || process.argv.length !== 3)
  throw new Error("Usage: npm run skill:sync (or run this checker with --check)");

const sourceBytes = fs.readFileSync(source);
if (mode === "--write") {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, sourceBytes);
  console.log(`Updated ${path.relative(root, target)} from knowledge/facts.md`);
} else if (!fs.existsSync(target) || !fs.readFileSync(target).equals(sourceBytes)) {
  console.error(`Skill facts differ from knowledge/facts.md. Run: npm run skill:sync`);
  process.exitCode = 1;
} else {
  console.log("Bundled skill facts match knowledge/facts.md");
}
