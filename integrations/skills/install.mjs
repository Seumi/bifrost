#!/usr/bin/env node
// Install (or verify) the bundled Bifrost Agent Skills into a client skills directory.
//
//   npx -y -p bifrost-astro bifrost-install-skills --dir ~/.agents/skills
//   npm run skill:install                        pi:  ~/.pi/agent/skills
//   npm run skill:install -- --target agents     other Agent Skills clients (~/.agents/skills)
//   npm run skill:install -- --dir <skillsRoot>  custom root
//   npm run skill:install -- --skill bifrost     install a specific subset (comma-separated or repeatable)
//   npm run skill:verify                         compare only, never write
//
// Each skill always lands in <root>/<skillName>. --dir selects the ROOT, never the
// final directory, so a bad argument cannot replace an arbitrary path.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
export const SKILL_NAME = "bifrost";
export const SKILL_NAMES = ["bifrost", "bifrost-siril", "bifrost-saspro", "astro-postprocessing-craft"];
export const SOURCE_DIR = path.join(repoRoot, "integrations", "skills", SKILL_NAME);

export function skillSourceDir(skillName = SKILL_NAME) {
  if (!SKILL_NAMES.includes(skillName))
    throw new Error(`unknown skill '${skillName}' (expected one of: ${SKILL_NAMES.join(", ")})`);
  return path.join(repoRoot, "integrations", "skills", skillName);
}

/** Skills root for a well-known client target. */
export function skillsRootFor(target) {
  if (target === "pi") return path.join(os.homedir(), ".pi", "agent", "skills");
  if (target === "agents") return path.join(os.homedir(), ".agents", "skills");
  throw new Error(`unknown target '${target}' (use pi or agents)`);
}

function walk(dir, prefix = "") {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...walk(path.join(dir, entry.name), rel));
    else if (entry.isFile()) files.push(rel);
  }
  return files.sort();
}

/**
 * Read and validate the repo copy before installing: a skill without a name or
 * description is silently dropped by clients, so fail loudly here instead.
 */
export function readSkillMeta(dir = SOURCE_DIR) {
  const md = path.join(dir, "SKILL.md");
  if (!fs.existsSync(md)) throw new Error(`no SKILL.md in ${dir}`);
  const text = fs.readFileSync(md, "utf8");
  const fm = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
  if (!fm) throw new Error(`${md} has no frontmatter`);
  const name = fm[1].match(/^name:\s*(.+)$/m)?.[1]?.trim().replace(/^"|"$/g, "");
  const description = fm[1].match(/^description:\s*(.+)$/m)?.[1]?.trim().replace(/^"|"$/g, "");
  if (!name) throw new Error(`${md} frontmatter has no name`);
  if (!description) throw new Error(`${md} frontmatter has no description`);
  return { name, description };
}

/** Differences between two skill directories: missing / extra / changed files. */
export function diffDirs(a, b) {
  const setA = walk(a);
  const setB = walk(b);
  const differences = [];
  for (const file of setA) {
    const target = path.join(b, file);
    if (!fs.existsSync(target)) differences.push(`missing: ${file}`);
    else if (!fs.readFileSync(path.join(a, file)).equals(fs.readFileSync(target)))
      differences.push(`changed: ${file}`);
  }
  for (const file of setB) if (!setA.includes(file)) differences.push(`extra: ${file}`);
  return differences;
}

/**
 * Install or verify a single bundled skill under <root>/<skill>.
 * Returns { ok, skill, action, source, dest, files, differences }.
 */
export function installSkill({ root, skill = SKILL_NAME, check = false } = {}) {
  if (!root) throw new Error("installSkill: root is required");
  const source = skillSourceDir(skill);
  const meta = readSkillMeta(source); // fail before touching anything
  if (meta.name !== skill)
    throw new Error(`skill name '${meta.name}' does not match directory '${skill}'`);

  const dest = path.join(root, skill);
  const files = walk(source);

  if (!fs.existsSync(dest)) {
    if (check)
      return { ok: false, skill, action: "not-installed", source, dest, files: files.length, differences: [`not installed: ${dest}`] };
    fs.mkdirSync(root, { recursive: true });
    fs.cpSync(source, dest, { recursive: true });
    return { ok: true, skill, action: "installed", source, dest, files: files.length, differences: [] };
  }

  const differences = diffDirs(source, dest);
  if (check)
    return {
      ok: differences.length === 0,
      skill,
      action: differences.length === 0 ? "up-to-date" : "drift",
      source,
      dest,
      files: files.length,
      differences,
    };

  fs.rmSync(dest, { recursive: true, force: true });
  fs.cpSync(source, dest, { recursive: true });
  return { ok: true, skill, action: differences.length === 0 ? "reinstalled" : "updated", source, dest, files: files.length, differences };
}

/**
 * Install or verify multiple bundled skills under <root>/.
 * Returns { ok, results }.
 */
export function installSkills({ root, skills = SKILL_NAMES, check = false } = {}) {
  const results = skills.map((skill) => installSkill({ root, skill, check }));
  return { ok: results.every((r) => r.ok), results };
}

function usage() {
  console.log(`Usage: bifrost-install-skills [--target pi|agents] [--dir <skillsRoot>] [--skill <name,...>] [--check]
   or: npm run skill:install -- [--target pi|agents] [--dir <skillsRoot>] [--skill <name,...>] [--check]

  (default)          install all bundled skills (${SKILL_NAMES.join(", ")}) into ~/.pi/agent/skills
  --target agents    install into ~/.agents/skills
  --dir <root>       install into <root>/<skill>
  --skill <names>    install only selected skill(s) (comma-separated or repeatable)
  --check            report drift, write nothing (exit 1 on drift)`);
}

function parseArgs(argv) {
  const opts = { target: "pi", dir: null, skills: [], check: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--check") opts.check = true;
    else if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg === "--target") opts.target = argv[++i];
    else if (arg.startsWith("--target=")) opts.target = arg.slice("--target=".length);
    else if (arg === "--dir") opts.dir = argv[++i];
    else if (arg.startsWith("--dir=")) opts.dir = arg.slice("--dir=".length);
    else if (arg === "--skill") opts.skills.push(...(argv[++i] ?? "").split(",").filter(Boolean));
    else if (arg.startsWith("--skill=")) opts.skills.push(...arg.slice("--skill=".length).split(",").filter(Boolean));
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (!opts.dir && !["pi", "agents"].includes(opts.target))
    throw new Error(`unknown target: ${opts.target}`);
  if (opts.skills.length === 0) opts.skills = [...SKILL_NAMES];
  else opts.skills = [...new Set(opts.skills)];
  return opts;
}

const isMain = (() => {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
  }
})();
if (isMain) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.help) {
      usage();
      process.exit(0);
    }
    const root = opts.dir ? path.resolve(opts.dir) : skillsRootFor(opts.target);
    const { ok, results } = installSkills({ root, skills: opts.skills, check: opts.check });
    for (const result of results) {
      console.log(`Skill:    ${result.skill}`);
      console.log(`Source:   ${result.source}`);
      console.log(`Target:   ${result.dest}`);
      console.log(`Result:   ${result.action} (${result.files} file${result.files === 1 ? "" : "s"})`);
      for (const difference of result.differences) console.log(`  ${difference}`);
    }
    if (ok && !opts.check)
      console.log("\nReload the client (/reload in pi) or start a new session to pick the skills up.");
    process.exitCode = ok ? 0 : 1;
  } catch (err) {
    console.error(`skill install failed: ${err.message}`);
    process.exitCode = 1;
  }
}
