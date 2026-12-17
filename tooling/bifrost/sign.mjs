import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { resolveConfig } from "./config.mjs";
import { checkVersion } from "./version.mjs";
import { run } from "./toolchain.mjs";
import { loadSigningKey, readPublicKey, signModuleFile, verifyModuleFile } from "../pixinsight-signing/code.mjs";

const hash = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");

export function signBuiltModule(config = resolveConfig()) {
  const version = checkVersion();
  const build = JSON.parse(fs.readFileSync(path.join(config.buildRoot, "build-info.json"), "utf8"));
  const stat = fs.lstatSync(config.modulePath);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("Module must be a regular built file");
  if (build.sourceDigest !== version.digest || build.moduleFile !== config.moduleFile || build.binarySha256 !== hash(config.modulePath))
    throw new Error("Module build provenance does not match current source/file; rebuild before signing");
  const key = loadSigningKey({ keyFile: config.signKeyFile });
  // Apple codesigning mutates the binary bytes, so it must run before PixInsight signing and only via the explicit sign entry point.
  if (config.platform === "darwin") run("codesign", ["--force", "--sign", "-", config.modulePath]);
  const signature = signModuleFile(config.modulePath, key);
  if (!verifyModuleFile(config.modulePath, signature, key)) throw new Error("New code signature failed public-key verification");
  fs.writeFileSync(config.publicKeyFile, JSON.stringify({ developerId: key.developerId, publicKeyHex: key.publicKey.toString("hex") }, null, 2) + "\n");
  const signed = { ...build, binarySha256: hash(config.modulePath), signatureSha256: hash(signature), developerId: key.developerId };
  fs.writeFileSync(path.join(config.buildRoot, "signed-info.json"), JSON.stringify(signed, null, 2) + "\n");
  // Record the post-codesign binary digest as the verifiable baseline for subsequent explicit signing.
  fs.writeFileSync(path.join(config.buildRoot, "build-info.json"), JSON.stringify({ ...build, binarySha256: signed.binarySha256 }, null, 2) + "\n");
  return { modulePath: config.modulePath, signaturePath: signature, binarySha256: signed.binarySha256 };
}

export function verifyBuiltModule(config = resolveConfig()) {
  const key = readPublicKey(config.publicKeyFile);
  if (!verifyModuleFile(config.modulePath, config.signaturePath, key)) throw new Error("Bifrost code signature is invalid");
  return { modulePath: config.modulePath, binarySha256: hash(config.modulePath) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = process.argv.includes("--verify") ? verifyBuiltModule() : signBuiltModule();
    console.log(`Bifrost signature valid: ${path.basename(result.modulePath)} SHA256=${result.binarySha256}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
