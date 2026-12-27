import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { repoRoot, runtimeRoot } from "./config.mjs";

const manifestPath = path.join(runtimeRoot, "manifest.json");
const lockPath = path.join(runtimeRoot, "version.lock.json");

export function validateManifest(value) {
  if (!value || value.id !== "Bifrost" || value.language !== "eng")
    throw new Error("Invalid Bifrost module identity");
  if (typeof value.name !== "string" || !value.name || typeof value.author !== "string" || !value.author
    || !["MIT", "LicenseRef-MITNC-1.0", "LicenseRef-MITNC-1.1"].includes(value.license) || typeof value.minimumHostVersion !== "string"
    || !/^\d{1,2}\.\d{1,3}\.\d{1,3}$/.test(value.minimumHostVersion))
    throw new Error("Invalid module metadata");
  const v = value.version;
  if (!v || ["major", "minor", "release"].some((key) => !Number.isInteger(v[key]) || v[key] < 0 || v[key] > 99)
    || !Number.isInteger(v.build) || v.build < 1 || v.build > 9999)
    throw new Error("Module version must be MM.mm.rr.bbbb (build 1–9999)");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value.releaseDate)
    || new Date(value.releaseDate).toISOString().slice(0, 10) !== value.releaseDate)
    throw new Error("Invalid module release date");
  return value;
}

export function versionString(manifest) {
  return [manifest.version.major, manifest.version.minor, manifest.version.release, manifest.version.build].join(".");
}

export function sourceDigest(root = repoRoot) {
  const files = [];
  function visit(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (["build", "node_modules"].includes(entry.name)) continue;
      const file = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) throw new Error(`Source symlink is not supported: ${file}`);
      if (entry.isDirectory()) visit(file);
      else if (entry.isFile() && entry.name !== "version.lock.json") files.push(file);
    }
  }
  for (const relative of ["runtime/bifrost", "tooling/bifrost"]) visit(path.join(root, relative));
  const hash = crypto.createHash("sha256");
  for (const file of files.sort()) {
    hash.update(path.relative(root, file).split(path.sep).join("/") + "\0");
    hash.update(fs.readFileSync(file));
    hash.update("\0");
  }
  return hash.digest("hex");
}

export function checkVersion() {
  const manifest = validateManifest(JSON.parse(fs.readFileSync(manifestPath, "utf8")));
  if (!fs.existsSync(lockPath)) throw new Error("Bifrost version lock missing; run npm run bifrost:version explicitly");
  const lock = JSON.parse(fs.readFileSync(lockPath, "utf8"));
  const digest = sourceDigest();
  if (lock.version !== versionString(manifest) || lock.sourceDigest !== digest)
    throw new Error("Bifrost source/version changed; run npm run bifrost:version explicitly");
  return { manifest, digest };
}

/** Update the version or lock file only through this explicit entry point; builds and tests must call checkVersion. */
export function updateVersion() {
  let manifest = validateManifest(JSON.parse(fs.readFileSync(manifestPath, "utf8")));
  let digest = sourceDigest();
  if (fs.existsSync(lockPath)) {
    const previous = JSON.parse(fs.readFileSync(lockPath, "utf8"));
    const current = [manifest.version.major, manifest.version.minor, manifest.version.release, manifest.version.build];
    const prior = previous.version.split(".").map(Number);
    const difference = current.findIndex((value, i) => value !== prior[i]);
    if (difference >= 0 && current[difference] < prior[difference]) throw new Error("Module version cannot go backwards");
    if (previous.sourceDigest !== digest && difference === -1) {
      if (manifest.version.build === 9999) throw new Error("Build exhausted; explicitly advance module release version");
      manifest = { ...manifest, version: { ...manifest.version, build: manifest.version.build + 1 } };
      fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
      digest = sourceDigest();
    }
  }
  const lock = { version: versionString(manifest), sourceDigest: digest };
  fs.writeFileSync(lockPath, JSON.stringify(lock, null, 2) + "\n");
  return lock;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = process.argv.includes("--update") ? updateVersion() : checkVersion();
    console.log(`Bifrost ${result.version ?? versionString(result.manifest)}: version lock OK`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
