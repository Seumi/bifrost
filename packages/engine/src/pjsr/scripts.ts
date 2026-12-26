import fs from "node:fs";
import path from "node:path";

export interface ScriptEntry {
  path: string;
  name: string;
  featureId: string | null;
  category: string | null;
  info: string | null;
}

export interface PreprocessOptions {
  includeDirs?: string[];
  defines?: Record<string, string>;
  maxDepth?: number;
}

export interface PreprocessResult {
  code: string;
  includedFiles: string[];
  strippedDirectives: number;
}

/** Resolve the local PixInsight root directory without hardcoded personal paths, honoring the PI_ROOT environment variable. */
export function resolvePixInsightRoot(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  exists: (p: string) => boolean = fs.existsSync,
): string | null {
  if (env.PI_ROOT && exists(env.PI_ROOT)) return env.PI_ROOT;
  const candidates = platform === "win32"
    ? [env.ProgramW6432, env.ProgramFiles, "C:\\Program Files"].filter(Boolean).map((b) => path.win32.join(b!, "PixInsight"))
    : platform === "darwin"
      ? ["/Applications/PixInsight"]
      : ["/opt/PixInsight", "/usr/local/PixInsight"];
  return candidates.find((c) => exists(c)) ?? null;
}

export function defaultPjsrIncludeDirs(env: NodeJS.ProcessEnv = process.env): string[] {
  const dirs: string[] = [];
  if (env.PJSR_INCLUDE_DIR && fs.existsSync(env.PJSR_INCLUDE_DIR)) dirs.push(env.PJSR_INCLUDE_DIR);
  const piRoot = resolvePixInsightRoot(env);
  if (piRoot) {
    for (const rel of ["include", path.join("include", "pjsr"), path.join("src", "scripts")]) {
      const full = path.join(piRoot, rel);
      if (fs.existsSync(full)) dirs.push(full);
    }
  }
  return dirs;
}

export function defaultScriptDirs(env: NodeJS.ProcessEnv = process.env): string[] {
  const dirs: string[] = [];
  if (env.PJSR_SCRIPTS_DIR && fs.existsSync(env.PJSR_SCRIPTS_DIR)) dirs.push(env.PJSR_SCRIPTS_DIR);
  const piRoot = resolvePixInsightRoot(env);
  if (piRoot) {
    const scriptsDir = path.join(piRoot, "src", "scripts");
    if (fs.existsSync(scriptsDir)) dirs.push(scriptsDir);
  }
  return dirs;
}

function parseFeatureMeta(filePath: string): { featureId: string | null; category: string | null; info: string | null } {
  let head = "";
  try {
    const fd = fs.openSync(filePath, "r");
    try {
      const buf = Buffer.alloc(4096);
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      head = buf.toString("utf8", 0, n);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return { featureId: null, category: null, info: null };
  }
  const idMatch = /^#feature-id\s+(.+)$/m.exec(head);
  const infoMatch = /^#feature-info\s+(.+)$/m.exec(head);
  const featureId = idMatch ? idMatch[1]!.trim() : null;
  let category: string | null = null;
  if (featureId && featureId.includes(">")) {
    category = featureId.split(">")[0]!.trim();
  }
  const info = infoMatch ? infoMatch[1]!.trim().replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() : null;
  return { featureId, category, info };
}

/** Scan PixInsight script directories and parse #feature-id / #feature-info headers. */
export function discoverPjsrScripts(options: {
  dirs?: string[];
  query?: string;
  category?: string;
  limit?: number;
} = {}): ScriptEntry[] {
  const roots = options.dirs && options.dirs.length > 0 ? options.dirs : defaultScriptDirs();
  const q = options.query?.trim().toLowerCase() ?? "";
  const cat = options.category?.trim().toLowerCase() ?? "";
  const limit = options.limit ?? 200;
  const results: ScriptEntry[] = [];
  const seen = new Set<string>();

  function scan(dir: string, depth: number) {
    if (depth > 2 || results.length >= limit) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (results.length >= limit) break;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name.startsWith(".") || entry.name === "doc") continue;
        scan(full, depth + 1);
      } else if (entry.isFile() && entry.name.endsWith(".js")) {
        const resolved = path.resolve(full);
        if (seen.has(resolved)) continue;
        seen.add(resolved);
        const meta = parseFeatureMeta(resolved);
        // In subdirectories, include only entry-point scripts declaring #feature-id to avoid flooding the list with helper libraries
        if (depth > 0 && !meta.featureId) continue;
        const name = path.basename(entry.name, ".js");
        if (cat && !(meta.category?.toLowerCase().includes(cat) || meta.featureId?.toLowerCase().includes(cat))) continue;
        if (q) {
          const hay = `${name} ${meta.featureId ?? ""} ${meta.info ?? ""}`.toLowerCase();
          if (!hay.includes(q)) continue;
        }
        results.push({ path: resolved, name, ...meta });
      }
    }
  }

  for (const r of roots) scan(r, 0);
  results.sort((a, b) => a.name.localeCompare(b.name));
  return results;
}

