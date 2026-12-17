# Bifrost PixInsight Contributor & Agent Guide

This guide defines the architectural invariants, coding conventions, and verification gates for both human contributors and AI coding agents working in this repository.

---

## Repository Layout & Strict Boundaries

```text
packages/contracts/   # bifrost/2 protocol types and validators (zero internal deps)
packages/engine/      # Bifrost UDS/Named Pipe IPC client, live discovery, PJSR preprocessor & script builders, facts guard
apps/mcp-server/      # MCP server adapter, tool definitions, bundled to build/index.js
runtime/bifrost/      # Self-contained C++20 PCL module + embedded V8 PJSR protocol scripts
integrations/skills/  # Agent Skill (SKILL.md) and synced references/facts.md
knowledge/            # Canonical verified PixInsight facts database (facts.md)
tooling/              # Build, signing, install, probe, boundary checks, and test runners
docs/                 # Architecture, protocol, and MCP tool reference documentation
```

### Dependency Rules
1. **Strict unidirectional flow**: `packages/contracts` → `packages/engine` → `apps/mcp-server`. Always verify with `npm run check:boundaries`.
2. **`runtime/bifrost/` must stay 100% self-contained**: zero imports from Node.js, `packages/`, or `apps/`. Read [runtime/bifrost/AGENTS.md](runtime/bifrost/AGENTS.md) before editing any C++ or runtime script file.
3. **Keep facts synchronized**: `knowledge/facts.md` is the canonical source of truth. After editing it, run `npm run skill:sync` so `integrations/skills/bifrost/references/facts.md` stays byte-identical.

---

## MCP Tool Design Rules

1. **Keep the default tool surface compact and orthogonal** (~19 core tools + optional extensions in `apps/mcp-server/src/configuration.ts`). Prefer extending cohesive multi-mode tools (such as `measure_image` metrics, `render_view` single/compare modes, `save_image` deliverable export, `manage_windows` batch ops, `run_script` inline/file) over adding redundant top-level tools.
2. **Never emit JSON Schema `prefixItems` or tuple array `items` at the MCP tool boundary**:
   - Do **not** use `z.tuple(...)` or `z.discriminatedUnion(...)` in exported MCP `inputSchema` fields (strict MCP hosts such as Gemini/Antigravity drop tools with tuple schemas to `parameters: null`).
   - Use flat `z.object(...).strict()` and `z.array(...).length(N)` externally, and apply stricter validation inside the handler if needed. This invariant is enforced automatically in `tests/tool-surface.test.mjs`.
3. **Preserve `outputSchema` compatibility**: Every tool's `outputSchema` must accept both `{ data: ... }` (success) and `{ error: ... }` (structured error via `jsonErrorContent`), so strict MCP SDK clients that validate after `listTools()` never fail with `-32602`.
4. **Explicit per-call instance routing**: Every PixInsight-targeting tool accepts optional `instanceId` without mutating shared default routing.
5. **Graceful backward compatibility**: When an MCP tool calls a newer `native.*` operation, either degrade cleanly on `UNKNOWN_OPERATION` (as in `get_process_parameters`) or surface a clear upgrade hint naming the required `Bifrost` version.

---

## Native C++20 PCL Runtime Rules

1. **Zero external static library dependencies beyond `libPCL-pxi.a`**: Prebuilt PCL directories (`~/pcl-build/lib/{x64,arm64}`) only ship `libPCL-pxi.a` (not companion `liblz4`, `libzstd`, `liblcms`, `librfc6234`). Avoid PCL headers that drag in XISF compression/ICC/hash link dependencies (for example, use `pcl::ImageWindow::ImageToCelestial` / `CelestialToImage` instead of `pcl::AstrometricMetadata`).
2. **Defensive per-parameter PCL reflection**: Some built-in PixInsight processes (such as `PixelMath` and `CurvesTransformation`) contain unnamed or reserved enumeration slots that cause `pcl::ProcessParameter::EnumerationElements()` to throw `APIFunctionError`. Always isolate optional reflection queries in per-parameter `try/catch` blocks.
3. **Version lock discipline**: Any edit under `runtime/bifrost/` changes the source digest. Run `npm run bifrost:version && npm run bifrost:check && npm run bifrost:test` (and `npm run bifrost:build` when building binaries) so `manifest.json` and `version.lock.json` remain consistent.

---

## PJSR Scripting Guardrails

All PJSR code generated in `packages/engine/src/pjsr/` runs inside PixInsight's bare V8 engine (unless preprocessed):

- Use `new Graphics(bitmap)` (not C++'s `VectorGraphics`) and numeric font families (`new Font(1, 13)` for `FontFamily_SansSerif`, not unexpanded `#define` macros).
- Always wrap `Image` selection changes in `img.pushSelections(); try { img.resetSelections(); ... } finally { img.popSelections(); }`.
- Always pass explicit `"compression-codec zlib+sh"` (or explicit empty `""` for non-XISF) when saving images to avoid PixInsight's session-sticky format hints.
- Always force-close temporary `ImageWindow` instances in a `finally` block.
- Check live PixInsight parameter names (`channels`, `mc`, `mL`, etc.) instead of guessing from memory.

---

## Verification Checklist

Run the relevant checks before finishing any change:

- **TypeScript / MCP / Engine / Docs changes**:
  ```bash
  npm run build
  npm test
  npm run test:package -- --offline
  ```
- **Runtime C++ / Protocol script changes**:
  ```bash
  npm run bifrost:version
  npm run bifrost:check
  npm run bifrost:test
  npm run bifrost:build
  ```

---

## Language, Privacy & Security

- Write all code comments, identifiers, error messages, tests, and documentation in clear, concise **English**.
- Never commit signing private keys (`*.xssk`, `signing-key.json`), `.xsgn` signatures, generated `build/` or `dist/` artifacts, or personal filesystem paths.
- Never print or log private key material in scripts, tests, or terminal output.
