import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { build, transform } from "esbuild";
import ts from "typescript";
import { resolveConfig, runtimeRoot } from "./config.mjs";
import { checkVersion, versionString } from "./version.mjs";

/** Split by UTF-8 byte limit rather than character count without breaking Unicode code points, keeping literals within MSVC limits. */
export function splitUtf8(source, limit = 8192) {
  if (!Number.isInteger(limit) || limit < 4) throw new Error("Invalid chunk byte limit");
  if (source.length === 0) return [""];
  const chunks = [];
  let chunk = "", bytes = 0;
  for (const character of source) {
    const size = Buffer.byteLength(character);
    if (bytes + size > limit) { chunks.push(chunk); chunk = ""; bytes = 0; }
    chunk += character;
    bytes += size;
  }
  if (chunk) chunks.push(chunk);
  return chunks;
}

export async function compileScripts() {
  const entry = path.join(runtimeRoot, "scripts", "entry.ts");
  const result = await build({
    entryPoints: [entry], bundle: true, minify: false, write: false, platform: "neutral",
    format: "iife", globalName: "BifrostScripts", target: "es2020",
    legalComments: "none", charset: "utf8", metafile: true,
  });
  const sourceRoot = path.join(runtimeRoot, "scripts") + path.sep;
  const normalize = (value) => process.platform === "win32" ? value.toLowerCase() : value;
  for (const input of Object.keys(result.metafile.inputs)) {
    if (!normalize(path.resolve(input)).startsWith(normalize(sourceRoot)))
      throw new Error(`Bifrost bundle must only contain its script sources: ${input}`);
  }
  // Downlevel bundled JS to pure ES5 so PixInsight 1.9.2-1.9.3 (SpiderMonkey 24) and 1.9.4+ (V8) run the exact same bundle.
  const es5 = ts.transpileModule(result.outputFiles[0].text, {
    compilerOptions: {
      target: ts.ScriptTarget.ES5,
      isolatedModules: false,
      allowJs: true,
      removeComments: true,
      strict: false,
    },
    reportDiagnostics: true,
  });
  const es5Errors = (es5.diagnostics ?? []).filter((d) => d.category === ts.DiagnosticCategory.Error);
  if (es5Errors.length > 0) {
    throw new Error(`ES5 transpile failed: ${es5Errors.map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n")).join("; ")}`);
  }
  const minified = await transform(es5.outputText, {
    minify: true, target: "es5", legalComments: "none", charset: "utf8",
  });
  // Normalize line endings so C++ raw-string phase-1 CRLF normalization cannot diverge from kScriptHash on Windows.
  const source = minified.code.replace(/\r\n/g, "\n");
  const context = vm.createContext({});
  vm.runInContext(source, context, { timeout: 1000 });
  const exportsObj = context.BifrostScripts;
  const { protocolId, operationNames } = exportsObj;
  if (typeof protocolId !== "string" || !/^bifrost\/[1-9]\d*$/.test(protocolId)
    || !Array.isArray(operationNames) || operationNames.some((name) => typeof name !== "string")
    || new Set(operationNames).size !== operationNames.length)
    throw new Error("Invalid script protocol/capability exports");
  for (const fn of ["dispatchJson", "dispatch", "isResponse"]) {
    if (typeof exportsObj[fn] !== "function") {
      throw new Error(`BifrostScripts bundle is missing required export: ${fn}`);
    }
  }
  return { source, protocolId, operationNames: Array.from(operationNames).sort(),
    scriptHash: crypto.createHash("sha256").update(source).digest("hex") };
}

export async function generateBundle(config = resolveConfig()) {
  const { manifest, digest } = checkVersion();
  const scripts = await compileScripts();
  const iconPath = path.join(runtimeRoot, "assets", "bifrost-icon.svg");
  const iconSvg = fs.readFileSync(iconPath, "utf8").replace(/\r\n/g, "\n").trim();
  if (!iconSvg.includes("<svg")) throw new Error(`Invalid Bifrost SVG icon: ${iconPath}`);
  let iconDelimiter = "BFICON";
  while (iconSvg.includes(`)${iconDelimiter}\"`)) iconDelimiter += "X";
  if (iconDelimiter.length > 16) throw new Error("Cannot construct safe C++ raw delimiter for SVG icon");
  const chunks = splitUtf8(scripts.source).map((chunk, index) => {
    let delimiter = `BF${index}`;
    while (chunk.includes(`)${delimiter}\"`)) delimiter += "X";
    if (delimiter.length > 16) throw new Error("Cannot construct safe C++ raw delimiter");
    return `  R\"${delimiter}(${chunk})${delimiter}\"`;
  });
  const v = manifest.version;
  const date = manifest.releaseDate.split("-").map(Number);
  const header = `// GENERATED; source: runtime/bifrost/scripts, assets and manifest.\n#pragma once\n\n` +
    `#define BIFROST_PCL_VERSION PCL_MODULE_VERSION(${String(v.major).padStart(2, "0")}, ${String(v.minor).padStart(2, "0")}, ${String(v.release).padStart(2, "0")}, ${String(v.build).padStart(4, "0")}, eng)\n` +
    `#define BIFROST_RELEASE_YEAR ${date[0]}\n` +
    `#define BIFROST_RELEASE_MONTH ${date[1]}\n` +
    `#define BIFROST_RELEASE_DAY ${date[2]}\n` +
    `namespace bifrost::generated {\n` +
    `inline constexpr const char* kVersion = ${JSON.stringify(versionString(manifest))};\n` +
    `inline constexpr const char* kDisplayName = ${JSON.stringify(manifest.name)};\n` +
    `inline constexpr const char* kAuthor = ${JSON.stringify(manifest.author)};\n` +
    `inline constexpr unsigned long long kMinimumHostCode = ${manifest.minimumHostVersion.split(".").map(Number).reduce((total, value, index) => total + value * [1000000, 1000, 1][index], 0)};\n` +
    `inline constexpr const char* kBuildId = ${JSON.stringify(digest)};\n` +
    `inline constexpr const char* kScriptHash = ${JSON.stringify(scripts.scriptHash)};\n` +
    `inline constexpr const char* kProtocol = ${JSON.stringify(scripts.protocolId)};\n` +
    `inline constexpr const char* kOperationsJson = ${JSON.stringify(JSON.stringify(scripts.operationNames))};\n` +
    `inline constexpr const char* kIconSvg = R\"${iconDelimiter}(${iconSvg})${iconDelimiter}\";\n` +
    `inline constexpr const char* kScriptChunks[] = {\n${chunks.join(",\n")}\n};\n}\n`;
  fs.mkdirSync(config.generatedRoot, { recursive: true });
  fs.writeFileSync(path.join(config.generatedRoot, "BifrostScripts.h"), header);
  fs.writeFileSync(path.join(config.generatedRoot, "bifrost.js"), scripts.source);
  return { ...scripts, bytes: Buffer.byteLength(scripts.source), chunks: chunks.length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = await generateBundle();
    console.log(`Bifrost ${result.protocolId}: ${result.operationNames.join(", ")} (${result.bytes} bytes, ${result.chunks} chunks)`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