function stripDefineTrailingComment(raw: string): string {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < raw.length; ++i) {
    const ch = raw[i]!;
    if (escaped) { escaped = false; continue; }
    if ((inSingle || inDouble) && ch === "\\") { escaped = true; continue; }
    if (!inDouble && ch === "'") { inSingle = !inSingle; continue; }
    if (!inSingle && ch === "\"") { inDouble = !inDouble; continue; }
    if (!inSingle && !inDouble) {
      if (ch === "/" && raw[i + 1] === "/") return raw.slice(0, i).trim();
      if (ch === "/" && raw[i + 1] === "*") {
        const end = raw.indexOf("*/", i + 2);
        if (end >= 0) return (raw.slice(0, i) + raw.slice(end + 2)).trim();
        return raw.slice(0, i).trim();
      }
    }
  }
  return raw.trim();
}

function isHoistableDefineValue(val: string, knownMacros: Map<string, string>): boolean {
  if (!val) return false;
  // Numeric, hexadecimal, boolean, or string literals
  if (/^(?:-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|0x[0-9a-fA-F]+|true|false|"[^"\\]*(?:\\.[^"\\]*)*"|'[^'\\]*(?:\\.[^'\\]*)*')$/.test(val)) {
    return true;
  }
  // Alias to an existing macro (e.g. #define FontFamily_Helvetica FontFamily_SansSerif)
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(val) && knownMacros.has(val)) {
    return true;
  }
  // Constant bitwise or arithmetic expressions (e.g. 0x0001 | 0x0002 or (1 << 3))
  if (/^[\s()0-9a-fA-FxX+\-*/|&^~<>]+$/.test(val) && /\d/.test(val)) {
    return true;
  }
  return false;
}

const PJSR_DIRECTIVE_RE = /^#(?:include|define|undef|ifdef|ifndef|if|elif|else|endif|pragma|error|warning|line|module|version|copyright|author|feature-[A-Za-z0-9_-]+)(?=\s|$)/;

function evalIfExpression(expr: string, defines: Map<string, string>): boolean {
  const trimmed = expr.trim();
  const defMatch = /^defined\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*\)$/.exec(trimmed);
  if (defMatch) return defines.has(defMatch[1]!);
  const notDefMatch = /^!\s*defined\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*\)$/.exec(trimmed);
  if (notDefMatch) return !defines.has(notDefMatch[1]!);
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(trimmed)) {
    const val = defines.get(trimmed);
    return val !== undefined && val !== "0" && val !== "false";
  }
  return trimmed !== "0" && trimmed !== "false";
}

/**
 * Standard PJSR preprocessor: expands #include <pjsr/...> and #include "...", supports
 * #define/#undef/#ifdef/#ifndef/#if/#elif/#else/#endif, and strips PJSR #feature-* / #pragma
 * directives while preserving ES2022 JS private class fields/methods (e.g. `#tolerance`, `#catalogs`).
 */
export function preprocessPjsrSource(
  source: string,
  sourcePath: string | null,
  options: PreprocessOptions = {},
): PreprocessResult {
  const includeDirs = options.includeDirs && options.includeDirs.length > 0
    ? options.includeDirs
    : defaultPjsrIncludeDirs();
  const defines = new Map<string, string>(Object.entries(options.defines ?? {}));
  const maxDepth = options.maxDepth ?? 24;
  const includedFiles: string[] = [];
  const includedOnce = new Set<string>();
  let strippedDirectives = 0;

  function resolveInclude(spec: string, isAngle: boolean, currentFile: string | null): string {
    const candidates: string[] = [];
    if (!isAngle && currentFile) {
      candidates.push(path.resolve(path.dirname(currentFile), spec));
    }
    for (const dir of includeDirs) {
      candidates.push(path.resolve(dir, spec));
    }
    if (isAngle && currentFile) {
      candidates.push(path.resolve(path.dirname(currentFile), spec));
    }
    for (const candidate of candidates) {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    }
    throw new Error(`PJSR #include not found: ${isAngle ? `<${spec}>` : `"${spec}"`} (searched ${includeDirs.length} include dirs)`);
  }

  function processUnit(text: string, currentFile: string | null, depth: number): string {
    if (depth > maxDepth) {
      throw new Error(`PJSR #include recursion depth exceeded (${maxDepth}) at ${currentFile ?? "<inline>"}`);
    }
    const lines = text.split(/\r?\n/);
    const out: string[] = [];
    // Conditional stack: each frame tracks { parentActive, active, taken }
    const condStack: Array<{ parentActive: boolean; active: boolean; taken: boolean }> = [];
    const isActive = () => condStack.length === 0 || condStack[condStack.length - 1]!.active;

    for (const rawLine of lines) {
      const trimmed = rawLine.trim();
      // Preserve normal JS lines AND ES2022 private class fields/methods (`#tolerance = ...`, `#catalogs = []`).
      if (!trimmed.startsWith("#") || !PJSR_DIRECTIVE_RE.test(trimmed)) {
        if (isActive()) out.push(rawLine);
        continue;
      }

      // Conditional compilation directives
      const mIfdef = /^#ifdef\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(trimmed);
      if (mIfdef) {
        const parent = isActive();
        const cond = defines.has(mIfdef[1]!);
        condStack.push({ parentActive: parent, active: parent && cond, taken: cond });
        strippedDirectives++;
        continue;
      }
      const mIfndef = /^#ifndef\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(trimmed);
      if (mIfndef) {
        const parent = isActive();
        const cond = !defines.has(mIfndef[1]!);
        condStack.push({ parentActive: parent, active: parent && cond, taken: cond });
        strippedDirectives++;
        continue;
      }
      const mIf = /^#if\s+(.+)$/.exec(trimmed);
      if (mIf) {
        const parent = isActive();
        const cond = evalIfExpression(mIf[1]!, defines);
        condStack.push({ parentActive: parent, active: parent && cond, taken: cond });
        strippedDirectives++;
        continue;
      }
      const mElif = /^#elif\s+(.+)$/.exec(trimmed);
      if (mElif) {
        if (condStack.length > 0) {
          const top = condStack[condStack.length - 1]!;
          const cond = !top.taken && evalIfExpression(mElif[1]!, defines);
          top.active = top.parentActive && cond;
          if (cond) top.taken = true;
        }
        strippedDirectives++;
        continue;
      }
      if (/^#else\b/.test(trimmed)) {
        if (condStack.length > 0) {
          const top = condStack[condStack.length - 1]!;
          top.active = top.parentActive && !top.taken;
          top.taken = true;
        }
        strippedDirectives++;
        continue;
      }
      if (/^#endif\b/.test(trimmed)) {
        if (condStack.length > 0) condStack.pop();
        strippedDirectives++;
        continue;
      }

      if (!isActive()) {
        strippedDirectives++;
        continue;
      }

      // #define / #undef
      const mDefine = /^#define\s+([A-Za-z_][A-Za-z0-9_]*)(?:\s+(.*))?$/.exec(trimmed);
      if (mDefine) {
        const name = mDefine[1]!;
        const rawVal = mDefine[2] !== undefined ? stripDefineTrailingComment(mDefine[2]) : "";
        const val = rawVal || "1";
        const hasValue = rawVal.length > 0;
        const hoistable = hasValue && !/^__.*(?:_jsh|_js)?__?$/i.test(name) && !name.endsWith("_jsh") &&
          isHoistableDefineValue(val, defines);
        defines.set(name, val);
        if (hoistable) {
          out.push(`var ${name} = ${val};`);
        }
        strippedDirectives++;
        continue;
      }
      const mUndef = /^#undef\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(trimmed);
      if (mUndef) {
        defines.delete(mUndef[1]!);
        strippedDirectives++;
        continue;
      }

      // #include <...> or "..."
      const mInc = /^#include\s+(<([^>]+)>|"([^"]+)")/.exec(trimmed);
      if (mInc) {
        const isAngle = mInc[2] !== undefined;
        const spec = (mInc[2] ?? mInc[3])!;
        const resolved = resolveInclude(spec, isAngle, currentFile);
        if (!includedOnce.has(resolved)) {
          includedOnce.add(resolved);
          includedFiles.push(resolved);
          const child = fs.readFileSync(resolved, "utf8");
          out.push(`/* --- begin #include ${spec} --- */`);
          out.push(processUnit(child, resolved, depth + 1));
          out.push(`/* --- end #include ${spec} --- */`);
        }
        strippedDirectives++;
        continue;
      }

      // Strip all other preprocessor directives (#feature-id, #feature-info, #feature-icon, #pragma, #error, etc.)
      strippedDirectives++;
    }
    return out.join("\n");
  }

  const code = processUnit(source, sourcePath ? path.resolve(sourcePath) : null, 0);
  return { code, includedFiles, strippedDirectives };
}
